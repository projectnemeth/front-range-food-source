#!/bin/bash
# Installs or updates the FRFS print bridge on this Mac.
#
#   tools/print-bridge/install.sh               install, or update the program and keep settings
#   tools/print-bridge/install.sh --reconfigure ask for the settings again
#
# The bridge runs as a login item (launchd agent) for the signed-in user, restarts if it
# stops, and keeps the Mac from idle-sleeping while it runs. It is copied out of this
# folder so iCloud syncing of ~/Documents can't remove it.
set -euo pipefail

LABEL="org.frfs.print-bridge"
HOME_DIR="$HOME/Library/Application Support/frfs-print-bridge"
CONFIG="$HOME_DIR/config.json"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/frfs-print-bridge.log"
SOURCE="$(cd "$(dirname "$0")" && pwd)/bridge.mjs"

NODE="$(command -v node || true)"
if [[ -z "$NODE" ]]; then
  echo "Node.js is not installed. Install it (https://nodejs.org, version 20 or newer), then run this again." >&2
  exit 1
fi
if (( $("$NODE" -p 'process.versions.node.split(".")[0]') < 20 )); then
  echo "Node.js 20 or newer is needed; this Mac has $("$NODE" -v)." >&2
  exit 1
fi

mkdir -p "$HOME_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$SOURCE" "$HOME_DIR/bridge.mjs"

if [[ ! -f "$CONFIG" || "${1:-}" == "--reconfigure" ]]; then
  read -r -p "Pickup app address [https://app.frontrangefoodsource.org]: " APP_URL
  APP_URL="${APP_URL:-https://app.frontrangefoodsource.org}"
  DEFAULT_HOST="$(lpstat -v 2>/dev/null | sed -n 's#.*socket://\([^:/]*\).*#\1#p' | head -1)"
  read -r -p "Label printer IP address [${DEFAULT_HOST:-none found}]: " PRINTER_HOST
  PRINTER_HOST="${PRINTER_HOST:-$DEFAULT_HOST}"
  if [[ -z "$PRINTER_HOST" ]]; then
    echo "A printer address is needed." >&2
    exit 1
  fi
  read -r -s -p "Bridge secret (leave blank to create a new one): " SECRET
  echo
  NEW_SECRET=0
  if [[ -z "$SECRET" ]]; then
    SECRET="$(openssl rand -hex 32)"
    NEW_SECRET=1
  fi
  umask 077
  APP_URL="$APP_URL" SECRET="$SECRET" PRINTER_HOST="$PRINTER_HOST" "$NODE" -e '
    const { appUrl, secret, printerHost } = {
      appUrl: process.env.APP_URL, secret: process.env.SECRET, printerHost: process.env.PRINTER_HOST };
    require("fs").writeFileSync(process.argv[1],
      JSON.stringify({ appUrl, secret, printerHost, printerPort: 9100 }, null, 2) + "\n", { mode: 0o600 });
  ' "$CONFIG"
  chmod 600 "$CONFIG"
  if [[ "$NEW_SECRET" == 1 ]]; then
    echo
    echo "New bridge secret created. Add it in Vercel as PICKUP_BRIDGE_SECRET (Production), then redeploy:"
    echo
    echo "  $SECRET"
    echo
  fi
fi

echo "Checking the label printer..."
"$NODE" "$HOME_DIR/bridge.mjs" --config "$CONFIG" --check || true

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>$NODE</string>
    <string>$HOME_DIR/bridge.mjs</string>
    <string>--config</string>
    <string>$CONFIG</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Print bridge installed and running. Log: $LOG"
echo "It starts whenever $(whoami) is signed in to this Mac."
