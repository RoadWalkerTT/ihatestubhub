variable "name" { type = string }
variable "registry" { type = string }
variable "release" { type = string }
variable "site_config_json" {
  type        = string
  default     = "{}"
  description = "Public website settings. Never include private values."
}

variable "payment_provider" {
  type    = string
  default = "mock"
}

variable "provider_pilot" {
  type        = bool
  default     = false
  description = "Enable sandbox rehearsal on a dedicated test deployment only."
}

variable "identity_methods" {
  type        = set(string)
  default     = []
  description = "Private hosted identity relays to enable (sms, kyc)."
}

variable "staff_login" {
  type        = bool
  default     = false
  description = "Attach secret references for organizer bootstrap and code delivery."
}

module "runtime" {
  source           = "../runtime"
  name             = var.name
  registry         = var.registry
  release          = var.release
  payment_provider = var.payment_provider
  provider_pilot   = var.provider_pilot
  staff_login      = var.staff_login
  identity_methods = var.identity_methods
  site_config_json = var.site_config_json
}

variable "region" { type = string }
variable "private_subnet_ids" { type = set(string) }
variable "security_group_id" { type = string }
variable "target_group_arn" { type = string }
variable "execution_role_arn" { type = string }

provider "aws" {
  region = var.region
}

# DescribeSecret returns metadata only. ECS obtains the values at launch.
data "aws_secretsmanager_secret" "runtime" {
  for_each = module.runtime.secret_names
  name     = each.value
}

resource "aws_ecs_cluster" "app" {
  name = var.name
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${var.name}"
  retention_in_days = 14
}

locals {
  logging = {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.app.name
      awslogs-region        = var.region
      awslogs-stream-prefix = "app"
    }
  }
}

resource "aws_ecs_task_definition" "app" {
  family                   = var.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = var.execution_role_arn
  container_definitions = jsonencode([
    {
      name             = "api"
      image            = module.runtime.images.api
      essential        = true
      logConfiguration = local.logging
      environment = [for key, value in merge(module.runtime.api_env, { HOST = "127.0.0.1" }) : {
        name = key, value = value
      }]
      secrets = [for key, secret in data.aws_secretsmanager_secret.runtime : {
        name = key, valueFrom = secret.arn
      }]
      healthCheck = {
        command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:4000/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
        interval    = 15
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
    },
    {
      name             = "web"
      image            = module.runtime.images.web
      essential        = true
      logConfiguration = local.logging
      dependsOn        = [{ containerName = "api", condition = "HEALTHY" }]
      environment = [for key, value in merge(module.runtime.web_env, { PORT = "8080" }) : {
        name = key, value = value
      }]
      portMappings = [{ containerPort = 8080, protocol = "tcp" }]
    }
  ])
}

resource "aws_ecs_service" "app" {
  name                              = var.name
  cluster                           = aws_ecs_cluster.app.id
  task_definition                   = aws_ecs_task_definition.app.arn
  desired_count                     = 1
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 120
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [var.security_group_id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = var.target_group_arn
    container_name   = "web"
    container_port   = 8080
  }
}

output "service_name" { value = aws_ecs_service.app.name }
