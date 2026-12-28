#!/usr/bin/env bash
# Offline checks for the platform manifests (no cluster needed). Run by `make lint`.
#   - helm lint on the in-repo charts, and helm lint + kubeconform on charts/anchor-app (one render
#     per charts/anchor-app/ci/*.yaml permutation) and infra/platform/byo-team (Bring Your Own, ADR 0018)
#   - the anchor-app values schema must reject invalid values
#   - render platform-apps for kind and for cloud mode (ADR 0014), then render every upstream chart
#     they reference with the exact values Argo CD will pass (catches unknown Traefik keys)
#   - render the lite profile (ADR 0021) the same way and assert what it drops and keeps
#   - kubeconform on everything (CRD-backed kinds without a schema are skipped)
#   - kubeconform on in-repo CRD-backed manifests against schemas made from the pinned charts' CRDs
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
KUBECONFORM=(kubeconform -strict -summary -ignore-missing-schemas
  -schema-location default
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json')

echo "==> helm lint"
helm lint --quiet "$ROOT/infra/bootstrap/platform-apps" "$ROOT/infra/platform/keycloak" "$ROOT/infra/platform/portal" \
  "$ROOT/infra/platform/aws"

echo "==> charts/anchor-app (shared BYO chart)"
APP_API=(--api-versions monitoring.coreos.com/v1 --api-versions monitoring.coreos.com/v1/ServiceMonitor
  --api-versions monitoring.coreos.com/v1/Probe)
for values in "$ROOT"/charts/anchor-app/ci/*.yaml; do
  v=$(basename "$values" .yaml)
  printf '  %s\n' "$v"
  helm lint --quiet "$ROOT/charts/anchor-app" -f "$values"
  helm template "app-$v" "$ROOT/charts/anchor-app" -f "$values" -n acme-dev "${APP_API[@]}" > "$OUT/anchor-app-$v.yaml"
  "${KUBECONFORM[@]}" "$OUT/anchor-app-$v.yaml" | sed 's/^/    /'
done
# CNPG: the database is a normal resource, never a hook (a hook would be recreated, wiping the
# volumes); the migration Job is a Sync hook (wave 0) with it, a PreSync hook without it.
python3 -I - "$OUT/anchor-app-cnpg.yaml" "$OUT/anchor-app-ingress-config-migration.yaml" <<'PY'
import sys, yaml
def ann(d): return d["metadata"].get("annotations", {})
cn = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
cluster = next(d for d in cn if d["kind"] == "Cluster")
assert "argocd.argoproj.io/hook" not in ann(cluster), "the CNPG Cluster must never be a hook"
assert ann(cluster)["argocd.argoproj.io/sync-options"] == "Prune=false,Delete=false"
assert ann(cluster)["argocd.argoproj.io/sync-wave"] == "-1"
assert ann(next(d for d in cn if d["kind"] == "Job"))["argocd.argoproj.io/hook"] == "Sync"
assert ann(next(d for d in cn if d["kind"] == "Rollout"))["argocd.argoproj.io/sync-wave"] == "1"
mg = [d for d in yaml.safe_load_all(open(sys.argv[2])) if d]
assert ann(next(d for d in mg if d["kind"] == "Job"))["argocd.argoproj.io/hook"] == "PreSync"
print("  anchor-app: CNPG Cluster is not a hook; migration is Sync (CNPG) or PreSync")
PY
# The schema is the contract: each of these must fail to render.
ok_values="$ROOT/charts/anchor-app/ci/service.yaml"
reject() { # reject <description> <helm --set args...>
  local what=$1; shift
  if helm template bad "$ROOT/charts/anchor-app" -f "$ok_values" "$@" >/dev/null 2>&1; then
    echo "schema accepted invalid values: $what" >&2; exit 1
  fi
  echo "  rejected: $what"
}
reject "unknown key" --set bogus=1
reject "unknown nested key" --set ingress.bogus=1
reject "kind" --set kind=daemon
reject "privileged port" --set port=80
reject "port as string" --set-string port=8080
reject "no image tag or digest" --set image.tag=
reject "bad digest" --set image.digest=sha256:abc
reject "reserved env name" --set env.PORT=1
reject "bad ingress host" --set ingress.host=Not_A_Host
reject "ingress path without slash" --set 'ingress.paths[0].path=api'
reject "config file under /tmp" --set 'configFiles[0].path=/tmp/x,configFiles[0].content=x'
reject "oidc enabled without issuer" --set oidc.enabled=true
reject "canary weight" --set rollout.canaryWeight=0
reject "static with database" --set kind=static --set database.cnpg.enabled=true

reject "ingress host outside <team>.<domain>" --set ingress.host=api.other.anchor.localtest.me
reject "ingress host that only ends like the team" --set ingress.host=api.notacme.anchor.localtest.me
reject "ingress host without team and domain" --set ingress.host=api.acme.anchor.localtest.me --set team= --set domain=
reject "tls clusterIssuer under team control" --set ingress.host=a.acme.anchor.localtest.me --set ingress.tls.clusterIssuer=evil
reject "prober under team control" --set probe.prober=evil:9115
reject "ghcr-pull in envFromSecret" --set 'envFromSecret={ghcr-pull}'
reject "ghcr-pull in imagePullSecrets" --set 'imagePullSecrets[0].name=ghcr-pull'
reject "analysis template" --set rollout.analysis.template=other
reject "analysis arg injection" --set 'rollout.analysis.args.rate-window=2m}) or vector(1'
reject "unknown analysis arg" --set rollout.analysis.args.bogus=1
reject ".. in configFiles path" --set 'configFiles[0].path=/etc/../root/x,configFiles[0].content=x'
reject ".. in writablePaths" --set 'writablePaths={/var/../etc}'
reject "reserved OIDC_ISSUER_URL" --set env.OIDC_ISSUER_URL=x
reject "reserved OIDC_AUDIENCE" --set env.OIDC_AUDIENCE=x
reject "team with double dash" --set team=a--b
reject "team starting with byo-" --set team=byo-a
if helm template ac--me "$ROOT/charts/anchor-app" -f "$ok_values" >/dev/null 2>&1; then
  echo "anchor-app accepted a release name with a double dash" >&2; exit 1
fi
echo "  rejected: release name with a double dash"
# An allowed host renders, and the Certificate always uses the platform issuer.
helm template x "$ROOT/charts/anchor-app" -f "$ok_values" --set ingress.host=acme.anchor.localtest.me \
  | grep -q 'name: anchor-local-ca' || { echo "Certificate must use anchor-local-ca" >&2; exit 1; }

echo "==> infra/platform/byo-team"
BYO_VALUES=(--set team=acme --set gitopsRepoURL=https://github.com/acme-corp/acme-gitops.git
  --set 'sourcePatterns={https://github.com/acme-corp/*}' --set 'registries={ghcr.io/acme-corp}')
for size in small medium large; do
  helm lint --quiet "$ROOT/infra/platform/byo-team" "${BYO_VALUES[@]}" --set quota=$size
  helm template acme "$ROOT/infra/platform/byo-team" "${BYO_VALUES[@]}" --set quota=$size > "$OUT/byo-team-$size.yaml"
  "${KUBECONFORM[@]}" "$OUT/byo-team-$size.yaml" | sed 's/^/  /'
done
# The portal may only get/create/update Secrets in <team>-dev and -prod (ADR 0017), and in -build read
# and update only the GitOps token (ADR 0029): assert exactly that.
python3 -I - "$OUT/byo-team-small.yaml" <<'PY'
import sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
assert not [d for d in docs if d["kind"] in ("ClusterRole", "ClusterRoleBinding")], "byo-team renders a cluster role"
roles = [d for d in docs if d["kind"] == "Role" and d["metadata"]["name"] == "anchor-portal-secrets"]
assert sorted(r["metadata"]["namespace"] for r in roles) == ["byo-acme-build", "byo-acme-dev", "byo-acme-prod"], "one Role per namespace"
secrets = {"apiGroups": [""], "resources": ["secrets"]}
for r in roles:
    want = [{**secrets, "verbs": ["get", "create", "update"]}]
    if r["metadata"]["namespace"] == "byo-acme-build":
        want = [{**secrets, "verbs": ["create"]}, {**secrets, "resourceNames": ["gitops-write", "source-logins", "registry-logins"], "verbs": ["get", "update"]}]
    assert r["rules"] == want, r["rules"]
project = next(d for d in docs if d["kind"] == "AppProject")["metadata"]["annotations"]
assert project["anchor.dev/gitops-repo-url"] == "https://github.com/acme-corp/acme-gitops.git", project
assert project["anchor.dev/registries"] == '["ghcr.io/acme-corp"]', project
print("  portal Roles: secrets get/create/update in dev and prod, only the three logins in build, no ClusterRole")
PY
# Builds (ADR 0030): the container that runs the team's code gets no credential, the account of a build
# may only report results, and a build reaches the internet but not the cluster.
python3 -I - "$OUT/byo-team-small.yaml" <<'PY'
import ipaddress, sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
get = lambda kind, name: next(d for d in docs if d["kind"] == kind and d["metadata"]["name"] == name)
assert get("Role", "anchor-build")["rules"] == [{"apiGroups": ["argoproj.io"], "resources": ["workflowtaskresults"], "verbs": ["create", "patch"]}]
assert get("Role", "anchor-portal-builds")["rules"] == [
    {"apiGroups": ["argoproj.io"], "resources": ["workflows"], "verbs": ["create", "get"]},
    {"apiGroups": [""], "resources": ["pods"], "verbs": ["list"]},
    {"apiGroups": [""], "resources": ["pods/log"], "verbs": ["get"]},
]
roles = {d["metadata"]["name"] for d in docs if d["kind"] == "Role"}
assert roles == {"anchor-build", "anchor-portal-builds", "anchor-portal-secrets"}, roles
spec = get("WorkflowTemplate", "anchor-build")["spec"]
assert spec["automountServiceAccountToken"] is False
template = spec["templates"][0]
volumes = {v["name"]: v for v in template["volumes"]}
steps = {c["name"]: c for c in template["containerSet"]["containers"]}
# What each step can read: (Secret, keys). Names of Secrets are fixed and keys are listed one by one.
def secrets(step):
    for m in step.get("volumeMounts", []):
        if "secret" in volumes[m["name"]]:
            v = volumes[m["name"]]["secret"]
            yield v["secretName"], tuple(i["key"] for i in v["items"])
    for e in step.get("env", []):
        if "valueFrom" in e:
            yield e["valueFrom"]["secretKeyRef"]["name"], (e["valueFrom"]["secretKeyRef"]["key"],)
login = lambda kind: "{{workflow.parameters.%s-login}}" % kind
got = {name: set(secrets(c)) for name, c in steps.items()}
assert got == {
    "clone": {("source-logins", (login("source") + "." + k,)) for k in ("url", "username", "password")},
    "build": {("npm-logins", (login("npm"),))},
    "scan": {("build-keys", ("trivy-token",))},
    "sbom": set(),
    "push": {("registry-logins", (login("registry"),))},
    "sign": {("registry-logins", (login("registry"),)), ("build-keys", ("cosign.key",)), ("build-keys", ("cosign-password",))},
    "main": set(),
}, got
assert "volumeMounts" not in template["containerSet"], "a volume that every step mounts"
mounts = {name: {m["name"] for m in c.get("volumeMounts", [])} for name, c in steps.items()}
assert "result" not in mounts["build"] and "build" == [n for n in steps if "work" in mounts[n]][1], mounts
assert all("work" not in mounts[n] for n in ("sbom", "push", "sign", "main")), "a step after the scan reads the build's own files"
order = ["clone", "build", "scan", "sbom", "push", "sign", "main"]
assert [c.get("dependencies", [None])[0] for c in map(steps.get, order)] == [None, *order[:-1]], "steps run in order"
for name, c in steps.items():
    assert "@sha256:" in c["image"], f"{name}: image without a digest"
    assert "{{" not in " ".join(c["command"] + c.get("args", [])), f"{name}: a parameter in a command"
    assert name == "build" or c["securityContext"]["capabilities"] == {"drop": ["ALL"]}, name
    assert "ephemeral-storage" in c["resources"]["limits"], f"{name}: no limit for the disk"
    # Kubernetes fills $(NAME) in a value from a variable before it.
    kinds = ["valueFrom" in e for e in c.get("env", [])]
    assert kinds == sorted(kinds), f"{name}: a secret variable comes before a parameter"
egress = get("NetworkPolicy", "anchor-build")["spec"]["egress"]
blocked = [ipaddress.ip_network(n) for r in egress for t in r.get("to", []) for n in t.get("ipBlock", {}).get("except", [])]
for address in ("10.96.0.1", "172.18.0.2", "192.168.1.1", "169.254.169.254"):
    assert any(ipaddress.ip_address(address) in n for n in blocked), address
print("  builds: no credential in the build step, steps in order, no parameter in a command, no way into the cluster")
PY
# Namespaces are byo-<team>-<env>; the team AppProject has no cluster-scoped kinds and only those
# destinations; applications are named <team>--<name>-<env>.
python3 -I - "$OUT/byo-team-small.yaml" <<'PY'
import sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
ns = sorted(d["metadata"]["name"] for d in docs if d["kind"] == "Namespace")
assert ns == ["byo-acme-build", "byo-acme-dev", "byo-acme-prod"], ns
for d in docs:
    if d["kind"] == "Namespace":
        assert d["metadata"]["labels"]["app.kubernetes.io/managed-by"] == "anchor-byo-team"
        assert d["metadata"]["labels"]["anchor.dev/team"] == "acme"
        assert d["metadata"]["annotations"]["anchor.dev/domain"]
    elif d["kind"] in ("ResourceQuota", "LimitRange", "NetworkPolicy", "Role", "RoleBinding", "ServiceAccount"):
        assert d["metadata"]["namespace"].startswith("byo-acme-"), (d["kind"], d["metadata"]["namespace"])
proj = next(d for d in docs if d["kind"] == "AppProject")
assert sorted(x["namespace"] for x in proj["spec"]["destinations"]) == ["byo-acme-dev", "byo-acme-prod"]
assert proj["spec"]["clusterResourceWhitelist"] == [], "team project must allow no cluster-scoped kinds"
appset = next(d for d in docs if d["kind"] == "ApplicationSet")
assert proj["metadata"]["name"] == "byo-acme", "team AppProject must be byo-<team>"
assert appset["spec"]["template"]["spec"]["project"] == "byo-acme"
bl = {(b["group"], b["kind"]) for b in proj["spec"]["namespaceResourceBlacklist"]}
for want in [("rbac.authorization.k8s.io", "Role"), ("rbac.authorization.k8s.io", "RoleBinding"), ("networking.k8s.io", "NetworkPolicy")]:
    assert want in bl, want
np = [d for d in docs if d["kind"] == "NetworkPolicy" and d["metadata"]["name"] == "anchor-cnpg-operator"]
assert len(np) == 3 and all(n["spec"]["ingress"][0]["ports"] == [{"protocol": "TCP", "port": 8000}] for n in np)
assert appset["spec"]["template"]["metadata"]["name"].startswith("acme--"), "Application names are <team>--<name>-<env>"
print("  byo-team: byo- namespaces, no cluster-scoped kinds, <team>-- application names")
PY
# bootstrap.sh merges ANCHOR_PLATFORM_VALUES into the generated values: one install key, both values.
printf 'install:\n  anchorConfigRepo: https://git.example/cfg.git\ncloud:\n  provider: aws\n' > "$OUT/platform-values.yaml"
python3 -I "$ROOT/scripts/lib/merge-values.py" "$OUT/platform-values.yaml" repoURL=r targetRevision=main domain=d install.anchorOrg=acme > "$OUT/merged.yaml"
python3 -I - "$OUT/merged.yaml" <<'PY'
import sys, yaml
v = yaml.safe_load(open(sys.argv[1]))
assert v["install"] == {"anchorOrg": "acme", "anchorConfigRepo": "https://git.example/cfg.git"} and v["cloud"] == {"provider": "aws"}, v
assert open(sys.argv[1]).read().count("install:") == 1
print("  merge-values: ANCHOR_PLATFORM_VALUES with install: merges into one key")
PY
# Names that a team cannot have: the portal, the chart, and the addresses and groups that the platform uses.
python3 -I - "$ROOT" <<'PY'
import json, re, subprocess, sys, yaml
root = sys.argv[1]
schema = json.load(open(f"{root}/infra/platform/byo-team/values.schema.json"))
chart = {n for rule in schema["properties"]["team"]["allOf"] for n in rule["not"].get("enum", [])}
code = open(f"{root}/portal/plugins/anchor-byo-node/src/teamFile.ts").read()
portal = set(re.findall(r"'([^']+)'", re.search(r"RESERVED_TEAMS = \[(.*?)\]", code, re.S).group(1)))
assert chart == portal, f"the lists differ: {sorted(chart ^ portal)}"
rendered = subprocess.run(["helm", "template", "p", f"{root}/infra/bootstrap/platform-apps"], check=True, capture_output=True, text=True).stdout
for name in ("keycloak", "portal"):
    rendered += subprocess.run(["helm", "template", name, f"{root}/infra/platform/{name}"], check=True, capture_output=True, text=True).stdout
hosts = {h.split(".")[-1] for h in re.findall(r"([a-z0-9.-]+)\.anchor\.localtest\.me", rendered)}
groups = {d["metadata"]["name"] for d in yaml.safe_load_all(open(f"{root}/portal/catalog/org.yaml")) if d and d["kind"] == "Group"}
missing = (hosts | groups | {"dev", "prod", "build"}) - chart
assert not missing, f"names that the platform uses and a team could take: {sorted(missing)}"
print(f"  reserved names: {len(chart)}, in the portal and the chart, with all hosts ({len(hosts)}) and groups")
PY
# Team files: names, unique repos, and each one must satisfy the chart schema.
python3 -I "$ROOT/scripts/lib/check-teams.py" "$ROOT/teams" "$OUT/teams"
for f in "$OUT"/teams/*.values.yaml; do
  helm template t "$ROOT/infra/platform/byo-team" -f "$f" >/dev/null
  echo "  team file ok: $(basename "$f" .values.yaml)"
done
mkdir -p "$OUT/badteams"
printf 'name: one\ngitopsRepoURL: https://github.com/a/r.git\n' > "$OUT/badteams/one.yaml"
printf 'name: two\ngitopsRepoURL: https://github.com/a/r.git\n' > "$OUT/badteams/two.yaml"
printf 'name: three\ngitopsRepoURL: https://github.com/a/s.git\n' > "$OUT/badteams/other.yaml"
if python3 -I "$ROOT/scripts/lib/check-teams.py" "$OUT/badteams" "$OUT/badteams-out" 2>/dev/null; then
  echo "check-teams accepted a duplicate gitopsRepoURL and a wrong file name" >&2; exit 1
fi
echo "  rejected: duplicate gitopsRepoURL, file name != team name"
for bad in "team=Bad_Name" "team=keycloak" "team=dev" "team=byo-acme" "team=ac--me" "quota=huge" "bogus=1" "gitopsRepoURL=ftp://x" \
  "gitopsRepoURL=https://github.com/acme/*" 'sourcePatterns={https://*}' 'sourcePatterns={https://github.com/*}' \
  'sourcePatterns={https://github.com/acme*/x}'; do
  if helm template bad "$ROOT/infra/platform/byo-team" "${BYO_VALUES[@]}" --set "$bad" >/dev/null 2>&1; then
    echo "byo-team schema accepted invalid values: $bad" >&2; exit 1
  fi
  echo "  rejected: $bad"
