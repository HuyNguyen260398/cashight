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

output "cluster_dns_endpoint" {
  description = "DNS-based control-plane endpoint (the only one; the IP endpoint is off)."
  value       = local.cluster_dns_endpoint
}

output "cluster_issuer_url" {
  description = "OIDC issuer of the cluster's service account tokens, trusted by the AWS API role."
  value       = local.cluster_issuer_url
}

output "static_ip_address" {
  description = "Global static IPv4 of the API Gateway."
  value       = google_compute_global_address.api.address
}

output "static_ip_name" {
  description = "Name of the global static IP, referenced by the Gateway."
  value       = google_compute_global_address.api.name
}

output "certificate_map_name" {
  description = "Certificate map referenced by the Gateway."
  value       = google_certificate_manager_certificate_map.api.name
}

output "ssl_policy_name" {
  description = "TLS policy the Gateway uses (GCPGatewayPolicy)."
  value       = google_compute_ssl_policy.api.name
}

output "artifact_repository" {
  description = "Docker repository path for the backend image."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.cashight.repository_id}"
}

output "api_role_arn" {
  description = "AWS role the API pod assumes with its service account token."
  value       = aws_iam_role.api.arn
}

output "app_hostname" {
  description = "Web app hostname."
  value       = local.app_hostname
}

output "api_hostname" {
  description = "API hostname."
  value       = local.api_hostname
}

output "frontend_bucket" {
  description = "S3 bucket the release uploads the web app to."
  value       = aws_s3_bucket.frontend.bucket
}

output "cloudfront_distribution_id" {
  description = "Web app distribution ID, for cache invalidation."
  value       = aws_cloudfront_distribution.frontend.id
}

output "cloudfront_domain_name" {
  description = "Web app distribution domain name."
  value       = aws_cloudfront_distribution.frontend.domain_name
}

output "gcp_spa_client_id" {
  description = "Cognito app client of the web app (repo variable GKE_COGNITO_SPA_CLIENT_ID, overlay COGNITO_CLIENT_IDS)."
  value       = aws_cognito_user_pool_client.gcp_spa.id
}

output "cognito_user_pool_id" {
  description = "Shared v1 user pool, passed through for the overlay check."
  value       = local.user_pool_id
}

output "dns_live" {
  description = "Whether the two hostnames point at this stack."
  value       = var.dns_live
}

output "uploads_bucket" {
  description = "The cashight-gcp uploads bucket (data root), whose CORS go-live.sh checks."
  value       = local.data.uploads_bucket_name
}

output "cost_exports_bucket" {
  description = "The cashight-gcp cost-exports bucket (data root), whose CORS go-live.sh checks."
  value       = local.data.cost_exports_bucket_name
}


output "ci_service_account_email" {
  description = "Google service account the release workflow impersonates (repo variable GKE_CI_SERVICE_ACCOUNT)."
  value       = google_service_account.ci.email
}

output "wif_provider_name" {
  description = "Workload Identity Federation provider (repo variable GKE_WIF_PROVIDER)."
  value       = google_iam_workload_identity_pool_provider.cashight.name
}

output "aws_ci_role_arn" {
  description = "AWS role the release workflow assumes (repo variable GKE_AWS_CI_ROLE_ARN)."
  value       = aws_iam_role.github_ci.arn
}

output "shared_table_name" {
  description = "v1's table, shared with this stack; check-overlay.sh compares TABLE_NAME to it."
  value       = local.shared_table_name
}

output "shared_statements_bucket_name" {
  description = "v1's statements bucket, shared with this stack; check-overlay.sh compares STATEMENTS_BUCKET to it."
  value       = local.shared_statements_bucket_name
}

output "grafana_reader_email" {
  description = "Google service account Grafana Cloud reads metrics as (docs/v2-gke.md section 16)."
  value       = google_service_account.grafana_reader.email
}
