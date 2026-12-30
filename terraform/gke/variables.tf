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
  default     = ["cashight-gke"]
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


variable "argocd_user_email" {
  description = "The one Google account that may open Argo CD by name (argocd_access.tf). Set locally in terraform.tfvars, never committed. Empty means nobody."
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = var.argocd_user_email == "" || can(regex("^[^@[:space:],:]+@[^@[:space:],:]+\\.[^@[:space:],:]+$", var.argocd_user_email))
    error_message = "argocd_user_email must be one email address, or empty for nobody."
  }
}

variable "argocd_dns_live" {
  description = "Whether argocd.cashight.nghuy.link points at the live cluster's Argo CD. Only after scripts/gke/check-argocd-access.sh has passed on its address."
  type        = bool
  default     = false
}
