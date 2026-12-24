#!/usr/bin/env bash
# Build the server from this checkout, start it, and have it start with the
# computer, before anyone signs in. Without Docker; Linux (systemd) and macOS.
#
#   scripts/install.sh             build, install and start. Again after new
#                                  code or moving this folder: it updates
#   scripts/install.sh uninstall   stop it, and no longer start it with the
#                                  computer. Config, key and database stay
#
# Run it as the account the server should run as, not with sudo: it asks for
# the administrator password itself, only to register with systemd or launchd.
#
# The computer starts the program built here; nothing is built at boot. It is
# started again if it crashes, but not after scripts/run.sh stop or while
# scripts/run.sh has taken over: then it is back at the next boot, or with
# scripts/install.sh. scripts/login.sh works with it as usual.
#
# Like scripts/run.sh, this has none of docker/run.sh's isolation. Use Docker
# for anything internet-facing; its container already starts with the computer.
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

source scripts/lib.sh

UNIT="masters-closet-server.service"
UNIT_FILE="/etc/systemd/system/${UNIT}"
LABEL="org.masterscloset.server"
PLIST_FILE="/Library/LaunchDaemons/${LABEL}.plist"
SYSTEM="$( uname -s )"

# What systemd or launchd runs. exec keeps this shell's pid, so the one written
# is the server's, as in scripts/run.sh: that is how run.sh and login.sh know it.
if [ "${1:-}" = "boot" ] && [ $# -eq 1 ]; then
  [ ! -f "$LOG_FILE" ] || mv -f "$LOG_FILE" "${RUN_DIR}/server.previous.log"
  private_run_dir
  echo $$ > "$PID_FILE"
  exec "$BINARY" >> "$LOG_FILE" 2>&1
fi

if [ $# -gt 1 ] || { [ $# -eq 1 ] && [ "$1" != "uninstall" ]; }; then
  echo "usage: scripts/install.sh [uninstall]" >&2
  exit 1
fi
if [ "$( id -u )" = "0" ]; then
  echo "ERROR: run this as the account the server should run as, without sudo." >&2
  echo "       It asks for the administrator password when it needs it." >&2
  exit 1
fi
case "$SYSTEM" in
  Darwin) ;;
  Linux)
    if [ ! -d /run/systemd/system ]; then
      echo "ERROR: this Linux does not run systemd, which is what would start the server." >&2
      echo "       Use docker/run.sh, or start scripts/run.sh your own way." >&2
      exit 1
    fi ;;
  *)
    echo "ERROR: this is for Linux and macOS. On Windows, run scripts\\install.bat." >&2
    exit 1 ;;
esac

need_administrator() {
  echo "Registering with the system needs an administrator."
  if ! sudo true; then
    echo "ERROR: no administrator rights. Nothing was stopped or changed." >&2
    exit 1
  fi
}

# launchd finishes a bootout in the background, and refuses to load the same
# label until it has.
unload_daemon() {
  sudo launchctl print "system/${LABEL}" >/dev/null 2>&1 || return 0
  sudo launchctl bootout "system/${LABEL}" 2>/dev/null || true
  for _ in $( seq 1 100 ); do
    sudo launchctl print "system/${LABEL}" >/dev/null 2>&1 || return 0
    sleep 0.25
  done
  echo "ERROR: launchd did not let go of ${LABEL}." >&2
  exit 1
}

if [ "${1:-}" = "uninstall" ]; then
  if [ ! -f "$UNIT_FILE" ] && [ ! -f "$PLIST_FILE" ]; then
    echo "It is not installed."
    exit 0
  fi
  need_administrator
  if [ "$SYSTEM" = "Darwin" ]; then
    unload_daemon
    sudo rm -f "$PLIST_FILE"
  else
    sudo systemctl disable --now "$UNIT"
    sudo rm -f "$UNIT_FILE"
    sudo systemctl daemon-reload
  fi
  [ -n "$( our_server_pid )" ] || rm -f "$PID_FILE"
  echo "Uninstalled. The config, key and database are still here."
  exit 0
fi

echo "Building..."
build_binary
read_server_config