done

echo "==> infra/terraform: Pod Identity roles"
python3 -I - "$ROOT/infra/terraform/main.tf" <<'PY'
import re, sys
# Without trust_policy_conditions a role trusts every pod identity of the account. The offline
# test (make cloud-test) can't see this: its IAM policy documents are fake.
blocks = re.findall(r'^module "(\w+)" \{\n(.*?)^\}', open(sys.argv[1]).read(), re.S | re.M)
roles = {name: body for name, body in blocks if "eks-pod-identity/aws" in body}
assert roles, "no Pod Identity modules found"
for name, body in roles.items():
    assert re.search(r"^  trust_policy_conditions\s+= local\.pod_identity_trust\.\w+$", body, re.M), f"module {name} sets no trust_policy_conditions"
print(f"  {len(roles)} roles, each limited to one service account")
PY

echo "==> render platform-apps"
helm template platform "$ROOT/infra/bootstrap/platform-apps" > "$OUT/platform-apps.yaml"
# Cloud mode with placeholder IDs (the real ones come from Terraform outputs).
helm template platform "$ROOT/infra/bootstrap/platform-apps" \
  --set cloud.provider=aws,cloud.clusterName=anchor,cloud.region=us-east-1,cloud.vpcId=vpc-0123456789abcdef0 \
  --set-string 'cloud.ingress.subnets=subnet-a\,subnet-b,cloud.ingress.eipAllocations=eipalloc-a\,eipalloc-b' \
  --set 'cloud.ingress.sourceRanges={192.0.2.10/32}' \
  --set services.enabled=false,portal.image.repository=123456789012.dkr.ecr.us-east-1.amazonaws.com/anchor-portal \
  --set-string portal.image.tag=0123456789ab > "$OUT/platform-apps-aws.yaml"
