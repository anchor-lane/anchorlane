# Pushes the scanned image, to one of the team's registries only.
set -eu
fail() { echo "error: $*" >&2; exit 1; }
[ -s /result/passed ] || fail "the image was not scanned"
allowed=
for registry in $REGISTRIES; do
  case $IMAGE in "$registry"/*) allowed=yes ;; esac
done
[ -n "$allowed" ] || fail "$IMAGE is not in a registry of this team"
case $IMAGE in *@* | *..* | *[!a-z0-9._/:-]*) fail "$IMAGE is not the name of an image" ;; esac
tag=$(cat /result/tag)
crane push /result/image "$IMAGE:$tag" --image-refs /result/ref
ref=$(cat /result/ref)
[ "${ref##*@}" = "$(cat /result/passed)" ] || fail "the pushed image is not the scanned one"
printf '%s' "${ref##*@}" > /result/digest
echo "Pushed $IMAGE:$tag@${ref##*@}"
