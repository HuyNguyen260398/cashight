# Certificates for the main names, cashight.nghuy.link and
# api.cashight.nghuy.link, issued ahead of the cutover (main-domain plan
# Task 8, PR C) so the switch does not wait on validation. Nothing serves
# them yet: CloudFront (frontend.tf) and the certificate map (edge.tf) still
# use the cashight-gcp names until PR E moves app_hostname and api_hostname.
#
# The ACM validation CNAME for cashight.nghuy.link is the same record v1's
# CloudFront certificate validated with (ACM reuses one record per domain and
# account), so v1 must forget it, not delete it, when it drops the name
# (PR D).

locals {
  main_app_hostname = "cashight.nghuy.link"
  main_api_hostname = "api.cashight.nghuy.link"
}

# ── Web app: ACM in us-east-1 for CloudFront ─────────────────────────────────

resource "aws_acm_certificate" "frontend_main" {
  provider = aws.us_east_1

  domain_name       = local.main_app_hostname
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "frontend_main_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.frontend_main.domain_validation_options : dvo.domain_name => {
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

resource "aws_acm_certificate_validation" "frontend_main" {
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.frontend_main.arn
  validation_record_fqdns = [for record in aws_route53_record.frontend_main_cert_validation : record.fqdn]
}

# ── API: Certificate Manager, DNS-authorized ─────────────────────────────────

resource "google_certificate_manager_dns_authorization" "api_main" {
  name   = "cashight-v2-gke-api-main"
  domain = local.main_api_hostname

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate" "api_main" {
  name = "cashight-v2-gke-api-main"

  managed {
    domains            = [local.main_api_hostname]
    dns_authorizations = [google_certificate_manager_dns_authorization.api_main.id]
  }
}

resource "aws_route53_record" "cert_authorization_main" {
  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = google_certificate_manager_dns_authorization.api_main.dns_resource_record[0].name
  type    = google_certificate_manager_dns_authorization.api_main.dns_resource_record[0].type
  ttl     = 300
  records = [google_certificate_manager_dns_authorization.api_main.dns_resource_record[0].data]
}
