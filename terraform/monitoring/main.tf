# The GKE dashboard in Grafana Cloud (docs/v2-gke.md §16). It reads Google
# Cloud Monitoring through a data source the owner creates by hand, named
# "Google Cloud Monitoring", so no Google key passes through Terraform.
resource "grafana_folder" "gke" {
  title = "Cashight GKE"
}

# file(), not templatefile(): Grafana fills its own ${...} variables.
resource "grafana_dashboard" "gke" {
  config_json = file("${path.module}/dashboards/cashight-gke.json")
  folder      = grafana_folder.gke.uid
  overwrite   = true
}
