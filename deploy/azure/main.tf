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

variable "resource_group_name" { type = string }
variable "container_app_environment_id" { type = string }
variable "identity_id" { type = string }
variable "vault_uri" {
  type = string
  validation {
    condition     = can(regex("^https://[a-zA-Z0-9-]+[.]vault[.]azure[.]net/?$", var.vault_uri))
    error_message = "Enter the Key Vault HTTPS base URL only."
  }
}

provider "azurerm" {
  features {}
}

# Container App aliases must fit in 20 characters. Key Vault keeps the full names.
locals {
  secret_alias = {
    for key, id in module.runtime.secret_names :
    key => replace(trimprefix(id, "${var.name}-"), "-webhook-secret", "-hook")
  }
}

resource "azurerm_container_app" "app" {
  name                         = var.name
  resource_group_name          = var.resource_group_name
  container_app_environment_id = var.container_app_environment_id
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.identity_id]
  }
  registry {
    server   = split("/", var.registry)[0]
    identity = var.identity_id
  }
  dynamic "secret" {
    for_each = module.runtime.secret_names
    content {
      name                = local.secret_alias[secret.key]
      key_vault_secret_id = "${trimsuffix(var.vault_uri, "/")}/secrets/${secret.value}"
      identity            = var.identity_id
    }
  }

  ingress {
    external_enabled           = false
    allow_insecure_connections = false
    target_port                = 8080
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "web"
      image  = module.runtime.images.web
      cpu    = 0.5
      memory = "1Gi"
      dynamic "env" {
        for_each = merge(module.runtime.web_env, { PORT = "8080" })
        content {
          name  = env.key
          value = env.value
        }
      }
      readiness_probe {
        transport        = "HTTP"
        port             = 8080
        path             = "/api-proxy/ready"
        interval_seconds = 10
        timeout          = 4
      }
    }

    container {
      name   = "api"
      image  = module.runtime.images.api
      cpu    = 0.5
      memory = "1Gi"
      dynamic "env" {
        for_each = module.runtime.api_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = module.runtime.secret_names
        content {
          name        = env.key
          secret_name = local.secret_alias[env.key]
        }
      }
      startup_probe {
        transport               = "HTTP"
        port                    = 4000
        path                    = "/ready"
        interval_seconds        = 5
        timeout                 = 4
        failure_count_threshold = 24
      }
    }
  }
}

output "url" { value = "https://${azurerm_container_app.app.ingress[0].fqdn}" }
