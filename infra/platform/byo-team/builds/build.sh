# Builds the image into /work/image. This runs the team's code, so nothing here is secret, except an
# .npmrc that the team gave for exactly this step.
set -eu
# A fork bomb ends here and not at the limit of the node.
ulimit -u 8192 2>/dev/null || true
set -- --frontend dockerfile.v0 --progress plain \
  --local "context=$(cat /work/context)" --local dockerfile=/work/dockerfile \
  --secret id=build-env,src=/work/build.env \
  --output type=oci,tar=false,dest=/work/image
if [ -f /npm/.npmrc ]; then set -- "$@" --secret id=npmrc,src=/npm/.npmrc; fi
# For the team's own Dockerfile: ARG lines get the same values.
while IFS= read -r line || [ -n "$line" ]; do
  [ -z "$line" ] || set -- "$@" --opt "build-arg:$line"
done < /work/build.env
exec buildctl-daemonless.sh build "$@"
