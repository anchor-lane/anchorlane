# Sourced by scripts that need Helm charts. Pinned chart versions never change, so they are
# cached; downloads (GitHub release assets time out now and then) are retried.
ANCHOR_CHART_CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/anchor/charts
mkdir -p "$ANCHOR_CHART_CACHE"

# fetch_chart <repo-url> <chart> <version> : prints the path of the cached .tgz
fetch_chart() {
  local tgz="$ANCHOR_CHART_CACHE/$2-${3#v}.tgz" alt="$ANCHOR_CHART_CACHE/$2-$3.tgz" f i
  for f in "$tgz" "$alt"; do [[ -s $f ]] && { echo "$f"; return; }; done
  for i in 1 2 3 4; do
    if helm pull "$2" --repo "$1" --version "$3" -d "$ANCHOR_CHART_CACHE" >/dev/null 2>&1; then
      for f in "$tgz" "$alt"; do [[ -s $f ]] && { echo "$f"; return; }; done
    fi
    echo "    fetch $2 $3 failed (attempt $i), retrying" >&2; sleep $(( i * 5 ))
  done
  echo "    could not download $2 $3 from $1" >&2
  return 1
}
