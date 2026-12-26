variable "grafana_url" {
  description = "Grafana Cloud stack URL, e.g. https://<stack>.grafana.net."
  type        = string
}

variable "grafana_auth" {
  description = "Token of a Grafana service account with role Admin."
  type        = string
  sensitive   = true
}
