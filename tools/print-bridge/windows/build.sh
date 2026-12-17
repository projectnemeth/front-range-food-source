#!/bin/bash
# Builds the Windows print bridge package on this Mac:
#   tools/print-bridge/dist/FRFS-Print-Bridge-Windows.zip
# It holds the official, signed Windows node.exe (unchanged, so Windows and antivirus
# software trust it), bridge.mjs, keep-awake.ps1, Setup.cmd, Uninstall.cmd and their
# PowerShell scripts. Copy the zip to the Windows PC, unzip it, run Setup.cmd.
#
# node.exe is the same version as this Mac's Node, downloaded from nodejs.org and checked
# against its published SHA-256 list. Needs internet the first time.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CACHE="$HERE/../.cache"
DIST="$HERE/../dist"
NODE_VERSION="$(node -p process.versions.node)"
# The task runs node.exe with --use-system-ca, which older Node versions reject.
if (( ${NODE_VERSION%%.*} < 24 )); then
  echo "Build with Node 24 or newer (this Mac has $NODE_VERSION)." >&2
  exit 1
fi
NODE_ZIP="node-v$NODE_VERSION-win-x64.zip"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$CACHE" "$DIST"

if [[ ! -f "$CACHE/$NODE_ZIP" ]]; then
  echo "Downloading Windows Node.js $NODE_VERSION..."
  curl -fsSL -o "$CACHE/$NODE_ZIP.part" "https://nodejs.org/dist/v$NODE_VERSION/$NODE_ZIP"
  mv "$CACHE/$NODE_ZIP.part" "$CACHE/$NODE_ZIP"
fi
curl -fsSL -o "$WORK/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
EXPECTED="$(awk -v f="$NODE_ZIP" '$2 == f { print $1 }' "$WORK/SHASUMS256.txt")"
ACTUAL="$(shasum -a 256 "$CACHE/$NODE_ZIP" | awk '{ print $1 }')"
if [[ -z "$EXPECTED" || "$EXPECTED" != "$ACTUAL" ]]; then
  rm -f "$CACHE/$NODE_ZIP"
  echo "The Node.js download does not match nodejs.org's checksum. Run this again." >&2
  exit 1
fi

PKG="$WORK/FRFS Print Bridge"
mkdir -p "$PKG"
unzip -q -j "$CACHE/$NODE_ZIP" "node-v$NODE_VERSION-win-x64/node.exe" "node-v$NODE_VERSION-win-x64/LICENSE" -d "$PKG"
mv "$PKG/LICENSE" "$PKG/Node.js LICENSE.txt"
cp "$HERE/../bridge.mjs" "$PKG/"
# Windows line endings for everything a person or Windows reads.
for f in Setup.cmd Uninstall.cmd setup.ps1 uninstall.ps1 keep-awake.ps1 "READ ME.txt"; do
  perl -pe 's/\r?\n/\r\n/' "$HERE/$f" > "$PKG/$f"
done
rm -f "$DIST/FRFS-Print-Bridge-Windows.zip"
(cd "$WORK" && zip -qr -X "$DIST/FRFS-Print-Bridge-Windows.zip" "FRFS Print Bridge")
echo "Built $DIST/FRFS-Print-Bridge-Windows.zip (bridge $(node -p 'require("fs").readFileSync(process.argv[1],"utf8").match(/VERSION = "([^"]+)"/)[1]' "$HERE/../bridge.mjs"), Node $NODE_VERSION)"
