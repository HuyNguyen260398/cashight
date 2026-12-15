variable "aws_region" {
  description = "AWS Region of the workers and the GKE stack's data plane."
  type        = string
  default     = "ap-southeast-1"
}
