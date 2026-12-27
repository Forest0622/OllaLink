# Architecture

This document describes the package boundaries, transport protocol, cryptographic handshake, and storage layout implemented in OllaLink.

## System Topology

```mermaid
flowchart LR
  subgraph Mobile["@ollalink/mobile (iOS / iPadOS / Android)"]
    UI["Chat UI & State (Zustand + SQLite)"]
    OnDevice["OnDeviceProvider (llama.rn / Metal)"]
    Remote["RemoteMacProvider (BridgeClient)"]
    Keychain["Device Secrets (expo-secure-store)"]
    UI --> OnDevice
    UI --> Remote
    Remote --> Keychain
  end

  subgraph Relay["@ollalink/relay (Cloudflare Workers)"]
    DO["RelayRoom Durable Object\n(opaque ciphertext forwarder)"]
  end

  subgraph Mac["@ollalink/bridge (macOS)"]
    WS["HTTP + WS Server (:11435)"]
    Blob["BlobProxyManager (/blobs/:ticket)"]
    RC["BridgeRelayClient (outbound WSS)"]
    Ollama["Local Ollama (127.0.0.1:11434)"]
    WS --> Ollama
    WS --> Blob
    RC --> WS
  end

  Remote -- "LAN WS (e2ee-v1)" --> WS
  Remote -- "Off-LAN WSS (e2ee-v1)" --> DO
  RC -- "Outbound WSS" --> DO
```

## Packages

### `@ollalink/protocol`

Shared TypeScript definitions and cryptographic helpers compiled for both Node.js and React Native (Metro):

- `inference.ts`: `InferenceProvider`, `CanonicalMessage` (including optional `images[]`), `ModelDescriptor`, `RunningModelInfo`, and `StreamChunk`.
- `frames.ts`: Zod-validated `ClientFrame` and `BridgeFrame` discriminated unions covering pairing, authentication, chat streaming, abort, remote compute management (`system.status`, `models.ps`, `models.unload`, `models.pull`), and LAN blob tickets (`blob.ticket.req` / `res`).
- `pairing.ts`: Ephemeral X25519 key generation, 6-digit code pairing material derivation, HMAC-SHA256 reconnect proofs, and constant-time comparison.
- `crypto.ts`: `deriveSessionKeys`, `E2eeSession` (AES-256-GCM with 96-bit monotonic nonces and AAD), and remote pairing code parsing (`OLK-XXXX-XXXX`, `ollalink://pair?...`).
- `thinking.ts`: Incremental state machine parsing `<think>...</think>` blocks and native Ollama `message.thinking` fields across chunk boundaries.
- `oci.ts`: Ollama OCI Distribution Spec v2 manifest layer extraction, GGUF binary header inspection (`general.architecture`), and on-device memory pre-flight estimation.

### `@ollalink/bridge`

Lightweight Node.js companion daemon running on macOS:

- **Loopback enforcement**: `assertLoopbackOllamaUrl()` rejects any Ollama upstream host outside `127.0.0.1`, `localhost`, or `::1`.
- **LAN discovery**: Advertises `_ollalink._tcp.local.` via `@homebridge/ciao` filtered to active LAN IPv4 interfaces (avoiding link-local USB and TUN interfaces).
- **Pairing & trust store**: Persists bridge identity (`bridgeId`, `fingerprint`, `relayRoomId`, `relayToken`) and paired devices under `~/.ollalink/` (`0700` dir, `0600` files).
- **Authenticated LAN blob proxy**: Serves cached blobs from `~/.ollama/models/blobs/sha256-...` with HTTP `206 Partial Content` support, or proxies allowlisted HTTPS registries (`registry.ollama.ai`, `huggingface.co`, `hf-mirror.com`). Every request requires a 192-bit random ticket issued inside an authenticated E2EE session (15-minute TTL, revoked on device unpair).
- **Outbound relay tunnel**: When `--relay` or `OLLALINK_RELAY_URL` is configured, maintains an outbound WebSocket to the Cloudflare Worker with heartbeat and exponential backoff reconnect.

### `@ollalink/relay`

Stateless Cloudflare Worker + SQLite-backed Durable Object (`RelayRoom`):

- Multiplexes mobile WebSocket clients onto a single bridge tunnel per `roomId`.
- Provides ephemeral short-code registration (`POST /pair/register`) and resolution (`GET /pair/resolve/:code`) with short TTLs for initial off-LAN pairing.
- Stores no chat payloads and logs no message contents.

### `@ollalink/mobile`

Expo React Native client sharing one `InferenceProvider` abstraction across `OnDeviceProvider` and `RemoteMacProvider`:

- **Persistence**: Conversations, messages, paired bridge metadata, settings, and downloaded local model metadata live in `expo-sqlite` (WAL mode). Secrets (`mobileId`, per-bridge `deviceSecret`) live exclusively in `expo-secure-store`.
- **Dual-path transport**: `BridgeClient.connectAuthenticated()` probes LAN with a 1500 ms timeout when a relay is configured and falls back to the relay automatically. When mDNS detects a paired Mac on LAN while connected via relay and idle, the client switches back to LAN.
- **On-device downloads**: `OciModelDownloader` uses `expo-file-system` resumable downloads, requests a Mac LAN blob ticket first when on LAN, computes smoothed throughput/ETA, validates the GGUF header, and runs streaming 4 MB-chunk SHA-256 verification before atomically moving `.part` to `.gguf`.
- **On-device inference**: `OnDeviceProvider` wraps `llama.rn`, caps context conservatively for mobile memory safety, and keeps at most one `LlamaContext` resident at a time.

## Session Cryptography (`e2ee-v1`)

1. **Pairing**: Client and bridge exchange fresh ephemeral X25519 public keys and nonces (`pair.init` / `pair.challenge`). The user enters the 6-digit code displayed on the Mac. Both sides derive `clientProof`, `bridgeProof`, and a persistent 256-bit `deviceSecret` from `X25519(priv, peerPub)` and the transcript. The 6-digit code itself is never transmitted.
2. **Reconnect**: Client sends `auth.hello` with `mobileId`, `clientNonce`, and a fresh `mobileEphPub`. Bridge responds with `auth.challenge` (`serverNonce`, `bridgeEphPub`). Client proves possession of `deviceSecret` via `auth.verify`.
3. **Directional keys**: After `pair.complete` or `auth.ok`, both sides derive independent directional keys (`K_c2b`, `K_b2c`) and 4-byte nonce prefixes via `HKDF-SHA256(X25519 || deviceSecret, salt=clientNonce||serverNonce, info="ollalink-e2ee-v1:...")`.
4. **Framing & replay protection**: Every post-handshake message is encrypted with AES-256-GCM using a 96-bit nonce (`prefix4 || uint64_be(seq)`) and AAD (`v|sessionId|direction|seq`). Receivers require strictly increasing `seq` and reject plaintext frames (`E2EE_REQUIRED`) once E2EE is active.
