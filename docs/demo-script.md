# Demo video script: Anchorlane, weeks 0 to 6

One recording session gives you three videos. Record each scene as its own clip, then cut:

| Video | Length | Where | What it contains |
|---|---|---|---|
| Full walkthrough | 6 to 7 min | YouTube or your portfolio, linked from the README and LinkedIn | Scenes 0 to 7 |
| Highlight cut | 60 to 75 s | LinkedIn (native upload), X, Mastodon | Scene 0, the best 10 to 15 s of scenes 3, 4 and 5, scene 7 |
| README clip | 30 to 40 s, silent, under 10 MB | GitHub README (drag the MP4 into the editor) | Scene 3 only: form, then live HTTPS URL, then dashboard |

Each scene has **Show** (on screen), **Run** (copy and paste) and **Say** (narration). The "Say"
lines are a starting point; say them in your own words.

## Rules for every clip

- **Never show secrets or personal details.** Type passwords and tokens off camera. Don't open
  `~/.local/share/anchor/`, `.env` files, the AWS console account menu or your GitHub avatar menu.
  Close mail and chat apps and turn on do-not-disturb.
- **Show real times, don't fake them.** Cut the waiting in editing, but keep a visible clock (the
  scaffolder log, GitHub run times, or a terminal `date`) so the "about 5 minutes" claim can be
  checked.
- **Make it readable.** Record at 1920x1080; browser zoom 125 %; terminal font 18 pt or larger;
  hide the bookmarks bar. LinkedIn autoplays muted, so burn captions into the highlight cut.

## Before recording

1. Bring the platform up from `main` and **record the
   terminal while it runs**: scene 1 uses it as a time-lapse.
   ```sh
   cd ~/Development/"Anchorlane Developer Portal" && git checkout main && git pull
   make up
   ```
   About 15 minutes from scratch. `make up` only creates the kind cluster if it is missing. If it
   stops on a bootstrap timeout while apps are still starting, run `make bootstrap` again.
2. Check that everything is healthy (expect `0 not Synced/Healthy`):
   ```sh
   kubectl -n argocd get applications -o jsonpath='{range .items[*]}{.status.sync.status}/{.status.health.status}{"\n"}{end}' | awk '{n++} $0!="Synced/Healthy"{b++} END{print n" apps, "b+0" not Synced/Healthy"}'
   ```
3. Pick a new service name for scene 3 that doesn't exist yet in `anchor-lane`, e.g.
   `payments-api`: `gh repo view anchor-lane/payments-api` should say "Could not resolve".
4. Get the demo password (type it off camera):
   ```sh
   kubectl -n keycloak get secret anchor-realm-secrets -o jsonpath='{.data.demo-user-password}' | base64 -d; echo
   ```
5. Open these tabs and sign in as `demo` (Keycloak) where asked:
   https://github.com/anchor-lane/anchorlane, https://portal.anchor.localtest.me,
   https://argocd.anchor.localtest.me, https://grafana.anchor.localtest.me.
6. Do one full run-through before recording. Scenes 3 and 5 change real repos and the cluster;
   the "After recording" section undoes them.

## Scene 0: hook (10 s)

**Show:** the portal's Create page, then a split screen: "Manual: 59 min" vs "Anchorlane: ~5 min".

**Say:** "Setting up one production-ready service by hand took me 59 minutes and fifteen steps.
With Anchorlane it's one form and about five minutes. Here's how it works."

## Scene 1: the whole platform from one command (40 s)

**Show:** the `make up` time-lapse from prep step 1, then the Argo CD UI with every app
Synced/Healthy, then `infra/bootstrap/` in the repo.

**Say:** "Anchorlane is an internal developer portal built on Backstage. Everything runs from this
repo: `make up` creates a Kubernetes cluster and Argo CD installs the rest from git. That's
Traefik with HTTPS, Keycloak for sign-in, Prometheus, Grafana, Loki, Kyverno, Argo Rollouts and
the portal. Nothing is configured by hand. The same platform runs on AWS EKS with Terraform."

## Scene 2: sign in and the catalog (30 s)

**Show:** sign out and back in to the portal through Keycloak; the catalog with the services; one
service's entity page; the Docs tab (TechDocs).

**Say:** "Developers sign in with single sign-on. The catalog fills itself from GitHub, and every
service has an owner, its docs and its deployment status in one place."

## Scene 3: golden path, from a form to a live service (2 min of footage, cut to 75 s)

**Show and do:**
1. Create, **NestJS service**. Fill in name `payments-api`, a description, owner `platform`.
   Submit. Show the steps finishing: repo, Keycloak client, GitOps PR, Grafana dashboard, catalog.
2. Open the new repo on GitHub: Dockerfile, Helm chart, CI file, `catalog-info.yaml`, docs.
3. Open the Actions tab: the first CI run (lint, tests, Trivy scan, build, SBOM, Cosign
   signature). Cut the wait.
