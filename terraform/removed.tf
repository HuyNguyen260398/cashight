# Resources now owned by terraform/shared (plan Task 2). Forget them here
# without destroying them; terraform/shared imports them.

removed {
  from = aws_dynamodb_table.cashight

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_public_access_block.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_ownership_controls.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_policy.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_versioning.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_server_side_encryption_configuration.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_lifecycle_configuration.statements

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_user_pool.users

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_user_pool_domain.users

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_resource_server.cashight

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_identity_provider.google

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_user_pool_client.dev

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cognito_user_pool_client.smoke

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_dynamodb_table_item.smoke_authorization

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role.lambda_auth_guard

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role_policy_attachment.lambda_auth_guard_basic

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role_policy.lambda_auth_guard_xray

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role_policy.lambda_auth_guard_permissions

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cloudwatch_log_group.lambda_auth_guard

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lambda_function.auth_guard

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lambda_alias.auth_guard_live

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lambda_permission.cognito_auth_guard

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_sns_topic.security_alerts

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_sns_topic_subscription.security_alerts_email

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_cloudwatch_metric_alarm.auth_guard_denials

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_accessanalyzer_analyzer.account

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_kms_key.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_kms_alias.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_versioning.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_public_access_block.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_ownership_controls.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_server_side_encryption_configuration.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_s3_bucket_policy.tfstate

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role.github_infra

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_iam_role_policy_attachment.github_infra_admin

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_ssm_parameter.pdf_password

  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_ssm_parameter.gemini_api_key

  lifecycle {
    destroy = false
  }
}
