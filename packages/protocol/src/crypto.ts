import { x25519 } from '@noble/curves/ed25519';
import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToUtf8, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { z } from 'zod';

export type E2eeDirection = 'c2b' | 'b2c';
export type E2eeRole = 'client' | 'bridge';

export const EncryptedEnvelopeSchema = z.object({
  v: z.literal(1),
  mode: z.literal('e2ee-v1'),
  sid: z.string().min(8).max(128),
  dir: z.enum(['c2b', 'b2c']),
  seq: z.number().int().positive(),
  ct: z.string().min(20),
});

export type EncryptedEnvelope = z.infer<typeof EncryptedEnvelopeSchema>;

const INFO_KEY_C2B = utf8ToBytes('ollalink-v1-c2b');
const INFO_KEY_B2C = utf8ToBytes('ollalink-v1-b2c');
const INFO_NONCE_C2B = utf8ToBytes('ollalink-v1-nonce-c2b');
const INFO_NONCE_B2C = utf8ToBytes('ollalink-v1-nonce-b2c');

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    table[BASE64_CHARS.charCodeAt(i)] = i;
  }
  return table;
})();

export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 0x3f];
    out += BASE64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

export function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid base64 ciphertext length');
  }
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = BASE64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = BASE64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = BASE64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0;
    const d = BASE64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

export interface SessionKeyMaterialInput {
  myPrivateKeyHex: string;
  peerPublicKeyHex: string;
  deviceSecretHex: string;
  sessionId: string;
  clientNonce: string;
  serverNonce: string;
}

export interface DerivedSessionKeys {
  keyC2B: Uint8Array;
  keyB2C: Uint8Array;
  prefixC2B: Uint8Array;
  prefixB2C: Uint8Array;
}

/**
 * Derives forward-secret directional AES-256-GCM keys and 4-byte nonce prefixes
 * binding ephemeral X25519 ECDH with the authenticated persistent deviceSecret.
 */
export function deriveSessionKeys(input: SessionKeyMaterialInput): DerivedSessionKeys {
  const ecdhShared = x25519.getSharedSecret(
    hexToBytes(input.myPrivateKeyHex),
    hexToBytes(input.peerPublicKeyHex),
  );
  const ikm = concatBytes(ecdhShared, hexToBytes(input.deviceSecretHex));
  const salt = utf8ToBytes(`${input.sessionId}:${input.clientNonce}:${input.serverNonce}`);

  return {
    keyC2B: hkdf(sha256, ikm, salt, INFO_KEY_C2B, 32),
    keyB2C: hkdf(sha256, ikm, salt, INFO_KEY_B2C, 32),
    prefixC2B: hkdf(sha256, ikm, salt, INFO_NONCE_C2B, 4),
    prefixB2C: hkdf(sha256, ikm, salt, INFO_NONCE_B2C, 4),
  };
}

function buildNonce(prefix4: Uint8Array, seq: number): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce.set(prefix4.subarray(0, 4), 0);
  const view = new DataView(nonce.buffer);
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  view.setUint32(4, hi, false); // big-endian 64-bit monotonic counter
  view.setUint32(8, lo, false);
  return nonce;
}

function buildAad(sessionId: string, dir: E2eeDirection, seq: number): Uint8Array {
  return utf8ToBytes(`ollalink:v1:${sessionId}:${dir}:${seq}`);
}

/**
 * Stateful per-WebSocket-session AES-256-GCM transport cipher with strict
 * monotonic sequence enforcement (anti-replay, anti-reorder, anti-cross-direction).
 */
export class E2eeSession {
  private readonly sendDir: E2eeDirection;
  private readonly recvDir: E2eeDirection;
  private readonly sendKey: Uint8Array;
  private readonly recvKey: Uint8Array;
  private readonly sendPrefix: Uint8Array;
  private readonly recvPrefix: Uint8Array;
  private sendSeq = 0;
  private recvLastSeq = 0;

