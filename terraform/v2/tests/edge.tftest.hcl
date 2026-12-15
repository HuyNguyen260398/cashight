# Run with: terraform test (from terraform/v2/). Mock providers: no AWS
# credentials or v1 state needed.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

mock_provider "aws" {
  alias = "global"
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

override_data {
  target = data.aws_caller_identity.current
  values = { account_id = "111122223333" }
}

override_data {
  target = data.terraform_remote_state.shared
  values = {
    outputs = {
      cognito_user_pool_id    = "ap-southeast-1_stub"
      cognito_smoke_client_id = "smokeclient"
    }
  }
}

override_data {
  target = data.aws_route53_zone.nghuy_link
  values = { zone_id = "Z000STUB", name = "nghuy.link" }
}

override_resource {
  target          = aws_cloudfront_distribution.frontend
  override_during = plan
  values = {
    arn            = "arn:aws:cloudfront::111122223333:distribution/STUB"
    domain_name    = "dstub.cloudfront.net"
    hosted_zone_id = "Z2FDTNDATAQYW2"
  }
}

# The mocked policy documents render as an empty JSON policy, so the bucket
# policy's aws:SourceArn (it must name the v2 distribution) is checked in
# review, not here.

override_resource {
  target          = aws_acm_certificate.frontend
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:111122223333:certificate/frontend-stub"
    domain_validation_options = [{
      domain_name           = "cashight-v2.nghuy.link"
      resource_record_name  = "_f.cashight-v2.nghuy.link."
      resource_record_type  = "CNAME"
      resource_record_value = "_f.acm-validations.aws."
    }]
  }
}

override_resource {
  target          = aws_acm_certificate.api
  override_during = plan
  values = {
    arn = "arn:aws:acm:ap-southeast-1:111122223333:certificate/api-stub"
    domain_validation_options = [{
      domain_name           = "api.cashight-v2.nghuy.link"
      resource_record_name  = "_a.api.cashight-v2.nghuy.link."
      resource_record_type  = "CNAME"
      resource_record_value = "_a.acm-validations.aws."
    }]
  }
}

run "certificates_cover_the_v2_names" {
  command = plan

  assert {
    condition     = aws_acm_certificate.frontend.domain_name == "cashight-v2.nghuy.link" && length(aws_acm_certificate.frontend.subject_alternative_names) <= 1
    error_message = "frontend certificate (us-east-1)"
  }

  assert {
    condition     = aws_acm_certificate.api.domain_name == "api.cashight-v2.nghuy.link"
    error_message = "regional API certificate"
  }
}

run "distribution_serves_only_v2" {
  command = plan

  assert {
    condition = (
      aws_cloudfront_distribution.frontend.aliases == toset(["cashight-v2.nghuy.link"]) &&
      one(aws_cloudfront_distribution.frontend.viewer_certificate).minimum_protocol_version == "TLSv1.2_2021"
    )
    error_message = "aliases and TLS policy"
  }

  assert {
    condition     = aws_s3_bucket.frontend.bucket == "cashight-v2-frontend-111122223333"
    error_message = "frontend bucket name"
  }
}

run "dns_points_v2_at_cloudfront" {
  command = plan

  assert {
    condition = (
      aws_route53_record.frontend["A"].name == "cashight-v2.nghuy.link" &&
      aws_route53_record.frontend["AAAA"].name == "cashight-v2.nghuy.link"
    )
    error_message = "A and AAAA alias records"
  }
}
