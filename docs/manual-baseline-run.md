# Manual baseline: run sheet

Use this with [manual-baseline.md](manual-baseline.md). It holds the commands to paste and the tables to fill in. You record the times yourself; the commands only print the clock and check the end state.

## Before you start

Paste this in a terminal and write the time down as step 0:

```bash
date -u +%T
```

Keep this terminal for the clock. Use a second terminal for the work itself.

## Steps

After each step, paste `date -u +%T` and write the time in the table. A pause is not part of the work: note its start and end in the pause log.

Each step's **Started** time is the **Done at** time of the step before it. Step 1 starts when step 0 is done. The Started and Done columns let you check that the times line up: each step's Started must equal the previous step's Done. If you pause during a step, that step looks longer here. Subtract the pause in the result calculation, and write the pause in the pause log.

| #   | Step                                                                  | Started (UTC) | Done at (UTC) | Notes                                    |
| --- | --------------------------------------------------------------------- | ------------- | ------------- | ---------------------------------------- |
| 0   | Start the clock                                                       |               | 03:30:11      |                                          |
| 1   | Create `anchor-lane/baseline-api` (public), protect `main`        | 03:30:11      | 03:31:10      |                                          |
| 2   | Copy the code from `products-api`; rename the service everywhere      | 03:31:48      | 03:34:03      |                                          |
| 3   | Check the `Dockerfile` and `.dockerignore`                            | 03:36:08      | 03:36:21      |                                          |
| 4   | Database schema and first migration                                   | 03:36:21      | 03:43:13      |                                          |
| 5   | Tests: health, metrics, 401 without a token; tests pass               | 03:43:13      | 03:44:09      |                                          |
| 6   | Helm chart `charts/baseline-api/`; `helm lint` and `kubeconform` pass | 03:44:09      | 03:45:05      |                                          |
| 7   | `ci.yml` and `promote.yml` at `ci-v2.2`                               | 03:47:58      | 03:48:40      |                                          |
| 8   | `catalog-info.yaml`                                                   | 03:49:40      | 03:50:41      |                                          |
| 9   | `docs/index.md`, `mkdocs.yml`, `README.md`                            | 03:53:59      | 03:55:38      |                                          |
| 10  | Commit, push, CI green on `main`                                      | 03:54:38      | 04:34:02      | 4204ecffe0ee42c973c8653cf1f830978e887805 |
| 11  | Keycloak client `baseline-api` and roles, granted to `team-orders`    | 05:19:48      | 05:24:29      |                                          |
| 12  | gitops: `dev/baseline-api/` files, pull request, merge          | 05:24:29      | 05:34:34      |                                          |
| 13  | Argo CD synced and healthy; `/healthz` returns 200                    | 05:34:34      | 05:40:50      |                                          |
| 14  | Grafana RED dashboard in folder `Services`                            | 05:40:50      | 05:43:43      |                                          |
| 15  | Catalog registration; TechDocs page builds                            | 05:46:49      | 05:48:03      |                                          |
| 16  | Stop the clock (only after the end-state checks below pass)           | 05:48:03      | 05:48:03      |                                          |

## Commands for each step

Run these in your work terminal. Each step starts with a `date -u +%T` in the clock terminal, which is step 0 for the first one.

Set up once:

```bash
mkdir -p ~/baseline-work && cd ~/baseline-work
export ORG=anchor-lane SVC=baseline-api
gh config set git_protocol ssh   # clones and pushes use your SSH key, not a password
```

### Step 1: create the repo

```bash
cd ~/baseline-work
gh repo create "$ORG/$SVC" --public --description "Manual baseline run" --clone
cd "$SVC" && git branch --show-current
```

Branch protection is applied in step 10, after the first commit. An empty repo has no pull request to merge, so the first push goes straight to `main`.

### Step 2: copy the code from products-api and rename it

```bash
cd ~/baseline-work
git clone --depth 1 https://github.com/$ORG/products-api.git src-products
rm -rf src-products/.git
cp -a src-products/. "$SVC"/
cd "$SVC"
mv charts/product charts/baseline-api
grep -rIl "product" . --exclude-dir=node_modules --exclude=pnpm-lock.yaml \
  | xargs sed -i 's/products-api/baseline-api/g; s/\bproduct\b/baseline-api/g'
grep -rIn "product" . --exclude-dir=node_modules --exclude=pnpm-lock.yaml || echo "no product names left"
```

Review the changes with `git diff --no-index ../src-products . | less`. Check that the package name, roles (`baseline-api:read`, `:write`), metrics labels and OpenAPI title all say `baseline-api`.

### Step 3: check the Dockerfile

```bash
cd ~/baseline-work/baseline-api
cat Dockerfile .dockerignore
grep -n "^FROM\|^USER" Dockerfile
```

Expect multi-stage builds, a non-root `USER`, and a pinned base image.

### Step 4: schema and first migration

The copied migration is named after products-api. Replace it with one generated for this service.

