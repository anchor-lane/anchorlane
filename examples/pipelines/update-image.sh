#!/bin/sh
# Proposes a new version of an app in the team's GitOps repository, from the team's own pipeline.
# It changes only `image.tag` in <env>/<app>/values.yaml, on a new branch, and opens a pull request
# (a merge request on GitLab). Hosts it does not know get the branch only.
#
# Needs sh, git 2.31 or later, curl, awk and base64. Settings come from the environment, so that no token is in a command:
#   GITOPS_REPO      https address of the GitOps repository (required)
#   APP              name of the app (required)
#   VERSION          new image tag, such as 1.4.2 (required)
#   GITOPS_TOKEN     token that can push and open pull requests in that repository only (required)
#   GITOPS_USERNAME  username for the token (default: right for GitHub, GitLab and Bitbucket)
#   APP_ENV          dev (default) or prod
#   GITOPS_HOST      github, gitlab, bitbucket or other (default: from the address)
#   GITOPS_API       address of the host's API (default: from the address)
#
# Do not run it with `sh -x` or GIT_TRACE_REDACT=0: both write the token to the log.
set -eu

fail() { echo "update-image: $*" >&2; exit 1; }
matches() { printf '%s' "$1" | LC_ALL=C grep -Eqx -- "$2"; }

: "${GITOPS_REPO:?}" "${APP:?}" "${VERSION:?}" "${GITOPS_TOKEN:?}"
APP_ENV=${APP_ENV:-dev}
# Everything that ends up in a path, a branch name or JSON is checked first. grep works by line, so
# line breaks are refused before that.
for value in "$GITOPS_REPO" "$APP" "$VERSION" "$APP_ENV" "$GITOPS_TOKEN" "${GITOPS_USERNAME:-}" "${GITOPS_API:-}"; do
  case $value in *'
'*) fail "a setting has a line break" ;; esac
done
matches "$APP" '[a-z][a-z0-9-]{1,38}[a-z0-9]' || fail "APP is not a valid name"
matches "$VERSION" '[A-Za-z0-9_][A-Za-z0-9._-]{0,127}' || fail "VERSION is not a valid image tag"
matches "$APP_ENV" 'dev|prod' || fail "APP_ENV must be dev or prod"
matches "$GITOPS_REPO" '(https://[A-Za-z0-9.:-]+|http://127\.0\.0\.1:[0-9]+)/[A-Za-z0-9._~/-]+' ||
  fail "GITOPS_REPO must be an https address without a login"
case $VERSION in latest | main | master | develop | dev | stable | edge)
  fail "VERSION must be fixed: a new image under the tag $VERSION is not deployed" ;;
esac

rest=${GITOPS_REPO#*://}
host=${rest%%/*}
path=${rest#*/}
path=${path%/}
path=${path%.git}
kind=${GITOPS_HOST:-}
if [ -z "$kind" ]; then
  case $host in
    github.com) kind=github ;;
    gitlab.com) kind=gitlab ;;
    bitbucket.org) kind=bitbucket ;;
    *) kind=other ;;
  esac
fi
case $kind in
  github) user=x-access-token api=https://$host/api/v3 ;;
  gitlab) user=oauth2 api=https://$host/api/v4 ;;
  bitbucket) user=x-token-auth api=https://api.bitbucket.org/2.0 ;;
  other) user=git api= ;;
  *) fail "GITOPS_HOST must be github, gitlab, bitbucket or other" ;;
esac
[ "$host" != github.com ] || api=https://api.github.com
api=${GITOPS_API:-$api}
[ -z "$api" ] || matches "$api" '(https://[A-Za-z0-9.:-]+|http://127\.0\.0\.1:[0-9]+)(/[A-Za-z0-9._~/-]*)?' ||
  fail "GITOPS_API must be an https address"
