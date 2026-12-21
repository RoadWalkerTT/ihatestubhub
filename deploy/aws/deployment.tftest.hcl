mock_provider "aws" {
  mock_data "aws_lb_target_group" {
    defaults = {
      load_balancer_arns = ["arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/example/0000000000000000"]
      target_type        = "ip"
      protocol           = "HTTP"
      port               = 4000
      health_check = [{
        enabled  = true
        protocol = "HTTP"
        port     = "traffic-port"
        path     = "/companies/north-1/ready"
      }]
    }
  }
  mock_data "aws_lb" {
    defaults = { internal = true, load_balancer_type = "application" }
  }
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
      !contains(keys(module.runtime.api_env), "COMPANY_ID") &&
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

run "private_company_api" {
  command = plan
  variables {
    company_id  = "north-1"
    staff_login = true
  }
  assert {
    condition = (
      !aws_ecs_service.app.network_configuration[0].assign_public_ip &&
      one(aws_ecs_service.app.load_balancer).container_name == "api" &&
      one(aws_ecs_service.app.load_balancer).container_port == 4000 &&
      length(jsondecode(aws_ecs_task_definition.app.container_definitions)) == 1 &&
      alltrue([for c in jsondecode(aws_ecs_task_definition.app.container_definitions) :
        c.name == "api" && c.image == "${var.registry}/api:${var.release}" &&
        one(c.portMappings).containerPort == 4000 &&
        strcontains(c.healthCheck.command[3], "/companies/${var.company_id}/ready") &&
        one([for e in c.environment : e.value if e.name == "COMPANY_ID"]) == var.company_id &&
        one([for e in c.environment : e.value if e.name == "HOST"]) == "0.0.0.0"
      ])
    )
    error_message = "Only the scoped private API should be registered with the internal load balancer."
  }
  assert {
    condition = (
      length(jsondecode(aws_ecs_task_definition.app.container_definitions)[0].secrets) == 8 &&
      alltrue([for s in jsondecode(aws_ecs_task_definition.app.container_definitions)[0].secrets :
        startswith(s.valueFrom, "arn:aws:secretsmanager:") && !contains(keys(module.runtime.api_env), s.name)
      ])
    )
    error_message = "All company secret references must stay in ECS secrets."
  }
}

run "invalid_company_id" {
  command = plan
  variables { company_id = "north/east" }
  expect_failures = [var.company_id]
}

run "reject_public_company_balancer" {
  command = plan
  variables { company_id = "north-1" }
  override_data {
    target = data.aws_lb.company[0]
    values = { internal = false, load_balancer_type = "application" }
  }
  expect_failures = [data.aws_lb.company[0]]
}

run "reject_another_company_health_path" {
  command = plan
  variables { company_id = "south" }
  expect_failures = [data.aws_lb_target_group.company[0]]
}
