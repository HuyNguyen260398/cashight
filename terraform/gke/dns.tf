# Records in nghuy.link. that exist from the first apply: the Certificate
# Manager DNS authorization and the web app's ACM validation (main_domain.tf).
# The two hostnames themselves (API A record, web app aliases) exist only
# with var.dns_live (go-live: scripts/gke/go-live.sh; rollback: false).

data "aws_route53_zone" "nghuy_link" {
  name         = "nghuy.link."
  private_zone = false
}

# The live cluster's static IP, by name: this folder reads no cluster state.
# Only with dns_live, because the first cluster is built after this folder.
data "google_compute_global_address" "live" {
  count = var.dns_live ? 1 : 0

  name = "${var.live_cluster}-api"
}

resource "aws_route53_record" "api" {
  #checkov:skip=CKV2_AWS_23:The target is the live cluster's Google static IP, not an AWS resource; the scripts that delete a cluster refuse the live one, so the record never outlives the address.
  count = var.dns_live ? 1 : 0

  zone_id = data.aws_route53_zone.nghuy_link.zone_id
  name    = local.api_hostname
  type    = "A"
  ttl     = 60
  records = [data.google_compute_global_address.live[0].address]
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
