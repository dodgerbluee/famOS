#!/bin/sh
# Data from earlier versions belongs to root. Hand over the files Horizon writes, by
# name, then run without root. People keep other things in this folder too (a compose
# file, .env, another container's data), and those never change owner.
# Keep the lists under "What Horizon writes" in step with the server.
set -e
app_user=app
run() { exec /app/famos "$@"; }

as_app() { su-exec "$app_user" "$@"; }
warn() { echo "WARNING: $*" >&2; }

# own_files DIR NAME...: root's regular files with these names, directly in DIR.
# Links are not followed, and a PostgreSQL folder is never entered.
own_files() {
  dir=$1; shift
  if [ -L "$dir" ] || [ ! -d "$dir" ] || [ -e "$dir/PG_VERSION" ]; then return 0; fi
  for pattern; do # Not "name": the script keeps the name of the database there.
    find "$dir" -xdev -mindepth 1 -maxdepth 1 -type f -user 0 -name "$pattern" \
      -exec chown -h "$app_user:$app_user" {} + 2>/dev/null || true
  done
}
# own_folder DIR NAME...: a subfolder Horizon itself made, and its files.
own_folder() {
  if [ -L "$1" ] || [ ! -d "$1" ] || [ -e "$1/PG_VERSION" ]; then return 0; fi
  find "$1" -xdev -maxdepth 0 -user 0 -exec chown -h "$app_user:$app_user" {} + 2>/dev/null || true
  own_files "$@"
}
# A test file is the only sure check: a read-only disk still looks writable to root.
can_write() {
  # shellcheck disable=SC2016 # The inner shell fills these in.
  as_app sh -c '[ -r "$1" ] && f=$(mktemp "$1/.write-XXXXXX") && rm -f "$f"' sh "$1" 2>/dev/null
}

[ "$(id -u)" = 0 ] || run "$@"

database="${DATABASE_PATH:-./data/famos.db}" # As the server does.
mkdir -p "$(dirname "$database")"
data=$(readlink -f "$(dirname "$database")") # The data folder itself may be a link.
name=$(basename "$database")
# A database from before it was called famos keeps its name. The server does the same.
if [ "$name" = famos.db ] && [ ! -e "$data/famos.db" ] && [ -f "$data/sandershome.db" ]; then name=sandershome.db; fi

# Asked before anything changes owner: under cap_drop ALL, root needs to keep the files.
if ! as_app true 2>/dev/null; then
  warn "this container may not change user (cap_drop?), so Horizon keeps running as root. Allow CHOWN, DAC_OVERRIDE, SETGID and SETUID, or set \"user:\" in compose."
  run "$@"
fi

# --- What Horizon writes ---
can_write "$data" || chown -h "$app_user:$app_user" "$data" 2>/dev/null || true
own_files "$data" "$name" "$name-wal" "$name-shm" "$name-journal" "$name.before-v*" "$name.clearing*" \
  session-secret encryption-key encryption-key.unfinished
own_folder "$data/backups" 'daily-*.db*' 'famos-*.db*' 'sandershome-*.db*'
own_folder "$data/uploads" '????????-????-????-????-????????????.*' '.upload-*'
own_folder "$data/uploads/removed" '????????-????-????-????-????????????.*'
# ---------------------------

for dir in "$data" "$data/backups" "$data/uploads" "$data/uploads/removed"; do
  if [ -d "$dir" ] && ! can_write "$dir"; then
    warn "$dir cannot be used without root, so Horizon keeps running as root. Give that folder and Horizon's files in it to user 10001 to change that."
    run "$@"
  fi
done
for file in "$data/$name" "$data/$name-wal" "$data/$name-shm" "$data/session-secret" "$data/encryption-key"; do
  # shellcheck disable=SC2016
  if [ -e "$file" ] && ! as_app sh -c '[ -r "$1" ] && : >>"$1"' sh "$file" 2>/dev/null; then
    warn "$file cannot be used without root, so Horizon keeps running as root. Give that file to user 10001 to change that."
    run "$@"
  fi
done
exec su-exec "$app_user" /app/famos "$@"
