# terraform/legacy/acm.tf — ACM TLS certificates
#
# Two certs, both for v1's names (main-domain plan Task 8: cashight.nghuy.link
# and api.cashight.nghuy.link belong to the GKE stack, terraform/v2-gke):
#   1. CloudFront cert (us-east-1, MUST be global for CF) — cashight-old.nghuy.link
#      and next.cashight.nghuy.link
#   2. API Gateway Regional cert (ap-southeast-1)         — api.cashight-old.nghuy.link

data "aws_route53_zone" "nghuy_link" {
  name         = "nghuy.link."
  private_zone = false
}

# ── CloudFront certificate (must live in us-east-1) ──────────────────────────

resource "aws_acm_certificate" "frontend" {
  provider = aws.global

  domain_name               = "cashight-old.nghuy.link"
  subject_alternative_names = ["next.cashight.nghuy.link"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Project = var.project_name
    Purpose = "CloudFront TLS"
  }
}

resource "aws_route53_record" "frontend_old_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.frontend.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 60
  type            = each.value.type
  zone_id         = data.aws_route53_zone.nghuy_link.zone_id
}

resource "aws_acm_certificate_validation" "frontend" {
  provider = aws.global

  certificate_arn         = aws_acm_certificate.frontend.arn
  validation_record_fqdns = [for record in aws_route53_record.frontend_old_cert_validation : record.fqdn]
}

# ── API Gateway certificate for v1's -old name ───────────────────────────────

resource "aws_acm_certificate" "api_old" {
  domain_name       = "api.cashight-old.nghuy.link"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Project = var.project_name
    Purpose = "API Gateway custom domain TLS"
  }
}

resource "aws_route53_record" "api_old_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.api_old.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.record]
  ttl             = 60
  type            = each.value.type
  zone_id         = data.aws_route53_zone.nghuy_link.zone_id
}

resource "aws_acm_certificate_validation" "api_old" {
  certificate_arn         = aws_acm_certificate.api_old.arn
  validation_record_fqdns = [for record in aws_route53_record.api_old_cert_validation : record.fqdn]
}

# ── Records handed over or retired (main-domain plan Task 8, PR D) ──────────
# The validation records v1 keeps move to frontend_old_cert_validation. The one
# left behind, for cashight.nghuy.link, is the same CNAME GKE's certificate
# validates and renews with (ACM uses one record per domain and account), so
# v1 forgets it rather than deleting it. Terraform cannot forget a single
# for_each instance, hence move-then-forget.

moved {
  from = aws_route53_record.frontend_cert_validation["next.cashight.nghuy.link"]
  to   = aws_route53_record.frontend_old_cert_validation["next.cashight.nghuy.link"]
}

moved {
  from = aws_route53_record.frontend_cert_validation["cashight-old.nghuy.link"]
  to   = aws_route53_record.frontend_old_cert_validation["cashight-old.nghuy.link"]
}

removed {
  from = aws_route53_record.frontend_cert_validation

  lifecycle {
    destroy = false
  }
}
