#!/usr/bin/env bash
set -euo pipefail

# Installs OllaLink Bridge as a Linux systemd service (user service by default,
# or system-wide service with --system for headless GPU servers).
#
# Usage:
#   ./scripts/install-linux-systemd.sh [wss://your-relay.workers.dev]
#   ./scripts/install-linux-systemd.sh --user --relay wss://... --port 11435
#   sudo ./scripts/install-linux-systemd.sh --system --service-user ubuntu --relay wss://...

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVICE_NAME="ollalink-bridge.service"

MODE="user"
SERVICE_USER="${SUDO_USER:-${USER:-$(id -un)}}"
RELAY_URL="${OLLALINK_RELAY_URL:-}"
PORT="${OLLALINK_PORT:-11435}"
DISPLAY_NAME="${OLLALINK_NAME:-}"
OLLAMA_URL="${OLLALINK_OLLAMA_URL:-}"
OLLAMA_MODELS_DIR="${OLLAMA_MODELS:-}"
NO_MDNS="false"
CONFIGURE_FIREWALL="false"

usage() {
  cat <<'EOF'
Usage: install-linux-systemd.sh [options] [relay_url]

Options:
  --user                  Install as systemd user service (default, no root required)
  --system                Install as system-wide service in /etc/systemd/system (requires root)
  --service-user <user>   Linux user to run the service under (only with --system)
  --relay <wss://...>     Cloudflare Workers zero-knowledge relay URL
  --port <port>           Bridge listen port (default: 11435)
  --name <display_name>   Custom host display name
  --ollama-url <url>      Loopback Ollama URL (default: http://127.0.0.1:11434)
  --ollama-models <dir>   Override Ollama models directory
  --no-mdns               Disable mDNS LAN advertisement
  --configure-firewall    Auto-allow TCP <port> and mDNS (UDP 5353) via firewalld or ufw (requires root)
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --user)
      MODE="user"
      shift
      ;;
    --system)
      MODE="system"
      shift
      ;;
    --service-user)
      SERVICE_USER="$2"
      shift 2
      ;;
    --relay)
      RELAY_URL="$2"
      shift 2
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    --name)
      DISPLAY_NAME="$2"
      shift 2
      ;;
    --ollama-url)
      OLLAMA_URL="$2"
      shift 2
      ;;
    --ollama-models)
      OLLAMA_MODELS_DIR="$2"
      shift 2
      ;;
    --no-mdns)
      NO_MDNS="true"
      shift
      ;;
    --configure-firewall)
      CONFIGURE_FIREWALL="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -z "${RELAY_URL}" ]]; then
        RELAY_URL="$1"
      fi
      shift
      ;;
  esac
done

if ! command -v systemctl >/dev/null 2>&1; then
  echo "Error: 'systemctl' not found. This script requires systemd." >&2
  exit 1
fi

# Support both standalone Release binary (./ollalink-bridge) and source checkout
STANDALONE_BIN=""
if [[ -x "${SCRIPT_DIR}/ollalink-bridge" ]]; then
  STANDALONE_BIN="${SCRIPT_DIR}/ollalink-bridge"
elif [[ -x "${REPO_ROOT}/ollalink-bridge" ]]; then
  STANDALONE_BIN="${REPO_ROOT}/ollalink-bridge"
fi

if [[ -n "${STANDALONE_BIN}" ]]; then
  WORKDIR="$(dirname "${STANDALONE_BIN}")"
  EXEC_ARGS="${STANDALONE_BIN}"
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
  EXEC_ARGS="${NODE_BIN} ${CLI_ENTRY}"
fi
if [[ "${NO_MDNS}" == "true" ]]; then
  EXEC_ARGS="${EXEC_ARGS} --no-mdns"
fi

ENV_LINES="Environment=\"OLLALINK_PORT=${PORT}\""
if [[ -n "${RELAY_URL}" ]]; then
  ENV_LINES+=$'\n'"Environment=\"OLLALINK_RELAY_URL=${RELAY_URL}\""
fi
if [[ -n "${DISPLAY_NAME}" ]]; then
  ENV_LINES+=$'\n'"Environment=\"OLLALINK_NAME=${DISPLAY_NAME}\""
fi
if [[ -n "${OLLAMA_URL}" ]]; then
  ENV_LINES+=$'\n'"Environment=\"OLLALINK_OLLAMA_URL=${OLLAMA_URL}\""
fi
if [[ -n "${OLLAMA_MODELS_DIR}" ]]; then
  ENV_LINES+=$'\n'"Environment=\"OLLAMA_MODELS=${OLLAMA_MODELS_DIR}\""
fi

if [[ "${MODE}" == "system" ]]; then
  if [[ "${EUID}" -ne 0 ]]; then
    echo "Error: --system requires root privileges (run with sudo)." >&2
    exit 1
  fi
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}"
  cat > "${UNIT_PATH}" <<EOF
