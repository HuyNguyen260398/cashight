# Committed: names only. Anything private belongs elsewhere.
cluster_name = "cashight-gke"
project_id   = "cashight"
# Argo CD compares this cluster with the branch deploy, and changes nothing.
argocd_mode = "manual"
# Argo CD's own entry point, behind Google sign-in (docs/gke.md section 9).
argocd_public = true
