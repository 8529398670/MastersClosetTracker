#!/usr/bin/env bash
# Builds the print helper (cmd/printer) for the laptops: one zip for each kind
# of computer, in dist/, with a file to open that installs it.
#
#   scripts/build_printer.sh https://closet.example.org [more addresses]
#
# The addresses are the closets that may print through it, as the laptops
# open them.
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

if [ $# -eq 0 ]; then
  echo "usage: scripts/build_printer.sh <closet address>..." >&2
  exit 1
fi
# They end up in a batch file and a shell script.
for ADDRESS in "$@"; do
  if ! [[ "$ADDRESS" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]]; then
    echo "ERROR: \"${ADDRESS}\" is not an address like https://closet.example.org" >&2
    exit 1
  fi
done

VERSION="$( date -u +%Y.%m.%d-%H%M )"
WORK="$( mktemp -d )"
trap 'rm -rf "$WORK"' EXIT
mkdir -p dist
rm -f dist/closet-printer_*.zip

for TARGET in windows/amd64 darwin/arm64 darwin/amd64; do
  SYSTEM="${TARGET%%/*}"
  FOLDER="$WORK/$SYSTEM-${TARGET##*/}/closet-printer"
  mkdir -p "$FOLDER"
  PROGRAM="printer"
  FLAGS="-s -w -X main.version=${VERSION}"
  if [ "$SYSTEM" = "windows" ]; then
    PROGRAM="printer.exe"
    # No console window at login.
    FLAGS="$FLAGS -H=windowsgui"
    cp cmd/printer/windows/SumatraPDF.exe "$FOLDER/"
    # Without a console its messages are only in the log. start /wait, or cmd
    # would not wait for it.
    printf '%s\r\n' '@echo off' 'cd /d "%~dp0"' "start \"\" /wait printer.exe install $*" \
      'if errorlevel 1 goto failed' 'echo The print helper is installed and running.' 'pause' 'exit /b 0' \
      ':failed' 'echo It could not be installed. The end of its log says why:' 'echo.' \
      'powershell -NoProfile -Command "Get-Content -Tail 5 (Join-Path $env:LOCALAPPDATA '"'"'MastersClosetPrinter\printer.log'"'"')"' \
      'pause' 'exit /b 1' > "$FOLDER/install.bat"
  else
    printf '%s\n' '#!/bin/bash' 'cd "$( dirname "$0" )"' "if ./printer install $*; then" \
      '  echo "The print helper is installed and running."' 'else' '  echo "It could not be installed: see above."' 'fi' > "$FOLDER/install.command"
    chmod +x "$FOLDER/install.command"
  fi
  CGO_ENABLED=0 GOOS="$SYSTEM" GOARCH="${TARGET##*/}" go build -buildvcs=false -trimpath -ldflags="$FLAGS" -o "$FOLDER/$PROGRAM" ./cmd/printer
  ZIP="$( pwd )/dist/closet-printer_${SYSTEM}_${TARGET##*/}.zip"
  ( cd "$FOLDER/.." && zip -qr "$ZIP" closet-printer )
  echo "ok  $( du -h "$ZIP" | cut -f1 | tr -d ' ' )  dist/$( basename "$ZIP" )"
done
echo "For $*, version ${VERSION}. Unzip on the laptop and open install.bat or install.command."