  constructor(
    readonly role: E2eeRole,
    readonly sessionId: string,
    keys: DerivedSessionKeys,
  ) {
    if (role === 'client') {
      this.sendDir = 'c2b';
      this.recvDir = 'b2c';
      this.sendKey = keys.keyC2B;
      this.recvKey = keys.keyB2C;
      this.sendPrefix = keys.prefixC2B;
      this.recvPrefix = keys.prefixB2C;
    } else {
      this.sendDir = 'b2c';
      this.recvDir = 'c2b';
      this.sendKey = keys.keyB2C;
      this.recvKey = keys.keyC2B;
      this.sendPrefix = keys.prefixB2C;
      this.recvPrefix = keys.prefixC2B;
    }
  }

  encryptJson(plaintextJson: string): string {
    this.sendSeq += 1;
    const seq = this.sendSeq;
    const nonce = buildNonce(this.sendPrefix, seq);
    const aad = buildAad(this.sessionId, this.sendDir, seq);
    const cipher = gcm(this.sendKey, nonce, aad);
    const ciphertext = cipher.encrypt(utf8ToBytes(plaintextJson));

    const envelope: EncryptedEnvelope = {
      v: 1,
      mode: 'e2ee-v1',
      sid: this.sessionId,
      dir: this.sendDir,
      seq,
      ct: encodeBase64(ciphertext),
    };
    return JSON.stringify(envelope);
  }

  decryptEnvelope(envelope: EncryptedEnvelope): string {
    if (envelope.sid !== this.sessionId) {
      throw new Error('E2EE session ID mismatch');
    }
    if (envelope.dir !== this.recvDir) {
      throw new Error('E2EE frame direction mismatch');
    }
    if (envelope.seq <= this.recvLastSeq) {
      throw new Error(`E2EE replay detected (seq=${envelope.seq} <= ${this.recvLastSeq})`);
    }

    const nonce = buildNonce(this.recvPrefix, envelope.seq);
    const aad = buildAad(this.sessionId, envelope.dir, envelope.seq);
    const cipher = gcm(this.recvKey, nonce, aad);
    const plaintext = cipher.decrypt(decodeBase64(envelope.ct));

    // Only advance watermark after AEAD authentication tag succeeds
    this.recvLastSeq = envelope.seq;
    return bytesToUtf8(plaintext);
  }
}

export function isEncryptedEnvelope(raw: unknown): raw is EncryptedEnvelope {
  return EncryptedEnvelopeSchema.safeParse(raw).success;
}

const REMOTE_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * Generates an unambiguous human-readable remote pairing code `OLK-XXXX-XXXX`.
 */
export function generateRemotePairCode(getRandomBytes: (length: number) => Uint8Array): string {
  const bytes = getRandomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += REMOTE_CODE_ALPHABET[(bytes[i] ?? 0) % REMOTE_CODE_ALPHABET.length];
  }
  return `OLK-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export interface ParsedRemotePairInput {
  code: string;
  relayUrl?: string;
}

/**
 * React-Native-safe query string parser (avoids `URLSearchParams.get()`,
 * which throws "not implemented" in React Native's built-in URL polyfill).
 */
function parseQueryStringSafe(queryString: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cleaned = queryString.startsWith('?') ? queryString.slice(1) : queryString;
  for (const part of cleaned.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1);
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      if (key) out[key] = val;
    } catch {
      if (rawKey) out[rawKey] = rawVal;
    }
  }
  return out;
}

/**
 * Parses either a human-readable remote pairing short code (`OLK-8492-3175`)
 * or a pasted/scanned pairing link (`ollalink://pair?code=OLK-8492-3175&relay=wss://...`).
 * Implemented without `new URL()` / `URLSearchParams.get()` for 100% React Native Hermes compatibility.
 */
export function parseRemotePairInput(input: string): ParsedRemotePairInput | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^ollalink:\/\/pair/i.test(trimmed)) {
    const qIdx = trimmed.indexOf('?');
    if (qIdx === -1) return null;
    const hashIdx = trimmed.indexOf('#', qIdx);
    const queryPart = hashIdx === -1 ? trimmed.slice(qIdx + 1) : trimmed.slice(qIdx + 1, hashIdx);
    const params = parseQueryStringSafe(queryPart);
    const code = params.code?.trim().toUpperCase();
    const relay = params.relay?.trim();
    if (code && /^OLK-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
      return { code, relayUrl: relay || undefined };
    }
    return null;
  }

  const normalized = trimmed.toUpperCase().replace(/\s+/g, '');
  if (/^OLK-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized)) {
    return { code: normalized };
  }
  return null;
}
