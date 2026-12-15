variable "account_id" {
  description = "AWS account ID, for the billing view ARN."
  type        = string
}

variable "table_arn" {
  description = "ARN of the stack's DynamoDB table."
  type        = string
}

variable "uploads_bucket_arn" {
  description = "ARN of the stack's uploads bucket."
  type        = string
}

variable "statements_bucket_arn" {
  description = "ARN of the stack's statements bucket."
  type        = string
}

variable "cost_exports_bucket_arn" {
  description = "ARN of the stack's cost-exports bucket."
  type        = string
}
