mock_provider "azurerm" {}

variables {
  site_config_json             = jsonencode({ site = { locale = "fr", currency = "EUR" } })
  name                         = "tickets-stage"
  registry                     = "example.azurecr.io"
  release                      = "v1"
  resource_group_name          = "example"
  container_app_environment_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/example/providers/Microsoft.App/managedEnvironments/example"
  identity_id                  = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/example/providers/Microsoft.ManagedIdentity/userAssignedIdentities/example"
  vault_uri                    = "https://example.vault.azure.net/"
}

run "private_container_app" {
  command = plan
  assert {
    condition = (
      !contains(keys(module.runtime.api_env), "COMPANY_ID") &&
      !azurerm_container_app.app.ingress[0].external_enabled &&
      !azurerm_container_app.app.ingress[0].allow_insecure_connections &&
      azurerm_container_app.app.ingress[0].target_port == 8080 &&
      azurerm_container_app.app.template[0].min_replicas == 1 &&
      azurerm_container_app.app.template[0].container[0].readiness_probe[0].path == "/api-proxy/ready" &&
      azurerm_container_app.app.template[0].container[1].startup_probe[0].port == 4000
    )
    error_message = "Only the web proxy should have internal HTTPS ingress, with API readiness probes."
  }
  assert {
    condition = (
      length(azurerm_container_app.app.secret) == 5 &&
      alltrue([for s in azurerm_container_app.app.secret : s.identity == var.identity_id && length(s.name) <= 20]) &&
      alltrue([for key, id in module.runtime.secret_names : one([
        for e in azurerm_container_app.app.template[0].container[1].env : e.secret_name if e.name == key
      ]) == one([for s in azurerm_container_app.app.secret : s.name if s.key_vault_secret_id == "${var.vault_uri}secrets/${id}"])]) &&
      length(azurerm_container_app.app.template[0].container[0].env) == 3 &&
      alltrue([for c in azurerm_container_app.app.template[0].container : one([for e in c.env : e.value if e.name == "SITE_CONFIG_JSON"]) == var.site_config_json])
    )
    error_message = "Only the API should reference Key Vault secrets using the managed identity."
  }
}

run "stripe_opt_in" {
  command = plan
  variables { payment_provider = "stripe" }
  assert {
    condition = (
      module.runtime.api_env.PAYMENT_PROVIDER == "stripe" &&
      contains([for s in azurerm_container_app.app.secret : s.name], "stripe-secret-key") &&
      contains([for s in azurerm_container_app.app.secret : s.name], "web-origin")
    )
    error_message = "Stripe requires an additional Key Vault reference."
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
      !azurerm_container_app.app.ingress[0].external_enabled &&
      !azurerm_container_app.app.ingress[0].allow_insecure_connections &&
      azurerm_container_app.app.ingress[0].target_port == 4000 &&
      length(azurerm_container_app.app.template[0].container) == 1 &&
      alltrue([for c in azurerm_container_app.app.template[0].container :
        c.name == "api" && c.image == "${var.registry}/api:${var.release}" &&
        c.startup_probe[0].port == 4000 && c.readiness_probe[0].port == 4000 &&
        c.startup_probe[0].path == "/companies/${var.company_id}/ready" &&
        c.readiness_probe[0].path == "/companies/${var.company_id}/ready" &&
        one([for e in c.env : e.value if e.name == "COMPANY_ID"]) == var.company_id
      ])
    )
    error_message = "Only the company API may serve the internal HTTPS endpoint, with company-specific probes."
  }
  assert {
    condition = (
      length(azurerm_container_app.app.secret) == 8 &&
      alltrue([for key, id in module.runtime.secret_names : one([
        for e in azurerm_container_app.app.template[0].container[0].env : e.secret_name if e.name == key
        ]) == one([for s in azurerm_container_app.app.secret : s.name if s.key_vault_secret_id == "${var.vault_uri}secrets/${id}"]) &&
      !contains(keys(module.runtime.api_env), key)])
    )
    error_message = "The private API must reference Key Vault secrets, including sign-in credentials."
  }
}

run "invalid_company_id" {
  command = plan
  variables { company_id = "north/east" }
  expect_failures = [var.company_id]
}
