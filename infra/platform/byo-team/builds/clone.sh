# Fetches one commit of the source and prepares the workspace for the build. This container ends
# before the team's code runs.
set -eu
fail() { echo "error: $*" >&2; exit 1; }
inside() { # the real path of $1, if it stays in the repository
  real=$(realpath "$1" 2>/dev/null) || return 1
  case $real/ in /work/src/*) printf '%s' "$real" ;; *) return 1 ;; esac
}
plain() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed 's/\.git$//'; }
mkdir -p "$HOME" /work/src /work/dockerfile
case $REPO_URL in *@*) fail "the address of the source repository must not have a login in it" ;; esac
case $REPO_URL in https://*) ;; *) fail "the source repository needs an https address" ;; esac
case $BRANCH in -* | *..* | *[!A-Za-z0-9._/+-]*) fail "the branch name is not supported" ;; esac
case $TAG_SUFFIX in "" | -dev | -prod) ;; *) fail "the tag suffix must be -dev or -prod" ;; esac
case $KIND in service | frontend) ;; *) fail "kind must be service or frontend" ;; esac
# These hosts redirect the address without .git, and redirects are refused below.
case $REPO_URL in
  *.git) ;;
  https://github.com/* | https://gitlab.com/* | https://bitbucket.org/*) REPO_URL=$REPO_URL.git ;;
esac
export GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1
if [ -n "${GIT_PASSWORD:-}" ]; then
  # The login goes to the address it was stored for and nowhere else, also not after a redirect.
  [ "$(plain "$REPO_URL")" = "$(plain "${GIT_URL:-}")" ] || fail "the stored login is for another repository"
  basic=$(printf '%s:%s' "${GIT_USERNAME:-git}" "$GIT_PASSWORD" | base64 | tr -d '\r\n')
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.$REPO_URL.extraHeader" GIT_CONFIG_VALUE_0="Authorization: Basic $basic"
fi
cd /work/src
git init -q .
git -c http.followRedirects=false fetch -q --depth 1 --no-tags "$REPO_URL" "refs/heads/$BRANCH" ||
  fail "cannot read the branch $BRANCH of $REPO_URL"
git checkout -q --detach FETCH_HEAD
commit=$(git rev-parse HEAD)
rm -rf .git
context=$(inside "/work/src/$SOURCE_DIR") && [ -d "$context" ] || fail "the repository has no folder $SOURCE_DIR"
stack=
if [ -e "$context/Dockerfile" ] || [ -L "$context/Dockerfile" ]; then
  file=$(inside "$context/Dockerfile") && [ -f "$file" ] || fail "the Dockerfile leads out of the repository"
  cp "$file" /work/dockerfile/Dockerfile
elif [ "$KIND" = frontend ]; then
  [ -f "$context/package.json" ] || fail "a frontend needs a package.json or a Dockerfile in $SOURCE_DIR"
  stack=static-spa
elif [ -f "$context/package.json" ]; then stack=node-service
elif [ -f "$context/pyproject.toml" ] || [ -f "$context/requirements.txt" ]; then stack=python-service
else fail "Anchorlane has no standard Dockerfile for this repository. Add a Dockerfile to $SOURCE_DIR"; fi
if [ -n "$stack" ]; then
  cp "/files/$stack.Dockerfile" /work/dockerfile/Dockerfile
  cp "/files/$stack.dockerignore" /work/dockerfile/Dockerfile.dockerignore
fi
printf '%s' "$context" > /work/context
printf '%s' "$BUILD_ENV" > /work/build.env
printf '%s' "$commit" > /result/commit
printf '%s%s' "$(printf %.12s "$commit")" "$TAG_SUFFIX" > /result/tag
if [ -n "$stack" ]; then how="Anchorlane's Dockerfile for a $stack"; else how="its own Dockerfile"; fi
echo "Commit $commit of $REPO_URL, with $how"
