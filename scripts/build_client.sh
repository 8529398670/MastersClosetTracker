#!/usr/bin/env bash
# Builds the laptop client (cmd/client) for each kind of laptop, into
# .run/clients/, the way docker/Dockerfile builds them into the image. A
# portable server finds them in clients/ beside itself; for one run from
# here, copy or link that folder there.
#
#   scripts/build_client.sh [version]
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

VERSION="${1:-dev}"
OUT=".run/clients"
mkdir -p "$OUT"
for TARGET in windows/amd64 darwin/arm64 darwin/amd64 linux/amd64; do
  SYSTEM="${TARGET%%/*}"
  ARCH="${TARGET##*/}"
  NAME="closet-${SYSTEM}-${ARCH}"
  FLAGS="-s -w -X main.version=${VERSION}"
  if [ "$SYSTEM" = "windows" ]; then
    NAME="${NAME}.exe"
    FLAGS="$FLAGS -H=windowsgui"
  fi
  CGO_ENABLED=0 GOOS="$SYSTEM" GOARCH="$ARCH" go build -buildvcs=false -trimpath -ldflags="$FLAGS" -o "$OUT/$NAME" ./cmd/client
  echo "ok  $( du -h "$OUT/$NAME" | cut -f1 | tr -d ' ' )  $OUT/$NAME"
done
