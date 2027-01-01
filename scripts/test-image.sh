#!/bin/bash
# Starts an image in every setup that must keep working, with an empty volume and one
# that root owns, and checks that it answers, as which user, and what it warns about.
#   docker build -t horizon:test . && scripts/test-image.sh horizon:test [port]
set -euo pipefail
image=$1 port=${2:-18080} name=horizon-image-test-$$ failed=0

clean() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" "$name-copies" >/dev/null 2>&1 || true
}
trap clean EXIT

in_volume() { docker run --rm --user root --entrypoint sh -v "$name:/data" "$image" -c "$1"; }
start() { docker run -d --name "$name" -p "127.0.0.1:$port:8080" -e OLLAMA_URL=http://127.0.0.1:1 -v "$name:/data" "$@" >/dev/null; }
answers() { for _ in $(seq 60); do curl -fs -m 2 "http://127.0.0.1:$port/healthz" >/dev/null && return; sleep 0.5; done; return 1; }

# prepare empty|root: a new volume, or one with a database where root owns everything.
prepare() {
  clean
  docker volume create "$name" >/dev/null
  [ "$1" = empty ] && return
  start "$image"; answers; docker stop "$name" >/dev/null; docker rm "$name" >/dev/null
  # People keep other things in the folder too: a compose file, another container's data.
  in_volume 'mkdir -p /data/uploads/removed /data/backups; touch /data/uploads/11111111-1111-1111-1111-111111111111.jpg /data/backups/daily-2026-01-01.db
    chown -R 0:0 /data; ln -s /etc/passwd /data/link; ln -s /etc/group /data/session-secret.link
    echo "services: {}" > /data/docker-compose.yml; mkdir -m 700 /data/postgres; echo 17 > /data/postgres/PG_VERSION; chown -R 999:999 /data/postgres'
}

# others_kept: what is not Horizon's keeps its owner and rights.
others_kept() {
  [ "$(in_volume 'stat -c "%u %a" /data/docker-compose.yml /data/postgres /data/postgres/PG_VERSION' | tr '\n' ' ')" = "0 644 999 700 999 644 " ] || { failed=1; echo "FAILED: changed the owner of other files"; }
}

# check NAME USER WARNINGS
check() {
  local user=- warnings=- result=ok
  if answers; then
    # shellcheck disable=SC2016
    user=$(docker exec "$name" sh -c 'awk "/^Uid/ {print \$2}" "/proc/$(pidof famos | cut -d" " -f1)/status"')
    warnings=$(docker logs "$name" 2>&1 | grep -c '^WARNING' || true)
  fi
  docker exec "$name" ./famos backup >/dev/null || result=FAILED
  [ "$user" = "$2" ] && [ "$warnings" = "$3" ] || result=FAILED
  [ $result = ok ] || { failed=1; docker logs "$name" 2>&1 | tail -5; }
  echo "$result: $1 (user $user, $warnings warnings)"
}

for volume in empty root; do
  prepare $volume; start "$image"; check "$volume volume" 10001 0
  [ "$(docker exec "$name" stat -c %u /etc/passwd)" = 0 ] || { failed=1; echo "FAILED: followed a link"; }
  if [ $volume = root ]; then
    others_kept
    [ -z "$(in_volume 'find /data/uploads /data/backups /data/*.db* /data/encryption-key /data/session-secret ! -user app')" ] || { failed=1; echo "FAILED: left files of Horizon with root"; }
  fi
  prepare $volume; start --cap-drop ALL "$image"; check "$volume volume, cap_drop ALL" 0 1
  [ $volume = empty ] || others_kept
  prepare $volume; start --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add SETGID --cap-add SETUID "$image"
  check "$volume volume, cap_drop ALL and the cap_add of the README" 10001 0
  prepare $volume; start --cap-drop CHOWN "$image"; check "$volume volume, chown refused" 0 1
  prepare $volume; in_volume 'mkdir -p /data/backups && chown -hR 1000:1000 /data' # As in the README. Docker resets the owner of a volume that stays empty.
  start --user 1000:1000 "$image"; check "$volume volume, user 1000 after the chown of the README" 1000 0
done

# A folder that someone else owns and everyone may write to keeps its owner, and a
# command that root runs in it leaves nothing the server cannot open.
prepare empty; in_volume 'touch /data/mine; chown -R 1000:1000 /data; chmod 777 /data'; start "$image"
check "a shared folder of user 1000" 10001 0
[ "$(docker exec "$name" stat -c %u /data /data/mine | tr '\n' ' ')" = "1000 1000 " ] || { failed=1; echo "FAILED: took over a shared folder"; }
docker restart "$name" >/dev/null; check "a shared folder of user 1000, again" 10001 0

# Files that are neither root's nor open to Horizon keep their owner, and the server keeps
# the rights it needs to read them.
for file in famos.db encryption-key session-secret; do
  prepare root; in_volume "chown 1000:1000 /data/$file; chmod 600 /data/$file"; start "$image"
  check "$file of user 1000, mode 600" 0 1
  docker logs "$name" 2>&1 | grep -q "^WARNING: /data/$file cannot be used" || { failed=1; echo "FAILED: the warning does not name $file"; }
  [ "$(in_volume "stat -c '%u %a' /data/$file")" = "1000 600" ] || { failed=1; echo "FAILED: changed $file"; }
done

# A database from before it was called famos is used under its old name, also by commands
# and when DATABASE_PATH still says so.
for setting in "" /data/sandershome.db; do
  prepare root; in_volume 'mv /data/famos.db /data/sandershome.db; rm -f /data/famos.db-*'
  was=$(in_volume 'stat -c %i /data/sandershome.db')
  if [ -n "$setting" ]; then start -e DATABASE_PATH="$setting" "$image"; else start "$image"; fi
  check "an older database, DATABASE_PATH ${setting:-not set}" 10001 0
  sleep 1 # The name of a copy has the second in it.
  docker exec "$name" ./sandershome backup >/dev/null || { failed=1; echo "FAILED: the old command"; }
  [ "$(docker exec "$name" stat -c '%i %u' /data/sandershome.db)" = "$was 10001" ] && ! docker exec "$name" test -e /data/famos.db || { failed=1; echo "FAILED: did not use the older database"; }
done

prepare empty; start -e DATABASE_PATH= "$image"; check "no DATABASE_PATH, so the data is in /app/data" 10001 0

prepare root; docker volume create "$name-copies" >/dev/null
start -v "$name-copies:/copies" "$image"; answers
docker exec "$name" ./famos backup /copies/one.db >/dev/null
[ -z "$(docker exec "$name" sh -c 'find /data/*.db* /data/encryption-key ! -user app')" ] || { failed=1; echo "FAILED: a backup left files of root in /data"; }
docker restart "$name" >/dev/null; check "backup to a folder of root" 10001 0
exit $failed