# Lite profile (ADR 0021), merged the way bootstrap.sh merges it.
LITE="$ROOT/infra/bootstrap/profiles/lite.yaml"
python3 -I "$ROOT/scripts/lib/merge-values.py" --profile "$LITE" "" domain=anchor.localtest.me > "$OUT/lite-values.yaml"
helm template platform "$ROOT/infra/bootstrap/platform-apps" -f "$OUT/lite-values.yaml" > "$OUT/platform-apps-lite.yaml"
"${KUBECONFORM[@]}" "$OUT/platform-apps.yaml" "$OUT/platform-apps-aws.yaml" "$OUT/platform-apps-lite.yaml"

echo "==> lite profile"
printf 'logs:\n  enabled: true\n' > "$OUT/user-values.yaml"
python3 -I "$ROOT/scripts/lib/merge-values.py" --profile "$LITE" "$OUT/user-values.yaml" domain=d > "$OUT/lite-user.yaml"
python3 -I - "$OUT" <<'PY'
import sys, yaml
out = sys.argv[1]
def load(n):
    return {(d["kind"], d["metadata"]["name"]): d for d in yaml.safe_load_all(open(f"{out}/{n}")) if d}
full, lite = load("platform-apps.yaml"), load("platform-apps-lite.yaml")
gone = {("Application", "loki"), ("Application", "alloy")}
assert gone <= set(full) and set(full) - set(lite) == gone and not set(lite) - set(full), set(full) ^ set(lite)
for kept in ["kyverno", "kyverno-policies", "keycloak", "keycloak-operator", "kube-prometheus-stack", "portal"]:
    assert ("Application", kept) in lite, kept
