variable "region" {
  description = "AWS Region of the GKE stack's data plane."
  type        = string
  default     = "ap-southeast-1"
}

variable "project_id" {
  description = "Google Cloud project hosting the billing export."
  type        = string
  default     = "cashight"
}

variable "grafana_aws_account_id" {
  description = "Grafana's AWS account ID, shown in its CloudWatch data source settings. Empty: no role for Grafana."
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^([0-9]{12})?$", var.grafana_aws_account_id))
    error_message = "An AWS account ID has 12 digits."
  }
}

variable "grafana_external_id" {
  description = "External ID shown beside it, unique to our Grafana stack. Empty: no role for Grafana."
  type        = string
  default     = ""
}
