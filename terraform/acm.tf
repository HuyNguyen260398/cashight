# terraform/acm.tf — ACM TLS certificates
#
# Three certs:
#   1. CloudFront cert (us-east-1, MUST be global for CF) — cashight.nghuy.link,
#      next.cashight.nghuy.link and cashight-old.nghuy.link
#   2. API Gateway Regional cert (ap-southeast-1)         — api.cashight.nghuy.link
#   3. API Gateway Regional cert (ap-southeast-1)         — api.cashight-old.nghuy.link
#      (main-domain plan Task 7: v1's names once GKE takes the main ones)

data "aws_route53_zone" "nghuy_link" {
  name         = "nghuy.link."
  private_zone = false
}

# ── CloudFront certificate (must live in us-east-1) ──────────────────────────

resource "aws_acm_certificate" "frontend" {
  provider = aws.global

  domain_name               = "cashight.nghuy.link"
  subject_alternative_names = ["next.cashight.nghuy.link", "cashight-old.nghuy.link"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Project = var.project_name
    Purpose = "CloudFront TLS"
  }
}

resource "aws_route53_record" "frontend_cert_validation" {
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
  validation_record_fqdns = [for record in aws_route53_record.frontend_cert_validation : record.fqdn]
}

# ── API Gateway certificate (ap-southeast-1 regional) ────────────────────────

resource "aws_acm_certificate" "api" {
  domain_name       = "api.cashight.nghuy.link"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Project = var.project_name
    Purpose = "API Gateway custom domain TLS"
  }
}

resource "aws_route53_record" "api_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.api.domain_validation_options : dvo.domain_name => {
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

resource "aws_acm_certificate_validation" "api" {
  certificate_arn         = aws_acm_certificate.api.arn
  validation_record_fqdns = [for record in aws_route53_record.api_cert_validation : record.fqdn]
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
