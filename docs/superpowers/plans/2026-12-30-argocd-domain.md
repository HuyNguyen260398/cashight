# Argo CD Domain Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open Argo CD at `https://argocd.cashight.nghuy.link`, reachable only after signing in to Google with the owner's account.

**Architecture:** `terraform/gke` holds what outlives a cluster: the certificate approval, the IAP role, the secret's container and the DNS record. `terraform/cluster` holds the address, the certificate and a small local Helm chart with a Gateway of its own in `argocd` and the IAP policy. One script checks from outside that Google answers instead of Argo CD.

**Tech stack:** Terraform, Helm, GKE Gateway API, Identity-Aware Proxy, Google Secret Manager, bash, vitest, GitHub Actions.

**Spec:** [`2026-12-30-argocd-domain-design.md`](../specs/2026-12-30-argocd-domain-design.md)

## Global Constraints

- Host `argocd.cashight.nghuy.link`. HTTPS on 443 only; no listener on 80.
- No route to `argocd-server` without a `GCPBackendPolicy` with `iap.enabled: true` on that Service.
- The email address and the client secret never appear in Git, a workflow log, a Terraform output or a Terraform state. One exception: the email is in the private state of `terraform/gke`, as the role's member, and is marked sensitive.
- The API's Gateway, address, certificate and routes do not change. A plan that touches them stops the work.
- Terraform is applied only from merged `main`, after its plan is shown and the owner says yes to that apply. Merges are the owner's.
- `terraform test` and `helm template` must work without any cloud. Scripts are written test first, in `scripts/__tests__`, and pass `shellcheck`.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Decisions the spec left open

- **`argocd_public`** (bool, default `false`, per cluster) replaces the spec's `argocd_domain`. It controls only the chart and the secret. The address and certificate are always made, because `apply-cluster.sh` never destroys Google objects. So the way back is one Helm release: `--allow-destroy 'helm_release.argocd_access[0]'`. An address left unused costs about $7 a month, so do not leave it off for long.
- **The client ID** is a committed local in `terraform/gke`, output for every cluster.

- **The outside check after a release** is a workflow of its own, not a job in the release (found in review): `switch-cluster.sh` and `go-live.sh` need a green release.

## Review Focus

1. The IAP policy names a Secret that is missing or has the wrong key: the address must not serve Argo CD. Rollout step 3 checks from outside before DNS exists.
2. `switch-cluster.sh` accepts only a plan that moves the API's record: it must now accept exactly two records, and still nothing else. Test in Task 3.
3. A cluster is deleted while its Argo CD Gateway exists: the network cannot be deleted until that load balancer is gone. Test in Task 3.
4. A new cluster is planned from nothing: no object may need the cluster, or its Gateway kinds, at plan time. Test in Task 2.
5. The outside check passes because of a redirect that is not Google's, or an error page. Test in Task 3.

---

### Task 1: What outlives a cluster (`terraform/gke`)

**Files:** Create `argocd_access.tf`. Modify `main.tf`, `variables.tf`, `outputs.tf`, `terraform.tfvars.example`, `tests/gke.tftest.hcl`.

