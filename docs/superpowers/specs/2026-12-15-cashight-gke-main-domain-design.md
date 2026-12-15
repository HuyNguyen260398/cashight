# GKE becomes Cashight: main domain cutover and a retirable v1 — design

Date: 2026-12-15. Status: draft for approval.

## 1. Intent

GKE Autopilot is now Cashight's main infrastructure (PR #219 merged `cashight-gke` into `main`). The owner wants:

- `cashight.nghuy.link` and `api.cashight.nghuy.link` to serve the GKE stack;
- every new deploy from `main` to go to GKE;
- the v1 AWS serverless app to move to `cashight-old.nghuy.link` for a while, then be **retired**;
- a retired v1 to be **recreatable at any time with Terraform**.

Why: GKE is the platform going forward (≈ $41/month, measured; see `docs/v2-gke.md` §10). Keeping two live app stacks deployed from one branch is confusing and doubles every release.

## 2. Goals, non-goals, anti-goals

**Goals**
- Main hostnames on GKE, sign-in (Google and Cognito) working there.
- Merges into `main` release GKE only.
- v1 reachable at `cashight-old.nghuy.link` / `api.cashight-old.nghuy.link` until retirement.
- After retirement, `terraform -chdir=terraform apply` plus one Application Deploy run brings v1 back.

**Non-goals**
- Moving data. GKE has read and written v1's table `cashight` and bucket `cashight-statements` since #210; nothing is copied.
- Changing the GKE workload, its sizing or its cost.
- Tearing down GKE's own idle `cashight-gcp` data (kept as before).

**Anti-goals (failure even if it "works")**
- Any plan that deletes or replaces the table `cashight`, the bucket `cashight-statements`, the KMS key that encrypts them, the Cognito user pool, the Route 53 zone, the Terraform state bucket or the GitHub OIDC provider.
- A retirement that cannot be undone with Terraform alone (plus a deploy).
- Both stacks deploying on every merge.

## 3. Constraints

- **The v1 root owns shared things.** `terraform/` (state key `cashight/terraform.tfstate`) holds, besides the v1 app: the DynamoDB table, the statements bucket, the Cognito pool (domain, resource server, Google IdP, dev and smoke clients, the smoke authorization item), the Route 53 zone `nghuy.link`, the Terraform state bucket and its KMS key, the GitHub OIDC provider and the infrastructure role, the PDF-password and Gemini SSM parameters, and the account's IAM Access Analyzer. `terraform/v2`, `terraform/v2-workers` and `terraform/v2-gke` read its outputs `cognito_user_pool_id` and `statements_bucket_name`.
- **A CloudFront alias lives on one distribution at a time.** `cashight.nghuy.link` must leave v1's distribution before GKE's can claim it.
- **Terraform is applied only after merge** (state never ahead of `main`), through the Infrastructure Deploy workflow or locally as the runbooks say; production applies show the plan first.
- `main` is PR-only with strict required checks (CI, E2E).
- PCI and data rules in `CLAUDE.md` are unaffected.

## 4. Approaches considered

1. **Split the v1 root (chosen).** Move the shared resources into a new root `terraform/shared` with `removed { lifecycle { destroy = false } }` in `terraform/` and `import` blocks in `terraform/shared`, so nothing is recreated. `terraform/` then holds only the v1 app; retire = `terraform destroy`, bring back = `terraform apply` + Application Deploy. Matches the existing `terraform/v2-gke-data` pattern. Cost: the largest change, and the move of live data resources must be planned with care.
2. **On/off switch in the existing root.** `v1_app_enabled` with `count` on ~150 app resources. Less restructuring, but one large `moved`-block change to the production root, and shared and app resources stay tangled. Rejected.
3. **Just stop using v1** (disable deploy, drop DNS, leave it running). Not a retirement. Rejected.

The owner chose approach 1 on 2026-12-15.

## 5. Design

Five phases, each its own PR into `main`, applied after merge. Phases 1–2 change nothing a user sees.

### Phase 1 — `terraform/shared`

New root `terraform/shared`, state key `cashight/shared/terraform.tfstate` in the existing state bucket. It takes over, by `import` (and `removed`/`destroy = false` in `terraform/`):

| Area | Resources |
|---|---|
| Data | `aws_dynamodb_table.cashight`; `aws_s3_bucket.statements` and its policy, versioning, encryption, ownership, public-access block, lifecycle |
| Identity | `aws_cognito_user_pool.users`, `_domain.users`, `aws_cognito_resource_server.cashight`, `aws_cognito_identity_provider.google`, clients `dev` and `smoke`, `aws_dynamodb_table_item.smoke_authorization` |
| DNS | `aws_route53_zone.nghuy_link` |
| State and CI | `state-security.tf` (state bucket, KMS key and alias, policy); `aws_iam_openid_connect_provider.github`, `aws_iam_role.github_infra` and its attachment |
| Secrets | `aws_ssm_parameter.pdf_password`, `aws_ssm_parameter.gemini_api_key` (values set out of band; moving them avoids losing them on retirement) |
| Account | `aws_accessanalyzer_analyzer.account` |

Rules:
- The Phase 1 plan for `terraform/shared` shows **imports only, 0 to add, 0 to change, 0 to destroy**; the plan for `terraform/` shows only `removed` (forget) operations. Anything else stops the phase.
- `terraform/shared` exports the outputs others need (`cognito_user_pool_id`, `cognito_user_pool_arn`, `statements_bucket_name`, `table_name`, `zone_id`, KMS key ARN if used, SSM parameter names).
- `terraform/` reads them with a `terraform_remote_state "shared"` data source instead of resource references.
- `terraform/v2`, `terraform/v2-workers`, `terraform/v2-gke` switch their `v1` remote state to `shared` for those two outputs. Their plans must show no changes.
- `prevent_destroy` on the table, bucket, pool, zone, state bucket and KMS key in `terraform/shared`.

