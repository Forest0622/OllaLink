import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  E2eeSession,
  EncryptedEnvelopeSchema,
  createEphemeralKeyPair,
  deriveSessionKeys,
  generateRemotePairCode,
  parseRemotePairInput,
} from '../index';

const csprng = (len: number) => new Uint8Array(randomBytes(len));

describe('@ollalink/protocol Phase 3 E2EE (X25519 + HKDF-SHA256 + AES-256-GCM)', () => {
  const setupPair = () => {
    const clientEph = createEphemeralKeyPair(csprng);
    const bridgeEph = createEphemeralKeyPair(csprng);
    const deviceSecretHex = randomBytes(32).toString('hex');
    const sessionId = 'sess-e2ee-test-001';
    const clientNonce = randomBytes(16).toString('hex');
    const serverNonce = randomBytes(16).toString('hex');

    const clientKeys = deriveSessionKeys({
      myPrivateKeyHex: clientEph.privateKeyHex,
      peerPublicKeyHex: bridgeEph.publicKeyHex,
      deviceSecretHex,
      sessionId,
      clientNonce,
      serverNonce,
    });

    const bridgeKeys = deriveSessionKeys({
      myPrivateKeyHex: bridgeEph.privateKeyHex,
      peerPublicKeyHex: clientEph.publicKeyHex,
      deviceSecretHex,
      sessionId,
      clientNonce,
      serverNonce,
    });

    return {
      client: new E2eeSession('client', sessionId, clientKeys),
      bridge: new E2eeSession('bridge', sessionId, bridgeKeys),
    };
  };

  it('encrypts and decrypts bidirectional frames with opaque ciphertext', () => {
    const { client, bridge } = setupPair();
    const secretPrompt = JSON.stringify({
      type: 'chat.send',
      model: 'qwen2.5:14b',
      prompt: '绝密私有代码审查内容',
    });

    const wireC2B = client.encryptJson(secretPrompt);
    // Zero-knowledge guarantee: ciphertext wire string must never leak plaintext
    expect(wireC2B).not.toContain('qwen2.5:14b');
    expect(wireC2B).not.toContain('绝密私有代码');

    const envC2B = EncryptedEnvelopeSchema.parse(JSON.parse(wireC2B));
    expect(envC2B.mode).toBe('e2ee-v1');
    expect(envC2B.dir).toBe('c2b');
    expect(envC2B.seq).toBe(1);
    expect(bridge.decryptEnvelope(envC2B)).toBe(secretPrompt);

    const reply = JSON.stringify({ type: 'chat.chunk', text: '安全解密成功' });
    const wireB2C = bridge.encryptJson(reply);
    const envB2C = EncryptedEnvelopeSchema.parse(JSON.parse(wireB2C));
    expect(envB2C.dir).toBe('b2c');
    expect(client.decryptEnvelope(envB2C)).toBe(reply);
  });

  it('rejects tampered ciphertext or tampered AAD metadata', () => {
    const { client, bridge } = setupPair();
    const wire = client.encryptJson('{"type":"ping","ts":123}');
    const env = EncryptedEnvelopeSchema.parse(JSON.parse(wire));

    // Flip a character inside base64 ciphertext
    const chars = env.ct.split('');
    chars[5] = chars[5] === 'A' ? 'B' : 'A';
    expect(() => bridge.decryptEnvelope({ ...env, ct: chars.join('') })).toThrow();

    // Tamper with seq (bound via AAD & Nonce)
    expect(() => bridge.decryptEnvelope({ ...env, seq: env.seq + 1 })).toThrow();

    // Cross-direction reflection attack: client sending its own c2b frame back to itself
    expect(() => client.decryptEnvelope(env)).toThrow(/direction mismatch/);
  });

  it('rejects replayed or out-of-order sequence numbers', () => {
    const { client, bridge } = setupPair();
    const env1 = EncryptedEnvelopeSchema.parse(JSON.parse(client.encryptJson('{"n":1}')));
    const env2 = EncryptedEnvelopeSchema.parse(JSON.parse(client.encryptJson('{"n":2}')));

    expect(bridge.decryptEnvelope(env2)).toBe('{"n":2}');
    // Replaying seq=2 or older seq=1 must both be rejected
    expect(() => bridge.decryptEnvelope(env2)).toThrow(/replay/i);
    expect(() => bridge.decryptEnvelope(env1)).toThrow(/replay/i);
  });

  it('generates and parses remote pairing short codes and URIs', () => {
    const code = generateRemotePairCode(csprng);
    expect(code).toMatch(/^OLK-[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);

    expect(parseRemotePairInput(code.toLowerCase())).toEqual({ code });
    expect(
      parseRemotePairInput(`ollalink://pair?code=${code}&relay=wss://relay.example.workers.dev`),
    ).toEqual({
      code,
      relayUrl: 'wss://relay.example.workers.dev',
    });
    expect(parseRemotePairInput('invalid')).toBeNull();
  });
});
