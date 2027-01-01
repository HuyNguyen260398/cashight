variable "cluster_name" {
  description = "Cluster name; every other name comes from it. One file per cluster in clusters/."
  type        = string

  validation {
    condition     = can(regex("^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$", var.cluster_name))
    error_message = "cluster_name must be a name such as cashight-gke or cashight-gke-2."
  }
}

variable "project_id" {
  description = "Existing Google Cloud project that hosts the cluster. Never created or deleted here."
  type        = string
}

variable "region" {
  description = "Google Cloud region of the Autopilot cluster."
  type        = string
  default     = "asia-southeast1"
}

variable "aws_region" {
  description = "AWS Region of the data the API reads."
  type        = string
  default     = "ap-southeast-1"
}

variable "release_channel" {
  description = "GKE release channel. EXTENDED is refused: it adds a per-cluster fee."
  type        = string
  default     = "REGULAR"

  validation {
    condition     = contains(["RAPID", "REGULAR", "STABLE"], var.release_channel)
    error_message = "release_channel must be RAPID, REGULAR or STABLE; EXTENDED costs extra."
  }
}

variable "deletion_protection" {
  description = "Cluster deletion protection. Only scripts/gke/delete-cluster.sh lifts it."
  type        = bool
  default     = true
}

variable "argocd_mode" {
  description = "What Argo CD does with this cluster's folder on the branch deploy: none (no application), manual (shows differences), auto (follows Git, and removes objects that left it), heal (also undoes manual changes)."
  type        = string
  default     = "heal"

  validation {
    condition     = contains(["none", "manual", "auto", "heal"], var.argocd_mode)
    error_message = "argocd_mode must be none, manual, auto or heal."
  }
}

variable "argocd_public" {
  description = "Whether Argo CD answers at argocd.cashight.nghuy.link, behind Google sign-in (argocd_access.tf). False leaves the tunnel as the only way in."
  type        = bool
  default     = false
}

variable "alert_email" {
  description = "Address that Argo CD emails about a problem (argocd_email.tf). Set locally in terraform.tfvars, never committed. Empty means no email."
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = var.alert_email == "" || can(regex("^[^@:,[:space:]]+@[^@:,[:space:]]+\\.[^@:,[:space:]]+$", var.alert_email))
    error_message = "alert_email must be one email address, or empty for no email."
  }
}
