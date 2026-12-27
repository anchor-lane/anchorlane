# Signs the digest and attaches the SBOM, with Anchorlane's key. No entry goes to the public log of
# Sigstore: it would publish the name of a private image. The signature names the team.
set -eu
ref=$IMAGE@$(cat /result/passed)
set -- --key /signing-key/cosign.key --yes --tlog-upload=false --use-signing-config=false --new-bundle-format=false
cosign sign "$@" -a "team=$TEAM" "$ref"
cosign attest "$@" --type spdxjson --predicate /result/sbom.json "$ref"
echo "Signed $ref"
