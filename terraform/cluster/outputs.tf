output "project_id" {
  description = "Google Cloud project of the cluster."
  value       = var.project_id
}

output "cluster_name" {
  description = "Autopilot cluster name."
  value       = google_container_cluster.this.name
}

output "cluster_location" {
  description = "Autopilot cluster region."
  value       = google_container_cluster.this.location
}

output "static_ip_address" {
  description = "Static IPv4 of this cluster's Gateway."
  value       = google_compute_global_address.api.address
}

output "static_ip_name" {
  description = "Name of the static IP, referenced by the Gateway."
  value       = google_compute_global_address.api.name
}

output "certificate_map_name" {
  description = "Certificate map referenced by the Gateway."
  value       = google_certificate_manager_certificate_map.api.name
}

output "certificate_name" {
  description = "API certificate; must be ACTIVE before traffic moves here."
  value       = google_certificate_manager_certificate.api.name
}

output "ssl_policy_name" {
  description = "TLS policy the Gateway uses (GCPGatewayPolicy)."
  value       = google_compute_ssl_policy.api.name
}

output "api_role_arn" {
  description = "AWS role the API pod assumes with its service account token."
  value       = aws_iam_role.api.arn
}

output "argocd_ip_address" {
  description = "Static IPv4 of Argo CD's own Gateway, for scripts/gke/check-argocd-access.sh."
  value       = google_compute_global_address.argocd.address
}