for kept in ["services", "byo-teams"]:
    assert ("ApplicationSet", kept) in lite, kept
assert lite[("AppProject", "services")] == full[("AppProject", "services")]
files = lambda r: r[("ApplicationSet", "services")]["spec"]["generators"][0]["git"]["files"]
assert files(full) == [{"path": "*/*/config.yaml"}], files(full)
assert files(lite)[0] == {"path": "*/*/config.yaml"} and all(f["exclude"] for f in files(lite)[1:]) and len(files(lite)) > 1
grafana = lambda r: r[("Application", "kube-prometheus-stack")]["spec"]["source"]["helm"]["valuesObject"]["grafana"]
assert [s["name"] for s in grafana(full)["additionalDataSources"]] == ["Loki"]
assert "additionalDataSources" not in grafana(lite)
assert yaml.safe_load(open(f"{out}/lite-user.yaml"))["logs"]["enabled"] is True, "ANCHOR_PLATFORM_VALUES must win over the profile"
print("  lite: no loki/alloy; kyverno, keycloak, portal, golden paths and BYO kept; user values win")
PY
if ANCHOR_PROFILE=nope "$ROOT/scripts/bootstrap.sh" >/dev/null 2>&1 || make -s -C "$ROOT" help PROFILE=nope >/dev/null 2>&1; then
  echo "an unknown profile was accepted" >&2; exit 1
fi
echo "  rejected: unknown profile"

