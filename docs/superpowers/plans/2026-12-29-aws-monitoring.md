# AWS Monitoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email the owner when an upload is stuck or lost, and show Cashight's AWS side in Grafana.

**Architecture:** Stage 1 (Tasks 1 and 2) adds four CloudWatch alarms to `terraform/data`, sending to the existing SNS topic. Stage 2 (Tasks 3 to 5) adds a read-only IAM role, a CloudWatch data source made by hand, and one dashboard in `terraform/monitoring`. Each stage is its own PR.

**Tech Stack:** Terraform 1.11+, `hashicorp/aws` 6, `grafana/grafana` 4.47, CloudWatch, SNS.

**Spec:** [`docs/superpowers/specs/2026-12-29-aws-monitoring-design.md`](../specs/2026-12-29-aws-monitoring-design.md)

## Global Constraints

- Region `ap-southeast-1`; CloudFront metrics exist only in `us-east-1`.
- The repository is public: Grafana's AWS account ID, the external ID, role ARNs with our account number, and email addresses stay in the gitignored `terraform.tfvars`.
- The Grafana role allows exactly `cloudwatch:ListMetrics` and `cloudwatch:GetMetricData`. No stored AWS key.
- Dashboards refresh every 5 minutes. Queries name each metric; no wildcards or search expressions, because every returned metric is billed.
- CI does not apply `terraform/data` or `terraform/monitoring`; the owner applies them after each merge.

## Review Focus

- A quiet queue sends no metrics: the alarm stays OK (`treat_missing_data = "notBreaching"`, test in Task 1).
- A failed job raises no Lambda error: alarms watch the queues, not the functions (Task 1).
- Another AWS customer of Grafana tries our role: the trust requires our external ID (test in Task 3).
- A CloudFront panel in the wrong region reads empty: those queries set `us-east-1` (test in Task 4).
- A quiet day has no data points: count tiles show 0, not "No data" (test in Task 4).

---

### Task 1: Queue alarms

**Files:**
- Create: `terraform/data/alarms.tf`
- Modify: `terraform/data/tests/data.tftest.hcl`

**Interfaces:**
- Consumes: `aws_sqs_queue.{parse,parse_dlq,invoice_parse,invoice_parse_dlq}`; the topic, read with `data "aws_sns_topic" "alerts" { name = "cashight-security-alerts" }`.
- Produces: `aws_cloudwatch_metric_alarm.dlq` and `.queue_stuck`, both `for_each` over `parse` and `invoice-parse`.

- [ ] **Step 1: Write the failing tests** in `data.tftest.hcl`, overriding `data.aws_sns_topic.alerts` with a made-up ARN:
  - `dlq_alarms`: two alarms, `cashight-gcp-parse-dlq-messages` and `cashight-gcp-invoice-parse-dlq-messages`; metric `ApproximateNumberOfMessagesVisible`, `Maximum`, period 300, threshold 1, `GreaterThanOrEqualToThreshold`, dimension `QueueName` equal to the matching DLQ.
  - `stuck_alarms`: two alarms, `cashight-gcp-parse-stuck` and `cashight-gcp-invoice-parse-stuck`; metric `ApproximateAgeOfOldestMessage`, `Maximum`, period 300, threshold 1800, on the main queues.
  - `alarms_email_and_stay_quiet`: all four have `alarm_actions` equal to the topic ARN and `treat_missing_data == "notBreaching"`.
