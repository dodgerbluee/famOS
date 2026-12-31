#!/bin/sh
# Volumes from earlier versions belong to root. Hand them over once, then run without root.
set -e
if [ "$(id -u)" = 0 ]; then
  data="$(dirname "${DATABASE_PATH:-/data/sandershome.db}")"
  mkdir -p "$data"
  # Not everything mounted here may allow a change of owner, so let the app report what it cannot open.
  find "$data" ! -user app -exec chown app:app {} + || echo "Could not take ownership of everything in $data" >&2
  exec su-exec app "$0" "$@"
fi
exec /app/sandershome "$@"
