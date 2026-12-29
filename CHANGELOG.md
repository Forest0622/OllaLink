# Changelog

All notable changes to **OllaLink** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-29

### Added
- Single-file CJS bundle (`packages/bridge/dist/cli.cjs` via `esbuild`) and Node.js 22+ Single Executable Application (SEA) release packager (`scripts/build-bridge-release.mjs`) producing standalone archives for macOS (`arm64` / `x64`), Windows (`x64`), and Linux (`x64` / `arm64`).
- Dual-mode auto-start installers (`install-macos-launchagent.sh`, `install-linux-systemd.sh`, `install-windows-task.ps1`) supporting both standalone Release binaries and source checkouts.
- GitHub Actions CI matrix (`.github/workflows/ci.yml`) across `ubuntu-latest`, `macos-latest`, and `windows-latest`.
- GitHub Actions Release workflow (`.github/workflows/release.yml`) automating 5-target Bridge archives, unsigned iOS Release `.ipa` packaging, and `SHA256SUMS.txt` publication.
- Open-source governance files (`CHANGELOG.md`, `CONTRIBUTING.md`, GitHub Issue templates) and refreshed bilingual `README.md` / `README.en.md` with prebuilt download matrix.

### Changed
- Added `--version` / `-v` and `--help` / `-h` flags to `ollalink-bridge`.
- Updated `SECURITY.md` to document cross-platform credential storage across macOS, Windows, and Linux.

## [0.4.0] - 2026-12-29

### Added
- **Windows & Linux Cross-Platform Bridge**:
  - Extended mDNS virtual network interface filtering for Linux (`docker*`, `br-*`, `veth*`, `virbr*`, `tailscale*`, `wg*`, etc.) and Windows (`vEthernet`, `WSL`, `VMware`, `VirtualBox`, `Hyper-V`, `Loopback`, `Tailscale`, `WireGuard`).
  - Cross-platform config resolution: non-macOS default hostname fallback (`os.hostname() || 'OllaLink Host'`), Linux Ollama models directory auto-probing (`OLLAMA_MODELS` → `~/.ollama/models` → `/usr/share/ollama/.ollama/models`), and Windows data directory support (`%USERPROFILE%\.ollalink` / `%LOCALAPPDATA%\OllaLink`).
  - Cross-platform pairing notifications (`osascript` on macOS, `notify-send` with headless fallback on Linux, injection-safe PowerShell notifications + highlighted terminal prompt on Windows).
  - Windows NTFS atomic JSON overwrite resilience (`EPERM`/`EACCES`/`EBUSY` retry and safe fallback in `BridgeStore`) plus 13 dedicated cross-platform unit tests.
  - Background daemon & firewall scripts for Windows (`scripts/install-windows-task.ps1` / `uninstall-windows-task.ps1`) and Linux (`scripts/install-linux-systemd.sh` / `uninstall-linux-systemd.sh`, supporting `systemd --user`/`--system`, `firewalld`, and `ufw`).
- **Host Platform Metadata & Generalized Mobile UI**:
  - Backward-compatible optional `HostPlatform` (`macos` / `windows` / `linux` / `unknown`) in `@ollalink/protocol`, mDNS TXT (`os`), and mobile SQLite `paired_bridges`.
  - Dynamic monochrome platform labels (`Mac` / `PC` / `Linux`) and icons across `TopBar`, `SideDrawer`, `DiscoverySheet`, `ModelPickerSheet`, `SettingsModal`, and `MessageList`.

### Fixed
- Fixed Windows `cmd.exe` workspace filter matching in root `package.json` (`--filter "./packages/*"`).
- Attached `name-change` listener on `@homebridge/ciao` services to prevent noisy stderr warnings on host restarts.
- Forced UTF-8 console encoding in Windows scheduled task launcher logs.

## [0.3.0] - 2026-12-27

### Added
- Full Phase 1–4 architecture baseline:
  - iOS & iPadOS adaptive mobile client following minimalist monochrome `DESIGN_SYSTEM.md`.
  - On-device GGUF inference powered by `llama.rn` (Apple Metal) with direct OCI v2 / Hugging Face resumable downloads, chunked SHA-256 verification, and OOM memory pre-flight warnings.
  - Authenticated LAN Blob Proxy (`/blobs/<ticket>`) with HTTP `206` Range streaming from local Ollama caches.
  - Zero-knowledge Cloudflare Workers + SQLite Durable Objects Relay (`@ollalink/relay`) and mandatory `e2ee-v1` (X25519 + HKDF-SHA256 + AES-256-GCM) transport encryption.
  - Remote compute control (`ollama ps`, VRAM unload, remote `ollama pull`) and multimodal image/file chat attachments.
