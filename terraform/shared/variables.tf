# Same names and defaults as terraform/legacy/variables.tf, so the moved blocks are
# byte-for-byte copies.
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "project_name" {
  type    = string
  default = "cashight"
}

variable "statements_bucket_name" {
  type        = string
  description = "S3 bucket name for parsed statement JSON objects"
  default     = "cashight-statements"
}

variable "bucket_suffix" {
  type        = string
  description = "Random suffix to ensure global uniqueness"
  default     = "cashight-2026"
}

variable "allowed_email" {
  type        = string
  description = "Single email address permitted to sign in to Cashight (auth guard and security alert email)."
  default     = ""
}
