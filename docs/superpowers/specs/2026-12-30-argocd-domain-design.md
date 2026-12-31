# Argo CD at argocd.cashight.nghuy.link, behind Google sign-in

**Status:** approved by the owner, 2026-12-30. Plan: [`2026-12-30-argocd-domain.md`](../plans/2026-12-30-argocd-domain.md), whose "Decisions" are worked in below.
**Changes:** [`2026-12-30-gitops-argocd-design.md`](./2026-12-30-gitops-argocd-design.md), "Access": Argo CD gets a public address, on the condition below.

## Goal

Open Argo CD at `https://argocd.cashight.nghuy.link` from any browser, with no tunnel. Nobody but the owner reaches even its login page.

**The condition:** Google's Identity-Aware Proxy (IAP) checks every request before it reaches Argo CD. If that cannot be shown to work, the address is closed again.

**Not part of this:** single sign-on into Argo CD (its own login stays, as a second lock), the `argocd` command line (IAP blocks it; use the tunnel), Git webhooks, more users.

## Approaches

| | Verdict |
|---|---|
| **A. Google sign-in (IAP) in front** | **Chosen by the owner.** No charge, no extra software, any browser |
| B. Public, Argo CD's login only | Anyone could try the login of an account that can change production |
| C. Private network | One more service to run, and an app on every device |

Within A, there are two places to attach it:

| | Verdict |
|---|---|
| **Its own Gateway, in `argocd`** | **Chosen.** The API's Gateway is not touched. Argo CD does not depend on a Gateway it manages itself. Terraform owns it, like the rest of Argo CD |
| A second route on the API's Gateway | One address fewer, but production's entry point must be opened to another namespace, and a mistake there takes the API down |

## How it works

```
browser ─► argocd.cashight.nghuy.link ─► Google load balancer ─► IAP ─► argocd-server
                                                                 │
                                      not signed in: Google's sign-in page
                                      wrong account: refused by Google
```

1. **DNS and certificate.** An A record to the live cluster's Argo CD address, and a Google-managed certificate, built the way the API's are: the approval lives in `terraform/gke`, the address and certificate in `terraform/cluster`.
2. **Gateway.** HTTPS only, port 443, with the same strict TLS policy as the API. Port 80 is not opened, so `http://` does not answer.
3. **IAP.** A `GCPBackendPolicy` on the `argocd-server` Service turns IAP on. Google checks the sign-in, then whether that account has the role `IAP-secured Web App User`.
4. **To the pod.** The load balancer connects to Argo CD over HTTPS, as the tunnel does, so the tunnel keeps working unchanged.
5. **Argo CD's own login** follows. Two locks: a stolen Argo CD password alone opens nothing.

The Gateway, route and policies come from a small Helm chart in `terraform/cluster/charts/argocd-access`, installed by Terraform. Plain Terraform Kubernetes objects of these kinds cannot be planned before the cluster exists, which would break building a new one.

`argocd_public` in the cluster's `.tfvars` opens it; `false` is the default. The address and certificate are always there, because the apply script never destroys Google objects. Closing it leaves the sign-in policy and its Secret, so Argo CD is never open while Google takes the load balancer down.

## Private values

The repository is public.

| Value | Where it lives |
|---|---|
| The owner's email address | `terraform/gke/terraform.tfvars` (never committed), marked sensitive |
| The sign-in client's secret | Google Secret Manager, put there by the owner. Terraform copies it into the cluster without writing it to its state |
| The sign-in client's ID | Committed. It is not secret: Google shows it in the address bar at sign-in |

## Keeping it closed

The danger is an address that answers **without** IAP, for example after a wrong setting.

- **Order.** The DNS record comes last. Before it exists, the new address is checked from outside: a request without a sign-in must be sent to Google's sign-in page, never to Argo CD. If it is not, the route is removed. In the minutes between, only someone who guesses both the address and the name could see Argo CD's login page.
- **In CI.** `check-argocd.sh` renders the new chart and fails if a route leads to a Service that IAP does not cover, or if anything else becomes public.
- **Every release.** A separate workflow makes the same outside check afterwards. If it fails, that workflow is red and the release stays green, because a red release would block moving to another cluster.
- **Known limit.** Pods inside the cluster can reach Argo CD's login without IAP, as today. Only the API runs there besides Argo CD.

## What the owner does by hand, once

Google offers no other way for a project without an organization:

1. In the Cloud console, set up the consent screen (type **External**) and create a sign-in client of type **Web application**.
2. Add the return address Google asks for: `https://iap.googleapis.com/v1/oauth/clientIds/<client ID>:handleRedirect`.
3. Store the client's secret in Secret Manager, with a command that waits for it without showing it, and refuses anything else. It must not be pasted into this chat.

The consent screen allowing outside accounts does **not** let them in: the role in step 3 of "How it works" decides that.

## When things go wrong

| Case | What happens |
|---|---|
| Google sign-in, DNS or the load balancer is down | Use the tunnel. It does not pass through any of them |
| The whole cluster is lost | The new cluster builds its own address and certificate. The email, client and secret are kept outside the cluster |
| Moving to another cluster | The name follows `live_cluster`, like the API. The other cluster's Argo CD is reached by tunnel |
| Deleting a cluster | `delete-load-balancer.sh` must also delete this Gateway and wait for its backends; otherwise the network cannot be deleted |

## Cost

Expected: **$0 extra**, so the budget stays at $65.

- IAP: no charge for this use ([pricing](https://cloud.google.com/iap/pricing)).
- Load balancer: Google charges one flat price for the first 5 global rules in a project. Today there are 2; this makes 3. While two clusters run side by side there are 6, so one extra rule at $0.01 an hour.
- Secret Manager: one secret, expected inside the free allowance; to confirm on the first bill. Traffic is a few MB a month.

## Stages

Each stops for the owner's yes.

| Stage | Done when | Way back |
|---|---|---|
| 1. Code, by pull request | Tests and a fresh review pass; merging changes nothing live | Do not apply |
| 2. Owner's console steps; apply `terraform/gke` | Name approval, role and secret exist | Remove them |
| 3. Apply `terraform/cluster` | From outside: no sign-in leads to Google; the API is untouched | `argocd_public = false` |
| 4. DNS record | The owner signs in and sees Argo CD; another Google account is refused | Remove the record |

**Order with the GitOps plan:** independent of it. The view-only application (stage 2 there) can be applied before, during or after this.

## To prove while building

- That GKE's load balancer accepts Argo CD's own certificate on the inside. If not, that hop uses HTTP inside Google's network, and the tunnel's address changes to `http://`.
- That IAP admits an account outside any organization with this client. This is the documented way, but it has not been tried in this project.
- That Autopilot's Gateway controller reports the policy as attached before the DNS record is made.