- [ ] **Step 2: Run** `terraform -chdir=terraform/data init -backend=false && terraform -chdir=terraform/data test`. Expected: FAIL, resources not declared.
- [ ] **Step 3: Write `alarms.tf`.** Each `alarm_description` says what happened and names `docs/gke.md` §16.
- [ ] **Step 4: Run** the tests, `fmt -check`, TFLint and Checkov as in `tf-ci.yaml`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(data): email when an upload is stuck or lost`.

### Task 2: Runbook, then apply (owner)

**Files:**
- Modify: `docs/gke.md` §16, `docs/runbooks/aws-invoice-processing.md` (it still lists nine alarms removed on 2026-08-15; replace them with the two invoice queue alarms)

- [ ] **Step 1: Document** the four alarms in the §16 alert table, with first checks: the worker's log (7-day retention), then redrive with `aws sqs start-message-move-task`. Remove "The AWS parse workers are not covered". Say that a DLQ message is deleted after 14 days.
- [ ] **Step 2: Commit** `docs: queue alarms and what to do`, then open the Stage 1 PR.
- [ ] **Step 3 (owner, after the merge):** `terraform -chdir=terraform/data plan`. Expected: 4 to add, 0 to change, 0 to destroy. Then `apply`.
- [ ] **Step 4 (owner): Test one email.** `aws cloudwatch set-alarm-state --alarm-name cashight-gcp-parse-dlq-messages --state-value ALARM --state-reason "email test"`. Expected: an email within a few minutes, and the alarm returns to OK by itself.
- [ ] **Step 5 (owner): Upload one real AWS invoice** in the app. Expected: it is parsed. This is the invoice worker's first real job in production.

### Task 3: Read-only access for Grafana

**Files:**
- Create: `terraform/data/grafana_reader.tf`
- Modify: `terraform/data/variables.tf`, `outputs.tf`, `tests/data.tftest.hcl`

**Interfaces:**
- Produces: variables `grafana_aws_account_id` and `grafana_external_id`, both default `""`; role `cashight-grafana-reader`, created only when both are set; output `grafana_reader_role_arn` (null otherwise).

- [ ] **Step 1 (owner): Check it is offered.** In Grafana, add a **CloudWatch** data source and choose **Grafana Assume Role**. Note the account ID and external ID it shows. If the option is missing, stop: Stage 2 needs a new decision.
- [ ] **Step 2: Write the failing tests:** `no_grafana_role_by_default`; `grafana_role_reads_metrics_only` (exactly the two actions); `grafana_role_needs_our_external_id` (trust principal is the given account, with condition `StringEquals` on `sts:ExternalId`). Use `jsonencode` for both policies, because the mock replaces `aws_iam_policy_document`.
- [ ] **Step 3: Run** the tests. Expected: FAIL. Implement, run again. Expected: PASS.
- [ ] **Step 4: Commit** `feat(data): keyless metric access for Grafana`.

### Task 4: The AWS dashboard

**Files:**
- Create: `terraform/monitoring/dashboards/cashight-aws.json`, `terraform/monitoring/tests/aws_dashboard.tftest.hcl`
- Modify: `terraform/monitoring/main.tf`, `variables.tf`, `outputs.tf`

**Interfaces:**
- Produces: `grafana_dashboard.aws`, separate from `detail`, whose tests require Google queries; variable `cloudfront_distribution_id` (`terraform -chdir=terraform/gke output`), passed in with `replace()` on the token `__DISTRIBUTION_ID__`, because Grafana's own `${...}` rules out `templatefile`.

- [ ] **Step 1: Write the failing tests:** uid `cashight-aws`, refresh `5m`, tag and link as on the others; every target uses data source variable `cw` (type `cloudwatch`, regex `/^CloudWatch$/`); no wildcard dimension; every `AWS/CloudFront` target has region `us-east-1` and all others `ap-southeast-1`; no `__DISTRIBUTION_ID__` left; the four stats set `noValue` to `0`; the ten titles below.
- [ ] **Step 2: Run them.** Expected: FAIL. Then create the dashboard, laid out like the others:

| Panel | Type | Metric |
|---|---|---|
| Lost uploads waiting | stat; green, red from 1 | SQS `ApproximateNumberOfMessagesVisible`, Maximum, both DLQs |
| Longest wait in a queue | stat, seconds; green, yellow from 600, red from 1800 | SQS `ApproximateAgeOfOldestMessage`, Maximum, both queues |
| Worker errors, 24 h | stat; green, red from 1 | Lambda `Errors`, Sum, both workers |
| Denied sign-ins, 24 h | stat; green, yellow from 1, red from 3 | Lambda `Errors`, Sum, `cashight-auth-guard` |
| Files processed | timeseries | Lambda `Invocations`, Sum, both workers |
| Slowest file | timeseries, ms | Lambda `Duration`, Maximum, both workers |
| Queue depth | timeseries | SQS `ApproximateNumberOfMessagesVisible`, Maximum, both queues |
| Web requests | timeseries | CloudFront `Requests`, Sum |
| Web errors | timeseries, percent | CloudFront `4xxErrorRate` and `5xxErrorRate`, Average |
| Web data sent | timeseries, bytes | CloudFront `BytesDownloaded`, Sum |

- [ ] **Step 3: Run** all tests in `terraform/monitoring`. Expected: PASS.
- [ ] **Step 4: Check every metric** with one read-only `aws cloudwatch get-metric-data` call over 30 days. Expected: data for each, except the DLQs after 2026-12-20.
- [ ] **Step 5: Commit** `feat(monitoring): add the AWS dashboard`.

### Task 5: Document and apply (owner)

- [ ] **Step 1:** Add the dashboard, the data source setup and the AWS read cost to `docs/gke.md` §16; update the monitoring diagram to 5 dashboards. Open the Stage 2 PR.
- [ ] **Step 2 (owner, after the merge):** put the two Grafana values in `terraform/data/terraform.tfvars`; plan (1 role and 1 policy to add) and apply. Enter the role ARN in the data source, name it exactly `CloudWatch`, then **Save & test**.
- [ ] **Step 3 (owner):** plan `terraform/monitoring` (1 to add) and apply. Every panel shows data or 0.
