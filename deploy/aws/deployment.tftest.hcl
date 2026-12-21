mock_provider "aws" {
  mock_data "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:example" }
  }
}

variables {
  site_config_json   = jsonencode({ site = { locale = "fr", currency = "EUR" } })
  name               = "tickets-stage"
  region             = "us-east-1"
  registry           = "000000000000.dkr.ecr.us-east-1.amazonaws.com"
  release            = "v1"
  private_subnet_ids = ["subnet-00000000000000000"]
  security_group_id  = "sg-00000000000000000"
  execution_role_arn = "arn:aws:iam::000000000000:role/example"
  target_group_arn   = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/example/0000000000000000"
}

run "private_fargate" {
  command = plan
  assert {
    condition = (
      aws_ecs_task_definition.app.network_mode == "awsvpc" &&
      !aws_ecs_service.app.network_configuration[0].assign_public_ip &&
      one(aws_ecs_service.app.load_balancer).container_name == "web" &&
      one(aws_ecs_service.app.load_balancer).container_port == 8080 &&
      aws_ecs_service.app.desired_count == 1
    )
    error_message = "Only the web container should be registered with the load balancer."
  }
  assert {
    condition = (
      alltrue([for c in jsondecode(aws_ecs_task_definition.app.container_definitions) : one([for e in c.environment : e.value if e.name == "SITE_CONFIG_JSON"]) == var.site_config_json]) &&
      length(jsondecode(aws_ecs_task_definition.app.container_definitions)[0].secrets) == 5 &&
      alltrue([for s in jsondecode(aws_ecs_task_definition.app.container_definitions)[0].secrets : startswith(s.valueFrom, "arn:aws:secretsmanager:")]) &&
      !can(jsondecode(aws_ecs_task_definition.app.container_definitions)[0].portMappings) &&
      !can(jsondecode(aws_ecs_task_definition.app.container_definitions)[1].secrets) &&
      jsondecode(aws_ecs_task_definition.app.container_definitions)[1].dependsOn[0].condition == "HEALTHY" &&
      contains([for e in jsondecode(aws_ecs_task_definition.app.container_definitions)[1].environment : e.value], "http://127.0.0.1:4000")
    )
    error_message = "Only the API should receive Secrets Manager references and web must wait for readiness."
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
