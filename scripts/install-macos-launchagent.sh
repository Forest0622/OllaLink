#!/usr/bin/env bash
set -euo pipefail

# Installs OllaLink Bridge as a macOS LaunchAgent so it starts automatically on login
# and stays connected to your zero-knowledge Cloudflare Workers Relay in the background.
#
# Usage:
#   ./scripts/install-macos-launchagent.sh [wss://your-relay.workers.dev]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
RELAY_URL="${1:-${OLLALINK_RELAY_URL:-}}"
LABEL="dev.ollalink.bridge"
PLIST_DIR="${HOME}/Library/LaunchAgents"
PLIST_PATH="${PLIST_DIR}/${LABEL}.plist"
LOG_DIR="${HOME}/.ollalink"

# Support both standalone Release archive (./ollalink-bridge) and source checkout
STANDALONE_BIN=""
if [[ -x "${SCRIPT_DIR}/ollalink-bridge" ]]; then
  STANDALONE_BIN="${SCRIPT_DIR}/ollalink-bridge"
elif [[ -x "${REPO_ROOT}/ollalink-bridge" ]]; then
  STANDALONE_BIN="${REPO_ROOT}/ollalink-bridge"
fi

if [[ -n "${STANDALONE_BIN}" ]]; then
  WORKDIR="$(dirname "${STANDALONE_BIN}")"
  PROGRAM_ARGS_XML="    <string>${STANDALONE_BIN}</string>"
else
  CLI_ENTRY="${REPO_ROOT}/packages/bridge/dist/cli.cjs"
  if [[ ! -f "${CLI_ENTRY}" ]]; then
    CLI_ENTRY="${REPO_ROOT}/packages/bridge/dist/cli.js"
  fi
  if [[ ! -f "${CLI_ENTRY}" ]]; then
    echo "Error: OllaLink Bridge binary not found (checked '${SCRIPT_DIR}/ollalink-bridge' and '${REPO_ROOT}/packages/bridge/dist/cli.js'). Run 'pnpm build' or download a Release package." >&2
    exit 1
  fi
  NODE_BIN="$(command -v node || true)"
  if [[ -z "${NODE_BIN}" ]]; then
    echo "Error: 'node' binary not found in PATH. Install Node.js 22+ or use the standalone Release archive." >&2
    exit 1
  fi
  WORKDIR="${REPO_ROOT}"
  PROGRAM_ARGS_XML="    <string>${NODE_BIN}</string>
    <string>${CLI_ENTRY}</string>"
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
${PROGRAM_ARGS_XML}
  </array>
  <key>WorkingDirectory</key>
  <string>${WORKDIR}</string>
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
