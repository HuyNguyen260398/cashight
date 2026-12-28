# Certificates for the main names, local.app_hostname (cashight.nghuy.link)
# and local.api_hostname (api.cashight.nghuy.link). Issued ahead of the
# cutover (main-domain plan Task 8, PR C) and served by CloudFront
# (frontend.tf) and the certificate map (edge.tf) since it.
#
# The ACM validation CNAME for cashight.nghuy.link is the same record v1's
# old CloudFront certificate validated with (ACM uses one record per domain
# and account); v1 forgot it rather than deleting it (PR D).

# ── Web app: ACM in us-east-1 for CloudFront ─────────────────────────────────

resource "aws_acm_certificate" "frontend_main" {
  provider = aws.us_east_1

  domain_name       = local.app_hostname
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
  domain = local.api_hostname

  depends_on = [google_project_service.this]
}

resource "google_certificate_manager_certificate" "api_main" {
  name = "cashight-v2-gke-api-main"

  managed {
    domains            = [local.api_hostname]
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

# ── API: the approval every cluster's certificate uses ───────────────────────

# It outlives clusters, so deleting one never breaks the live certificate's
# renewal. PER_PROJECT_RECORD has its own record name; the default type's one
# name per domain is taken by api_main above until the old cluster goes.
resource "google_certificate_manager_dns_authorization" "api" {
  name   = "cashight-gke-api"
  domain = local.api_hostname
  type   = "PER_PROJECT_RECORD"

  depends_on = [google_project_service.this]
}

resource "aws_route53_record" "api_authorization" {
  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].name
  type    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].type
  ttl     = 300
  records = [google_certificate_manager_dns_authorization.api.dns_resource_record[0].data]
}
