# Takes a copy of the image that the build step cannot reach, and scans that. Everything after this
# uses the copy.
set -eu
fail() { echo "error: $*" >&2; exit 1; }
rm -rf /result/image /result/passed
[ -z "$(find /work/image ! -type f ! -type d)" ] || fail "the image has files that are not plain"
cp -R /work/image /result/image
cd /result/image
# Exactly one image. With several platforms, the scanner would look at one of them and a node could run
# another.
[ "$(grep -o '"digest"' index.json | wc -l)" = 1 ] || fail "the build must give exactly one image"
digest=$(sed -n 's/.*"digest" *: *"sha256:\([0-9a-f]\{64\}\)".*/\1/p' index.json)
manifest=blobs/sha256/${digest:-none}
[ -f "$manifest" ] || fail "the image is incomplete"
if grep -q '\\' "$manifest" || grep -q '"manifests"' "$manifest" || ! grep -q '"layers"' "$manifest"; then
  fail "the build must give an image for one platform"
fi
# Trivy's server remembers results by layer IDs that an image states about itself. The option without
# effect makes these results this build's own, so that nobody can leave a false one for others.
trivy image --input /result/image --server "$TRIVY_SERVER" --cache-dir /tmp/cache \
  --skip-files "/anchorlane-build-$BUILD_ID" --scanners vuln --severity CRITICAL --ignore-unfixed \
  --max-image-size 4GB --exit-code 1 --no-progress
printf 'sha256:%s' "$digest" > /result/passed