[Unit]
Description=OllaLink Bridge (LAN & Zero-Knowledge Relay to Local Ollama)
After=network-online.target ollama.service
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${WORKDIR}
${ENV_LINES}
ExecStart=${EXEC_ARGS}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${SERVICE_NAME}"

  echo "Installed and started systemd system service: ${SERVICE_NAME}"
  echo "  Unit : ${UNIT_PATH}"
  echo "  User : ${SERVICE_USER}"
  echo "  Logs : journalctl -u ${SERVICE_NAME} -f"
else
  UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  UNIT_PATH="${UNIT_DIR}/${SERVICE_NAME}"
  mkdir -p "${UNIT_DIR}"

  cat > "${UNIT_PATH}" <<EOF
[Unit]
Description=OllaLink Bridge (LAN & Zero-Knowledge Relay to Local Ollama)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${WORKDIR}
${ENV_LINES}
ExecStart=${EXEC_ARGS}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now "${SERVICE_NAME}"

  echo "Installed and started systemd user service: ${SERVICE_NAME}"
  echo "  Unit : ${UNIT_PATH}"
  echo "  Logs : journalctl --user -u ${SERVICE_NAME} -f"
  echo "  Tip  : For headless servers, run 'sudo loginctl enable-linger ${USER}' so the service persists after logout."
fi

if [[ -n "${RELAY_URL}" ]]; then
  echo "  Relay: ${RELAY_URL}"
fi

# Check readability of official systemd Ollama models directory when using default auto-probe
SYSTEMD_OLLAMA_BLOBS="/usr/share/ollama/.ollama/models/blobs"
if [[ -z "${OLLAMA_MODELS_DIR}" && -d "${SYSTEMD_OLLAMA_BLOBS}" ]]; then
  if [[ "${MODE}" == "system" ]]; then
    TARGET_USER="${SERVICE_USER}"
  else
    TARGET_USER="${USER:-$(id -un)}"
  fi
  if command -v sudo >/dev/null 2>&1 && [[ "${EUID}" -eq 0 ]]; then
    if ! sudo -u "${TARGET_USER}" test -r "${SYSTEMD_OLLAMA_BLOBS}" 2>/dev/null; then
      echo "  Note : User '${TARGET_USER}' cannot read ${SYSTEMD_OLLAMA_BLOBS}."
      echo "         LAN blob caching will fall back to proxy streaming unless read permission or 'ollama' group membership is granted."
    fi
  elif [[ ! -r "${SYSTEMD_OLLAMA_BLOBS}" ]]; then
    echo "  Note : Current user cannot read ${SYSTEMD_OLLAMA_BLOBS}."
    echo "         LAN blob caching will fall back to proxy streaming unless read permission or 'ollama' group membership is granted."
  fi
fi

# Firewall detection & optional configuration (firewalld for CentOS/RHEL/Fedora, ufw for Debian/Ubuntu)
HAS_FIREWALLD="false"
HAS_UFW="false"
if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then
  HAS_FIREWALLD="true"
elif command -v ufw >/dev/null 2>&1; then
  if [[ "${EUID}" -eq 0 ]]; then
    if ufw status 2>/dev/null | grep -qi "Status: active"; then
      HAS_UFW="true"
    fi
  else
    HAS_UFW="true"
  fi
fi

if [[ "${CONFIGURE_FIREWALL}" == "true" ]]; then
  if [[ "${EUID}" -ne 0 ]]; then
    echo "  Warn : --configure-firewall requires root privileges; skipping automatic firewall changes."
  elif [[ "${HAS_FIREWALLD}" == "true" ]]; then
    firewall-cmd --permanent --add-port="${PORT}/tcp" >/dev/null
    if [[ "${NO_MDNS}" != "true" ]]; then
      firewall-cmd --permanent --add-service=mdns >/dev/null
    fi
    firewall-cmd --reload >/dev/null
    echo "  Firewall (firewalld): allowed ${PORT}/tcp$([[ "${NO_MDNS}" != "true" ]] && echo ' and mdns (UDP 5353)')."
  elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw allow "${PORT}/tcp" comment "OllaLink Bridge" >/dev/null
    if [[ "${NO_MDNS}" != "true" ]]; then
      ufw allow 5353/udp comment "OllaLink Bridge mDNS" >/dev/null
    fi
    echo "  Firewall (ufw): allowed ${PORT}/tcp$([[ "${NO_MDNS}" != "true" ]] && echo ' and 5353/udp')."
  else
    echo "  Firewall: no active firewalld or ufw detected; skipped."
  fi
fi

if [[ "${CONFIGURE_FIREWALL}" != "true" || "${EUID}" -ne 0 ]]; then
  if [[ "${HAS_FIREWALLD}" == "true" ]]; then
    echo "  Firewall hint (firewalld / CentOS / RHEL):"
    echo "    sudo firewall-cmd --permanent --add-port=${PORT}/tcp && sudo firewall-cmd --permanent --add-service=mdns && sudo firewall-cmd --reload"
  elif [[ "${HAS_UFW}" == "true" ]]; then
    echo "  Firewall hint (ufw / Debian / Ubuntu):"
    echo "    sudo ufw allow ${PORT}/tcp && sudo ufw allow 5353/udp"
  else
    echo "  LAN Firewall hint (if firewall enabled): allow TCP ${PORT} and UDP 5353 on LAN."
  fi
fi
