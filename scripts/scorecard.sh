#!/usr/bin/env bash
# Grades every catalog component in a GitHub org on the design's scorecard (overview, "Stretch
# goals"): an owner, TechDocs, CI passing on the default branch, and no fixable CRITICAL CVE in
# what runs (the CI Trivy gate, re-run today against the image deployed in dev; libraries: their
# lockfile). Read-only. A first step towards a scorecards plugin.
#
#   scripts/scorecard.sh [org]        default org: anchor-lane
# Env: FORGE_GITOPS_REPO (default <org>/forge-gitops), FORGE_GHCR_PULL_TOKEN_FILE for private images.
# Needs: gh (logged in), yq, jq, trivy.
set -euo pipefail

ORG=${1:-anchor-lane}
GITOPS=${FORGE_GITOPS_REPO:-$ORG/forge-gitops}
TOKEN_FILE=${FORGE_GHCR_PULL_TOKEN_FILE:-${XDG_DATA_HOME:-$HOME/.local/share}/forge/ghcr-pull-token}
work=$(mktemp -d) && chmod 700 "$work"
trap 'rm -rf "$work"' EXIT

# Private images: Trivy reads registry credentials from the environment, never argv.
if [[ -f $TOKEN_FILE ]]; then
  export TRIVY_USERNAME=$ORG
  TRIVY_PASSWORD=$(tr -d '[:space:]' < "$TOKEN_FILE"); export TRIVY_PASSWORD
fi

file() { gh api "repos/$1/contents/$2" --jq .content 2>/dev/null | base64 -d 2>/dev/null; }
mark() { if [[ $1 == pass ]]; then printf 'yes'; else printf 'NO '; fi; }

printf '%-16s %-10s %-6s %-5s %-4s %-9s %s\n' REPO TYPE OWNER DOCS CI CVE SCORE
total=0 passing=0
for repo in $(gh repo list "$ORG" --limit 200 --no-archived --json name --jq '.[].name' | sort); do
  info=$(file "$ORG/$repo" catalog-info.yaml) || continue
  kind=$(yq -r 'select(.kind == "Component") | .kind' <<<"$info" | head -1)
  [[ $kind == Component ]] || continue
  name=$(yq -r 'select(.kind == "Component") | .metadata.name' <<<"$info" | head -1)
  type=$(yq -r 'select(.kind == "Component") | .spec.type' <<<"$info" | head -1)
  owner=$(yq -r 'select(.kind == "Component") | .spec.owner // ""' <<<"$info" | head -1)
  techdocs=$(yq -r 'select(.kind == "Component") | .metadata.annotations["backstage.io/techdocs-ref"] // ""' <<<"$info" | head -1)

  o=fail; [[ -n $owner && $owner != null ]] && o=pass
  d=fail; if [[ -n $techdocs ]] && file "$ORG/$repo" mkdocs.yml >/dev/null && file "$ORG/$repo" docs/index.md >/dev/null; then d=pass; fi
  branch=$(gh api "repos/$ORG/$repo" --jq .default_branch)
  ci_result=$(gh run list --repo "$ORG/$repo" --workflow ci --branch "$branch" --event push --limit 1 --json conclusion --jq '.[0].conclusion // "none"' 2>/dev/null || echo none)
  c=fail; [[ $ci_result == success ]] && c=pass

  # CVEs: the image dev runs (forge-gitops dev/<name>/values.yaml), or the repo's lockfile.
  v=fail; cve=""
  values=$(file "$GITOPS" "dev/$name/values.yaml" || true)
  if [[ -n $values ]]; then
    ref="$(yq -r .image.repository <<<"$values"):$(yq -r .image.tag <<<"$values")"
    target=(image "$ref")
  else
    gh repo clone "$ORG/$repo" "$work/$repo" -- --quiet --depth 1 >/dev/null 2>&1 || true
    target=(fs "$work/$repo")
  fi
  if [[ ${target[0]} == image || -d ${target[1]} ]] && trivy "${target[@]}" --quiet --scanners vuln --severity CRITICAL --format json \
      --output "$work/$repo.json" --exit-code 0 2>/dev/null; then
    fixable=$(jq '[.Results[]?.Vulnerabilities[]? | select(.FixedVersion != null and .FixedVersion != "")] | length' "$work/$repo.json")
    all=$(jq '[.Results[]?.Vulnerabilities[]?] | length' "$work/$repo.json")
    [[ $fixable == 0 ]] && v=pass
    cve="$fixable/$all"
  else
    cve="scan-err"
  fi

  score=0; for x in $o $d $c $v; do [[ $x == pass ]] && score=$((score + 1)); done
  total=$((total + 1)); (( score == 4 )) && passing=$((passing + 1))
  printf '%-16s %-10s %-6s %-5s %-4s %-9s %s/4\n' "$repo" "$type" "$(mark $o)" "$(mark $d)" "$(mark $c)" "$(mark $v) ${cve}" "$score"
done
echo
echo "$passing of $total components pass all four checks (CVE column: fixable/all CRITICAL)."
