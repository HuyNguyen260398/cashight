# Account-wide, not tag-filtered: a tag only becomes a usable budget filter a
# day after its first billed usage, too late for the spend this alarm exists to
# catch. Created by the retired EKS roots (tag archive/eks) and kept for every
# stack in the account.
locals {
  budget_notifications = {
    actual_50    = { type = "ACTUAL", threshold = 50 }
    actual_80    = { type = "ACTUAL", threshold = 80 }
    actual_100   = { type = "ACTUAL", threshold = 100 }
    forecast_100 = { type = "FORECASTED", threshold = 100 }
  }
}

# Adopts the live budget. Remove this block once it is applied.
import {
  to = aws_budgets_budget.account_monthly
  id = "010382427026:cashight-account-monthly"
}

resource "aws_budgets_budget" "account_monthly" {
  name         = "${var.project_name}-account-monthly"
  budget_type  = "COST"
  limit_amount = "50"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = local.budget_notifications

    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = notification.value.type
      threshold                  = notification.value.threshold
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = [var.allowed_email]
    }
  }

  # The live tags, so the import changes nothing.
  tags = {
    Environment = "platform-base"
    ManagedBy   = "Terraform"
    Project     = "cashight"
  }
}
