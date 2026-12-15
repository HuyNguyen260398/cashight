# Google billing budget (spec §4.2, revised 2026-12-06): alerts at 50, 90 and
# 100 % of actual spend, by email to the billing account's administrators and
# users (the default recipients; no notification channel). Off unless
# enable_budget: creating it needs a billing-account-level role.
#
# Filter: the whole project. Project `cashight` holds only this stack (one
# cluster, no other compute, buckets, Cloud Run or Cloud SQL, checked
# 2026-12-06), and the load balancer the Gateway controller creates carries no
# `environment` label, so a label filter would leave out about half the bill.
# Net of credits, so the free-tier credit offsets the cluster fee as on the bill.
#
# Amount: the billing account bills in VND, and a budget's currency must match
# it. 1,421,000 VND is $55 at Google's conversion rate of 25,834.5 VND per USD
# (Cloud Billing Catalog, 2026-12-06); the dollar value moves with the rate.
# $55 covers the two-pod worst case (docs/v2-gke.md §10).

data "google_project" "this" {}

resource "google_billing_budget" "this" {
  count    = var.enable_budget ? 1 : 0
  provider = google.billing

  billing_account = var.billing_account
  display_name    = "cashight-v2-gke"

  budget_filter {
    projects               = ["projects/${data.google_project.this.number}"]
    credit_types_treatment = "INCLUDE_ALL_CREDITS"
    calendar_period        = "MONTH"
  }

  amount {
    specified_amount {
      currency_code = "VND"
      units         = "1421000"
    }
  }

  threshold_rules {
    threshold_percent = 0.5
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 0.9
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "CURRENT_SPEND"
  }

  depends_on = [google_project_service.this]
}
