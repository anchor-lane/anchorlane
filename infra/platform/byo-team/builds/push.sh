# Pushes the scanned image. The digest is computed from the files that were scanned.
set -eu
tag=$(cat /work/out/tag)
crane push /work/image "$IMAGE:$tag" --image-refs /work/ref
ref=$(cat /work/ref)
printf '%s' "${ref##*@}" > /work/out/digest
echo "Pushed $IMAGE:$tag@${ref##*@}"
