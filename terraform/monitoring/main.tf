# The GKE dashboard in Grafana Cloud (docs/gke.md §16). It reads Google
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

# One file each in dashboards/, named after the dashboard's uid. They answer
# what the overview above cannot, and link to it through the tag cashight.
locals {
  detail_dashboards = toset(["cashight-cluster", "cashight-traffic", "cashight-workload"])
}

resource "grafana_dashboard" "detail" {
  for_each = local.detail_dashboards

  config_json = file("${path.module}/dashboards/${each.key}.json")
  folder      = grafana_folder.gke.uid
  overwrite   = true
}

# Reads CloudWatch through a second data source made by hand, named
# "CloudWatch". It signs in with the role in terraform/data, so no AWS key.
resource "grafana_dashboard" "aws" {
  config_json = replace(file("${path.module}/dashboards/cashight-aws.json"), "__DISTRIBUTION_ID__", var.cloudfront_distribution_id)
  folder      = grafana_folder.gke.uid
  overwrite   = true
}
