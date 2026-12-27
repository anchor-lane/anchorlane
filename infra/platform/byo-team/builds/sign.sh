# Signs the digest and attaches the SBOM, with Anchorlane's key. No entry goes to the public log of
# Sigstore: it would publish the name of a private image.
set -eu
ref=$IMAGE@$(cat /work/out/digest)
set -- --key /signing-key/cosign.key --yes --tlog-upload=false --use-signing-config=false --new-bundle-format=false
cosign sign "$@" "$ref"
cosign attest "$@" --type spdxjson --predicate /work/sbom.json "$ref"
echo "Signed $ref"
