variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "project_name" {
  type    = string
  default = "cashight"
}

variable "enable_legacy_authz_fallback" {
  type        = bool
  description = "Temporary migration flag allowing strict, signed-username compatibility for legacy authorization records. Set false after authorization backfill validation."
  default     = true
}

variable "enable_legacy_workspace_fallback" {
  type        = bool
  description = "Temporary migration flag allowing reads from legacy subject-scoped statement data. Set false after object and metadata backfill validation."
  default     = true
}

variable "enable_cost_explorer_granular_data" {
  type        = bool
  description = "Expose Cost Explorer resource/hourly queries after the matching AWS account preference has been enabled out of band. Programmatic granular queries may incur additional charges."
  default     = false
}

variable "cost_explorer_granular_data_enabled_out_of_band" {
  type        = bool
  description = "Operator acknowledgement that the required Cost Explorer granular-data preference was already enabled manually in the AWS Billing console. Terraform never changes that account preference."
  default     = false
}

variable "csp_mode" {
  type        = string
  description = <<-EOT
    How CloudFront sends the SPA's Content-Security-Policy.
    "report-only": Content-Security-Policy-Report-Only; violations appear in the
                   browser console but nothing is blocked. Used for rollout.
    "enforce":     Content-Security-Policy; violations are blocked. Default
                   since the 2026-11-28 report-only pass showed no violations.
  EOT
  default     = "enforce"

  validation {
    condition     = contains(["report-only", "enforce"], var.csp_mode)
    error_message = "csp_mode must be \"report-only\" or \"enforce\"."
  }
}
