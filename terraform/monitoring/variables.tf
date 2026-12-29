variable "grafana_url" {
  description = "Grafana Cloud stack URL, e.g. https://<stack>.grafana.net."
  type        = string
}

variable "grafana_auth" {
  description = "Token of a Grafana service account with role Admin."
  type        = string
  sensitive   = true
}

variable "cloudfront_distribution_id" {
  description = "Web app distribution, from: terraform -chdir=terraform/gke output -raw cloudfront_distribution_id."
  type        = string

  validation {
    condition     = can(regex("^E[A-Z0-9]+$", var.cloudfront_distribution_id))
    error_message = "A distribution ID starts with E and has only capital letters and digits."
  }
}
