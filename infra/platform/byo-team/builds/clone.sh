# Fetches one commit of the source and prepares the workspace for the build. The login is a header
# that Git sends to this repository only; this container ends before the team's code runs.
set -eu
fail() { echo "error: $*" >&2; exit 1; }
inside() { # the real path of $1, if it stays in the repository
  real=$(realpath "$1" 2>/dev/null) || return 1
  case $real/ in /work/src/*) printf '%s' "$real" ;; *) return 1 ;; esac
}
mkdir -p "$HOME" /work/src /work/dockerfile /work/out
case $REPO_URL in https://*) ;; *) fail "the source repository needs an https address" ;; esac
case $BRANCH in -* | *..* | *[!A-Za-z0-9._/+-]*) fail "the branch name is not supported" ;; esac
export GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1
if [ -n "${GIT_PASSWORD:-}" ]; then
  basic=$(printf '%s:%s' "${GIT_USERNAME:-git}" "$GIT_PASSWORD" | base64 | tr -d '\r\n')
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.$REPO_URL.extraHeader" GIT_CONFIG_VALUE_0="Authorization: Basic $basic"
fi
cd /work/src
git init -q .
git fetch -q --depth 1 --no-tags "$REPO_URL" "refs/heads/$BRANCH" || fail "cannot read the branch $BRANCH of $REPO_URL"
git checkout -q --detach FETCH_HEAD
commit=$(git rev-parse HEAD)
rm -rf .git
context=$(inside "/work/src/$SOURCE_DIR") && [ -d "$context" ] || fail "the repository has no folder $SOURCE_DIR"
if [ -n "$STACK" ]; then
  case $STACK in node-service | python-service | static-spa) ;; *) fail "there is no stack $STACK" ;; esac
  cp "/files/$STACK.Dockerfile" /work/dockerfile/Dockerfile
  cp "/files/$STACK.dockerignore" /work/dockerfile/Dockerfile.dockerignore
else
  file=$(inside "$context/$DOCKERFILE") && [ -f "$file" ] || fail "the repository has no $DOCKERFILE in $SOURCE_DIR"
  cp "$file" /work/dockerfile/Dockerfile
  if ignore=$(inside "$file.dockerignore") && [ -f "$ignore" ]; then cp "$ignore" /work/dockerfile/Dockerfile.dockerignore; fi
fi
printf '%s' "$context" > /work/context
printf '%s' "$BUILD_ENV" > /work/build.env
printf '%s' "$commit" > /work/out/commit
printf '%s%s' "$(printf %.12s "$commit")" "$TAG_SUFFIX" > /work/out/tag
echo "Commit $commit of $REPO_URL, ${STACK:-$DOCKERFILE}"
