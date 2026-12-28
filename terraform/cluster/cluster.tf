resource "google_container_cluster" "this" {
  #checkov:skip=CKV_GCP_25:Public node IPs are a recorded decision (spec §4.2): private nodes would need Cloud NAT (~$32/month) for the AWS API calls. The control plane has no public IP endpoint.
  #checkov:skip=CKV_GCP_64:Same decision as CKV_GCP_25: nodes keep public IPs instead of paying for Cloud NAT.
  #checkov:skip=CKV_GCP_20:The IP-based control-plane endpoint is disabled, so there is no authorized-networks list to set; the DNS endpoint is gated by IAM (container.clusters.connect).
  #checkov:skip=CKV_GCP_13:Autopilot never issues client certificates; setting master_auth on an Autopilot cluster adds nothing.
  #checkov:skip=CKV_GCP_12:Autopilot runs GKE Dataplane V2, which always enforces NetworkPolicy; the network_policy block does not apply to it.
  #checkov:skip=CKV_GCP_69:Autopilot always runs the GKE metadata server (Workload Identity is on by default and cannot be turned off).
  #checkov:skip=CKV_GCP_61:Autopilot manages node networking; intranode visibility and VPC flow logs are billed per GB with no audit need for a single-user test stack.
  #checkov:skip=CKV_GCP_65:RBAC users are a single release account bound in Kubernetes RBAC; there is no Google Workspace to hold Google Groups.
  #checkov:skip=CKV_GCP_66:Images come only from this project's Artifact Registry and are deployed by digest; Binary Authorization adds a service and policy for no change in what runs.
  name             = var.cluster_name
  location         = var.region # Autopilot is regional
  enable_autopilot = true
  network          = google_compute_network.this.id
  subnetwork       = google_compute_subnetwork.this.id

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  release_channel {
    channel = var.release_channel
  }

  # Autopilot enables the Gateway API by default; set it so a provider
  # default change cannot drop it.
  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  # Keep only the free system metrics. Autopilot's defaults also turn on
  # the kube-state, cAdvisor and kubelet packages, which Managed Service
  # for Prometheus bills per sample ingested. With them on, ingestion was
  # about 11.6M samples, or $0.70 a day (~$21/month), on
  # the first bill (docs/gke.md §10). The uptime check and API-down
  # alert do not use them. Managed Prometheus itself stays on (Autopilot
  # requires it) and costs nothing with no scrape targets.
  monitoring_config {
    enable_components = ["SYSTEM_COMPONENTS"]

    managed_prometheus {
      enabled = true
    }

    # Autopilot keeps this on whatever is set here, and it is not billed.
    # Saying so avoids a cluster update in every plan.
    advanced_datapath_observability_config {
      enable_metrics = true
      enable_relay   = false
    }
  }

  # DNS-based control-plane endpoint only, gated by IAM
  # (container.clusters.connect). No public control-plane IP (spec §4.2).
  control_plane_endpoints_config {
    dns_endpoint_config {
      allow_external_traffic = true
    }

    ip_endpoints_config {
      enabled = false
    }
  }

  # The machines' own account. Autopilot takes it only at creation.
  cluster_autoscaling {
    auto_provisioning_defaults {
      service_account = google_service_account.nodes.email
    }
  }

  resource_labels     = local.labels
  deletion_protection = var.deletion_protection

  # So no machine starts without the right to pull an image.
  depends_on = [
    google_project_iam_member.nodes_default,
    google_artifact_registry_repository_iam_member.nodes_reader,
  ]
}

locals {
  # GKE's OIDC issuer for Kubernetes service account tokens (spec §3).
  cluster_issuer_url   = "https://container.googleapis.com/v1/projects/${var.project_id}/locations/${var.region}/clusters/${google_container_cluster.this.name}"
  cluster_dns_endpoint = google_container_cluster.this.control_plane_endpoints_config[0].dns_endpoint_config[0].endpoint
}
