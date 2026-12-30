# OllaLink

[简体中文](./README.md)

Open-source mobile client (iOS / iPadOS / Android) and cross-platform desktop companion bridge (**macOS / Windows / Linux**) for [Ollama](https://ollama.com). Supports both offline on-device inference via `llama.rn` (Apple Metal) and VPN-free end-to-end encrypted remote access to local Ollama over LAN or a self-hosted Cloudflare Workers relay.

> **Disclaimer**: OllaLink is an independent, unofficial open-source project and is not affiliated with or endorsed by Ollama.

## Overview

- **On-device offline inference**: Runs GGUF models locally using `llama.rn` with Metal acceleration on iOS. Pulls weights directly from `registry.ollama.ai` (OCI Distribution Spec v2) or Hugging Face URLs, with resumable downloads, chunked SHA-256 verification, and memory pre-flight warnings.
- **Cross-platform LAN & VPN-free remote access**: `@ollalink/bridge` runs natively on **macOS, Windows, and Linux** (including headless `systemd` GPU servers). Discovers hosts automatically over Wi-Fi via mDNS (`_ollalink._tcp.local.`), displaying real hostnames and platform badges (`Mac` / `PC` / `Linux`), pairs via a 6-digit one-time confirmation code, and falls back seamlessly to a self-hosted Cloudflare Workers zero-knowledge relay on cellular networks without occupying iOS VPN slots.
- **End-to-end encryption (`e2ee-v1`)**: Both LAN and relay sessions are encrypted with X25519 + HKDF-SHA256 + AES-256-GCM using directional keys and monotonic nonces. The bridge strictly restricts Ollama upstream connections to loopback (`127.0.0.1:11434`).
- **LAN model distribution**: When connected over Wi-Fi, on-device model downloads request short-lived authenticated tickets (`/blobs/<ticket>`) to stream cached blobs directly from the desktop host's Ollama store (macOS `~/.ollama/models`, Windows `%USERPROFILE%\.ollama\models`, Linux `~/.ollama/models` or `/usr/share/ollama/.ollama/models`) via HTTP `206` Range requests, or proxy upstream when uncached.
- **Remote compute control & attachments**: Inspect resident remote VRAM models (`ollama ps`), unload models (`keep_alive: 0`), trigger remote `ollama pull`, and attach images (Vision models) or UTF-8 code/text files in chat.
- **Minimal monochrome design & iPad adaptive layout**: Follows [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) with a collapsible persistent sidebar on wide tablets (`>= 960pt`) and clean drawer navigation on phones.

## Download Prebuilt Releases

No source checkout or Node.js installation required. Download ready-to-run packages from [GitHub Releases](https://github.com/Forest0622/OllaLink/releases):

| Platform | Release Asset | Installation & Quickstart |
| :--- | :--- | :--- |
| **iOS / iPadOS** | `OllaLink-<ver>-ios-unsigned.ipa` | Self-contained Release IPA (no Metro required). Sideload using AltStore, SideStore, Sideloadly, or Xcode. |
| **Android** | `OllaLink-<ver>-android-arm64-v8a.apk` | Signed standalone Release APK (on-device `llama.rn` CPU / optional OpenCL GPU + full E2EE). Install directly on arm64-v8a devices. |
| **macOS Bridge** | `ollalink-bridge-<ver>-macos-arm64.tar.gz`<br>`ollalink-bridge-<ver>-macos-x64.tar.gz` | Extract, clear quarantine once (`xattr -d com.apple.quarantine ./ollalink-bridge`), then run `./ollalink-bridge` or `./install-macos-launchagent.sh` for login auto-start. |
| **Windows Bridge** | `ollalink-bridge-<ver>-windows-x64.zip` | Extract and run `.\ollalink-bridge.exe`, or register auto-start + Private LAN firewall rules (TCP `11435` & UDP `5353`) in an Administrator PowerShell: `powershell -ExecutionPolicy Bypass -File .\install-windows-task.ps1 -ConfigureFirewall`. |
| **Linux Bridge** | `ollalink-bridge-<ver>-linux-x64.tar.gz`<br>`ollalink-bridge-<ver>-linux-arm64.tar.gz` | Extract and run `./ollalink-bridge`, or install a `systemd` service via `./install-linux-systemd.sh --user` (or `sudo ./install-linux-systemd.sh --system --configure-firewall` for headless servers). |
| **Cloudflare Relay** | Built-in `packages/relay` | Deploy to the Cloudflare Workers Free Plan in 2 commands (see Step 2 below). |
| **Checksums** | `SHA256SUMS.txt` | Verify archive integrity via `shasum -a 256 -c SHA256SUMS.txt` (macOS), `sha256sum -c SHA256SUMS.txt` (Linux), or `Get-FileHash` (Windows). |

## Repository Layout

```text
packages/
  protocol/   Shared Zod frame schemas, E2EE primitives, thinking parser, OCI/GGUF utilities
  bridge/     Cross-platform desktop companion daemon (loopback Ollama proxy, mDNS, LAN blob server, relay client)
  relay/      Cloudflare Workers + SQLite Durable Objects ciphertext forwarder
apps/
  mobile/     Expo / React Native client (iOS, iPadOS, Android)
scripts/
  build-bridge-release.mjs         Node.js 22+ SEA standalone release packager
  install-macos-launchagent.sh     macOS launchd auto-start installer / uninstaller
  install-windows-task.ps1         Windows Scheduled Task + Firewall installer / uninstaller
  install-linux-systemd.sh         Linux systemd (user/system) + ufw/firewalld installer / uninstaller
```

## Building from Source

### Prerequisites

- Node.js 22+ and `pnpm` (v10+ recommended)
- Ollama running locally (`http://127.0.0.1:11434`)
- Xcode (for iOS / iPadOS builds)
- Optional: Cloudflare account for remote relay (runs on the Workers Free Plan)

### 1. Install and verify workspace

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

### 2. Deploy the relay (optional, for remote 5G / off-LAN access)

`packages/relay` uses SQLite-backed Durable Objects (`new_sqlite_classes`), included in the Cloudflare Workers Free Plan:

```bash
cd packages/relay
npx wrangler login
npx wrangler deploy
```

Note the deployed Worker URL (for example `wss://ollalink-relay.<subdomain>.workers.dev`).

### 3. Run the Desktop Bridge (macOS / Windows / Linux)

Foreground:

```bash
node packages/bridge/dist/cli.cjs --relay wss://ollalink-relay.<subdomain>.workers.dev
```

Background auto-start:

```bash
# macOS
./scripts/install-macos-launchagent.sh wss://ollalink-relay.<subdomain>.workers.dev

# Linux (user service, or system-wide with firewall rules)
./scripts/install-linux-systemd.sh --user --relay wss://ollalink-relay.<subdomain>.workers.dev
# or: sudo ./scripts/install-linux-systemd.sh --system --configure-firewall --relay wss://...

# Windows (Administrator PowerShell)
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-task.ps1 -RelayUrl "wss://ollalink-relay.<subdomain>.workers.dev" -ConfigureFirewall
```

Generate a temporary remote pairing code for off-LAN first pairing:

```bash
node packages/bridge/dist/cli.cjs pair --remote --relay wss://ollalink-relay.<subdomain>.workers.dev
```

Manage paired devices:

```bash
node packages/bridge/dist/cli.cjs devices list
node packages/bridge/dist/cli.cjs devices revoke <mobileId>
```

Build a standalone Node.js 22+ SEA release archive for the current OS/arch:

```bash
pnpm build:bridge:release
```

### 4. Build and run the mobile app

Optional: copy `.env.example` to `apps/mobile/.env.local` to bake in a default `EXPO_PUBLIC_OLLALINK_RELAY_URL` (also editable at runtime in Settings).

```bash
cd apps/mobile
npx expo prebuild --platform ios
cd ios && pod install
```

Development client (hot reload via Metro):

```bash
cd apps/mobile
npx expo start --dev-client --host lan --port 8081
```

Standalone Release build (embeds JS bundle; no Metro server required):

```bash
# iOS
cd apps/mobile/ios
xcodebuild -workspace OllaLink.xcworkspace \
  -scheme OllaLink \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -allowProvisioningUpdates build

# Android (requires JDK 17 & Android SDK)
cd apps/mobile
CI=1 npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -PrnllamaBuildFromSource=false
```

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — transport protocol, E2EE session lifecycle, and provider interfaces
- [SECURITY.md](./SECURITY.md) — security boundaries, key storage, and threat model
- [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) — UI tokens, typography, and layout breakpoints
- [ROADMAP.md](./ROADMAP.md) — engineering milestones and exit criteria
- [CHANGELOG.md](./CHANGELOG.md) — release history
- [CONTRIBUTING.md](./CONTRIBUTING.md) — contribution guidelines and PR checklist

## License

[MIT](./LICENSE)