**Interfaces:** Produces outputs `argocd_hostname`, `argocd_dns_authorization_id`, `argocd_iap_client_id`, `argocd_iap_secret_id` (the Secret Manager secret's name, not its value).

- [ ] **Step 1: Failing tests.**
  - APIs `iap.googleapis.com` and `secretmanager.googleapis.com` are enabled.
  - A DNS approval for the hostname, type `PER_PROJECT_RECORD`, and its Route 53 record.
  - `google_iap_web_iam_member` has role `roles/iap.httpsResourceAccessor` and member `user:<var.argocd_user_email>`; none exists when the variable is empty.
  - The variable is sensitive, and a value that is not one email address is refused, so `allUsers` or a domain cannot be granted.
  - `google_secret_manager_secret` `cashight-argocd-iap-client`, replicated in `asia-southeast1` only, and no `google_secret_manager_secret_version` anywhere in the folder.
  - The A record exists only with `argocd_dns_live = true` (default `false`), TTL 60, and points at the address named `<live_cluster>-argocd`.
- [ ] **Step 2:** `terraform -chdir=terraform/gke test`. Expected: FAIL. **Step 3:** implement; `argocd_iap_client_id` starts as `""`. **Step 4:** run again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gke): prepare the name and sign-in role of Argo CD`

### Task 2: The door (`terraform/cluster`)

**Files:** Create `argocd_access.tf`, `charts/argocd-access/{Chart.yaml,values.yaml,templates/access.yaml}`. Modify `argocd-values.yaml`, `variables.tf`, `outputs.tf`, `tests/cluster.tftest.hcl`, `scripts/gke/check-argocd.sh`, `.github/workflows/gke-ci.yaml` (paths). Test: `gke-gitops.test.ts`.

**Interfaces:** Consumes Task 1's outputs. Produces the address `<cluster>-argocd`, output `argocd_ip_address`, and `helm_release.argocd_access` (count 0 unless `argocd_public`).

- [ ] **Step 1: Failing Terraform tests.**
  - The address, certificate and certificate map `<cluster>-argocd` exist in every mode. The API's own four edge objects are unchanged.
  - `argocd_public = false`: no chart, no Kubernetes Secret.
  - `argocd_public = true`: the chart gets the hostname, address name, certificate map, TLS policy and client ID. The Kubernetes Secret has one key, `key`, set through `data_wo` from the ephemeral `google_secret_manager_secret_version`.
  - `argocd_public = true` with an empty client ID is refused.
- [ ] **Step 2: Failing chart tests** in `gke-gitops.test.ts`, rendering the real chart with `helm template` (skipped where `helm` is missing, as on a workstation without it; CI has it):
  - exactly one each of `Gateway`, `HTTPRoute`, `GCPGatewayPolicy`, `GCPBackendPolicy` and `HealthCheckPolicy`, all in `argocd`;
  - one listener, HTTPS on 443, accepting routes from its own namespace only;
  - the route's only backend is Service `argocd-server`, port 443, and the IAP policy targets that same Service;
  - the health check asks `/healthz` over HTTPS.
- [ ] **Step 3: Failing tests for `check-argocd.sh`**, which now also renders this chart: it fails when IAP is off, when the policy targets another Service than the route, when a second listener appears, and when anything outside this chart is public.
- [ ] **Step 4: Implement, run, expect PASS.** In `argocd-values.yaml`: `global.domain` is the hostname and `server.service.servicePortHttpsAppProtocol` is `HTTPS`. Also plan the folder with an unknown cluster endpoint, in a scratch copy. Expected: a plan, no error.
- [ ] **Step 5: Commit** `feat(gke): a Gateway of its own for Argo CD, behind IAP`

### Task 3: The outside check, and the scripts that move or delete a cluster

**Files:** Create `scripts/gke/check-argocd-access.sh`. Modify `delete-load-balancer.sh`, `switch-cluster.sh`, `.github/workflows/gke-release.yaml`. Test: `gke-gitops.test.ts`, `gke-cluster-scripts.test.ts`, `gke-release.test.ts`.

**Interfaces:** `check-argocd-access.sh [address]`: without an address it goes through DNS. It asks for `/`, `/healthz`, `/api/version` and `POST /api/v1/session`, without signing in and without following redirects.

- [ ] **Step 1: Failing tests, the check.** Passes only when **every** answer carries `x-goog-iap-generated-response: true` and is either a redirect to `https://accounts.google.com/` or a 401. Fails on a 200, on a redirect elsewhere (including `accounts.google.com.example`), on a 404 or 502, when one of the four paths differs, and when nothing answers. Fails when port 80 answers.
- [ ] **Step 2: Failing tests, deleting a cluster.** The Gateway, route and policies in `argocd` are deleted too, after the application and before waiting. The script waits for address `<name>-argocd` and for the backends of `argocd-server` as it does for the API's. A cluster without them still passes.
- [ ] **Step 3: Failing tests, switching.** A plan that moves both records passes only when the second one points at the new cluster's `-argocd` address. A plan that moves only the API's record still passes while `argocd_dns_live` is false. Any third change is refused.
- [ ] **Step 4: Failing test, release.** A job of its own after `deploy`, with `contents: read` only and no cloud sign-in, runs the check. When the name does not resolve, it says so and passes. No other job depends on it.
- [ ] **Step 5: Implement, run the three files, expect PASS. Commit** `feat(gke): prove from outside that Argo CD stays behind the sign-in`

### Task 4: Documents

- [ ] `docs/gke.md` (§3 apply order, §7 deletion, §9 security, §10 cost), `docs/runbooks/gke-local-access.md` (both ways in), `docs/runbooks/gke-cluster-migration.md` (the second record), `CLAUDE.md` (one line). Update the spec where this plan differs. **Commit** `docs: how to reach Argo CD by name`

Then: the full suite, one fresh review of the branch, one fix pass, pull request, stop.

---

## Rollout (each apply needs its own yes)

1. **`terraform/gke`.** The owner adds their address to `terraform.tfvars`. Plan: only additions (2 APIs, approval and its record, role, secret container). Apply.
2. **The owner, in the Cloud console:** consent screen (External; in Testing is enough, with the owner as test user), a client of type Web application, its return address, and the client secret, copied only after starting this command, then pasted into it:
   ```bash
   read -rs S; if [[ $S == GOCSPX-* ]]; then printf %s "$S" | gcloud secrets versions add cashight-argocd-iap-client --project cashight --data-file=-; else echo "Not a Google client secret, nothing stored"; fi; unset S
   ```
   The owner gives me the client **ID**, never the secret. A small pull request sets the ID and `argocd_public = true`.
3. **`terraform/cluster`.** Plan: additions, plus an in-place update of `helm_release.argocd` (its two new values). Apply. Wait until the certificate is active and the Gateway is programmed, then run `check-argocd-access.sh <address>`. **Gate:** it passes, and the API's health check never failed. If it does not pass within 15 minutes, set `argocd_public = false` and apply, before looking further.
4. **DNS:** `argocd_dns_live = true` in `terraform.tfvars`. Plan: 1 to add. Apply, then run the check through DNS.
5. **The owner:** signs in, and sees Argo CD. Tries another Google account or a private window: refused. The tunnel still works.
6. After a week, look at the bill: no new line above a few cents.

**Way back at any point:** remove the DNS record (step 4), then the chart (`argocd_public = false`). Argo CD, the tunnel and the API keep running.
