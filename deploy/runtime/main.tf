# A standalone web/API pair or one company API behind the shared web gateway.
variable "company_id" {
  type    = string
  default = null
}

output "api_ready_path" {
  value = var.company_id == null ? "/ready" : "/companies/${var.company_id}/ready"
}

variable "name" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,22}[a-z0-9]$", var.name)) && !strcontains(var.name, "--")
    error_message = "Use 6–24 lowercase letters, digits and single internal hyphens, starting with a letter."
  }
}

variable "registry" {
  type = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]*[.][a-z]+(/[a-z0-9][a-z0-9._-]*)*$", var.registry))
    error_message = "Use a registry hostname and optional repository path without credentials, protocol or trailing slash."
  }
}

variable "release" {
  type = string
  validation {
    condition     = can(regex("^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$", var.release)) && lower(var.release) != "latest"
    error_message = "Use an explicit release tag, such as a Git commit ID."
  }
}

variable "site_config_json" {
  type = string
  validation {
    condition     = can(keys(jsondecode(var.site_config_json)))
    error_message = "Use a JSON object for the public site configuration."
  }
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
  validation {
    condition     = alltrue([for method in var.identity_methods : contains(["sms", "kyc"], method)])
    error_message = "Choose sms, kyc, both, or leave identity_methods empty."
  }
}

variable "staff_login" {
  type        = bool
  default     = false
  description = "Attach secret references for organizer bootstrap and code delivery."
}

variable "payment_provider" {
  type = string
  validation {
    condition     = contains(["mock", "stripe"], var.payment_provider)
    error_message = "These deployments support mock or stripe."
  }
}

output "images" {
  value = { for app in ["api", "web"] : app => "${var.registry}/${app}:${var.release}" }
}

output "web_env" {
  value = {
    API_INTERNAL_URL = "http://127.0.0.1:4000"
    SITE_CONFIG_JSON = var.site_config_json
  }
}

output "api_env" {
  precondition {
    condition     = !var.provider_pilot || var.staff_login || var.payment_provider == "stripe"
    error_message = "A provider pilot needs staff_login for email or the stripe payment provider."
  }
  value = merge({
    SITE_CONFIG_JSON  = var.site_config_json
    CLOUD_DEPLOYMENT  = "true"
    NODE_ENV          = "production"
    DEMO_SANDBOX_MODE = "false"
    SEED_DEMO_DATA    = "false"
    PAYMENT_PROVIDER  = var.payment_provider
    PROVIDER_PILOT    = tostring(var.provider_pilot)
  }, var.company_id == null ? {} : { COMPANY_ID = var.company_id })
}

# Generate identifiers only. Secret contents never enter Terraform.
output "secret_names" {
  value = {
    for key in concat([
      "DATABASE_URL", "REDIS_URL", "IDENTITY_PEPPER",
      "STRIPE_WEBHOOK_SECRET", "EXTERNAL_ISSUER_WEBHOOK_SECRET"
      ], var.payment_provider == "stripe" ? ["STRIPE_SECRET_KEY"] : [],
      var.payment_provider == "stripe" || var.provider_pilot ? ["WEB_ORIGIN"] : [],
      var.staff_login ? ["ORGANIZER_EMAIL", "OTP_DELIVERY_URL", "OTP_DELIVERY_TOKEN"] : [],
      contains(var.identity_methods, "sms") ? ["IDENTITY_SMS_URL", "IDENTITY_SMS_TOKEN"] : [],
      contains(var.identity_methods, "kyc") ? ["IDENTITY_KYC_URL", "IDENTITY_KYC_TOKEN"] : []
    ) :
    key => "${var.name}-${replace(lower(key), "_", "-")}"
  }
}
