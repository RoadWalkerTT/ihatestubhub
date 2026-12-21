variable "name" { type = string }
variable "registry" { type = string }
variable "release" { type = string }
variable "company_id" {
  type        = string
  default     = null
  description = "Provide a company ID to deploy its private API behind a separate web gateway."
  validation {
    condition     = var.company_id == null || can(regex("^[a-z][a-z0-9-]{0,47}$", var.company_id))
    error_message = "Use a lowercase company ID of 1–48 letters, digits and hyphens, starting with a letter."
  }
}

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
  company_id       = var.company_id
  registry         = var.registry
  release          = var.release
  payment_provider = var.payment_provider
  provider_pilot   = var.provider_pilot
  staff_login      = var.staff_login
  identity_methods = var.identity_methods
  site_config_json = var.site_config_json
}

variable "project_id" { type = string }
variable "region" { type = string }
variable "network" { type = string }
variable "subnetwork" { type = string }

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_service_account" "runtime" {
  account_id = var.name
}

resource "google_secret_manager_secret_iam_member" "read" {
  for_each  = module.runtime.secret_names
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_cloud_run_v2_service" "app" {
  name                = var.name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  deletion_protection = false
  depends_on          = [google_secret_manager_secret_iam_member.read]

  template {
    service_account = google_service_account.runtime.email
    scaling {
      min_instance_count = 1
      max_instance_count = 1
    }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = var.network
        subnetwork = var.subnetwork
      }
    }

    dynamic "containers" {
      for_each = var.company_id == null ? [module.runtime.images.web] : []
      iterator = web
      content {
        name       = "web"
        image      = web.value
        depends_on = ["api"]
        # Cloud Run supplies PORT to the ingress container.
        ports { container_port = 8080 }
        dynamic "env" {
          for_each = module.runtime.web_env
          content {
            name  = env.key
            value = env.value
          }
        }
        resources {
          limits   = { cpu = "1", memory = "512Mi" }
          cpu_idle = false
        }
        startup_probe {
          http_get {
            path = "/api-proxy/ready"
            port = 8080
          }
          timeout_seconds   = 4
          period_seconds    = 5
          failure_threshold = 24
        }
      }
    }

    containers {
      name  = "api"
      image = module.runtime.images.api
      dynamic "ports" {
        for_each = var.company_id == null ? [] : [4000]
        content {
          container_port = ports.value
        }
      }
      resources {
        limits   = { cpu = "1", memory = "512Mi" }
        cpu_idle = false
      }
      startup_probe {
        http_get {
          path = module.runtime.api_ready_path
          port = 4000
        }
        timeout_seconds   = 4
        period_seconds    = 5
        failure_threshold = 24
      }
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
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }
}

output "url" { value = google_cloud_run_v2_service.app.uri }