```bash
cd ~/baseline-work/baseline-api
rm -rf prisma/migrations/20261219000000_init
docker rm -f bl-pg 2>/dev/null
docker run -d --name bl-pg \
  -e POSTGRES_PASSWORD=dev \
  -e POSTGRES_DB=baseline \
  -p 55432:5432 \
  docker.io/library/postgres:16
pnpm install --frozen-lockfile
export DATABASE_URL="postgresql://postgres:dev@localhost:55432/baseline"
pnpm prisma migrate dev --name init
pnpm prisma migrate status
docker rm -f bl-pg
```

The database is only for this step. The tests in step 5 use an in-memory store.

### Step 5: tests

```bash
cd ~/baseline-work/baseline-api
pnpm install --frozen-lockfile
pnpm test
grep -n "healthz\|metrics\|401" test/app.test.ts
```

If there is no test for health, metrics or a 401 without a token, write one in `test/app.test.ts`before you mark this step.

### Step 6: Helm chart

```bash
cd ~/baseline-work/baseline-api
grep -n "^name" charts/baseline-api/Chart.yaml
helm lint charts/baseline-api
helm template baseline-api charts/baseline-api | kubeconform -strict -summary
```

Check that `values.yaml` has the host `baseline-api.dev.anchor.localtest.me` and the image `ghcr.io/anchor-lane/baseline-api`.

### Step 7: CI and promote workflows

```bash
cd ~/baseline-work/baseline-api
grep -n "uses:\|service-name" .github/workflows/ci.yml .github/workflows/promote.yml
```

Expect `@ci-v2.2` and `service-name: baseline-api` in both files.

### Step 8: catalog-info.yaml

```bash
cd ~/baseline-work/baseline-api
cat catalog-info.yaml
```

Check the name, owner (`team-orders`), and the annotations: Argo CD app `baseline-api-dev`, Grafana dashboard `baseline-api`, Kubernetes namespace `team-orders-dev`, and TechDocs ref.

### Step 9: docs

```bash
cd ~/baseline-work/baseline-api
grep -rIn "product" docs mkdocs.yml README.md || echo "no product names left"
```

Fix any hits, then check the TechDocs nav in `mkdocs.yml`.

### Step 10: commit, push, CI green on main

```bash
cd ~/baseline-work/baseline-api
git add -A
git commit -m "feat: initial commit"
git push -u origin HEAD:main
gh run list -R "$ORG/$SVC" --branch main --limit 3
gh run watch -R "$ORG/$SVC" "$(gh run list -R "$ORG/$SVC" --branch main --limit 1 --json databaseId --jq '.[0].databaseId')" --exit-status
```

The run must finish with `success`. Then record the commit hash for step 12:

```bash
git rev-parse HEAD
```

Apply branch protection now, after the first push. Write the rule to a file and send it:

```bash
cd ~/baseline-work
cat > ruleset.json <<'EOF'
{
  "name": "main protected",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false, "require_last_push_approval": false,
        "required_review_thread_resolution": false } },
    { "type": "required_linear_history" },
    { "type": "non_fast_forward" },
    { "type": "deletion" }
  ],
  "bypass_actors": []
}
EOF
gh api -X POST "repos/$ORG/$SVC/rulesets" --input ruleset.json --jq .id
```

### Step 11: Keycloak client and roles (by hand in the admin console)

Open `https://keycloak.anchor.localtest.me` and sign in as the admin. Find the admin secret in the `keycloak` namespace with `kubectl -n keycloak get secrets` and copy the value into the browser. Do not write it to a file or paste it into the terminal.

1. Realm `anchor` &gt; Clients &gt; Create client. Client ID `baseline-api`.
2. Compare the client's settings with the `product` client, and match them (client authentication, PKCE, audience mapper).
3. Valid redirect URIs: `https://baseline-api.dev.anchor.localtest.me/*`.
4. Client &gt; Roles: create `baseline-api:read` and `baseline-api:write`.
5. Groups &gt; `team-orders` &gt; Role mapping: assign both roles.

### Step 12: gitops entry and pull request

```bash
cd ~/baseline-work
git clone git@github.com:$ORG/gitops.git
cd gitops
git switch -c add-baseline-api
mkdir -p dev/baseline-api

cat > dev/baseline-api/config.yaml <<'EOF'
name: baseline-api
team: team-orders
repoURL: https://github.com/anchor-lane/baseline-api.git
chartPath: charts/baseline-api
targetRevision: main
EOF

TAG=$(git -C ~/baseline-work/baseline-api rev-parse HEAD)
cat > dev/baseline-api/values.yaml <<EOF
image:
  repository: ghcr.io/anchor-lane/baseline-api
  tag: $TAG
ingress:
  host: baseline-api.dev.anchor.localtest.me
oidc:
  issuerUrl: https://keycloak.anchor.localtest.me/realms/anchor
  audience: baseline-api
database:
  enabled: true
EOF

git add dev/baseline-api
git commit -m "feat: add baseline-api to dev"
git push -u origin add-baseline-api
gh pr create --title "Add baseline-api to dev" --body "Manual baseline run."
```

