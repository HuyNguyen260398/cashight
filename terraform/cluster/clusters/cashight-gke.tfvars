# Committed: names only. Anything private belongs elsewhere.
cluster_name = "cashight-gke"
project_id   = "cashight"
# Argo CD applies each new commit of the branch deploy, removes objects that are
# no longer in it, and undoes manual changes.
argocd_mode = "heal"
# Argo CD's own entry point, behind Google sign-in (docs/gke.md section 9).
argocd_public = true
