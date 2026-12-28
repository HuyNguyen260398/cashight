# v1: retire and bring back

v1 is the AWS serverless app in `terraform/legacy/` (API Gateway, 11 Lambdas, CloudFront). When it exists, it is served at `https://cashight-old.nghuy.link` and `https://api.cashight-old.nghuy.link`. Production is the GKE stack ([`v2-gke.md`](./v2-gke.md)). Plan: [Task 9](./superpowers/plans/2026-12-15-cashight-gke-main-domain.md).

**Status:** retired on 2026-12-19. The owner ended the soak early, after a TPBank and a VIB upload worked at `https://cashight.nghuy.link`. The bring-back steps have not been tested end to end.

## What goes and what stays

| | Where | On retirement |
|---|---|---|
| Statements, invoices, authorization records (table `cashight`, bucket `cashight-statements`) | `terraform/shared` | Kept; GKE uses them |
| Cognito pool, Google sign-in, dev and smoke clients, auth guard Lambda | `terraform/shared` | Kept; GKE sign-in uses them |
| SSM parameters, Terraform state bucket and KMS key, role `cashight-github-infra` | `terraform/shared` | Kept |
| v1's Lambdas, CodeDeploy, API Gateway, CloudFront, certificates, DNS records, queues, the `cashight-spa` client, role `cashight-github-deploy` | `terraform/legacy/` | Deleted, recreated by Terraform |
| v1's `uploads`, `cost-exports`, `frontend` and `artifacts` buckets | `terraform/legacy/` | Deleted with their contents: old web app builds, Lambda zips and release manifests |
| v1's CloudWatch logs | `terraform/legacy/` | Deleted for good |

No statement data has to be restored when v1 comes back.

## Bring v1 back

Needs an admin `gh` login, approval rights on the `infrastructure` and `production` environments, and local AWS credentials for step 2.

1. **Create the infrastructure.** Plan, read it, then apply:

   ```bash
   gh workflow run infrastructure-deploy.yaml --ref main -f root=terraform/legacy -f action=plan -f plan_check=retire
   gh workflow run infrastructure-deploy.yaml --ref main -f root=terraform/legacy -f action=apply -f plan_check=retire
   ```

   The plan must only add resources. If bucket creation says the name is taken or an operation is in progress, the name is not free yet after the deletion: wait and run it again.

   The Lambdas now run a placeholder, so the API does not work until step 4.

2. **Update the repository variables.** The CloudFront distribution and the sign-in client get **new IDs**. Skipping this makes the deploy fail or breaks sign-in.

   ```bash
   eval "$(aws configure export-credentials --format env)"
   terraform -chdir=terraform/legacy init -input=false
   gh variable set CLOUDFRONT_DISTRIBUTION_ID --body "$(terraform -chdir=terraform/legacy output -raw cloudfront_distribution_id)"
   gh variable set COGNITO_SPA_CLIENT_ID --body "$(terraform -chdir=terraform/legacy output -raw cognito_spa_client_id)"
   ```

   The bucket names and role ARNs do not change. The v2 and v2 minimal builds also read `COGNITO_SPA_CLIENT_ID`.

3. **Get a CI run to deploy.** CI runs only on pull requests and cannot be dispatched. Its Lambda artifacts last 30 days. List recent green runs:

   ```bash
   gh run list --workflow ci.yaml --status success --limit 5
   ```

   If none is recent enough, open a pull request from an up-to-date branch and use its green run.

4. **Deploy the app** with that run's ID:

   ```bash
   gh workflow run application-deploy.yaml --ref main -f ci_run_id=<run ID>
   ```

   It deploys the Lambdas and the web app, then runs the smoke tests.

5. **Check** at `https://cashight-old.nghuy.link`: sign in with Google and with Cognito, see the existing statements on the dashboard, and upload a statement. Uploading a month that already exists replaces it, on GKE too, because the data is shared.

6. Update **Status** above.

This does not move `cashight.nghuy.link` back to v1. For that, bring v1 back first, then follow the rollback in [`v2-gke.md` §14](./v2-gke.md#14-main-domain-2026-12-17).

## Retire v1

Only on the owner's explicit go. Infrastructure Deploy has no destroy action, so this runs locally, in `bash`, from an up-to-date `main`.

1. **Plan and check.** This deletes nothing.

   ```bash
   eval "$(aws configure export-credentials --format env)"
   W=$(mktemp -d)
   terraform -chdir=terraform/legacy init -input=false
   terraform -chdir=terraform/legacy plan -destroy -out="$W/retire.plan"
   terraform -chdir=terraform/legacy show -json "$W/retire.plan" > "$W/retire.json"
   bash scripts/shared/check-plan.sh retire "$W/retire.json"
   ```

   Expected: `check-plan retire: PASS`, nothing to add or change. The 2026-12-19 plan had 172 to destroy. Stop on any `FAIL`.

2. **Empty the four buckets.** They have no `force_destroy`, and `frontend` and `artifacts` are versioned, so every version must go. This cannot be undone.

   ```bash
   for b in uploads cost-exports frontend artifacts; do
     B="cashight-$b-010382427026"
     while :; do
       batch=$(aws s3api list-object-versions --bucket "$B" --max-items 1000 --output json |
         jq -c '{Objects: [(.Versions // [])[], (.DeleteMarkers // [])[] | {Key, VersionId}], Quiet: true}')
       [ "$(jq '.Objects | length' <<<"$batch")" -gt 0 ] || break
       printf '%s' "$batch" > "$W/batch.json"
       out=$(aws s3api delete-objects --bucket "$B" --delete "file://$W/batch.json" --output json) || break 2
       # delete-objects exits 0 even when some objects could not be deleted
       if [ -n "$out" ] && jq -e '(.Errors // []) | length > 0' <<<"$out"; then
         echo "$B: some deletes failed: $out" >&2
         break 2
       fi
     done
   done
   ```

   Never add `cashight-statements`, `cashight-tfstate` or a `cashight-gcp-*` bucket to this list.

3. **Destroy** with the checked plan: `terraform -chdir=terraform/legacy apply "$W/retire.plan"`. If it stops part-way, start again from step 1.

4. **Check.**
   - `cashight-old.nghuy.link` no longer resolves.
   - `https://api.cashight.nghuy.link/health` returns 200, and sign-in and an upload work at `https://cashight.nghuy.link`.
   - The shared root shows `No changes.`:
     `gh workflow run infrastructure-deploy.yaml --ref main -f root=terraform/shared -f action=plan`.
     Use the workflow: a local plan without the `allowed_email` and Google secrets shows false changes.

5. Record the date in **Status** above, and update the v1 lines in `CLAUDE.md` and `v2-gke.md`.

After retirement, running Infrastructure Deploy with `root=terraform/legacy` and `action=apply` creates v1 again. Keep `terraform/legacy/` and `application-deploy.yaml`: they are what brings it back.
