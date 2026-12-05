# Records in nghuy.link. that exist from the first apply: the Certificate
# Manager DNS authorization and the web app's ACM validation (frontend.tf).
# The two hostnames themselves (API A record, web app alias) are added behind
# var.dns_live at go-live (Task 11).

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
