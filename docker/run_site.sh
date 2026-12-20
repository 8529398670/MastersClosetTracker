#!/usr/bin/env bash
# Builds and starts the public website (site/) in a container of its own,
# masters-closet-site. It shares nothing with the closet app's container: no
# config.yaml, no secret.key and no data.
#
# Its settings are config/site.json (see config/site.example.json). Without that
# file this does nothing, so a computer that only runs the closet app can call
# it too.
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

SETTINGS="$( pwd )/config/site.json"
NAME="masters-closet-site"

if [ ! -f "$SETTINGS" ]; then
  echo "No config/site.json, so the public website does not run here."
  exit 0
fi

echo "Building ${NAME}..."
docker build --file docker/site/Dockerfile --tag "${NAME}:latest" .

# Checks the settings before anything is stopped. Run as whoever owns the file,
# because the image's own user may not be able to read it.
PORT="$( docker run --rm --network none --read-only --cap-drop ALL --user "$( id -u ):$( id -g )" \
  -v "${SETTINGS}:/app/config/site.json:ro" "${NAME}:latest" -config /app/config/site.json port )"

if [ -n "$( docker ps -a -q --filter "name=^${NAME}\$" )" ]; then
  docker rm -f "$NAME" >/dev/null
fi

echo "Starting ${NAME} on 127.0.0.1:${PORT}..."
docker run -d \
  --name "$NAME" \
  --restart unless-stopped \
  --user "$( id -u ):$( id -g )" \
  -p "127.0.0.1:${PORT}:8070" \
  -v "${SETTINGS}:/app/config/site.json:ro" \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 64 \
  --memory 64m \
  --cpus 0.5 \
  "${NAME}:latest" >/dev/null

for _ in $( seq 1 30 ); do
  if docker exec "$NAME" /app/bin/site -listen 127.0.0.1:8070 health >/dev/null 2>&1; then
    echo "Ready: http://127.0.0.1:${PORT}"
    exit 0
  fi
  sleep 1
done
echo "ERROR: ${NAME} does not answer. Its last log lines:" >&2
docker logs --tail 30 "$NAME" >&2
exit 1