4. Open the GitOps PR (from the template's output links) and merge it. This review is the
   deliberate human gate.
5. Argo CD: the new app syncs. Then open the service URL:
   ```sh
   curl -s https://payments-api.dev.anchor.localtest.me/healthz; echo
   ```
6. Grafana: the service's RED dashboard (requests, errors, duration). Back in the portal: the
   entity page and its TechDocs.

**Say:** "One form creates the repo with code, tests, a Dockerfile and a Helm chart, plus the
CI pipeline, a Keycloak client, a Grafana dashboard and a GitOps pull request. CI scans, signs
and pushes the image. After a review, Argo CD deploys it. About five minutes from form to a live
HTTPS endpoint with metrics, logs and docs. There are templates for NestJS, Express, FastAPI,
React and TypeScript libraries."

## Scene 4: supply chain, prod accepts only signed images (30 s)

**Show:** the reusable CI workflow (`.github/workflows/reusable-service-ci.yml`), then the terminal.

**Run** (an image Anchorlane CI didn't sign, sent to a prod namespace; nothing is created):
```sh
kubectl -n platform-prod run unsigned-demo --image=ghcr.io/anchor-lane/not-signed-by-anchor:demo --dry-run=server
```
Expect a refusal from the Kyverno policy `anchor-verify-images-prod`. Check the exact message in
the run-through.

**Say:** "Every image is scanned with Trivy, gets an SBOM, and is signed with Cosign by the
shared CI workflow. Kyverno lets prod run only images that workflow signed."

## Scene 5: promotion and automatic rollback (60 s)

This repeats the measured rollback from `docs/metrics.md` on the `product` service: a release
that fails every request coming through the ingress, while CI and health probes still pass.

**Run** (prepare a terminal before recording; this opens a PR on `products-api`):
```sh
gh repo clone anchor-lane/products-api /tmp/products-api && cd /tmp/products-api
git checkout -b demo/broken-release-2
git revert --no-edit 42c8b2c   # re-applies the deliberately broken change from PR #3
git push -u origin HEAD && gh pr create --fill
```

**Show and do:**
1. Start traffic in a second terminal:
   ```sh
   while true; do curl -s -o /dev/null -w '%{http_code} ' https://product.dev.anchor.localtest.me/openapi.json; sleep 0.2; done
   ```
2. Merge the PR on GitHub. Cut the CI wait.
3. Watch the canary:
   ```sh
   kubectl -n platform-dev get rollout product -w
   ```
   The traffic terminal shows 500s from the canary, then only 200s again once the analysis aborts
   the rollout (about one minute). Show the Argo CD app tree with the aborted canary.
4. Show that prod didn't change: `curl -s https://product.prod.anchor.localtest.me/healthz; echo`

**Say:** "Releases go out as canaries. Argo Rollouts watches the real error rate at the ingress,
and when this broken release started failing, it rolled back on its own in about a minute.
Production never saw it, because promotion to prod is a separate pull request that a person
merges."

## Scene 6: cloud mode (20 s)

**Show:** `infra/terraform/`, the cloud row of the metrics table, and `make cloud-up` in the
Makefile. Use screenshots from the EKS runs on 2026-12-20 and 21 if you have them.

**Say:** "The same platform runs on AWS EKS. Terraform builds the VPC, cluster and IAM, and the
same Argo CD bootstrap installs everything: about 40 minutes from nothing to all apps healthy."

A live EKS run costs money and takes about 40 minutes plus 15 to tear down. Run it only if you
want fresh footage: `make cloud-up`, record, then `make cloud-down`.

## Scene 7: results and close (20 s)

**Show:** the metrics table in `docs/metrics.md`, then the ADR list, then the repo's README.

**Say:** "Measured on real runs: about five minutes from form to live service instead of 59 by
hand, fifteen manual steps removed, a bad release rolled back in under a minute, and every
template-made service passing the scorecard. Every decision is written down as an ADR. The code
is on GitHub; link below."

## Highlight cut for LinkedIn (60 to 75 s)

| Time | Clip | Caption |
|---|---|---|
| 0:00 | Scene 0 split screen | 59 minutes by hand. About 5 minutes with Anchorlane. |
| 0:08 | Scene 3: submit the form, steps finishing | One form: repo, CI, Keycloak client, dashboard, GitOps PR |
| 0:20 | Scene 3: CI run with Trivy and Cosign, then the GitOps PR merge | Scanned, signed, reviewed |
| 0:32 | Scene 3: `curl` to `/healthz` answering, Grafana dashboard | Live over HTTPS with metrics and logs |
| 0:42 | Scene 5: 500s, then the canary aborting | A bad release rolls back on its own in about a minute |
| 0:55 | Scene 7 metrics table, repo URL | Backstage, Argo CD, Kubernetes, Terraform. |

Post text, to adapt:

> I built Anchorlane, a self-hosted internal developer portal on Backstage.
>
> A developer fills one form and gets a running service: repo, CI with Trivy, SBOM and Cosign
> signing, a Keycloak client, a Grafana dashboard, and a GitOps deployment through Argo CD.
> Measured: about 5 minutes, against 59 minutes doing the same by hand.
>
> Bad releases roll back on their own as canaries, prod runs only signed images, and the whole
> platform comes up from one command, locally on kind or on AWS EKS with Terraform.
>
> Code, ADRs and measured results: https://github.com/anchor-lane/anchorlane
>
> #PlatformEngineering #Backstage #Kubernetes #ArgoCD #DevOps

## After recording

- Scene 5: revert the broken release again, so `product` dev is healthy:
  ```sh
  cd /tmp/products-api && git checkout main && git pull
  git checkout -b demo/revert-broken-release-2 && git revert --no-edit HEAD
  git push -u origin HEAD && gh pr create --fill
  ```
  Merge it. Check that the PR's commit really is the broken one before you revert (`git show HEAD`).
- Keep or remove the service `payments-api` that you created in scene 3.
