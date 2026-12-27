import { x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

export interface EphemeralKeyPair {
  privateKeyHex: string;
  publicKeyHex: string;
}

export interface PairingMaterialInput {
  myPrivateKeyHex: string;
  peerPublicKeyHex: string;
  pairingCode: string;
  mobileId: string;
  bridgeId: string;
  clientNonce: string;
  serverNonce: string;
}

export interface PairingMaterial {
  clientProof: string;
  bridgeProof: string;
  deviceSecret: string;
}

export interface ReconnectProofInput {
  deviceSecretHex: string;
  mobileId: string;
  bridgeId: string;
  clientNonce: string;
  serverNonce: string;
}

const INFO_PAIR_AUTH = utf8ToBytes('ollalink-pair-auth-v1');
const INFO_DEVICE_SECRET = utf8ToBytes('ollalink-device-secret-v1');

/**
 * Generates an X25519 ephemeral keypair using a caller-provided CSPRNG
 * (Node crypto.randomBytes on Bridge; expo-crypto getRandomValues on Mobile).
 */
export function createEphemeralKeyPair(
  getRandomBytes: (length: number) => Uint8Array,
): EphemeralKeyPair {
  const priv = getRandomBytes(32);
  const pub = x25519.getPublicKey(priv);
  return {
    privateKeyHex: bytesToHex(priv),
    publicKeyHex: bytesToHex(pub),
  };
}

/**
 * Computes a short 8-hex-character fingerprint from arbitrary public identity bytes/string.
 */
export function computeShortFingerprint(identityInput: string): string {
  const digest = sha256(utf8ToBytes(identityInput));
  return bytesToHex(digest).slice(0, 8);
}

/**
 * Derives mutual verification proofs and a shared 256-bit persistent deviceSecret
 * from ephemeral X25519 ECDH + the 6-digit out-of-band confirmation code.
 * Neither the 6-digit code nor the resulting deviceSecret is ever sent over the wire.
 */
export function derivePairingMaterial(input: PairingMaterialInput): PairingMaterial {
  const normalizedCode = input.pairingCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalizedCode)) {
    throw new Error('Pairing code must be exactly 6 digits');
  }

  const sharedSecret = x25519.getSharedSecret(
    hexToBytes(input.myPrivateKeyHex),
    hexToBytes(input.peerPublicKeyHex),
  );

  const nonceSalt = utf8ToBytes(`${input.clientNonce}:${input.serverNonce}`);
  const pairAuthKey = hkdf(sha256, sharedSecret, nonceSalt, INFO_PAIR_AUTH, 32);

  const secretSalt = utf8ToBytes(
    `${normalizedCode}:${input.clientNonce}:${input.serverNonce}`,
  );
  const deviceSecretBytes = hkdf(
    sha256,
    sharedSecret,
    secretSalt,
    INFO_DEVICE_SECRET,
    32,
  );

  const transcriptBase = `${normalizedCode}:${input.mobileId}:${input.bridgeId}:${input.clientNonce}:${input.serverNonce}`;
  const clientProof = bytesToHex(
    hmac(sha256, pairAuthKey, utf8ToBytes(`client:${transcriptBase}`)),
  );
  const bridgeProof = bytesToHex(
    hmac(sha256, pairAuthKey, utf8ToBytes(`bridge:${transcriptBase}`)),
  );

  return {
    clientProof,
    bridgeProof,
    deviceSecret: bytesToHex(deviceSecretBytes),
  };
}

/**
 * Computes the challenge-response authentication proof for passwordless reconnects
 * using the persisted 256-bit deviceSecret.
 */
export function computeReconnectProof(input: ReconnectProofInput): string {
  const key = hexToBytes(input.deviceSecretHex);
  const message = utf8ToBytes(
    `auth-v1:${input.mobileId}:${input.bridgeId}:${input.clientNonce}:${input.serverNonce}`,
  );
  return bytesToHex(hmac(sha256, key, message));
}

/**
 * Constant-time hex string equality check to avoid timing side channels.
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  const normA = a.toLowerCase();
  const normB = b.toLowerCase();
  if (normA.length !== normB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < normA.length; i++) {
    diff |= normA.charCodeAt(i) ^ normB.charCodeAt(i);
  }
  return diff === 0;
}
