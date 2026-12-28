#!/usr/bin/env bash
# Bootstraps the Google Cloud project that the GKE stack lives in:
#   1. create <project-id> if it does not exist (kept for re-use elsewhere);
#   2. link <billing-account> only if billing is not already enabled;
#   3. enable cloudresourcemanager and serviceusage, the two APIs the Google
#      Terraform provider needs before it can enable anything else;
#   4. print the Application Default Credentials commands to run by hand.
# Idempotent: re-running changes nothing once the project is set up. Prints no
# secrets. Usage: bootstrap-project.sh <project-id> <billing-account>
#
# Test seams (scripts/__tests__/gke-scripts.test.ts): gcloud on PATH.
set -euo pipefail

log() { echo "==> $*"; }

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <project-id> <billing-account>" >&2
  exit 1
fi

project=$1
billing=$2

# projects list exits 0 with empty output when the project is missing and
# non-zero on a real error (auth, permission, network), which set -e turns
# into a failure instead of a bogus create.
found=$(gcloud projects list --filter="projectId=$project" --format='value(projectId)')
if [ -n "$found" ]; then
  log "project $project exists"
else
  log "creating project $project"
  gcloud projects create "$project"
fi

enabled=$(gcloud billing projects describe "$project" --format='value(billingEnabled)')
if [ "$enabled" = "True" ]; then
  log "billing already enabled on $project"
else
  log "linking billing to $project"
  gcloud billing projects link "$project" --billing-account "$billing"
fi

log "enabling bootstrap APIs on $project"
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com --project "$project"

log "next, run these by hand (browser consent):"
echo "  gcloud auth application-default login"
echo "  gcloud auth application-default set-quota-project $project"
