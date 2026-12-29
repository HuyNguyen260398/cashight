output "table_name" {
  description = "GKE stack DynamoDB table (TABLE_NAME)."
  value       = aws_dynamodb_table.cashight.name
}

output "table_arn" {
  description = "ARN of the GKE stack DynamoDB table."
  value       = aws_dynamodb_table.cashight.arn
}

output "statements_bucket_name" {
  description = "GKE stack statements bucket (STATEMENTS_BUCKET)."
  value       = aws_s3_bucket.statements.id
}

output "statements_bucket_arn" {
  description = "ARN of the GKE stack statements bucket."
  value       = aws_s3_bucket.statements.arn
}

output "uploads_bucket_name" {
  description = "GKE stack uploads bucket (UPLOAD_BUCKET)."
  value       = aws_s3_bucket.uploads.id
}

output "uploads_bucket_arn" {
  description = "ARN of the GKE stack uploads bucket."
  value       = aws_s3_bucket.uploads.arn
}

output "cost_exports_bucket_name" {
  description = "GKE stack Cost Explorer export bucket (EXPORT_BUCKET)."
  value       = aws_s3_bucket.cost_exports.id
}

output "cost_exports_bucket_arn" {
  description = "ARN of the GKE stack Cost Explorer export bucket."
  value       = aws_s3_bucket.cost_exports.arn
}

output "parse_queue_url" {
  description = "GKE stack statement parse queue (parser worker QUEUE_URL)."
  value       = aws_sqs_queue.parse.id
}

output "parse_queue_arn" {
  description = "ARN of the GKE stack statement parse queue."
  value       = aws_sqs_queue.parse.arn
}

output "invoice_parse_queue_url" {
  description = "GKE stack invoice parse queue (invoice parser worker QUEUE_URL)."
  value       = aws_sqs_queue.invoice_parse.id
}

output "invoice_parse_queue_arn" {
  description = "ARN of the GKE stack invoice parse queue."
  value       = aws_sqs_queue.invoice_parse.arn
}

output "billing_export_dataset_id" {
  description = "Dataset for the API pod's read-only billing grant."
  value       = google_bigquery_dataset.billing_export.dataset_id
}

output "grafana_reader_role_arn" {
  description = "Role ARN to enter in Grafana's CloudWatch data source."
  value       = one(aws_iam_role.grafana_reader[*].arn)
}
