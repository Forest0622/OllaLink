import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  PROTOCOL_VERSION,
  ThinkingStreamParser,
  computeReconnectProof,
  constantTimeEqualHex,
  createEphemeralKeyPair,
  derivePairingMaterial,
  parseBridgeEnvelope,
  parseClientEnvelope,
  wrapBridgeFrame,
  wrapClientFrame,
} from '../index';

describe('@ollalink/protocol frames', () => {
  it('round-trips client and bridge envelopes', () => {
    const clientJson = wrapClientFrame({
      type: 'chat.send',
      requestId: 'req-1',
      model: 'qwen3.5:4b',
      messages: [{ role: 'user', content: 'hello' }],
      options: { numCtx: 32768, temperature: 0.7, topP: 0.9 },
    });
    const parsedClient = parseClientEnvelope(clientJson);
    expect(parsedClient.v).toBe(PROTOCOL_VERSION);
    expect(parsedClient.mode).toBe('lan-auth');
    expect(parsedClient.frame.type).toBe('chat.send');
    if (parsedClient.frame.type === 'chat.send') {
      expect(parsedClient.frame.options?.temperature).toBe(0.7);
      expect(parsedClient.frame.options?.topP).toBe(0.9);
    }

    const bridgeJson = wrapBridgeFrame({
      type: 'chat.chunk',
      requestId: 'req-1',
      chunk: { type: 'content_delta', text: 'world' },
    });
    const parsedBridge = parseBridgeEnvelope(bridgeJson);
    expect(parsedBridge.frame.type).toBe('chat.chunk');
  });

  it('rejects malformed frames', () => {
    expect(() =>
      parseClientEnvelope(JSON.stringify({ v: 99, mode: 'lan-auth', frame: { type: 'ping', ts: 1 } })),
    ).toThrow();
  });

  it('parses handshake and system.status frames with or without optional host platform', () => {
    const withPlatform = parseBridgeEnvelope(
      wrapBridgeFrame({
        type: 'auth.ok',
        sessionId: 'session-12345678',
        bridgeId: 'bridge-win-1',
        bridgeName: 'RTX-4090-PC',
        bridgePlatform: 'windows',
        bridgeFingerprint: 'abcd1234',
        ollamaOnline: true,
        bridgeVersion: '0.4.0',
      }),
    );
    expect(withPlatform.frame.type).toBe('auth.ok');
    if (withPlatform.frame.type === 'auth.ok') {
      expect(withPlatform.frame.bridgePlatform).toBe('windows');
    }

    const legacyWithoutPlatform = parseBridgeEnvelope(
      wrapBridgeFrame({
        type: 'system.status.res',
        requestId: 'sys-legacy-1',
        ollamaOnline: true,
        bridgeVersion: '0.3.0',
        via: 'lan',
        runningModels: [],
      }),
    );
    expect(legacyWithoutPlatform.frame.type).toBe('system.status.res');
    if (legacyWithoutPlatform.frame.type === 'system.status.res') {
      expect(legacyWithoutPlatform.frame.hostPlatform).toBeUndefined();
    }
  });
});

describe('@ollalink/protocol pairing crypto', () => {
  const rng = (len: number) => new Uint8Array(randomBytes(len));

  it('derives identical proofs and persistent deviceSecret on both sides', () => {
    const mobileEph = createEphemeralKeyPair(rng);
    const bridgeEph = createEphemeralKeyPair(rng);
    const clientNonce = randomBytes(16).toString('hex');
    const serverNonce = randomBytes(16).toString('hex');
    const pairingCode = '482915';

    const mobileMat = derivePairingMaterial({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: bridgeEph.publicKeyHex,
      pairingCode,
      mobileId: 'mobile-device-1',
      bridgeId: 'bridge-mac-1',
      clientNonce,
      serverNonce,
    });

    const bridgeMat = derivePairingMaterial({
      myPrivateKeyHex: bridgeEph.privateKeyHex,
      peerPublicKeyHex: mobileEph.publicKeyHex,
      pairingCode,
      mobileId: 'mobile-device-1',
      bridgeId: 'bridge-mac-1',
      clientNonce,
      serverNonce,
    });

    expect(constantTimeEqualHex(mobileMat.clientProof, bridgeMat.clientProof)).toBe(true);
    expect(constantTimeEqualHex(mobileMat.bridgeProof, bridgeMat.bridgeProof)).toBe(true);
    expect(constantTimeEqualHex(mobileMat.deviceSecret, bridgeMat.deviceSecret)).toBe(true);

    // Wrong 6-digit code produces mismatched proofs
    const wrongMat = derivePairingMaterial({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: bridgeEph.publicKeyHex,
      pairingCode: '000000',
      mobileId: 'mobile-device-1',
      bridgeId: 'bridge-mac-1',
      clientNonce,
      serverNonce,
    });
    expect(constantTimeEqualHex(wrongMat.clientProof, bridgeMat.clientProof)).toBe(false);

    // Passwordless reconnect challenge-response matches
    const cNonce2 = randomBytes(16).toString('hex');
    const sNonce2 = randomBytes(16).toString('hex');
    const p1 = computeReconnectProof({
      deviceSecretHex: mobileMat.deviceSecret,
      mobileId: 'mobile-device-1',
      bridgeId: 'bridge-mac-1',
      clientNonce: cNonce2,
      serverNonce: sNonce2,
    });
    const p2 = computeReconnectProof({
      deviceSecretHex: bridgeMat.deviceSecret,
      mobileId: 'mobile-device-1',
      bridgeId: 'bridge-mac-1',
      clientNonce: cNonce2,
      serverNonce: sNonce2,
    });
    expect(constantTimeEqualHex(p1, p2)).toBe(true);
  });
});

describe('@ollalink/protocol ThinkingStreamParser', () => {
  it('splits <think>...</think> across arbitrary 1-character chunks cleanly', () => {
    let clock = 1000;
    const parser = new ThinkingStreamParser(() => clock);
    const full = '<think>step 1\nstep 2</think>\n\nFinal answer: 42.';
    let thinking = '';
    let content = '';

    for (const ch of full) {
      clock += 100;
      for (const ev of parser.pushContent(ch)) {
        if (ev.type === 'thinking') thinking += ev.text;
        else content += ev.text;
      }
    }
    for (const ev of parser.flush()) {
      if (ev.type === 'thinking') thinking += ev.text;
      else content += ev.text;
    }

    expect(thinking).toBe('step 1\nstep 2');
    expect(content).toBe('Final answer: 42.');
    expect(parser.durationMs).toBeGreaterThan(0);
  });

  it('preserves normal angle brackets in code without losing characters', () => {
    const parser = new ThinkingStreamParser();
    const text = 'if (a < b && c <think_not> d) return a <';
    let content = '';
    for (const ev of parser.pushContent(text)) {
      expect(ev.type).toBe('content');
      content += ev.text;
    }
    for (const ev of parser.flush()) {
      expect(ev.type).toBe('content');
      content += ev.text;
    }
    expect(content).toBe(text);
  });

  it('handles native thinking deltas followed by content', () => {
    let clock = 5000;
    const parser = new ThinkingStreamParser(() => clock);
    const e1 = parser.pushNativeThinking('reasoning...');
    clock = 7400;
    const e2 = parser.pushContent('Answer!');
    expect(e1).toEqual([{ type: 'thinking', text: 'reasoning...' }]);
    expect(e2).toEqual([{ type: 'content', text: 'Answer!' }]);
    expect(parser.durationMs).toBe(2400);
  });
});
