# A dedicated VPC; the project's `default` network is left alone. No Cloud
# Router and no Cloud NAT: Autopilot nodes keep public IPs (spec §4.2).
resource "google_compute_network" "this" {
  #checkov:skip=CKV2_GCP_18:GKE creates and owns the firewall rules the cluster and its load balancer health checks need; nothing else runs in this VPC.
  name                    = "cashight-v2-gke"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"

  depends_on = [google_project_service.this]
}

resource "google_compute_subnetwork" "this" {
  #checkov:skip=CKV_GCP_26:VPC flow logs are billed per GB and a single-user test stack has no audit need for them.
  name                     = "cashight-v2-gke"
  region                   = var.region
  network                  = google_compute_network.this.id
  ip_cidr_range            = "10.20.0.0/20"
  private_ip_google_access = true

  # VPC-native ranges, required by the Gateway API.
  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.24.0.0/14"
  }

  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.28.0.0/20"
  }
}
