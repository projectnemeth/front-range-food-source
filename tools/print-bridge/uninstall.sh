#!/bin/bash
# Stops and removes the FRFS print bridge from this Mac. Keeps its settings unless --all.
set -euo pipefail
LABEL="org.frfs.print-bridge"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
if [[ "${1:-}" == "--all" ]]; then
  rm -rf "$HOME/Library/Application Support/frfs-print-bridge"
fi
echo "Print bridge removed."
