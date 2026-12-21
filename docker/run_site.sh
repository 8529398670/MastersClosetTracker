#!/usr/bin/env bash
# Builds and starts the public website (site/) in a container of its own.
#
# Its settings are the website section of config/config.yaml, read through the
# app's image like every other setting, so run docker/run.sh first. The website
# gets those values alone. It shares nothing with the app's container: no
# config.yaml, no secret.key and no data. The one thing they share is a volume
# with a socket on it, where the website asks for the links on families' tickets
# (server/website).
#
# With website.enabled false this does nothing, so a deploy can always call it.
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

source docker/lib.sh
load_last_deployment
IMAGE_ID="${docker_image}:latest"
settings="$( config_run shell website )"
eval "$settings"

if [ "$website_enabled" != "true" ]; then
  echo "website.enabled is false, so the public website does not run here."
  exit 0
fi

echo "Building ${website_container}..."
docker build --file docker/site/Dockerfile --tag "${website_container}:latest" .

if [ -n "$( docker ps -a -q --filter "name=^${website_container}\$" )" ]; then
  docker rm -f "$website_container" >/dev/null
fi

echo "Starting ${website_container} on 127.0.0.1:${website_port}..."
docker run -d \
  --name "$website_container" \
  --restart unless-stopped \
  -p "127.0.0.1:${website_port}:8070" \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 64 \
  --memory 64m \
  --cpus 0.5 \
  -v "${docker_container}-website:/app/closet:ro" \
  "${website_container}:latest" \
  -listen 0.0.0.0:8070 -calendar "$website_calendar" -ical "$website_ical" -key "$website_key" -closet /app/closet/website.sock >/dev/null

for _ in $( seq 1 30 ); do
  if docker exec "$website_container" /app/bin/site -listen 127.0.0.1:8070 health >/dev/null 2>&1; then
    echo "Ready: http://127.0.0.1:${website_port}"
    exit 0
  fi
  sleep 1
done
echo "ERROR: ${website_container} does not answer. Its last log lines:" >&2
docker logs --tail 30 "$website_container" >&2
exit 1
