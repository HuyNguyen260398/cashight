# AWS monitoring: design

Status: awaits the owner's approval, 2026-12-29.

## Intent

A PDF that a worker cannot process ends in a dead-letter queue (DLQ) and is deleted after 14 days, and nobody is told. v1 had alarms for this, but they were removed on 2026-08-15 (`f2e262a`): none could notify anyone, and together they cost about $2 a month. Tell the owner by email, and show the AWS side of Cashight beside the Google side in Grafana.

## What we found (live, 2026-12-29)

- Both DLQs are empty. Each held one message from 2026-12-06 to 2026-12-20. Both failed in the hour the worker functions were created, before the first release gave them their code. They were most likely S3's own setup test message; the logs have expired, so this is not proven.
- 9 statement uploads since then: no worker errors, nothing in the DLQ.
- The invoice worker has not run since 2026-12-06, so it has never processed an invoice in production.
- The email topic `cashight-security-alerts` works and has one confirmed subscriber.

## Goals

- **Stage 1, alarms:** an email when a message reaches a DLQ, or waits in a parse queue for over 30 minutes.
- **Stage 2, dashboard:** one "Cashight AWS" dashboard of ten panels, linked with the other four.

## Non-goals

- Logs in Grafana, DynamoDB and S3 panels, and alarms on Lambda errors: the workers report a failed job without raising a Lambda error, so that alarm would miss them.
- Files the app itself rejects, such as an unsupported bank: the user sees that in the app and no message reaches the DLQ.

## Approaches

| Approach | Trade-off |
|---|---|
| **CloudWatch alarms and a CloudWatch data source in Grafana** | **Proposed.** Alarms work without Grafana; no AWS key is stored |
| Alerts from Grafana | One place for alerts, but they stop when Grafana or its access does, and every check is a paid read |
| Copy AWS metrics into Google | One data source, but needs a collector to run and pay for |

## Decisions

- Stage 1 ships alone. Stage 2 depends on "Grafana Assume Role", which Grafana's Terraform provider documentation calls a private preview, so our stack may not offer it. If it does not, stop and ask: the alternative is a stored AWS key.
- 30 minutes for a waiting message: three attempts at a 6-minute visibility timeout take about 18 minutes.
- The Grafana role may only list and read metrics. Those permissions cannot be limited to Cashight, so Grafana could read metric values for the whole AWS account, but no data or logs.

## Cost

- Alarms: $0. The account has 5 alarms in the two regions checked, these add 4, and AWS gives 10 free. Past that, each costs about $0.10 a month.
- These differ from the 20 removed in August: every one has an email action, and a test fails without it.
- Dashboard: AWS charges $0.01 per 1,000 metrics read. About 18 metrics every 5 minutes is $0.13 a month at two hours a day, or $1.60 if left open all month.