What stays in `terraform/` (the "v1 app"): Lambdas, aliases, CodeDeploy, their roles and log groups, API Gateway and its custom domain, the v1 CloudFront distribution, frontend bucket, ACM certificates, the uploads and cost-exports buckets, the parse queues and DLQs, the Lambda artifacts bucket, the `spa` Cognito client, the deploy role `github_deploy`, the SNS topic and the two alarms, and v1's Route 53 records.

### Phase 2 — releases from `main` go to GKE

- `v2-gke-release.yaml`: trigger on pushes to `main` (same path filters) instead of `cashight-gke`.
- `application-deploy.yaml`: drop the `pull_request: closed` trigger; keep `workflow_dispatch` (used for bring-back and while v1 lives at `cashight-old`).
- `ci.yaml` and the Terraform CI keep running on PRs into `main`. Remove `cashight-gke` and `cashight-v2` from their branch lists only if nothing still targets them (builder's call).
- `CLAUDE.md` and `docs/v2-gke.md`: the release now comes from `main`.

### Phase 3 — v1 moves to `cashight-old`

All in `terraform/` (plus the v1 build), and v1 keeps working throughout because the new names are added before the old ones go:
- ACM: new CloudFront certificate for `cashight-old.nghuy.link`; new regional certificate and API Gateway custom domain `api.cashight-old.nghuy.link`, Route 53 records for both.
- CloudFront aliases: `cashight-old.nghuy.link` (keep `cashight.nghuy.link` until Phase 4).
- Cognito `spa` client: add `https://cashight-old.nghuy.link/auth/callback/` and `/signin/`.
- CORS: the Lambdas get `ALLOWED_ORIGIN=https://cashight-old.nghuy.link` (the code already supports it); the OpenAPI template's CORS origin and the uploads and cost-exports bucket CORS move to the same origin.
- `application-deploy.yaml`: `NEXT_PUBLIC_APP_ORIGIN` and `NEXT_PUBLIC_API_BASE_URL` become the `-old` names; run it by dispatch.
- Check: sign in at `cashight-old.nghuy.link`, upload a statement, dashboard loads.

### Phase 4 — main names to GKE (cutover)

Prepare (no user impact), in `terraform/v2-gke`:
- `app_hostname` = `cashight.nghuy.link`, `api_hostname` = `api.cashight.nghuy.link`.
- New Certificate Manager DNS authorization and certificate for `api.cashight.nghuy.link` and a new ACM (us-east-1) certificate for `cashight.nghuy.link`, provisioned before any record moves.
- Cognito client `cashight-gcp-spa`: callback and logout URLs for `cashight.nghuy.link`.
- Overlay: Gateway/HTTPRoute hostnames and `ALLOWED_ORIGIN` to the main names; `v2-gke-release.yaml` builds the SPA with `NEXT_PUBLIC_APP_ORIGIN=https://cashight.nghuy.link` and `NEXT_PUBLIC_API_BASE_URL=https://api.cashight.nghuy.link`; the uptime check and smoke URLs follow; the GKE data root's CORS origin (`gcp_origin`) follows.
- `cashight-gcp.nghuy.link` and `api.cashight-gcp.nghuy.link` are removed in the same change (single user, nothing links to them).

Cutover order (one short window; a few minutes of `cashight.nghuy.link` not resolving to a working app is accepted):
1. `terraform/`: remove `cashight.nghuy.link` from v1's CloudFront aliases and delete v1's `cashight.nghuy.link` and `api.cashight.nghuy.link` records (API Gateway's custom domain for `api.cashight.nghuy.link` is deleted too).
2. `terraform/v2-gke` apply (adds the alias to GKE's distribution and the A/ALIAS records), then the GKE release.
3. Check: Google and Cognito sign-in at `cashight.nghuy.link`, TPBank and VIB uploads, uptime check green from all regions.

Rollback during the window: re-add the alias and records to v1 (revert the PR, apply `terraform/`, dispatch Application Deploy).

### Phase 5 — retire v1 (after a soak)

Soak: v1 stays at `cashight-old` for **two weeks** after a clean cutover (owner can shorten or extend). Then:
- `terraform -chdir=terraform plan -destroy`; confirm the plan lists only app resources (none from §Phase 1's table); destroy, through the documented path.
- The repo keeps `terraform/` and `application-deploy.yaml`; `docs/v1-bring-back.md` (new) gives the procedure: `terraform -chdir=terraform apply`, dispatch CI on `main` for fresh artifacts, dispatch Application Deploy with that run id, check sign-in.
- Expected saving: v1's few dollars a month; the main win is one stack.

## 6. Left to the builder

- Exact `import` IDs and the full resource list per file; anything ambiguous (for example an IAM policy that grants both app and shared access) defaults to the app side unless GKE needs it.
- Whether `cashight-v2` / `cashight-gke` branch triggers are removed from CI now or later.
- Wording of the runbooks and `CLAUDE.md` rows.
- Test coverage: `terraform test` for `terraform/shared` (prevent_destroy present, outputs present), workflow trigger checks in the existing platform scripts where they fit.

## 7. Calls made without asking (owner can overrule)

- Keep the Gemini SSM parameter in `terraform/shared` although GKE has AI summaries off.
- Accept a short outage at cutover instead of CloudFront's out-of-band alias-move procedure (single user; keeps Terraform the only writer).
- Drop the `cashight-gcp` hostnames at cutover rather than keeping them as aliases.
- Soak length of two weeks before retirement.
