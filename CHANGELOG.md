# Changelog

All notable changes to **OllaLink** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-12-30

### Added
- **Android Network Security & Transport Guard**:
  - Extended `apps/mobile/plugins/withLocalNetwork.js` to generate and inject `res/xml/network_security_config.xml` (pinning public registries/relays to strict TLS while permitting private LAN IP literals) plus `ACCESS_NETWORK_STATE`, `libOpenCL.so` optional native library declaration, `com.rnllama.**` ProGuard keep rule, Kotlin 1.9.25 alignment, Android New Architecture flag, and env-driven Release Keystore signing.
  - Added `isPrivateLanHost()` and `assertSafeTransportUrl()` in `@ollalink/protocol` (with unit tests) and wired them into `BridgeClient` and `OciModelDownloader` so cleartext `ws://` / `http://` is strictly limited to RFC1918 / loopback / link-local / `.local` hosts.
- **Android On-Device Inference Optimization (`llama.rn`)**:
  - Added heterogeneous SoC thread sizing (`resolveAndroidThreadCount()`, targeting 4 performance threads on 6–8+ core Android devices) and an opt-in **OpenCL GPU Acceleration** toggle in `SettingsModal` (defaulting to CPU safe mode with automatic fallback to CPU if OpenCL is unsupported).
  - Updated `TopBar` and `SettingsModal` to dynamically display the active on-device backend (`Metal` / `OpenCL` / `CPU`).
- **Android `NsdManager` mDNS Stability**:
  - Upgraded `MdnsDiscoveryScanner` to structured `scan({ implType: ImplType.NSD })` options, `checkLocalNetworkAccess()` compatibility, `serviceName -> bridgeId` removal mapping, IPv4/IPv6 `%iface` & TXT NUL-byte sanitization, debounced Android refresh restarts, and transient NSD error suppression.
- **Android Visual, Edge-to-Edge, BackHandler & Keyboard Polish**:
  - Added Android adaptive icon assets (`adaptive-icon-foreground.png` + `adaptive-icon-monochrome.png`) and seamless Edge-to-Edge transparent status/navigation bars (`WindowCompat.setDecorFitsSystemWindows` + `Theme.AppCompat.DayNight.NoActionBar`).
  - Added layered Android hardware/gesture `BackHandler` across `App.tsx` and `QrScannerOverlay` (closing QR scanner → Settings → Params → Discovery → ModelPicker → SideDrawer before exiting).
  - Added `KeyboardAvoidContainer` eliminating React Native's Android keyboard-dismiss residual padding bug across Android 11–16.
  - Generalized iOS-specific permission copy and Android file-picker MIME filters in `ChatComposer` and `SettingsModal`.
- **Automated Android Release APK Pipeline**:
  - Added `build-android-apk` job to `.github/workflows/release.yml` building signed `OllaLink-<tag>-android-arm64-v8a.apk` with GitHub Secrets keystore support and aggregating it into `SHA256SUMS.txt`.

## [1.1.0] - 2026-12-30

### Added
- **Remote QR Code Pairing (Terminal + Local GUI)**:
  - Added compact half-height Unicode/ANSI QR rendering (`packages/bridge/src/pairing/qr.ts`) to `ollalink-bridge pair --remote`.
  - Added loopback-only (`127.0.0.1` / `::1`) local GUI pairing page at `http://127.0.0.1:11435/pair` (`ollalink-bridge pair --web`) displaying crisp SVG QR codes, 180s countdown, and live 6-digit confirmation codes without stopping background Bridge services.
  - Integrated `expo-camera` minimalist monochrome QR viewfinder (`QrScannerOverlay`) into `DiscoverySheet`, automatically parsing `ollalink://pair?...` and advancing directly to 6-digit E2EE confirmation.
- **Offline Full-Text Conversation Search (SQLite FTS5)**:
  - Added `messages_fts` (`FTS5 trigram`) indexing for conversation titles and message bodies with one-time backfill and `< 1ms` hybrid short-CJK `LIKE` fallback.
  - Added restrained monochrome search input in `SideDrawer` with keyword-highlighted excerpts and scroll-to-message navigation in `MessageList`.
- **System Prompt & Inference Parameters (`temperature` / `top_p`)**:
  - Extended `@ollalink/protocol` (`ChatOptions.topP`), `@ollalink/bridge` (`LocalOllamaClient`), and `OnDeviceProvider` (`llama.rn`) so System Prompt, `temperature`, and `top_p` apply uniformly on both On-Device and Remote Host inference.
  - Added global defaults in `SettingsModal` and lightweight per-conversation overrides via `TopBar` → `ConversationParamsSheet`.
- **On-Device Multimodal Vision (`mmproj`)**:
  - Extended OCI v2 manifest parsing and `OciModelDownloader` to detect, download (with LAN `/blobs/:ticket` acceleration), and SHA-256 verify `application/vnd.ollama.image.projector` layers alongside main GGUF weights, plus manual Hugging Face companion `mmproj` attachment.
  - Wired `llama.rn@0.13.0` native `initMultimodal()` (`ctx_shift: false`, lazy load, `image_max_tokens: 512`, `image_url` parts) with graceful fallback prompts when a local model lacks `mmproj`.
- **On-Device RAM & Quantization Fit Recommendations**:
  - Added `evaluateOnDeviceModelFit()` and `getDeviceOnDeviceSummary()` in `@ollalink/protocol` and live monospace micro-tags (`Recommended` / `Tight RAM` / `Use Remote`) in `ModelPickerSheet` tailored to device RAM (6 GB / 8 GB / 16 GB).

### Fixed
- Replaced `new URL()` / `URLSearchParams.get()` across `@ollalink/protocol` and `@ollalink/mobile` with zero-dependency React Native Hermes-safe parsers, resolving remote QR pairing and Hugging Face URL parsing failures on iOS/Android.
- Added `AppState`-aware background pause/resume for LAN model downloads, immediate `.part` cleanup on unrecoverable failure, and startup orphan `.part` sweeping.
- Enabled tap-anywhere-on-blank-canvas and `on-drag` keyboard dismissal in `MessageList` and `TopBar`.
- Improved Relay WebSocket premature close error reporting and added actionable `*.workers.dev` cellular timeout guidance.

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
