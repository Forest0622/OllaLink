#!/usr/bin/env bash
set -euo pipefail

# Stops and removes the OllaLink Bridge Linux systemd service.
# Usage:
#   ./scripts/uninstall-linux-systemd.sh [--user | --system] [--remove-firewall] [--port <port>]

SERVICE_NAME="ollalink-bridge.service"
MODE="user"
REMOVE_FIREWALL="false"
PORT="${OLLALINK_PORT:-11435}"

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
    --remove-firewall)
      REMOVE_FIREWALL="true"
      shift
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: uninstall-linux-systemd.sh [--user | --system] [--remove-firewall] [--port <port>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "${MODE}" == "system" ]]; then
  if [[ "${EUID}" -ne 0 ]]; then
    echo "Error: --system requires root privileges (run with sudo)." >&2
    exit 1
  fi
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}"
  systemctl disable --now "${SERVICE_NAME}" 2>/dev/null || true
  rm -f "${UNIT_PATH}"
  systemctl daemon-reload
  echo "Removed systemd system service: ${SERVICE_NAME}"
else
  UNIT_PATH="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/${SERVICE_NAME}"
  systemctl --user disable --now "${SERVICE_NAME}" 2>/dev/null || true
  rm -f "${UNIT_PATH}"
  systemctl --user daemon-reload 2>/dev/null || true
  echo "Removed systemd user service: ${SERVICE_NAME}"
fi

if [[ "${REMOVE_FIREWALL}" == "true" ]]; then
  if [[ "${EUID}" -ne 0 ]]; then
    echo "Warn: --remove-firewall requires root privileges; skipping firewall cleanup." >&2
  elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then
    firewall-cmd --permanent --remove-port="${PORT}/tcp" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null
    echo "Removed firewalld rule for TCP ${PORT} (left system 'mdns' service unchanged)."
  elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw delete allow "${PORT}/tcp" >/dev/null 2>&1 || true
    echo "Removed ufw rule for TCP ${PORT} (left UDP 5353 unchanged in case other services use mDNS)."
  else
    echo "No active firewalld or ufw detected; skipped firewall cleanup."
  fi
fi
