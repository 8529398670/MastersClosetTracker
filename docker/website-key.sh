#!/usr/bin/env bash
# Make the website key, in the running container.
#
#   docker/website-key.sh              make one, if config.yaml has none
#   docker/website-key.sh --replace    make a new one in place of the old
#
# The public half goes into website.key in config.yaml, and the running
# server picks it up by itself. The private half is printed once: paste it into
# Settings > Website key, as the owner on an unlocked closet laptop, where it is
# sealed with the closet key. Nothing else keeps it. Then run docker/run_site.sh
# so the public website gets the public half.
#
# A new key ends the codes already on families' phones and the info in printed
# tickets. Their barcodes still work.
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

FLAGS=()
case "${1:-}" in
  "") ;;
  --replace) FLAGS=( -replace ) ;;
  -h|--help) awk 'NR > 1 && /^#/ { sub( /^# ?/ , "" ) ; print ; next } NR > 1 { exit }' "$0"; exit 0 ;;
  *) echo "usage: docker/website-key.sh [--replace]" >&2; exit 1 ;;
esac

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is not on PATH." >&2
  exit 1
fi
source docker/lib.sh
load_last_deployment
if [ "$( docker inspect -f '{{.State.Status}}' "$docker_container" 2>/dev/null )" != "running" ]; then
  echo "ERROR: the ${docker_container} container is not running. Start it with docker/run.sh." >&2
  exit 1
fi
docker exec "$docker_container" /app/server config website-key ${FLAGS[@]+"${FLAGS[@]}"}
