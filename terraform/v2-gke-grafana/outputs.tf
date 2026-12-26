output "dashboard_url" {
  description = "The GKE dashboard."
  value       = grafana_dashboard.gke.url
}
