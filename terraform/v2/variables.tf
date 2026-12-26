variable "region" {
  description = "AWS Region of the v2 resources."
  type        = string
  default     = "ap-southeast-1"
}

variable "github_ci_enabled" {
  description = "Create cashight-v2-github-ci, the role the v2 release workflows assume. Off while no v2 cluster runs, so nothing can push images or deploy the v2 SPA. Turn on before a v2 release (docs/v2-resources.md)."
  type        = bool
  default     = false
}
