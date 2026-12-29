# Contributing to OllaLink

Thank you for your interest in contributing to **OllaLink**!

## Project Structure

OllaLink is a TypeScript monorepo managed with `pnpm` workspaces:

- `packages/protocol` — Shared Zod frame schemas, E2EE primitives (`e2ee-v1`), `<think>` stream parser, and OCI/GGUF helpers.
- `packages/bridge` — Cross-platform desktop companion daemon (macOS / Windows / Linux) with loopback-only Ollama access, mDNS advertisement, LAN blob proxy, and Cloudflare Relay client.
- `packages/relay` — Zero-knowledge Cloudflare Workers + SQLite Durable Objects ciphertext forwarder.
- `apps/mobile` — Expo / React Native mobile app (iOS / iPadOS / Android).
- `scripts/` — Background service installers and SEA release packager.

## Development Setup

### Prerequisites

- Node.js `>= 22.0.0`
- `pnpm` (v10+)
- Local Ollama running on `http://127.0.0.1:11434` (for manual Bridge / Mobile integration tests)
- Xcode (for iOS / iPadOS builds)

### Common Commands

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Build a standalone desktop Bridge archive for your current platform:

```bash
pnpm build:bridge:release
```

## Engineering & Design Guidelines

1. **Security Boundaries** (see [SECURITY.md](./SECURITY.md)):
   - `@ollalink/bridge` must **only** connect to loopback Ollama (`127.0.0.1` / `localhost` / `::1`).
   - All post-handshake frames must use `e2ee-v1` (X25519 + HKDF-SHA256 + AES-256-GCM); never weaken authentication or allow plaintext downgrade.
   - Never log or commit secrets, device keys, or `.env` files.
2. **UI & Minimalist Aesthetics** (see [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md)):
   - Keep the monochrome palette, hairline borders, and flat surface hierarchy intact (zero gradients, zero drop shadows, color restricted to the 6 px status dot).
   - Verify both light/dark themes and compact (iPhone) + wide tablet (iPad) breakpoints.
3. **Cross-Platform Compatibility**:
   - Bridge code must run cleanly on macOS, Windows, and Linux; use `node:path` and avoid OS-specific shell assumptions.
   - Keep wire protocol and SQLite schema changes strictly backward-compatible.

## Submitting a Pull Request

1. Fork the repository and create a feature/fix branch from `main`.
2. Write or update unit/integration tests covering your changes.
3. Ensure `pnpm build && pnpm typecheck && pnpm test` passes with zero errors.
4. Keep commits clear and focused (Conventional Commits style preferred, e.g., `feat(bridge): ...`, `fix(mobile): ...`, `docs: ...`).
5. Open a Pull Request describing the motivation, approach, and verification steps.

## Trademark Notice

OllaLink is an independent open-source project and is not affiliated with or endorsed by Ollama. Please avoid implying official endorsement in documentation, assets, or releases.
