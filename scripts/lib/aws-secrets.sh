# Secrets Manager helpers for scripts/bootstrap.sh in cloud mode (ADR 0014). Sourced, not run.
#
# Each platform Secret is one Secrets Manager entry <prefix>/<namespace>/<name> holding a JSON
# object; External Secrets (infra/platform/aws) turns it into the Kubernetes Secret. Terraform
# creates the entries empty; these helpers write the values, so no value enters Terraform state.
#
# Values never reach argv or output: JSON is built by Python and handed to the AWS CLI as a
# file:// path inside a private temporary directory, removed straight after.
#
# Requires: ANCHOR_SECRETS_PREFIX, ANCHOR_AWS_REGION.

_sm_id() { printf '%s/%s/%s' "$ANCHOR_SECRETS_PREFIX" "$1" "$2"; }

# _sm_read <ns> <name> <file> : write the entry's JSON (or {} if it has no value yet) to <file>.
# Any other error (expired login, missing entry, no permission) stops the bootstrap, so an
# unreadable secret is never mistaken for an empty one and regenerated.
_sm_read() {
  local err
  if ! aws secretsmanager get-secret-value --region "$ANCHOR_AWS_REGION" --secret-id "$(_sm_id "$1" "$2")" \
      --query SecretString --output text > "$3" 2> "$3.err"; then
    err=$(cat "$3.err")
    if [[ $err == *ResourceNotFoundException* && $err == *AWSCURRENT* ]]; then
      echo '{}' > "$3"
    else
      echo "  cannot read $(_sm_id "$1" "$2"): $err" >&2
      return 1
    fi
  fi
}

# _sm_update <ns> <name> <mode> [args...] : read, change with Python, write back if changed.
#   mode ensure <key>...      add a random 24-character value for each missing key
#   mode merge  <patch.json>  set the keys of a JSON object
# Prints "changed" or "unchanged".
_sm_update() {
  local ns=$1 name=$2 mode=$3 dir result; shift 3
  dir=$(mktemp -d) && chmod 700 "$dir"
  _sm_read "$ns" "$name" "$dir/current.json" || { rm -rf "$dir"; return 1; }
  result=$(python3 -I - "$dir" "$mode" "$@" <<'PY'
import json, secrets, string, sys
d, mode, args = sys.argv[1], sys.argv[2], sys.argv[3:]
with open(f"{d}/current.json") as f:
    raw = f.read().strip()
cur = json.loads(raw) if raw else {}
new = dict(cur)
if mode == "ensure":
    alphabet = string.ascii_letters + string.digits
    for key in args:
        if not new.get(key):
            new[key] = "".join(secrets.choice(alphabet) for _ in range(24))
elif mode == "merge":
    with open(args[0]) as f:
        new.update(json.load(f))
else:
    sys.exit(f"unknown mode {mode}")
if new == cur:
    print("unchanged")
else:
    with open(f"{d}/new.json", "w") as f:
        json.dump(new, f)
    print("changed")
PY
  ) || { rm -rf "$dir"; return 1; }
  if [[ $result == changed ]]; then
    aws secretsmanager put-secret-value --region "$ANCHOR_AWS_REGION" --secret-id "$(_sm_id "$ns" "$name")" \
      --secret-string "file://$dir/new.json" > /dev/null || { rm -rf "$dir"; return 1; }
  fi
  rm -rf "$dir"
  echo "$result"
}

# sm_ensure_keys <ns> <name> <key>... : random values for missing keys; existing values are kept
sm_ensure_keys() {
  local r; r=$(_sm_update "$1" "$2" ensure "${@:3}") || return 1
  echo "  secretsmanager $(_sm_id "$1" "$2"): $r"
}

# sm_merge_file <ns> <name> <patch.json> : set keys from a JSON file (the caller deletes it)
sm_merge_file() {
  local r; r=$(_sm_update "$1" "$2" merge "$3") || return 1
  echo "  secretsmanager $(_sm_id "$1" "$2"): $r"
}

# sm_has_value <ns> <name> : true if the entry has a non-empty JSON object
sm_has_value() {
  local dir rc=1; dir=$(mktemp -d) && chmod 700 "$dir"
  if _sm_read "$1" "$2" "$dir/v.json"; then
    python3 -I -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])) else 1)' "$dir/v.json" && rc=0
  fi
  rm -rf "$dir"; return $rc
}

# es_sync <ns> <name> : ask External Secrets to refresh now, then wait (60 s at most)
# until the Kubernetes Secret reflects it. Prints nothing; returns 1 on timeout.
es_sync() {
  local ns=$1 name=$2 before i
  before=$(k -n "$ns" get externalsecret "$name" -o jsonpath='{.status.refreshTime}' 2>/dev/null || true)
  k -n "$ns" annotate externalsecret "$name" force-sync="$(date +%s)" --overwrite > /dev/null
  for i in $(seq 1 30); do
    [[ $(k -n "$ns" get externalsecret "$name" -o jsonpath='{.status.refreshTime}' 2>/dev/null) != "$before" ]] && return 0
    sleep 2
  done
  return 1
}
