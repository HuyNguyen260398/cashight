# Email from Argo CD when it cannot do its work. The chart could hold these
# settings too, but then a plan would show the address, or hide every setting.
#
# The mail login is not here: the owner puts it into the cluster by hand, as the
# Secret argocd-notifications-secret (docs/gke.md §16). Without it Argo CD runs
# as usual and sends nothing.

locals {
  # Reason => when to send. Without oncePer, an email goes out each time the
  # problem starts; with it, once per commit, because Argo CD tries a failed
  # sync again and again.
  argocd_emails = {
    sync-failed = {
      trigger = {
        when    = "app.status.operationState != nil and app.status.operationState.phase in ['Error', 'Failed']"
        oncePer = "app.status.operationState?.syncResult?.revision"
      }
      subject = "could not be updated"
      body    = "Applying the branch deploy failed: {{.app.status.operationState.message}}"
    }
    health-degraded = {
      trigger = { when = "app.status.health.status == 'Degraded'" }
      subject = "is not healthy"
      body    = "The API on the cluster is degraded. First look: kubectl -n cashight get pods"
    }
    sync-status-unknown = {
      trigger = { when = "app.status.sync.status == 'Unknown'" }
      subject = "cannot be compared with Git"
      body    = "Argo CD cannot read the branch deploy or the cluster:{{range .app.status.conditions}}\n- {{.message}}{{end}}"
    }
  }
}

resource "kubernetes_config_map_v1" "argocd_notifications" {
  metadata {
    name      = "argocd-notifications-cm"
    namespace = kubernetes_namespace_v1.argocd.metadata[0].name
    labels    = merge(local.labels, { "app.kubernetes.io/part-of" = "argocd" })
  }

  data = {
    "service.email" = yamlencode({
      host     = "smtp.gmail.com"
      port     = 465
      username = "$email-username"
      password = "$email-password"
      from     = "$email-username"
    })

    "trigger.on-sync-failed"         = yamlencode([merge(local.argocd_emails.sync-failed.trigger, { send = ["sync-failed"] })])
    "trigger.on-health-degraded"     = yamlencode([merge(local.argocd_emails.health-degraded.trigger, { send = ["health-degraded"] })])
    "trigger.on-sync-status-unknown" = yamlencode([merge(local.argocd_emails.sync-status-unknown.trigger, { send = ["sync-status-unknown"] })])

    "template.sync-failed"         = local.argocd_email_templates.sync-failed
    "template.health-degraded"     = local.argocd_email_templates.health-degraded
    "template.sync-status-unknown" = local.argocd_email_templates.sync-status-unknown

    "subscriptions" = yamlencode(var.alert_email == "" ? [] : [{
      recipients = ["email:${var.alert_email}"]
      triggers   = [for name in keys(local.argocd_emails) : "on-${name}"]
    }])
  }
}

locals {
  argocd_email_templates = {
    for name, email in local.argocd_emails : name => yamlencode({
      message = "${email.body}\n\nDetails: https://${local.gke.argocd_hostname}/applications/cashight\nWhat to do: docs/gke.md §16\n"
      email   = { subject = "[Argo CD] Cashight on ${var.cluster_name} ${email.subject}" }
    })
  }
}
