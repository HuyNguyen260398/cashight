output "parser_worker_function_name" {
  description = "The statement parse worker (scripts/v2-workers/deploy-workers.sh)."
  value       = aws_lambda_function.parser_worker.function_name
}

output "parser_worker_function_arn" {
  description = "ARN of the statement parse worker."
  value       = aws_lambda_function.parser_worker.arn
}

output "invoice_parser_worker_function_name" {
  description = "The AWS invoice parse worker (scripts/v2-workers/deploy-workers.sh)."
  value       = aws_lambda_function.invoice_parser_worker.function_name
}

output "invoice_parser_worker_function_arn" {
  description = "ARN of the AWS invoice parse worker."
  value       = aws_lambda_function.invoice_parser_worker.arn
}
