# Committed: names only. Anything private belongs elsewhere.
cluster_name = "cashight-gke"
project_id   = "cashight"
# Argo CD applies each new commit of the branch deploy. It does not yet undo
# manual changes or remove old objects.
argocd_mode = "auto"
# Argo CD's own entry point, behind Google sign-in (docs/gke.md section 9).
argocd_public = true
