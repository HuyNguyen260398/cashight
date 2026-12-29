# Three Grafana detail dashboards: design

Status: approach chosen by the owner, 2026-12-29. This document awaits approval.

## Intent

The dashboard "Cashight GKE" says whether something is wrong. Three small dashboards say what and where: the API as users see it, what the pods use against what we pay for, and the cluster underneath.

## Goals

- Three dashboards of 8 to 10 panels each, as JSON in this repository, in the existing Grafana folder.
- "Cashight GKE" stays the overview. All four dashboards link to each other.
- $0/month added.

## Non-goals

- AWS resources: a separate decision, because they need a new data source.
- New alerts, and changing the API's CPU or memory request.
- A metrics collector, or any paid GKE metrics package.

## Approaches

| Approach | Trade-off |
|---|---|
| **Own dashboards modelled on Google's GKE samples** | **Chosen.** Free metrics only; we maintain the JSON |
| Import dotdc or kubernetes-mixin | Ready-made, but needs a collector (about $3/month), rejected 2026-12-26 |
| One long dashboard | Fewer files, but slow to read and every panel loads each time |

## Decisions

- **Uptime target 99.5% over 30 days** (builder's call, the owner may change it). It allows about 3.6 hours of failure a month. On 2026-12-29 the production address, probed since 2026-12-17, stood at 99.92%, leaving 84% of the budget.
- Uptime is the average of the six probe regions, so one failing region counts as a sixth of an outage.
- Request and latency figures include the uptime probes and internet scanners, as on the overview. Backend latency is drawn beside total latency because distant probes raise the total.
- The error budget uses uptime, not 5xx: Google samples the load balancer metric, so small 5xx counts are estimates.
- Panels must read 0, not "No data", when a count has nothing to report.

## Acceptance

- Every panel shows data or 0 after the apply, and a second plan shows no changes.
- Metric reads stay far below the free 1M a month (210 in the 30 days to 2026-12-29).
