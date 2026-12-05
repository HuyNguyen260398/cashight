output "policy_json" {
  description = "The API role's inline policy document."
  value       = data.aws_iam_policy_document.api.json
}

output "statement_sids" {
  description = "Statement SIDs, in document order (for tests)."
  value       = [for s in local.api_statements : s.sid]
}
