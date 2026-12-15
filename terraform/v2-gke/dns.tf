# Records in nghuy.link. that exist from the first apply: the Certificate
# Manager DNS authorization and the web app's ACM validation (frontend.tf).
# The two hostnames themselves (API A record, web app aliases) exist only
# with var.dns_live (go-live: scripts/v2-gke/go-live.sh; rollback: false).

data "aws_route53_zone" "nghuy_link" {
  name         = "nghuy.link."
  private_zone = false
}

resource "aws_route53_record" "cert_authorization" {
  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].name
  type    = google_certificate_manager_dns_authorization.api.dns_resource_record[0].type
  ttl     = 300
  records = [google_certificate_manager_dns_authorization.api.dns_resource_record[0].data]
}


resource "aws_route53_record" "api" {
  #checkov:skip=CKV2_AWS_23:The target is the Google static IP reserved in this root (edge.tf), not an AWS resource; teardown.sh refuses while dns_live is true, so the record never outlives the address.
  count = var.dns_live ? 1 : 0

  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = local.api_hostname
  type    = "A"
  ttl     = 60
  records = [google_compute_global_address.api.address]
}

# CloudFront serves IPv6 (is_ipv6_enabled), so the web app gets both. The API
# has no AAAA: the static IP is IPv4 only.
resource "aws_route53_record" "app" {
  for_each = var.dns_live ? toset(["A", "AAAA"]) : toset([])

  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = local.app_hostname
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.frontend.domain_name
    zone_id                = aws_cloudfront_distribution.frontend.hosted_zone_id
    evaluate_target_health = false
  }
}
