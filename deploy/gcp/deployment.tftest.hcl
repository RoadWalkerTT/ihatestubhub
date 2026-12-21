mock_provider "google" {}

variables {
  site_config_json = jsonencode({ site = { locale = "fr", currency = "EUR" } })
  project_id       = "example-project"
  region           = "us-central1"
  name             = "tickets-stage"
  registry         = "us-central1-docker.pkg.dev/example-project/tickets"
  release          = "v1"
  network          = "example-network"
  subnetwork       = "example-subnet"
}

run "private_cloud_run" {
  command = plan
  assert {
    condition = (
      !contains(keys(module.runtime.api_env), "COMPANY_ID") &&
      google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_ONLY" &&
      google_cloud_run_v2_service.app.template[0].scaling[0].min_instance_count == 1 &&
      google_cloud_run_v2_service.app.template[0].vpc_access[0].network_interfaces[0].subnetwork == var.subnetwork &&
      alltrue([for c in google_cloud_run_v2_service.app.template[0].containers : !c.resources[0].cpu_idle])
    )
    error_message = "The private service must have VPC access and CPU for the background worker."
  }
  assert {
    condition = (
      google_cloud_run_v2_service.app.template[0].containers[0].ports[0].container_port == 8080 &&
      one(google_cloud_run_v2_service.app.template[0].containers[0].depends_on) == "api" &&
      one([for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value if e.name == "API_INTERNAL_URL"]) == "http://127.0.0.1:4000" &&
      alltrue([for c in google_cloud_run_v2_service.app.template[0].containers : one([for e in c.env : e.value if e.name == "SITE_CONFIG_JSON"]) == var.site_config_json]) &&
      length(google_cloud_run_v2_service.app.template[0].containers[1].ports) == 0 &&
      google_cloud_run_v2_service.app.template[0].containers[1].startup_probe[0].http_get[0].path == "/ready"
    )
    error_message = "Only the web proxy should accept ingress, after API startup."
  }
  assert {
    condition = (
      length(google_secret_manager_secret_iam_member.read) == 5 &&
      alltrue([for key, id in module.runtime.secret_names : one([
        for e in google_cloud_run_v2_service.app.template[0].containers[1].env : e.value_source[0].secret_key_ref[0].secret if e.name == key
      ]) == id])
    )
    error_message = "The API must receive all five Secret Manager references."
  }
}

run "shared_runtime" {
  command = plan
  assert {
    condition = (
      module.runtime.api_env.NODE_ENV == "production" &&
      module.runtime.api_env.CLOUD_DEPLOYMENT == "true" &&
      module.runtime.api_env.DEMO_SANDBOX_MODE == "false" &&
      module.runtime.api_env.SEED_DEMO_DATA == "false" &&
      module.runtime.api_env.PAYMENT_PROVIDER == "mock" &&
      module.runtime.api_env.PROVIDER_PILOT == "false" &&
      module.runtime.images.web == "${var.registry}/web:v1" &&
      module.runtime.images.api == "${var.registry}/api:v1" &&
      toset(keys(module.runtime.secret_names)) == toset(["DATABASE_URL", "REDIS_URL", "IDENTITY_PEPPER", "STRIPE_WEBHOOK_SECRET", "EXTERNAL_ISSUER_WEBHOOK_SECRET"])
    )
    error_message = "The shared image, environment and secret contract has changed."
  }
}

run "staff_login_secret_references" {
  command = plan
  variables { staff_login = true }
  assert {
    condition = alltrue([for key in ["ORGANIZER_EMAIL", "OTP_DELIVERY_URL", "OTP_DELIVERY_TOKEN"] :
      module.runtime.secret_names[key] == "${var.name}-${replace(lower(key), "_", "-")}" &&
      !contains(keys(module.runtime.web_env), key) && !contains(keys(module.runtime.api_env), key)
    ])
    error_message = "The sign-in settings must use secret references and stay out of public configuration."
  }
}

run "identity_relay_secret_references" {
  command = plan
  variables { identity_methods = ["sms", "kyc"] }
  assert {
    condition = alltrue([for key in ["IDENTITY_SMS_URL", "IDENTITY_SMS_TOKEN", "IDENTITY_KYC_URL", "IDENTITY_KYC_TOKEN"] :
      module.runtime.secret_names[key] == "${var.name}-${replace(lower(key), "_", "-")}" &&
      !contains(keys(module.runtime.web_env), key) && !contains(keys(module.runtime.api_env), key)
    ])
    error_message = "Verification settings must remain private API secret references."
  }
}

run "isolated_provider_pilot" {
  command = plan
  variables {
    provider_pilot = true
    staff_login    = true
  }
  assert {
    condition = (
      module.runtime.api_env.PROVIDER_PILOT == "true" &&
      !contains(keys(module.runtime.web_env), "PROVIDER_PILOT") &&
      contains(keys(module.runtime.secret_names), "WEB_ORIGIN") &&
      !contains(keys(module.runtime.secret_names), "STRIPE_SECRET_KEY")
    )
    error_message = "Mail rehearsal needs an origin and must work without Stripe credentials."
  }
}

run "private_company_api" {
  command = plan
  variables {
    company_id  = "north-1"
    staff_login = true
  }
  assert {
    condition = (
      google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_ONLY" &&
      google_cloud_run_v2_service.app.template[0].vpc_access[0].network_interfaces[0].subnetwork == var.subnetwork &&
      length(google_cloud_run_v2_service.app.template[0].containers) == 1 &&
      alltrue([for c in google_cloud_run_v2_service.app.template[0].containers :
        c.name == "api" && c.image == "${var.registry}/api:${var.release}" &&
        one(c.ports).container_port == 4000 && !c.resources[0].cpu_idle &&
        c.startup_probe[0].http_get[0].port == 4000 &&
        c.startup_probe[0].http_get[0].path == "/companies/${var.company_id}/ready" &&
        one([for e in c.env : e.value if e.name == "COMPANY_ID"]) == var.company_id
      ])
    )
    error_message = "The only private ingress target must be the scoped company API."
  }
  assert {
    condition = (
      length(google_secret_manager_secret_iam_member.read) == 8 &&
      alltrue([for key, id in module.runtime.secret_names : one([
        for e in google_cloud_run_v2_service.app.template[0].containers[0].env : e.value_source[0].secret_key_ref[0].secret if e.name == key
      ]) == id && !contains(keys(module.runtime.api_env), key)])
    )
    error_message = "The company API must use secret references for storage, payments and sign-in."
  }
}

run "invalid_company_id" {
  command = plan
  variables { company_id = "north/east" }
  expect_failures = [var.company_id]
}