The image tag must be a `ghcr.io` image that CI built. The `$TAG` from the step 10 commit has one. Merge the pull request after you review it (step 12's "merge" in the table):

```bash
gh pr merge --squash --delete-branch
```

### Step 13: Argo CD synced, healthy, and answering

```bash
kubectl -n argocd get application baseline-api-dev -w
```

Wait for `Synced Healthy`, then stop with Ctrl-C. Check the health endpoint:

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 --cacert ~/.local/share/anchor/ca/ca.crt https://baseline-api.dev.anchor.localtest.me/healthz
```

Expect `200`.

### Step 14: Grafana RED dashboard

Build the dashboard JSON from the platform's template:

```bash
cd "$HOME/Development/Anchorlane Developer Portal"
sed -e 's/__ANCHOR_NAMESPACE__/team-orders-dev/g' \
    -e 's/__ANCHOR_SERVICE__/baseline-api/g' \
    -e 's/__ANCHOR_TITLE__/baseline-api (RED)/g' \
    observability/dashboards/red-service.json > ~/baseline-work/baseline-api-red.json
grep -c "__ANCHOR_" ~/baseline-work/baseline-api-red.json || true
```

The `grep -c` should print `0`. In Grafana, go to Dashboards &gt; New &gt; Import, upload `~/baseline-work/baseline-api-red.json`, and select the folder `Services`. Send a few requests to the service (`curl` the healthz URL five times) and check that the panels show data.

### Step 15: catalog registration and TechDocs

In the portal (`https://portal.anchor.localtest.me`): Create &gt; Register existing component, enter `https://github.com/anchor-lane/baseline-api/blob/main/catalog-info.yaml`, Analyze, then Import. Open the entity and check that the Docs tab shows the TechDocs page.

### Step 16: stop the clock

Run the end-state checks in the section below first. Then in the clock terminal:

```bash
date -u +%T
```

## Pauses

Breaks and interruptions are not counted. Write each one down.

| Pause started (UTC) | Resumed (UTC) | Reason              |
| ------------------- | ------------- | ------------------- |
| 04:00:58            | 04:34:02      | Going for breakfast |
| 04:34:02            | 05:19:48      | Away, nothing running |

## Mistakes

Write down each mistake and how you fixed it.

| Time (UTC) | What went wrong                                       | Fix              |
| ---------- | ----------------------------------------------------- | ---------------- |
| 03:40:28   | Image name missing (docker schema and data migration) | added image name |

## End-state checks

Run these before step 16. Each one should print the expected value.

```bash
# 1. Repo is public (expect: PUBLIC)
gh repo view anchor-lane/baseline-api --json visibility --jq .visibility

# 2. main requires a pull request (expect: true)
gh api repos/anchor-lane/baseline-api/rules/branches/main --jq 'any(.[]; .type == "pull_request")'

# 3. Latest CI run on main passed (expect: completed success)
gh run list -R anchor-lane/baseline-api --branch main --workflow ci.yml --limit 1 --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"'

# 4. Values file is on gitops main (expect: no error; the pull request is merged)
gh api repos/anchor-lane/gitops/contents/dev/baseline-api/values.yaml >/dev/null && echo found

# 5. Argo CD app is Synced and Healthy (expect: Synced Healthy)
kubectl -n argocd get application baseline-api-dev -o jsonpath='{.status.sync.status} {.status.health.status}'; echo

# 6. Health endpoint (expect: 200)
curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 --cacert ~/.local/share/anchor/ca/ca.crt https://baseline-api.dev.anchor.localtest.me/healthz
```

Confirm these in the browser. The commands above do not check them:

- Keycloak: client `baseline-api` and roles `baseline-api:read` and `:write`, granted to `team-orders` (step 11).
- Grafana: RED dashboard `baseline-api` in folder `Services` (step 14).
- Backstage: the catalog entry is there and its TechDocs page builds (step 15).

## Result

Only do this after step 16.

```text
Active time = step 16 time - step 0 time - total of the pauses
```

Calculate it with:

```bash
# Replace the four times (HH:MM:SS, UTC) with yours.
START=03:00:00; STOP=04:10:00; PAUSED_SECONDS=0
echo $(( $(date -u -d "1970-01-01 $STOP" +%s) - $(date -u -d "1970-01-01 $START" +%s) - PAUSED_SECONDS ))
```

`PAUSED_SECONDS` is the sum of the pauses in seconds. The result is the active time in seconds. Divide by 60 for minutes.

Add a row to [metrics.md](metrics.md), in the table next to "Manual setup of the same service (baseline)":

```text
| Manual setup of the same service (baseline) | | <active time> active, one timed run on <date>, kind, <n> mistake(s) | Timed by hand, [manual baseline](manual-baseline.md) |
```