echo "==> render in-repo sources"
helm template keycloak "$ROOT/infra/platform/keycloak" > "$OUT/keycloak.yaml"
helm template portal "$ROOT/infra/platform/portal" -n portal > "$OUT/portal.yaml"
helm template aws "$ROOT/infra/platform/aws" > "$OUT/aws-platform.yaml"
python3 -I - "$OUT/platform-apps-lite.yaml" <<'PY' > "$OUT/keycloak-lite.values.yaml"
import sys, yaml
app = next(d for d in yaml.safe_load_all(open(sys.argv[1])) if d and d["kind"] == "Application" and d["metadata"]["name"] == "keycloak")
yaml.safe_dump(app["spec"]["source"]["helm"]["valuesObject"], sys.stdout)
PY
helm template keycloak "$ROOT/infra/platform/keycloak" -f "$OUT/keycloak-lite.values.yaml" > "$OUT/keycloak-lite.yaml"
grep -q 'JAVA_OPTS_KC_HEAP' "$OUT/keycloak-lite.yaml" || { echo "lite must set the Keycloak heap" >&2; exit 1; }
"${KUBECONFORM[@]}" "$OUT/keycloak.yaml" "$OUT/keycloak-lite.yaml" "$OUT/portal.yaml" "$ROOT/infra/platform/cert-manager"

echo "==> Grafana dashboards (observability/)"
kubectl kustomize "$ROOT/observability" > "$OUT/dashboards.yaml"
"${KUBECONFORM[@]}" "$OUT/dashboards.yaml"
# The sidecar finds dashboards by label, and Grafana's home page is one of the files.
python3 -I - "$OUT/dashboards.yaml" "$OUT/platform-apps.yaml" "$ROOT/charts/anchor-app/templates/_helpers.tpl" <<'PY'
import json, sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
cm = next(d for d in docs if d["kind"] == "ConfigMap")
assert cm["metadata"]["labels"]["grafana_dashboard"] == "1" and cm["metadata"]["namespace"] == "monitoring", cm["metadata"]
for name, text in cm["data"].items():
    assert json.loads(text)["uid"] == name.removesuffix(".json"), f"{name}: the uid must be the file name"
app = next(d for d in yaml.safe_load_all(open(sys.argv[2])) if d and d["kind"] == "Application" and d["metadata"]["name"] == "kube-prometheus-stack")
home = app["spec"]["source"]["helm"]["valuesObject"]["grafana"]["grafana.ini"]["dashboards"]["default_home_dashboard_path"]
assert home.rsplit("/", 1)[1] in cm["data"], f"home dashboard {home} is not in observability/"
print("  dashboards: label, uids and Grafana home page agree")
# The shared chart names the prober; a mismatch would leave every app without a health probe.
apps = {d["metadata"]["name"]: d for d in yaml.safe_load_all(open(sys.argv[2])) if d and d["kind"] == "Application"}
probe = apps["blackbox-exporter"]["spec"]
want = f'{probe["source"]["helm"]["valuesObject"]["fullnameOverride"]}.{probe["destination"]["namespace"]}.svc.cluster.local:9115'
assert want in open(sys.argv[3]).read(), f"charts/anchor-app does not probe through {want}"
assert probe["source"]["helm"]["valuesObject"]["networkPolicy"]["enabled"], "the prober must not be open to every namespace"
print("  probes: charts/anchor-app uses the deployed blackbox exporter")
PY

echo "==> render upstream charts with their Application values"
python3 -I - "$OUT" "$OUT/platform-apps.yaml" "$OUT/platform-apps-aws.yaml" "$OUT/platform-apps-lite.yaml" <<'EOF' > "$OUT/charts.tsv"
import sys, yaml, json, os
seen = {}
for path in sys.argv[2:]:
  for d in [d for d in yaml.safe_load_all(open(path)) if d and d.get("kind") == "Application"]:
    src = d["spec"]["source"]
    if "chart" not in src:
        continue
    # Cloud mode reuses most apps unchanged; render a chart again only if its values differ.
    key = json.dumps([src["chart"], src.get("helm", {})], sort_keys=True)
    if key in seen:
        continue
    seen[key] = True
    name = d["metadata"]["name"]
    if os.path.exists(os.path.join(sys.argv[1], f"{name}.values.yaml")):
        # same app, other values: cloud mode (traefik) or the lite profile
      name += "-lite" if path.endswith("-lite.yaml") else "-aws"
    values = os.path.join(sys.argv[1], f"{name}.values.yaml")
    with open(values, "w") as f:
        yaml.safe_dump(src.get("helm", {}).get("valuesObject", {}), f)
    print("\t".join([name, d["spec"]["destination"]["namespace"], src["repoURL"], src["chart"], str(src["targetRevision"]), values]))
EOF
# shellcheck source=lib/charts.sh
source "$(dirname "$0")/lib/charts.sh"

while IFS=$'\t' read -r name ns repo chart version values; do
  printf '  %-26s %s %s\n' "$name" "$chart" "$version"
  tgz=$(fetch_chart "$repo" "$chart" "$version")
  helm template "$name" "$tgz" -n "$ns" -f "$values" \
    --kube-version 1.37.0 --api-versions monitoring.coreos.com/v1 \
    --api-versions monitoring.coreos.com/v1/ServiceMonitor --api-versions monitoring.coreos.com/v1/PodMonitor \
    > "$OUT/$name.rendered.yaml"
  "${KUBECONFORM[@]}" "$OUT/$name.rendered.yaml" | sed 's/^/    /'
done < "$OUT/charts.tsv"

