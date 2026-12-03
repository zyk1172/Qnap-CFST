#!/usr/bin/env bash
set -euo pipefail

scratch=$(mktemp -d)
project="cfhost-recovery-$$"
compose=(docker compose -p "$project" -f deploy/qnap/compose-hosts-recovery.yaml -f "$scratch/override.yaml")
export CFHOST_IMAGE="${1:-cfhost:test}"
export CFHOST_HOSTS_DIR="$scratch/host-etc"
export CFHOST_DATA_DIR="$scratch/data"

mkdir "$CFHOST_HOSTS_DIR" "$CFHOST_DATA_DIR"
cat > "$scratch/override.yaml" <<EOF
services:
  cfhost:
    container_name: "$project"
    network_mode: none
    ports: !reset []
EOF

cleanup() {
  local result=$?
  if (( result != 0 )); then "${compose[@]}" logs --no-color || true; fi
  "${compose[@]}" down --timeout 15 || result=1
  rm -rf -- "$scratch"
  exit "$result"
}
trap cleanup EXIT

cat > "$CFHOST_DATA_DIR/config.json" <<'JSON'
{
  "autoApply": true,
  "autoRepair": false,
  "domains": [{"host": "recovery.example.test", "class": "latency", "mode": "http", "enabled": true}]
}
JSON
cat > "$CFHOST_DATA_DIR/state.json" <<'JSON'
{
  "hostsBackup": {"mappings": {"recovery.example.test": "192.0.2.10"}, "appliedAt": "2026-01-01T00:00:00Z"}
}
JSON

hosts="$CFHOST_HOSTS_DIR/hosts"

replace_hosts() {
  local previous_inode=
  if [[ -f "$hosts" ]]; then previous_inode=$(stat -c %i "$hosts"); fi
  printf '127.0.0.1 %s\r\n# original comment \377\n\n' "$1" > "$hosts.new"
  {
    cat "$hosts.new"
    printf '%s\n' '# >>> CFHOST MANAGED >>>' '192.0.2.10 recovery.example.test' '# <<< CFHOST MANAGED <<<'
  } > "$scratch/expected"
  mv "$hosts.new" "$hosts"
  replacement_inode=$(stat -c %i "$hosts")
  [[ "$replacement_inode" != "$previous_inode" ]]
}

verify_recovery() {
  local check
  for ((check = 0; check < 45; check++)); do
    if cmp -s "$scratch/expected" "$hosts" &&
       "${compose[@]}" exec -T cfhost wget -q -O /dev/null http://127.0.0.1:8080/healthz; then
      [[ $(stat -c %i "$hosts") == "$replacement_inode" ]]
      printf 'PASS %s\n' "$1"
      return
    fi
    sleep 1
  done
  printf 'Hosts recovery timed out: %s\n' "$1" >&2
  return 1
}

replace_hosts initial-start
"${compose[@]}" up -d --pull never
verify_recovery "first start with a regenerated Hosts file"
initial_container=$("${compose[@]}" ps -q cfhost)

"${compose[@]}" stop
replace_hosts after-recreation
"${compose[@]}" up -d --force-recreate --pull never
verify_recovery "recreated container restores rules from persistent data"
recreated_container=$("${compose[@]}" ps -q cfhost)
[[ "$initial_container" != "$recreated_container" ]]

"${compose[@]}" stop
replace_hosts after-nas-startup
"${compose[@]}" start
verify_recovery "existing container starts after a simulated NAS boot"
[[ "$recreated_container" == "$("${compose[@]}" ps -q cfhost)" ]]

replace_hosts while-running
verify_recovery "late NAS Hosts replacement while CFHost is running"
