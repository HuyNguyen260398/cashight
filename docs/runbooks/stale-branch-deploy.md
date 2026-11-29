# Runbook: a merge deployed an old build

## How deploys pick their build

Application Deploy does not build `main`. When a PR merges, it finds the
successful **CI run for the PR's head commit** and deploys that run's Lambda
zips and static export (`.github/workflows/application-deploy.yaml`, *Resolve
CI Run*). CI only runs on `pull_request`, so there is never a build of `main`
itself.

The build therefore contains exactly what the PR branch contained. If the
branch was cut before other PRs merged and was never updated, its deploy puts
production back to that older state. Everything merged in between disappears
from production while staying on `main`.

Deploys share the `production-deploy` concurrency group with
`cancel-in-progress: false`. Only one run can wait behind a running one: a
newer queued run replaces an older queued one, which ends as *cancelled*.

## Symptoms

- A recently merged fix is on `main` but not live.
- A docs-only or small PR's deploy ran *Deploy Lambda Canaries* and *Deploy
  Frontend* like any other.
- A deploy run for an earlier merge shows *cancelled* with no jobs.

## Check a PR before merging

```bash
gh pr view <N> --json baseRefOid,headRefOid
git fetch origin
git merge-base --is-ancestor origin/main <head-sha> && echo up to date || echo BEHIND main
```

If it is behind, update the branch (`gh pr update-branch <N>`) and let CI
pass on the new head before merging.

## Recover

1. If the stale deploy is still running and has not reached *Deploy
   Frontend*, cancel it: `gh run cancel <run-id>`. Lambda canaries that
   already shifted stay shifted; step 2 replaces them.
2. Open a PR from the current `main` (any small change), wait for CI, and
   merge it. Its build contains all of `main`; its deploy queues behind any
   running one and lands last.
3. Confirm the run for that PR ends *success* through *Smoke Tests*.

## History

- 2026-11-29: #168 (docs, cut from #166) merged after #156, #167, #169 and
  #170. Its deploy rolled production back past them; this runbook's PR
  redeployed `main`.
