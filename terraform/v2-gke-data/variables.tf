variable "region" {
  description = "AWS Region of the GKE stack's data plane."
  type        = string
  default     = "ap-southeast-1"
}

variable "project_id" {
  description = "Google Cloud project hosting the billing export."
  type        = string
  default     = "cashight"
}
