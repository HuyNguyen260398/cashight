output "dashboard_url" {
  description = "The GKE dashboard."
  value       = grafana_dashboard.gke.url
}

output "detail_dashboard_urls" {
  description = "The detail dashboards, by name."
  value       = { for name, d in grafana_dashboard.detail : name => d.url }
}

output "aws_dashboard_url" {
  description = "The AWS dashboard."
  value       = grafana_dashboard.aws.url
}
