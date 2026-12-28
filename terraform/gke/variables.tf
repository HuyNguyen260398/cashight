variable "project_id" {
  description = "Existing Google Cloud project that hosts the cluster. Never created or deleted here."
  type        = string
}

variable "region" {
  description = "Google Cloud region of the Autopilot cluster and its regional resources."
  type        = string
  default     = "asia-southeast1"
}

variable "aws_region" {
  description = "AWS Region of the stack's AWS resources (data plane, API role)."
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
  description = "Deletion protection of the cluster in this folder. Lifted by an apply of its own before the cluster is deleted."
  type        = bool
  default     = true
}

variable "dns_live" {
  description = "Whether cashight.nghuy.link and api.cashight.nghuy.link point at this stack (go-live; main names since the main-domain cutover)."
  type        = bool
  default     = false
}

variable "live_cluster" {
  description = "Cluster the API's DNS record points at (its static IP is <name>-api). Set in terraform.tfvars by scripts/gke/switch-cluster.sh; no default, so a missing value stops an apply instead of moving traffic."
  type        = string

  validation {
    condition     = can(regex("^cashight-([a-z0-9]+-)?gke(-[a-z0-9]+)?$", var.live_cluster))
    error_message = "live_cluster must be a cluster name such as cashight-gke or cashight-gke-2."
  }
}

variable "monitored_clusters" {
  description = "Clusters the pod alerts watch: two while a migration is under way."
  type        = list(string)
  default     = ["cashight-gke", "cashight-v2-gke"]
}

variable "github_repository" {
  description = "The only GitHub repository whose main branch may deploy (WIF condition and AWS CI role trust)."
  type        = string
  default     = "HuyNguyen260398/cashight"
}

variable "enable_budget" {
  description = "Create the Google billing budget (budget.tf). Needs a billing-account-level role (Billing Account Costs Manager or Administrator) for whoever applies."
  type        = bool
  default     = false
}

variable "billing_account" {
  description = "Billing account ID (XXXXXX-XXXXXX-XXXXXX) of project cashight. Set locally in terraform.tfvars, never committed. Required when enable_budget is true."
  type        = string
  default     = ""

  validation {
    condition     = !var.enable_budget || can(regex("^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$", var.billing_account))
    error_message = "enable_budget needs billing_account, in the form XXXXXX-XXXXXX-XXXXXX."
  }
}

variable "alert_email" {
  description = "Address the API-down alert emails (monitoring.tf). Set locally in terraform.tfvars, never committed. Empty means no alert; the alert also needs dns_live (the uptime check)."
  type        = string
  default     = ""

  validation {
    condition     = var.alert_email == "" || can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", var.alert_email))
    error_message = "alert_email must be an email address, or empty for no alert."
  }
}

