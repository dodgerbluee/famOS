#!/bin/sh
# Volumes from earlier versions belong to root. Hand them over once, then run without root.
set -e
if [ "$(id -u)" = 0 ]; then
  database="${DATABASE_PATH:-./data/sandershome.db}" # As the server does.
  mkdir -p "$(dirname "$database")"
  # The data folder itself may be a link. Links inside it are not followed.
  data="$(readlink -f "$(dirname "$database")")"
  database="$data/$(basename "$database")"

  # Checked first: without the right to change user, root still needs to own the files.
  if ! su-exec app true 2>/dev/null; then
    echo "WARNING: this container may not change user (cap_drop?), so Horizon keeps running as root. Allow CHOWN, DAC_OVERRIDE, SETGID and SETUID, or set \"user:\" in compose." >&2
    exec /app/sandershome "$@"
  fi
  find "$data" ! -user app -exec chown -h app:app {} + 2>/dev/null || echo "WARNING: could not take ownership of everything in $data" >&2
  # shellcheck disable=SC2016 # The inner shell fills these in.
  if ! su-exec app sh -c '
    [ -r "$1" ] && [ -w "$1" ] && [ -x "$1" ] || exit 1
    for file in "$2" "$2-wal" "$2-shm" "$1/session-secret" "$1/encryption-key"; do
      [ ! -e "$file" ] || { [ -r "$file" ] && [ -w "$file" ]; } || exit 1
    done' check "$data" "$database"; then
    echo "WARNING: $data cannot be used without root, so Horizon keeps running as root. Give the folder to user 10001 to change that." >&2
    exec /app/sandershome "$@"
  fi
  exec su-exec app /app/sandershome "$@"
fi
exec /app/sandershome "$@"