if [ "$config_exists" != "true" ]; then
  "$BINARY" config init -file ./config/config.yaml >/dev/null
  read_server_config
  echo "Wrote ${config_file}"
  echo "  and ${secret_file} -- back it up: nothing else can read the database."
  # A browser drops a Secure cookie from an http:// address, and signing in
  # then silently does nothing.
  if [ "${url#http://}" != "$url" ] && [ "$secure_cookies" = "true" ]; then
    "$BINARY" config set -file ./config/config.yaml server.secure_cookies false >/dev/null
    read_server_config
    echo "  server.secure_cookies is false, for ${url}. Set it to true behind HTTPS."
  fi
elif [ "${url#http://}" != "$url" ] && [ "$secure_cookies" = "true" ]; then
  echo "WARNING: server.secure_cookies is true but the URL is ${url}, so signing in"
  echo "         will silently do nothing. See line $( config_line secure_cookies ) of ${config_file}."
fi

# Everything that can be refused is, before the running server is stopped.
if [ "$secret_exists" != "true" ] && [ "$database_exists" = "true" ]; then
  echo "ERROR: ${secret_file} is missing, and ${database} exists." >&2
  echo "       Restore secret.key from your backup: a new key cannot read the database." >&2
  exit 1
fi
read_docker_config
if container_running "$docker_container"; then
  echo "ERROR: the ${docker_container} docker container is running. It has its own database" >&2
  echo "       and already starts with the computer. Stop it first to use this instead." >&2
  exit 1
fi
OUR_PID="$( our_server_pid )"
OWNER="$( port_owner "$port" )"
if { [ -n "$OWNER" ] && [ "${OWNER% (pid "${OUR_PID:-none}")}" = "$OWNER" ]; } \
   || { [ -z "$OUR_PID" ] && server_answers; }; then
  echo "ERROR: port ${port} (server.port) is already in use${OWNER:+ by ${OWNER}}." >&2
  echo "       Stop it, or change line $( config_line port ) of ${config_file} to a free port." >&2
  exit 1
fi
need_administrator

stop_our_server

# Double quotes in a unit file: \ and " are escaped, % and $ doubled.
unit_quote() {
  printf '"%s"' "$( printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g' )"
}
xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

SCRIPT="$( pwd )/scripts/install.sh"
if [ "$SYSTEM" = "Darwin" ]; then
  unload_daemon
  sudo tee "$PLIST_FILE" >/dev/null <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>${LABEL}</string>
	<key>UserName</key><string>$( xml_escape "$( id -un )" )</string>
	<key>EnvironmentVariables</key><dict><key>HOME</key><string>$( xml_escape "$HOME" )</string></dict>
	<key>ProgramArguments</key><array><string>/bin/bash</string><string>$( xml_escape "$SCRIPT" )</string><string>boot</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
PLIST
  sudo chown root:wheel "$PLIST_FILE"
  sudo chmod 644 "$PLIST_FILE"
  # A label disabled before stays disabled, whatever its file says.
  sudo launchctl enable "system/${LABEL}"
  sudo launchctl bootstrap system "$PLIST_FILE"
else
  sudo tee "$UNIT_FILE" >/dev/null <<SERVICE
[Unit]
Description=Masters Closet server
After=network.target
StartLimitIntervalSec=0

[Service]
User=$( id -un )
Environment=$( unit_quote "HOME=${HOME}" )
ExecStart=/bin/bash $( unit_quote "$SCRIPT" ) boot
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
SERVICE
  sudo chmod 644 "$UNIT_FILE"
  sudo systemctl daemon-reload
  sudo systemctl enable --quiet "$UNIT"
  sudo systemctl restart "$UNIT"
fi

UP=false
for _ in $( seq 1 80 ); do
  sleep 0.25
  if [ -n "$( our_server_pid )" ] && server_answers; then UP=true; break; fi
done
if [ "$UP" != "true" ]; then
  echo "ERROR: it is installed, but did not answer on port ${port} in 20 seconds." >&2
  if [ -f "$LOG_FILE" ]; then
    echo "       The end of ${LOG_FILE}:" >&2
    tail -n 20 "$LOG_FILE" | sed 's/^/    /' >&2
  fi
  exit 1
fi

echo ""
echo "Installed and running: it starts with the computer."
echo "  url         ${url}"
echo "  config      ${config_file}"
echo "  database    ${database}"
echo "  log         ${LOG_FILE}"
echo "  login link  scripts/login.sh"
echo "  remove      scripts/install.sh uninstall"
if [ "$database_exists" != "true" ]; then
  echo ""
  if [ "$control_socket" = "true" ]; then
    "$BINARY" manage reissue-login --user-id 1
  else
    echo "The owner's first login link is in the log."
  fi
fi
