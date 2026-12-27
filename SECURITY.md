# Security Policy

## Security Model

OllaLink is designed so local Ollama instances never need to be exposed to a LAN or the public internet.

### 1. Loopback-Only Upstream

`@ollalink/bridge` validates the Ollama URL via `assertLoopbackOllamaUrl()` and refuses any host other than `127.0.0.1`, `localhost`, or `::1`. You do not need to set `OLLAMA_HOST=0.0.0.0` or open inbound router ports.

### 2. Authentication Gate

Unauthenticated WebSocket connections on the bridge can only initiate `pair.*` or `auth.*` handshakes (rate-limited with attempt caps and short TTLs). All operational frames (`models.list`, `system.status`, `models.ps`, `models.unload`, `models.pull`, `blob.ticket.req`, `chat.send`) return `UNAUTHORIZED` prior to authentication.

The HTTP blob proxy (`/blobs/<ticket>`) rejects requests without a valid 48-hex-character ticket minted inside an authenticated session (`403`) and restricts upstream proxying to an explicit HTTPS host allowlist (`registry.ollama.ai`, `huggingface.co`, `hf-mirror.com`) to prevent SSRF.

### 3. Transport & End-to-End Encryption (`e2ee-v1`)

Every session establishes forward-secret directional keys using ephemeral X25519 combined with the paired `deviceSecret` via HKDF-SHA256, then encrypts all application frames with AES-256-GCM:

- Separate keys and 4-byte nonce prefixes per direction (`c2b` vs `b2c`).
- 96-bit nonces constructed from `prefix || monotonic 64-bit counter`.
- Authenticated additional data (AAD) binds protocol version, session ID, direction, and sequence number.
- Strictly monotonic sequence checking drops replayed or reordered frames.
- Plaintext operational frames received after handshake completion are rejected (`E2EE_REQUIRED`).

### 4. Zero-Knowledge Relay Boundary

When using `@ollalink/relay` on Cloudflare Workers, the Worker only sees room IDs, opaque ciphertext payloads, and ephemeral pairing short codes during initial setup. Prompts, responses, model identifiers, and image attachments are encrypted end-to-end between the mobile client and the Mac bridge.

### 5. Credential Storage & Revocation

- **Mobile**: Device identity and bridge secrets are stored in iOS Keychain / Android Keystore (`expo-secure-store`), never in SQLite tables or logs.
- **macOS**: Bridge identity and trusted devices are stored in `~/.ollalink/` (`0700` directory, `0600` files).
- **Revocation**: Unpairing from mobile Settings deletes the local Keychain entry. Running `node packages/bridge/dist/cli.js devices revoke <mobileId>` on macOS removes trust, closes active sessions, and invalidates active blob tickets immediately.

## Reporting a Vulnerability

Please open a private security advisory on GitHub rather than filing a public issue for security-sensitive bugs.