GITOPS_USERNAME=${GITOPS_USERNAME:-$user}
# GitLab redirects the address without .git, and redirects are refused below.
[ "$kind" = other ] || GITOPS_REPO=${GITOPS_REPO%%://*}://$host/$path.git

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM

# The login is a header that Git sends to this repository's address only. It is in the environment, so
# it is in no argument and no file, and nothing else that Git contacts can ask for it.
basic=$(printf '%s:%s' "$GITOPS_USERNAME" "$GITOPS_TOKEN" | base64 | tr -d '\r\n')
gitops() {
  GIT_CONFIG_COUNT=4 \
  GIT_CONFIG_KEY_0="http.$GITOPS_REPO.extraHeader" GIT_CONFIG_VALUE_0="Authorization: Basic $basic" \
  GIT_CONFIG_KEY_1=credential.helper GIT_CONFIG_VALUE_1= \
  GIT_CONFIG_KEY_2=http.followRedirects GIT_CONFIG_VALUE_2=false \
  GIT_CONFIG_KEY_3=core.symlinks GIT_CONFIG_VALUE_3=false \
    git "$@"
}
# Never ask for a login, and do not fetch files from an address that the repository names.
unset GIT_ASKPASS SSH_ASKPASS
export GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1

gitops clone --quiet --depth 1 "$GITOPS_REPO" "$work/repo" || fail "cannot read the GitOps repository"
cd "$work/repo"
base=$(git symbolic-ref --short HEAD)
matches "$base" '[A-Za-z0-9._/-]+' || fail "the default branch has an unusual name"
file=$APP_ENV/$APP/values.yaml
# Links are files here (core.symlinks above), so this path is inside the repository.
[ -f "$file" ] || fail "$file does not exist: register the app in the portal first"

# Replaces the value of `tag:` directly under the top-level `image:`. Everything else stays.
awk -v version="$VERSION" '
  /^image:[ \t]*(#.*)?$/ { inside = 1; print; next }
  /^[^ \t#]/ { inside = 0 }
  inside && !done && match($0, /^[ \t]+tag:[ \t]*/) {
    start = substr($0, 1, RLENGTH)
    if (start !~ /[ \t]$/) start = start " "
    rest = substr($0, RLENGTH + 1)
    comment = match(rest, /[ \t]+#.*$/) ? substr(rest, RSTART) : ""
    print start "\"" version "\"" comment
    done = 1
    next
  }
  inside && /^[ \t]+digest:/ { digest = 1 }
  { print }
  END { if (digest) exit 4; if (!done) exit 3 }
' "$file" > "$work/values.yaml" || case $? in
  4) fail "$file pins image.digest, which is used before the version. Remove it, or use the portal" ;;
  *) fail "$file has no image.tag on a line of its own" ;;
esac

old=$(awk '/^image:/ { i = 1; next } /^[^ \t#]/ { i = 0 } i && /^[ \t]+tag:/ { sub(/^[ \t]+tag:[ \t]*/, ""); sub(/[ \t]+#.*$/, ""); gsub(/["\047]/, ""); print; exit }' "$file")
if [ "$old" = "$VERSION" ]; then
  echo "$APP already has version $VERSION in $APP_ENV"
  exit 0
fi
cat "$work/values.yaml" > "$file"

branch=update-$APP-$APP_ENV-$VERSION
if [ -n "$(gitops ls-remote --heads origin "refs/heads/$branch")" ]; then
  echo "The branch $branch exists: version $VERSION is already proposed"
  exit 0
fi
title="Update $APP to $VERSION in $APP_ENV"
git checkout --quiet -b "$branch"
git -c user.name=pipeline -c user.email=pipeline@users.noreply.invalid \
  commit --quiet -m "feat($APP_ENV): update $APP to $VERSION" -- "$file"
gitops push --quiet origin "HEAD:refs/heads/$branch" || fail "the GitOps repository refused the push"
echo "Pushed the branch $branch"

body="Changes the version of **$APP** in $APP_ENV. Merging this deploys it. Opened by the pipeline of the app."
case $kind in
  github)
    url=$api/repos/$path/pulls
    json="{\"title\":\"$title\",\"head\":\"$branch\",\"base\":\"$base\",\"body\":\"$body\"}" ;;
  gitlab)
    url=$api/projects/$(printf '%s' "$path" | sed 's|/|%2F|g')/merge_requests
    json="{\"title\":\"$title\",\"source_branch\":\"$branch\",\"target_branch\":\"$base\",\"description\":\"$body\",\"remove_source_branch\":true}" ;;
  bitbucket)
    url=$api/repositories/$path/pullrequests
    json="{\"title\":\"$title\",\"source\":{\"branch\":{\"name\":\"$branch\"}},\"destination\":{\"branch\":{\"name\":\"$base\"}},\"description\":\"$body\",\"close_source_branch\":true}" ;;
  other)
    echo "Merge it to deploy version $VERSION"
    exit 0 ;;
esac
# curl reads the token from a file that only this user can read.
printf 'header = "Authorization: Bearer %s"\n' "$(printf '%s' "$GITOPS_TOKEN" | sed 's/[\\"]/\\&/g')" > "$work/curl"
status=$(curl --silent --max-time 30 --config "$work/curl" --header 'Content-Type: application/json' \
  --data "$json" --output "$work/answer" --write-out '%{http_code}' "$url") || status=000
case $status in
  2??) echo "Opened a pull request: $title" ;;
  *)
    # Without the branch the pipeline can simply run again.
    gitops push --quiet origin ":refs/heads/$branch" || echo "Delete the branch $branch by hand" >&2
    fail "the host did not open the pull request (HTTP $status)" ;;
esac