# Platform manifests for CRD-backed kinds (Kyverno policies, Argo Rollouts analysis, trust-manager
# Bundle) are checked against JSON schemas made from the CRDs of the pinned charts above, so they
# are validated against the exact API version Argo CD installs instead of being skipped.
echo "==> in-repo manifests against the pinned charts' CRDs"
python3 -I - "$OUT/schemas" "$OUT"/*.rendered.yaml <<'EOF'
import json, os, sys, yaml
out = sys.argv[1]

def strict(s):
    """openapi2jsonschema --strict: closed objects, int-or-string and nullable as JSON Schema."""
    if not isinstance(s, dict):
        return s
    s = dict(s)
    if "properties" in s:
        s["properties"] = {k: strict(v) for k, v in s["properties"].items()}
    for key in ("items", "additionalProperties", "not"):
        if isinstance(s.get(key), dict):
            s[key] = strict(s[key])
    for key in ("allOf", "anyOf", "oneOf"):
        if key in s:
            s[key] = [strict(x) for x in s[key]]
    if s.pop("x-kubernetes-int-or-string", False):
        s.pop("type", None)
        s["anyOf"] = [{"type": "integer"}, {"type": "string"}]
    if s.pop("nullable", False) and isinstance(s.get("type"), str):
        s["type"] = [s["type"], "null"]
    if ("properties" in s and "additionalProperties" not in s
            and not s.get("x-kubernetes-preserve-unknown-fields")):
        s["additionalProperties"] = False
    return s

# Some CRDs have a key "=", which PyYAML reads as the YAML 1.1 "value" tag.
yaml.SafeLoader.add_constructor("tag:yaml.org,2002:value", yaml.SafeLoader.construct_yaml_str)

count = 0
for path in sys.argv[2:]:
    for doc in yaml.safe_load_all(open(path)):
        if not doc or doc.get("kind") != "CustomResourceDefinition":
            continue
        spec = doc["spec"]
        for v in spec["versions"]:
            schema = v.get("schema", {}).get("openAPIV3Schema")
            if not schema:
                continue
            d = os.path.join(out, spec["group"])
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, f"{spec['names']['kind'].lower()}_{v['name']}.json"), "w") as f:
                json.dump(strict(schema), f)
            count += 1
print(f"  {count} CRD schemas from the rendered charts")
EOF
# No -ignore-missing-schemas here: every kind in these folders must have a schema.
kubeconform -strict -summary -schema-location default \
  -schema-location "$OUT/schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" \
  "$ROOT/infra/platform/kyverno" "$ROOT/infra/platform/rollouts" "$ROOT/infra/platform/trust" \
  "$ROOT/observability/alerts/byo-apps.yaml" "$OUT/aws-platform.yaml" | sed 's/^/    /'

# Golden-path "services" project must deny byo-* namespaces and RBAC/NetworkPolicy kinds.
python3 -I - "$OUT/platform-apps.yaml" "$ROOT/infra/platform/kyverno" <<'PY'
import glob, sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
proj = next(d for d in docs if d["kind"] == "AppProject" and d["metadata"]["name"] == "services")
assert {"server": "https://kubernetes.default.svc", "namespace": "!byo-*"} in proj["spec"]["destinations"], "services must deny byo-*"
bl = {(b["group"], b["kind"]) for b in proj["spec"]["namespaceResourceBlacklist"]}
for want in [("networking.k8s.io", "NetworkPolicy"), ("rbac.authorization.k8s.io", "Role"), ("rbac.authorization.k8s.io", "RoleBinding")]:
    assert want in bl, want
assert any(d["metadata"]["name"] == "byo-teams" for d in docs if d["kind"] == "ApplicationSet")
byoapp = next(d for d in docs if d["kind"] == "ApplicationSet" and d["metadata"]["name"] == "byo-teams")
assert byoapp["spec"]["template"]["spec"]["project"] == "default", "the platform byo-team Application must not run in a team project"
taken = {d["metadata"]["name"] for d in docs if d["kind"] == "AppProject"} | {"default"}
assert not any(t.startswith("byo-") for t in taken), "platform AppProjects must not use the byo- prefix"
kyv = [d for f in glob.glob(sys.argv[2] + "/*.yaml") for d in yaml.safe_load_all(open(f)) if d]
vap = next(d for d in kyv if d["kind"] == "ValidatingAdmissionPolicy" and d["metadata"]["name"] == "anchor-portal-secrets")
assert "system:serviceaccount:portal:anchor-portal" in vap["spec"]["matchConditions"][0]["expression"]
bind = next(d for d in kyv if d["kind"] == "ValidatingAdmissionPolicyBinding" and d["metadata"]["name"] == "anchor-portal-secrets")
assert bind["spec"]["validationActions"] == ["Deny"]
assert bind["spec"]["matchResources"]["namespaceSelector"]["matchLabels"] == {"app.kubernetes.io/managed-by": "anchor-byo-team"}
hosts = next(d for d in kyv if d["kind"] == "ValidatingPolicy" and d["metadata"]["name"] == "anchor-byo-hosts")
covered = {r for rule in hosts["spec"]["matchConstraints"]["resourceRules"] for r in rule["resources"]}
assert {"ingressroutes", "ingressroutetcps", "ingresses", "certificates", "httproutes", "tlsroutes"} <= covered, covered
assert any(d["kind"] == "ValidatingPolicy" and d["metadata"]["name"] == "anchor-byo-hosts" and d["spec"]["validationActions"] == ["Deny"] for d in kyv)
ghcr = next(d for d in kyv if d["metadata"]["name"] == "anchor-ghcr-pull")
assert any("anchor-byo-team" in c["expression"] for c in ghcr["spec"]["matchConditions"]), "ghcr-pull must skip byo namespaces"
print("  services project denies byo-*; portal VAP, anchor-byo-hosts and ghcr-pull exclusion present")
PY

# The portal has no ClusterRole(Binding). Its chart renders only the repository-credential Roles and
# the admission policies that limit them (ADR 0018, item 6; ADR 0020). Policy travels with the
# permissions: any Role granting secrets or configmaps writes must have a matching
# ValidatingAdmissionPolicy + Binding (same SA username, Fail, Deny, right namespace).
# No CEL evaluator is available offline, so expressions are checked structurally here; the API
# server compiles them on `kubectl apply --dry-run=server`.
python3 -I - "$OUT/portal.yaml" <<'PY'
import sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
assert not [d for d in docs if d["kind"] in ("ClusterRole", "ClusterRoleBinding")], "portal chart renders a cluster role"
user = "system:serviceaccount:portal:anchor-portal"
roles = {(d["metadata"].get("namespace", "portal"), d["metadata"]["name"]): d for d in docs if d["kind"] == "Role"}
assert sorted(roles) == [("argocd", "anchor-portal-repo-credentials"), ("portal", "anchor-portal-repo-credentials-index")], sorted(roles)
assert roles[("argocd", "anchor-portal-repo-credentials")]["rules"] == [
    {"apiGroups": [""], "resources": ["secrets"], "verbs": ["create", "update", "delete"]},
    {"apiGroups": ["argoproj.io"], "resources": ["appprojects"], "verbs": ["get", "list"]},
    {"apiGroups": ["argoproj.io"], "resources": ["applications"], "verbs": ["get"]},
    {"apiGroups": [""], "resources": ["configmaps"], "resourceNames": ["argocd-ssh-known-hosts-cm"], "verbs": ["get"]},
], roles[("argocd", "anchor-portal-repo-credentials")]["rules"]
assert roles[("portal", "anchor-portal-repo-credentials-index")]["rules"] == [
    {"apiGroups": [""], "resources": ["configmaps"], "verbs": ["get", "create", "update", "delete"]},
], roles[("portal", "anchor-portal-repo-credentials-index")]["rules"]
for r in roles.values():  # no other rule may touch secrets
    for rule in r["rules"]:
        if "secrets" in rule["resources"]:
            assert rule["verbs"] == ["create", "update", "delete"] and "resourceNames" not in rule, rule
bindings = [d for d in docs if d["kind"] == "RoleBinding"]
assert len(bindings) == 2
for b in bindings:
    assert b["subjects"] == [{"kind": "ServiceAccount", "name": "anchor-portal", "namespace": "portal"}], b["subjects"]

wave = lambda d: int(d["metadata"]["annotations"]["argocd.argoproj.io/sync-wave"])
vaps = {d["metadata"]["name"]: d for d in docs if d["kind"] == "ValidatingAdmissionPolicy"}
vbs = [d for d in docs if d["kind"] == "ValidatingAdmissionPolicyBinding"]

def policy_for(ns, resource):
    """The VAP+binding that covers the portal SA writing `resource` in namespace `ns`."""
    for b in vbs:
        v = vaps[b["spec"]["policyName"]]
        sp = v["spec"]
        rules = sp["matchConstraints"]["resourceRules"]
        if (sp["failurePolicy"] == "Fail" and b["spec"]["validationActions"] == ["Deny"]
                and [m["expression"] for m in sp["matchConditions"]] == [f"request.userInfo.username == '{user}'"]
                and b["spec"]["matchResources"] == {"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": ns}}}
                and len(rules) == 1 and rules[0]["resources"] == [resource]
                and rules[0]["operations"] == ["CREATE", "UPDATE", "DELETE"]):
            return v, b
    raise AssertionError(f"Role writes {resource} in {ns} without a matching VAP+binding (portal SA, Fail, Deny, namespace-bound)")

for (ns, name), r in roles.items():
    for resource in ("secrets", "configmaps"):
        if any(resource in rule["resources"] and set(rule["verbs"]) & {"create", "update", "patch", "delete"} for rule in r["rules"]):
            v, b = policy_for(ns, resource)
            assert wave(v) < wave(r) and wave(b) < wave(r), f"policy for {ns}/{name} must sync before its Role"
            assert wave(r) < wave(next(d for d in docs if d["kind"] == "Deployment")), "Roles must sync before the Deployment"

secret, _ = policy_for("argocd", "secrets")
exprs = " ".join(x["expression"] for x in secret["spec"]["validations"]) + " " + " ".join(x["expression"] for x in secret["spec"]["variables"])
for want in ["'repository'", "'anchor-secrets'", "anchor.dev/team", "startsWith('byo-')", "^anchor-repo-' + variables.team + '-", "[0-9a-f]{10}",
             "'type', 'url', 'project', 'username', 'password', 'sshPrivateKey'",
             "request.operation != 'UPDATE'", "oldObject.metadata.labels['anchor.dev/team'] == variables.team", "!('sshPrivateKey' in object.data)",
             "request.operation == 'DELETE' ? oldObject : object", "ownerReferences", "finalizers", "object.immutable == false",
             "anchor.dev/updated-at", "labels.size() == 3"]:
    assert want in exprs, want
assert "stringData" not in exprs
# Admission sees Secret data as base64 text and Kubernetes CEL has no decoder: string(data) would
# compare encoded text with plain text and refuse every Secret. Compare encoded prefixes instead,
# each covering whole 3-byte groups so it fixes the decoded prefix.
import base64
assert "string(object.data" not in exprs, "Secret data is base64 text in CEL; compare encoded values"
b64 = lambda s: base64.b64encode(s.encode()).decode()
assert b64("git") == "Z2l0" and "object.data['type'] == 'Z2l0'" in exprs
assert b64("byo")[:4] == "Ynlv" and b64("byo-x").startswith("YnlvL") and "object.data['project'].startsWith('YnlvL')" in exprs
for prefix, enc in (("https://", "aHR0cHM6Ly"), ("ssh://", "c3NoOi8v"), ("git@", "Z2l0Q")):
    assert b64(prefix + "x").startswith(enc), prefix
    assert f"object.data['url'].startsWith('{enc}')" in exprs, enc
assert not b64("file:///x").startswith(("aHR0cHM6Ly", "c3NoOi8v", "Z2l0Q"))
# every CREATE/UPDATE-only rule must be guarded: `object` is null on DELETE
for x in secret["spec"]["validations"]:
    e = x["expression"]
    if "object." in e.replace("oldObject.", "").replace("variables.obj.", ""):
        assert e.lstrip().startswith("request.operation == 'DELETE'") or e.lstrip().startswith("request.operation != 'UPDATE'"), f"unguarded object use: {e}"
idx, _ = policy_for("portal", "configmaps")
iexprs = " ".join(x["expression"] for x in idx["spec"]["validations"] + idx["spec"]["variables"])
for want in ["'anchor-secrets'", "'anchor-repo-credentials-' + variables.team", "anchor.dev/team", "request.operation != 'UPDATE'"]:
    assert want in iexprs, want
print("  portal RBAC: argocd secrets create/update/delete (no read), appprojects get/list, applications get, one ConfigMap get; per-team index ConfigMaps in portal")
print("  portal VAPs ship with the Roles: portal SA, Fail/Deny, argocd + portal namespaces, sync before Roles (structural check)")
PY
grep -q 'automountServiceAccountToken: true' "$OUT/portal.yaml" || { echo "portal must mount its API token" >&2; exit 1; }
echo "  portal: token mounted, no ClusterRole"

# The portal waits for the Keycloak realm before starting (Backstage discovers OIDC once, at startup).
python3 -I - "$OUT/portal.yaml" <<'PY'
import sys, yaml
dep = next(d for d in yaml.safe_load_all(open(sys.argv[1])) if d and d["kind"] == "Deployment")
init = {c["name"]: c for c in dep["spec"]["template"]["spec"]["initContainers"]}["wait-for-realm"]
env = {e["name"]: e["value"] for e in init["env"]}
assert env["OIDC_METADATA_URL"] == "https://keycloak.anchor.localtest.me/realms/anchor/.well-known/openid-configuration", env
assert env["NODE_EXTRA_CA_CERTS"] == "/etc/anchor-ca/ca.crt"
sc = init["securityContext"]
assert sc["readOnlyRootFilesystem"] and sc["allowPrivilegeEscalation"] is False and sc["capabilities"]["drop"] == ["ALL"], sc
assert dep["spec"]["template"]["spec"]["securityContext"]["runAsNonRoot"], "pod must be non-root"
assert init["resources"]["limits"] and "process.exit(1)" in init["args"][0], "init needs limits and a timeout"
print("  portal: wait-for-realm init container, hardened, targets the realm well-known URL")
PY
# The root Application (created by bootstrap.sh) must ignore Argo CD's runtime pre-delete finalizers.
python3 -I - "$ROOT/scripts/bootstrap.sh" <<'PY'
import re, sys, yaml
m = re.search(r"^kind: Application\n.*?^EOF$", open(sys.argv[1]).read(), re.S | re.M)
body = re.sub(r"^\$\(.*\)$", "", m.group(0).rsplit("\nEOF", 1)[0], flags=re.M)
body = body.replace("        $(printf", "        #")
doc = yaml.safe_load("\n".join(l for l in body.splitlines() if not l.lstrip().startswith("#")).replace("$ANCHOR_REPO_URL", "r").replace("$ANCHOR_REVISION", "main"))
ig = doc["spec"]["ignoreDifferences"]
assert ig[0]["group"] == "argoproj.io" and ig[0]["kind"] == "Application" and "pre-delete-finalizer.argocd.argoproj.io" in ig[0]["jqPathExpressions"][0], ig
assert "RespectIgnoreDifferences=true" in doc["spec"]["syncPolicy"]["syncOptions"]
assert doc["metadata"]["finalizers"] == ["resources-finalizer.argocd.argoproj.io/foreground"]
print("  root app: ignoreDifferences for pre-delete finalizers + RespectIgnoreDifferences")
PY

# The portal's GitOps repo and org follow the install config (docs/byo/design.md section 1).
helm template platform "$ROOT/infra/bootstrap/platform-apps" \
  --set install.anchorOrg=acme --set gitopsRepoURL=https://github.com/acme/acme-gitops.git > "$OUT/platform-acme.yaml"
helm template portal "$ROOT/infra/platform/portal" \
  --set gitopsRepoURL=https://github.com/acme/acme-gitops.git --set anchorOrg=acme > "$OUT/portal-acme.yaml"
python3 -I - "$OUT/platform-acme.yaml" "$OUT/portal-acme.yaml" "$ROOT/portal/app-config.production.yaml" <<'PY'
import sys, yaml
app = next(d for d in yaml.safe_load_all(open(sys.argv[1])) if d and d["kind"] == "Application" and d["metadata"]["name"] == "portal")
vo = app["spec"]["source"]["helm"]["valuesObject"]
assert vo["gitopsRepoURL"] == "https://github.com/acme/acme-gitops.git" and vo["anchorOrg"] == "acme", vo
dep = next(d for d in yaml.safe_load_all(open(sys.argv[2])) if d and d["kind"] == "Deployment")
env = {e["name"]: e.get("value") for e in dep["spec"]["template"]["spec"]["containers"][0]["env"]}
assert env["ANCHOR_GITOPS_REPO_URL"] == "github.com?owner=acme&repo=acme-gitops", env["ANCHOR_GITOPS_REPO_URL"]
assert env["ANCHOR_ORG"] == "acme", env["ANCHOR_ORG"]
assert "owner=anchor-lane" not in open(sys.argv[3]).read(), "production config must not hardcode the GitOps org"
print("  portal: GitOps repo and org come from install values (acme -> owner=acme&repo=acme-gitops)")
PY
if helm template bad "$ROOT/infra/platform/portal" --set gitopsRepoURL=git@github.com:acme/x.git >/dev/null 2>&1; then
  echo "portal chart must reject a gitopsRepoURL that is not https://<host>/<owner>/<repo>" >&2; exit 1
fi
echo "  portal: malformed gitopsRepoURL fails the render"

echo "==> templates check the target before they create a repository"
python3 -I - "$ROOT"/templates/*/template.yaml <<'PY'
import sys, yaml
# The owner allowlist lives in anchor:scaffolder:preflight, so it only protects templates that call
# it first, on the same repository that the later steps use.
for path in sys.argv[1:]:
    steps = yaml.safe_load(open(path))["spec"]["steps"]
    if not any(s["action"].startswith("publish:") for s in steps):
        continue
    # A read-only check may come before it, to work out which repository is needed, if any.
    if steps[0]["action"] == "anchor:byo:check-team":
        steps = steps[1:]
    first = steps[0]
    assert first["action"] == "anchor:scaffolder:preflight", f"{path}: preflight must be the first step"
    for s in steps:
        if s["action"].startswith("publish:"):
            assert s.get("if") == first.get("if"), f"{path}: a repository can be created without the preflight"
    urls = {s["input"]["repoUrl"].replace(" or undefined }}", " }}") for s in steps if "repoUrl" in s.get("input", {})}
    assert urls == {first["input"].get("repoUrl")}, f"{path}: steps use different repoUrl values: {urls}"
print(f"  {len(sys.argv) - 1} templates: preflight first, one repoUrl")
PY

echo "OK"
