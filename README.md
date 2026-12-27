# OllaLink

[中文文档](./README.zh-CN.md)

Mobile client (iOS / iPadOS / Android) and macOS companion bridge for [Ollama](https://ollama.com). Supports both local on-device inference via `llama.rn` (Apple Metal) and encrypted remote access to a Mac running Ollama over LAN or a self-hosted Cloudflare Workers relay.

OllaLink is an independent open-source project and is not affiliated with Ollama.

## Overview

- **On-device inference**: Runs GGUF models locally using `llama.rn` with Metal acceleration on iOS. Pulls weights directly from `registry.ollama.ai` (OCI Distribution Spec v2) or Hugging Face URLs, with resumable downloads, chunked SHA-256 verification, and memory pre-flight checks.
- **LAN & remote Mac access**: Discovers `ollalink-bridge` on local Wi-Fi over mDNS (`_ollalink._tcp.local.`), pairs with a 6-digit one-time confirmation code, and reconnects automatically using Keychain-stored credentials. When off LAN, falls back to a self-hosted Cloudflare Workers relay without using iOS VPN APIs.
- **End-to-end encryption**: All session traffic (both LAN and relay) is encrypted with X25519 + HKDF-SHA256 + AES-256-GCM (`e2ee-v1`) using directional keys and monotonic nonces. The bridge only talks to loopback Ollama (`127.0.0.1:11434`).
- **LAN model distribution**: When connected to a paired Mac over Wi-Fi, on-device model pulls can fetch weights through short-lived authenticated tickets on the bridge (`/blobs/<ticket>`), serving directly from `~/.ollama/models/blobs/` with HTTP `Range` support when cached.
- **Remote compute control & attachments**: Inspect resident Mac VRAM models (`ollama ps`), unload models (`keep_alive: 0`), trigger remote `ollama pull`, and attach images (Vision models) or UTF-8 code/text files in chat.
- **iPad adaptive layout**: Persistent collapsible sidebar on wide screens (`>= 960pt`), centered reading rail on tablets, and compact drawer layout on phones.

## Repository Layout

```text
packages/
  protocol/   Shared Zod frame schemas, E2EE primitives, thinking parser, OCI/GGUF utilities
  bridge/     macOS companion daemon (loopback Ollama proxy, mDNS, LAN blob server, relay client)
  relay/      Cloudflare Workers + SQLite Durable Objects ciphertext forwarder
apps/
  mobile/     Expo / React Native client (iOS, iPadOS, Android)
scripts/
  install-macos-launchagent.sh
  uninstall-macos-launchagent.sh
```

## Getting Started

### Prerequisites

- Node.js 22+ and `pnpm`
- Ollama running locally on macOS (`http://127.0.0.1:11434`)
- Xcode (for iOS / iPadOS builds)
- Optional: Cloudflare account for remote relay (runs on the Workers Free Plan)

### 1. Install and verify workspace

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

### 2. Deploy the relay (optional, for remote 5G/off-LAN access)

`packages/relay` uses SQLite-backed Durable Objects (`new_sqlite_classes`), which are included in the Cloudflare Workers Free Plan.

```bash
cd packages/relay
npx wrangler login
npx wrangler deploy
```

Note the deployed URL (for example `wss://ollalink-relay.<subdomain>.workers.dev`).

### 3. Run the Mac bridge

Foreground:

```bash
node packages/bridge/dist/cli.js --relay wss://ollalink-relay.<subdomain>.workers.dev
```

Or install as a macOS `launchd` user agent so it starts on login:

```bash
chmod +x scripts/install-macos-launchagent.sh
./scripts/install-macos-launchagent.sh wss://ollalink-relay.<subdomain>.workers.dev
```

To generate a remote pairing code for initial pairing off LAN:

```bash
node packages/bridge/dist/cli.js pair --remote --relay wss://ollalink-relay.<subdomain>.workers.dev
```

Manage paired devices from CLI:

```bash
node packages/bridge/dist/cli.js devices list
node packages/bridge/dist/cli.js devices revoke <mobileId>
```

### 4. Build and run the mobile app

Optional: copy `.env.example` to `apps/mobile/.env.local` if you want a default `EXPO_PUBLIC_OLLALINK_RELAY_URL` baked into the build (this can also be configured at runtime in Settings).

Generate native iOS project and install pods:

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
cd apps/mobile/ios
xcodebuild -workspace OllaLink.xcworkspace \
  -scheme OllaLink \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -allowProvisioningUpdates build
```

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — transport protocol, E2EE session lifecycle, and provider interfaces
- [SECURITY.md](./SECURITY.md) — security boundaries, key storage, and threat model
- [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) — UI tokens, typography, and layout breakpoints

## License

[MIT](./LICENSE)
