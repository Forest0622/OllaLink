#!/usr/bin/env bash
set -euo pipefail

# Installs OllaLink Bridge as a macOS LaunchAgent so it starts automatically on login
# and stays connected to your zero-knowledge Cloudflare Workers Relay in the background.
#
# Usage:
#   ./scripts/install-macos-launchagent.sh [wss://your-relay.workers.dev]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CLI_ENTRY="${REPO_ROOT}/packages/bridge/dist/cli.js"
NODE_BIN="$(command -v node)"
RELAY_URL="${1:-${OLLALINK_RELAY_URL:-}}"
LABEL="dev.ollalink.bridge"
PLIST_DIR="${HOME}/Library/LaunchAgents"
PLIST_PATH="${PLIST_DIR}/${LABEL}.plist"
LOG_DIR="${HOME}/.ollalink"

if [[ ! -f "${CLI_ENTRY}" ]]; then
  echo "Error: ${CLI_ENTRY} not found. Run 'pnpm build' first." >&2
  exit 1
fi

mkdir -p "${PLIST_DIR}" "${LOG_DIR}"
chmod 700 "${LOG_DIR}"

RELAY_ENV_BLOCK=""
if [[ -n "${RELAY_URL}" ]]; then
  RELAY_ENV_BLOCK="    <key>OLLALINK_RELAY_URL</key>
    <string>${RELAY_URL}</string>"
fi

cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${CLI_ENTRY}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${REPO_ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
${RELAY_ENV_BLOCK}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/bridge.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/bridge.error.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "${PLIST_PATH}"
launchctl kickstart -k "gui/$(id -u)/${LABEL}"

echo "Installed and started LaunchAgent: ${LABEL}"
echo "  Plist : ${PLIST_PATH}"
echo "  Logs  : ${LOG_DIR}/bridge.log"
if [[ -n "${RELAY_URL}" ]]; then
  echo "  Relay : ${RELAY_URL}"
fi
