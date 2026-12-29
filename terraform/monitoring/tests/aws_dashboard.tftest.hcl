# Run with: terraform test (from terraform/monitoring/). The provider is
# mocked: no Grafana stack, credentials or state needed.

mock_provider "grafana" {}

variables {
  grafana_url                = "https://x.grafana.net"
  grafana_auth               = "x"
  cloudfront_distribution_id = "EXAMPLE123"
}

# Applied against the mock so the folder uid is known.
run "identity_refresh_and_links" {
  command = apply

  assert {
    condition = (
      jsondecode(grafana_dashboard.aws.config_json).uid == "cashight-aws" &&
      jsondecode(grafana_dashboard.aws.config_json).refresh == "5m" &&
      grafana_dashboard.aws.folder == grafana_folder.gke.uid &&
      contains(jsondecode(grafana_dashboard.aws.config_json).tags, "cashight") &&
      one([for l in jsondecode(grafana_dashboard.aws.config_json).links : l.tags if l.type == "dashboards"]) == ["cashight"]
    )
    error_message = "refreshes every 5 minutes, lives in the folder and links to the other dashboards"
  }
}

run "aws_panels" {
  command = plan

  assert {
    condition = toset([for p in jsondecode(grafana_dashboard.aws.config_json).panels : p.title]) == toset([
      "Lost uploads waiting", "Longest wait in a queue", "Worker errors, 24 h", "Denied sign-ins, 24 h",
      "Files processed", "Slowest file", "Queue depth", "Web requests", "Web errors", "Web data sent",
    ])
    error_message = "the ten panels of the design"
  }
}

run "only_our_data_source" {
  command = plan

  assert {
    condition = (
      one([for v in jsondecode(grafana_dashboard.aws.config_json).templating.list : v if v.type == "datasource"]).name == "cw" &&
      one([for v in jsondecode(grafana_dashboard.aws.config_json).templating.list : v if v.type == "datasource"]).query == "cloudwatch" &&
      one([for v in jsondecode(grafana_dashboard.aws.config_json).templating.list : v if v.type == "datasource"]).regex == "/^CloudWatch$/"
    )
    error_message = "the cw variable selects only the data source named CloudWatch"
  }

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.aws.config_json).panels : [
        for t in p.targets :
        p.datasource == { type = "cloudwatch", uid = "$${cw}" } && t.datasource == { type = "cloudwatch", uid = "$${cw}" }
      ]
    ]))
    error_message = "every query goes through the cw variable"
  }
}

# AWS bills every metric a query returns. Grafana turns a wildcard, a list of
# values or an inexact match into a search, which can return any number.
run "each_query_reads_one_metric" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.aws.config_json).panels : [
        for t in p.targets :
        t.queryMode == "Metrics" && t.metricQueryType == 0 && t.metricEditorMode == 0 &&
        t.matchExact == true && t.expression == "" && length(t.dimensions) > 0 &&
        alltrue([for v in values(t.dimensions) : length(v) == 1 && !strcontains(v[0], "*")])
      ]
    ]))
    error_message = "every query names exactly one metric"
  }
}

run "cloudfront_is_read_from_us_east_1" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for p in jsondecode(grafana_dashboard.aws.config_json).panels : [
        for t in p.targets : t.region == (t.namespace == "AWS/CloudFront" ? "us-east-1" : "ap-southeast-1")
      ]
    ]))
    error_message = "CloudFront metrics exist only in us-east-1, all others in ap-southeast-1"
  }

  assert {
    condition = !strcontains(grafana_dashboard.aws.config_json, "__DISTRIBUTION_ID__") && alltrue(flatten([
      for p in jsondecode(grafana_dashboard.aws.config_json).panels : [
        for t in p.targets : t.dimensions == { DistributionId = ["EXAMPLE123"], Region = ["Global"] } if t.namespace == "AWS/CloudFront"
      ]
    ]))
    error_message = "every CloudFront query names our distribution"
  }
}

# An idle queue or function sends no metrics, which must read 0, not "No data".
run "quiet_stats_show_zero" {
  command = plan

  assert {
    condition = (
      length([for p in jsondecode(grafana_dashboard.aws.config_json).panels : p if p.type == "stat"]) == 4 &&
      alltrue([for p in jsondecode(grafana_dashboard.aws.config_json).panels : p.fieldConfig.defaults.noValue == "0" if p.type == "stat"])
    )
    error_message = "the four stats show 0 when there is nothing to report"
  }
}
