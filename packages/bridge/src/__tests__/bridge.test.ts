import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  E2eeSession,
  EncryptedEnvelopeSchema,
  computeReconnectProof,
  createEphemeralKeyPair,
  derivePairingMaterial,
  deriveSessionKeys,
  parseBridgeEnvelope,
  wrapClientFrame,
  type BridgeFrame,
  type ClientFrame,
} from '@ollalink/protocol';
import { assertLoopbackOllamaUrl, resolveBridgeConfig } from '../config';
import { renderSvgQr, renderTerminalQr } from '../pairing/qr';
import { isLoopbackRemoteAddress } from '../server/pair-web';
import { BridgeServer } from '../server/ws-server';

function sendClientFrame(ws: WebSocket, frame: ClientFrame, e2ee?: E2eeSession | null): void {
  if (e2ee) {
    ws.send(e2ee.encryptJson(wrapClientFrame(frame, 'e2ee-v1')));
  } else {
    ws.send(wrapClientFrame(frame, 'lan-auth'));
  }
}

function decodeServerMessage(rawText: string, e2ee?: E2eeSession | null): { frame: BridgeFrame; encrypted: boolean } {
  const parsed = JSON.parse(rawText);
  const enc = EncryptedEnvelopeSchema.safeParse(parsed);
  if (enc.success) {
    if (!e2ee) {
      throw new Error('Received encrypted frame without client E2eeSession');
    }
    const plaintext = e2ee.decryptEnvelope(enc.data);
    return { frame: parseBridgeEnvelope(plaintext).frame, encrypted: true };
  }
  return { frame: parseBridgeEnvelope(rawText).frame, encrypted: false };
}

function waitForFrame(
  ws: WebSocket,
  e2ee?: E2eeSession | null,
  predicate?: (f: BridgeFrame) => boolean,
): Promise<{ frame: BridgeFrame; encrypted: boolean }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for bridge frame')), 5000);
    const handler = (raw: WebSocket.RawData) => {
      try {
        const decoded = decodeServerMessage(raw.toString('utf8'), e2ee);
        if (!predicate || predicate(decoded.frame)) {
          clearTimeout(timer);
          ws.off('message', handler);
          resolve(decoded);
        }
      } catch (err) {
        clearTimeout(timer);
        ws.off('message', handler);
        reject(err);
      }
    };
    ws.on('message', handler);
  });
}

function createMockOllamaServer(
  onAbort?: () => void,
  onImagesReceived?: (images: string[] | undefined) => void,
  onChatPayload?: (payload: {
    messages: Array<{ role?: string; content: string; images?: string[] }>;
    options?: Record<string, number>;
  }) => void,
): http.Server {
  let loadedModels = [
    {
      name: 'qwen3.5:4b',
      size: 2_600_000_000,
      size_vram: 2_600_000_000,
      context_length: 32768,
    },
  ];
  return http.createServer((req, res) => {
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.6.0' }));
      return;
    }
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'qwen3.5:4b',
              size: 2_600_000_000,
              details: { parameter_size: '4B', quantization_level: 'Q4_K_M' },
            },
          ],
        }),
      );
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: loadedModels }));
      return;
    }
    if (req.url === '/api/generate') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { model?: string; keep_alive?: number };
        if (parsed.keep_alive === 0 && parsed.model) {
          loadedModels = loadedModels.filter((m) => m.name !== parsed.model);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ done: true }));
      });
      return;
    }
    if (req.url === '/api/pull') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(`${JSON.stringify({ status: 'pulling manifest' })}\n`);
        res.write(`${JSON.stringify({ status: 'downloading', completed: 50, total: 100 })}\n`);
        res.write(`${JSON.stringify({ status: 'success' })}\n`);
        res.end();
      });
      return;
    }
    if (req.url === '/api/chat') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body) as {
          messages: Array<{ role?: string; content: string; images?: string[] }>;
          options?: Record<string, number>;
        };
        onChatPayload?.(parsed);
        const lastMsg = parsed.messages[parsed.messages.length - 1];
        onImagesReceived?.(lastMsg?.images);
        const lastText = lastMsg?.content ?? '';
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });

        if (lastText === 'SLOW_ABORT') {
          res.write(`${JSON.stringify({ message: { content: 'Starting...' }, done: false })}\n`);
          const interval = setInterval(() => {
            if (!res.writableEnded) {
              res.write(`${JSON.stringify({ message: { content: ' tick' }, done: false })}\n`);
            }
          }, 50);
          req.on('close', () => {
            onAbort?.();
            clearInterval(interval);
          });
          return;
        }

        const chunks = [
          { message: { content: '<thi' }, done: false },
          { message: { content: 'nk>planning' }, done: false },
          { message: { content: ' step</think>\n\nHello ' }, done: false },
          { message: { content: 'OllaLink!' }, done: false },
          {
            message: { content: '' },
            done: true,
            eval_count: 40,
            eval_duration: 1_000_000_000,
          },
        ];
        for (const c of chunks) {
          res.write(`${JSON.stringify(c)}\n`);
        }
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

describe('@ollalink/bridge security, E2EE, blob proxy & relay e2e flow', () => {
  const cleanupFns: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop();
      await fn?.();
    }
  });

  it('renders terminal and SVG QR codes and enforces loopback-only access on /pair GUI', async () => {
    const uri = 'ollalink://pair?code=OLK-8492-3175&relay=wss%3A%2F%2Frelay.example.workers.dev';
    const plain = renderTerminalQr(uri, { ansi: false });
    const plainLines = plain.split('\n');
    expect(plainLines.length).toBeGreaterThanOrEqual(12);
    expect(plainLines[0]?.length).toBe(plainLines[plainLines.length - 1]?.length);
    expect(plain).toMatch(/[█▀▄]/);

    const ansi = renderTerminalQr(uri, { ansi: true });
    expect(ansi).toContain('\x1b[30;47m');
    expect(ansi).toContain('\x1b[0m');

    const svg = await renderSvgQr(uri);
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');

    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('::1')).toBe(true);
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('192.168.1.50')).toBe(false);
    expect(isLoopbackRemoteAddress('::ffff:10.0.0.2')).toBe(false);
  });

  it('rejects non-loopback Ollama upstream URLs', () => {
    expect(assertLoopbackOllamaUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
    expect(assertLoopbackOllamaUrl('http://localhost:11434')).toBe('http://localhost:11434');
    expect(() => assertLoopbackOllamaUrl('http://192.168.1.50:11434')).toThrow(/Security policy/);
    expect(() => assertLoopbackOllamaUrl('http://0.0.0.0:11434')).toThrow(/Security policy/);
  });

  it('enforces auth gate, E2EE pairing, plaintext downgrade rejection, blob ticket Range serving, E2EE reconnect & revocation', async () => {
    let abortObserved = false;
    let observedImages: string[] | undefined;
    let observedChatOptions: Record<string, number> | undefined;
    let observedSystemPrompt: string | undefined;
    const mockOllama = createMockOllamaServer(
      () => {
        abortObserved = true;
      },
      (imgs) => {
        if (imgs) observedImages = imgs;
      },
      (payload) => {
        if (payload.options) observedChatOptions = payload.options;
        const sys = payload.messages.find((m) => m.role === 'system');
        if (sys) observedSystemPrompt = sys.content;
      },
    );

    await new Promise<void>((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));
    const ollamaPort = (mockOllama.address() as { port: number }).port;
    cleanupFns.push(() => new Promise<void>((r) => mockOllama.close(() => r())));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-bridge-test-'));
    cleanupFns.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // Prepare a dummy cached Ollama blob on Mac disk
    const modelsDir = path.join(tmpDir, 'ollama-models');
    const blobsDir = path.join(modelsDir, 'blobs');
    fs.mkdirSync(blobsDir, { recursive: true });
    const dummyDigest = `sha256:${'a'.repeat(64)}`;
    const dummyBlobContent = Buffer.from('GGUF_MOCK_WEIGHT_PAYLOAD_0123456789_OLLALINK');
    fs.writeFileSync(path.join(blobsDir, dummyDigest.replace(':', '-')), dummyBlobContent);

    let capturedCode = '';
    const bridge = new BridgeServer({
      config: resolveBridgeConfig({
        port: 0,
        host: '127.0.0.1',
        ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`,
        ollamaModelsDir: modelsDir,
        dataDir: tmpDir,
        displayName: 'Test Linux GPU',
        hostPlatform: 'linux',
        enableMdns: false,
        enableNotifications: false,
      }),
      onPairingCode: (ev) => {
        capturedCode = ev.pairingCode;
      },
      logger: () => {},
    });

    const { port, bridgeId } = await bridge.start();
    cleanupFns.push(() => bridge.stop());

    // 0. Local loopback GUI pairing page & status endpoint work on 127.0.0.1
    const pairHtmlRes = await fetch(`http://127.0.0.1:${port}/pair`);
    expect(pairHtmlRes.status).toBe(200);
    expect(await pairHtmlRes.text()).toContain('OllaLink · Test Linux GPU');
    const pairStatusRes = await fetch(`http://127.0.0.1:${port}/pair/api/status`);
    expect(pairStatusRes.status).toBe(200);
    const pairStatusJson = (await pairStatusRes.json()) as { pending: unknown; displayName: string };
    expect(pairStatusJson.displayName).toBe('Test Linux GPU');
    expect(pairStatusJson.pending).toBeNull();

    // 1. Connect mobile client
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    cleanupFns.push(() => ws.close());

    // 2. Unauthenticated request must be blocked
    sendClientFrame(ws, { type: 'models.list', requestId: 'unauth-1' });
    const { frame: errFrame } = await waitForFrame(ws);
    expect(errFrame.type).toBe('error');
    if (errFrame.type === 'error') {
      expect(errFrame.code).toBe('UNAUTHORIZED');
    }

    // 3. Initiate 6-digit pairing
    const mobileId = 'iphone-test-001';
    const mobileEph = createEphemeralKeyPair((len) => new Uint8Array(randomBytes(len)));
    const clientNonce = randomBytes(16).toString('hex');

    sendClientFrame(ws, {
      type: 'pair.init',
      mobileId,
      mobileName: 'iPhone 16 Pro',
      mobileEphPub: mobileEph.publicKeyHex,
      clientNonce,
    });

    const { frame: challenge } = await waitForFrame(ws);
    expect(challenge.type).toBe('pair.challenge');
    if (challenge.type !== 'pair.challenge') return;
    expect(challenge.bridgePlatform).toBe('linux');
    expect(capturedCode).toMatch(/^\d{6}$/);

    // 4. Wrong 6-digit code fails cleanly
    const wrongMat = derivePairingMaterial({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: challenge.bridgeEphPub,
      pairingCode: capturedCode === '000000' ? '111111' : '000000',
      mobileId,
      bridgeId: challenge.bridgeId,
      clientNonce,
      serverNonce: challenge.serverNonce,
    });
    sendClientFrame(ws, {
      type: 'pair.verify',
      sessionId: challenge.sessionId,
      proof: wrongMat.clientProof,
    });
    const { frame: rejected } = await waitForFrame(ws);
    expect(rejected.type).toBe('pair.rejected');
    if (rejected.type === 'pair.rejected') {
      expect(rejected.reason).toBe('invalid_code');
      expect(rejected.remainingAttempts).toBe(4);
    }

    // 5. Correct 6-digit code succeeds & activates E2EE
    const validMat = derivePairingMaterial({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: challenge.bridgeEphPub,
      pairingCode: capturedCode,
      mobileId,
      bridgeId: challenge.bridgeId,
      clientNonce,
      serverNonce: challenge.serverNonce,
    });
    sendClientFrame(ws, {
      type: 'pair.verify',
      sessionId: challenge.sessionId,
      proof: validMat.clientProof,
    });
    const { frame: completed } = await waitForFrame(ws);
    expect(completed.type).toBe('pair.complete');
    if (completed.type !== 'pair.complete') return;
    expect(completed.bridgePlatform).toBe('linux');
    expect(completed.bridgeProof).toBe(validMat.bridgeProof);
    expect(completed.ollamaOnline).toBe(true);
    expect(completed.e2eeEnabled).toBe(true);

    const sessionKeys = deriveSessionKeys({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: challenge.bridgeEphPub,
      deviceSecretHex: validMat.deviceSecret,
      sessionId: challenge.sessionId,
      clientNonce,
      serverNonce: challenge.serverNonce,
    });
    const e2ee = new E2eeSession('client', challenge.sessionId, sessionKeys);

    // 5b. Plaintext downgrade attempt must be rejected with E2EE_REQUIRED
    sendClientFrame(ws, { type: 'models.list', requestId: 'downgrade-1' }, null);
    const downgradeRes = await waitForFrame(ws, e2ee);
    expect(downgradeRes.encrypted).toBe(true);
    expect(downgradeRes.frame.type).toBe('error');
    if (downgradeRes.frame.type === 'error') {
      expect(downgradeRes.frame.code).toBe('E2EE_REQUIRED');
    }

    // 6. List models over E2EE
    sendClientFrame(ws, { type: 'models.list', requestId: 'm-1' }, e2ee);
    const modelsRes = await waitForFrame(ws, e2ee);
    expect(modelsRes.encrypted).toBe(true);
    expect(modelsRes.frame.type).toBe('models.list.res');
    if (modelsRes.frame.type === 'models.list.res') {
      expect(modelsRes.frame.models[0]?.id).toBe('qwen3.5:4b');
      expect(modelsRes.frame.models[0]?.isLoadedInMemory).toBe(true);
    }

    // 6b. Authenticated LAN blob ticket + Range 206 + unauthenticated 403
    const unauthBlob = await fetch(`http://127.0.0.1:${port}/blobs/invalid-ticket-xyz`);
    expect(unauthBlob.status).toBe(403);

    sendClientFrame(
      ws,
      {
        type: 'blob.ticket.req',
        requestId: 'blob-1',
        modelRef: 'qwen3.5:4b',
        digest: dummyDigest,
        sourceUrl: `https://registry.ollama.ai/v2/library/qwen3.5/blobs/${dummyDigest}`,
      },
      e2ee,
    );
    const ticketRes = await waitForFrame(ws, e2ee);
    expect(ticketRes.encrypted).toBe(true);
    expect(ticketRes.frame.type).toBe('blob.ticket.res');
    if (ticketRes.frame.type === 'blob.ticket.res') {
      expect(ticketRes.frame.cachedOnMac).toBe(true);
      expect(ticketRes.frame.sizeBytes).toBe(dummyBlobContent.length);

      const rangeResp = await fetch(`http://127.0.0.1:${port}${ticketRes.frame.path}`, {
        headers: { Range: 'bytes=5-14' },
      });
      expect(rangeResp.status).toBe(206);
      const slice = Buffer.from(await rangeResp.arrayBuffer()).toString('utf8');
      expect(slice).toBe(dummyBlobContent.subarray(5, 15).toString('utf8'));
    }

    // 7. Streaming chat with split <think> tags + multimodal Vision images over E2EE
    const receivedThinking: string[] = [];
    const receivedContent: string[] = [];
    let tokPerSec = 0;

    sendClientFrame(
      ws,
      {
        type: 'chat.send',
        requestId: 'c-1',
        model: 'qwen3.5:4b',
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'hi', images: ['iVBORw0KGgo='] },
        ],
        options: { numCtx: 16384, temperature: 0.3, topP: 0.85 },
      },
      e2ee,
    );

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('chat timeout')), 5000);
      const onMsg = (raw: WebSocket.RawData) => {
        try {
          const decoded = decodeServerMessage(raw.toString('utf8'), e2ee);
          expect(decoded.encrypted).toBe(true);
          const frame = decoded.frame;
          if (frame.type === 'chat.chunk' && frame.requestId === 'c-1') {
            if (frame.chunk.type === 'thinking_delta') receivedThinking.push(frame.chunk.text);
            if (frame.chunk.type === 'content_delta') receivedContent.push(frame.chunk.text);
            if (frame.chunk.type === 'metrics') tokPerSec = frame.chunk.tokensPerSecond;
            if (frame.chunk.type === 'done') {
              clearTimeout(timer);
              ws.off('message', onMsg);
              resolve();
            }
          }
        } catch (err) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          reject(err);
        }
      };
      ws.on('message', onMsg);
    });

    expect(receivedThinking.join('')).toBe('planning step');
    expect(receivedContent.join('')).toBe('Hello OllaLink!');
    expect(tokPerSec).toBe(40);
    expect(observedImages).toEqual(['iVBORw0KGgo=']);
    expect(observedSystemPrompt).toBe('Be concise.');
    expect(observedChatOptions).toEqual({ num_ctx: 16384, temperature: 0.3, top_p: 0.85 });

    // 7b. Phase 4 Remote Compute Control: system.status, models.unload, models.ps, models.pull
    sendClientFrame(ws, { type: 'system.status', requestId: 'sys-1' }, e2ee);
    const sysRes = await waitForFrame(ws, e2ee);
    expect(sysRes.encrypted).toBe(true);
    expect(sysRes.frame.type).toBe('system.status.res');
    if (sysRes.frame.type === 'system.status.res') {
      expect(sysRes.frame.ollamaVersion).toBe('0.6.0');
      expect(sysRes.frame.hostPlatform).toBe('linux');
      expect(sysRes.frame.runningModels).toHaveLength(1);
      expect(sysRes.frame.runningModels[0]?.sizeVramBytes).toBe(2_600_000_000);
    }

    sendClientFrame(ws, { type: 'models.unload', requestId: 'unload-1', model: 'qwen3.5:4b' }, e2ee);
    const unloadRes = await waitForFrame(ws, e2ee);
    expect(unloadRes.frame.type).toBe('models.unload.res');
    if (unloadRes.frame.type === 'models.unload.res') {
      expect(unloadRes.frame.ok).toBe(true);
    }

    sendClientFrame(ws, { type: 'models.ps', requestId: 'ps-2' }, e2ee);
    const psAfter = await waitForFrame(ws, e2ee);
    expect(psAfter.frame.type).toBe('models.ps.res');
    if (psAfter.frame.type === 'models.ps.res') {
      expect(psAfter.frame.runningModels).toHaveLength(0);
    }

    sendClientFrame(ws, { type: 'models.pull', requestId: 'pull-1', model: 'qwen2.5:0.5b' }, e2ee);
    const pullDone = await waitForFrame(
      ws,
      e2ee,
      (f) => f.type === 'models.pull.progress' && f.requestId === 'pull-1' && f.done,
    );
    expect(pullDone.frame.type).toBe('models.pull.progress');
    if (pullDone.frame.type === 'models.pull.progress') {
      expect(pullDone.frame.status).toBe('success');
    }

    // 8. Real-time abort propagates to local Ollama over E2EE
    sendClientFrame(
      ws,
      {
        type: 'chat.send',
        requestId: 'c-abort',
        model: 'qwen3.5:4b',
        messages: [{ role: 'user', content: 'SLOW_ABORT' }],
      },
      e2ee,
    );
    await waitForFrame(
      ws,
      e2ee,
      (f) => f.type === 'chat.chunk' && f.requestId === 'c-abort' && f.chunk.type === 'content_delta',
    );
    sendClientFrame(ws, { type: 'chat.abort', requestId: 'c-abort' }, e2ee);
    const { frame: abortedDone } = await waitForFrame(
      ws,
      e2ee,
      (f) => f.type === 'chat.chunk' && f.requestId === 'c-abort' && f.chunk.type === 'done',
    );
    if (abortedDone.type === 'chat.chunk' && abortedDone.chunk.type === 'done') {
      expect(abortedDone.chunk.finishReason).toBe('abort');
    }
    expect(abortObserved).toBe(true);
    ws.close();

    // 9. Passwordless E2EE reconnect with persisted deviceSecret + fresh ephemeral X25519
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve) => ws2.once('open', resolve));
    cleanupFns.push(() => ws2.close());

    const cNonce2 = randomBytes(16).toString('hex');
    const mobileEph2 = createEphemeralKeyPair((len) => new Uint8Array(randomBytes(len)));
    sendClientFrame(ws2, {
      type: 'auth.hello',
      mobileId,
      clientNonce: cNonce2,
      mobileEphPub: mobileEph2.publicKeyHex,
    });
    const { frame: authChallenge } = await waitForFrame(ws2);
    expect(authChallenge.type).toBe('auth.challenge');
    if (authChallenge.type !== 'auth.challenge') return;
    expect(authChallenge.bridgeEphPub).toBeTruthy();

    const reconnectProof = computeReconnectProof({
      deviceSecretHex: validMat.deviceSecret,
      mobileId,
      bridgeId,
      clientNonce: cNonce2,
      serverNonce: authChallenge.serverNonce,
    });
    sendClientFrame(ws2, {
      type: 'auth.verify',
      sessionId: authChallenge.sessionId,
      proof: reconnectProof,
    });
    const { frame: authOk } = await waitForFrame(ws2);
    expect(authOk.type).toBe('auth.ok');
    if (authOk.type !== 'auth.ok') return;
    expect(authOk.bridgePlatform).toBe('linux');
    expect(authOk.e2eeEnabled).toBe(true);

    const e2ee2 = new E2eeSession(
      'client',
      authChallenge.sessionId,
      deriveSessionKeys({
        myPrivateKeyHex: mobileEph2.privateKeyHex,
        peerPublicKeyHex: authChallenge.bridgeEphPub!,
        deviceSecretHex: validMat.deviceSecret,
        sessionId: authChallenge.sessionId,
        clientNonce: cNonce2,
        serverNonce: authChallenge.serverNonce,
      }),
    );

    sendClientFrame(ws2, { type: 'ping', ts: 12345 }, e2ee2);
    const pong = await waitForFrame(ws2, e2ee2);
    expect(pong.encrypted).toBe(true);
    expect(pong.frame.type).toBe('pong');

    // 10. Revoking device drops access
    expect(bridge.revokeDevice(mobileId)).toBe(true);

    const ws3 = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve) => ws3.once('open', resolve));
    cleanupFns.push(() => ws3.close());
    sendClientFrame(ws3, {
      type: 'auth.hello',
      mobileId,
      clientNonce: randomBytes(16).toString('hex'),
    });
    const { frame: authFail } = await waitForFrame(ws3);
    expect(authFail.type).toBe('auth.failed');
  });

  it('streams E2EE chat through a zero-knowledge Relay without leaking plaintext prompts or outputs', async () => {
    const mockOllama = createMockOllamaServer();
    await new Promise<void>((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));
    const ollamaPort = (mockOllama.address() as { port: number }).port;
    cleanupFns.push(() => new Promise<void>((r) => mockOllama.close(() => r())));

    // Lightweight in-memory mock Relay matching packages/relay wire protocol
    const observedRelayPayloads: string[] = [];
    let bridgeRelayWs: WebSocket | null = null;
    const mobileClients = new Map<string, WebSocket>();
    const relayHttp = http.createServer();
    const relayWss = new WebSocketServer({ server: relayHttp });

    let resolveBridgeConnected!: () => void;
    const bridgeConnected = new Promise<void>((r) => (resolveBridgeConnected = r));

    relayWss.on('connection', (ws, req) => {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const role = parsedUrl.searchParams.get('role');
      if (role === 'bridge') {
        bridgeRelayWs = ws;
        resolveBridgeConnected();
        ws.on('message', (data) => {
          const raw = data.toString('utf8');
          const env = JSON.parse(raw) as { relay: string; clientId?: string; payload?: string };
          if (env.relay === 'msg' && env.clientId && env.payload) {
            observedRelayPayloads.push(env.payload);
            mobileClients.get(env.clientId)?.send(env.payload);
          } else if (env.relay === 'close' && env.clientId) {
            mobileClients.get(env.clientId)?.close();
          }
        });
      } else if (role === 'mobile') {
        const clientId = `mob-${Math.random().toString(16).slice(2, 8)}`;
        mobileClients.set(clientId, ws);
        bridgeRelayWs?.send(JSON.stringify({ relay: 'open', clientId }));
        ws.on('message', (data) => {
          const payload = data.toString('utf8');
          observedRelayPayloads.push(payload);
          bridgeRelayWs?.send(JSON.stringify({ relay: 'msg', clientId, payload }));
        });
        ws.on('close', () => {
          mobileClients.delete(clientId);
          bridgeRelayWs?.send(JSON.stringify({ relay: 'close', clientId }));
        });
      }
    });

    await new Promise<void>((resolve) => relayHttp.listen(0, '127.0.0.1', resolve));
    const relayPort = (relayHttp.address() as { port: number }).port;
    cleanupFns.push(
      () =>
        new Promise<void>((r) => {
          relayWss.close(() => relayHttp.close(() => r()));
        }),
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-relay-e2e-'));
    cleanupFns.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    let capturedCode = '';
    const bridge = new BridgeServer({
      config: resolveBridgeConfig({
        port: 0,
        host: '127.0.0.1',
        ollamaBaseUrl: `http://127.0.0.1:${ollamaPort}`,
        relayUrl: `ws://127.0.0.1:${relayPort}`,
        dataDir: tmpDir,
        displayName: 'Relay Test Mac',
        enableMdns: false,
        enableNotifications: false,
      }),
      onPairingCode: (ev) => {
        capturedCode = ev.pairingCode;
      },
      logger: () => {},
    });

    const { relayRoomId } = await bridge.start();
    cleanupFns.push(() => bridge.stop());
    await bridgeConnected;

    // Mobile connects ONLY via Relay
    const ws = new WebSocket(`ws://127.0.0.1:${relayPort}/ws/${relayRoomId}?role=mobile`);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    cleanupFns.push(() => ws.close());

    const mobileId = 'iphone-relay-001';
    const mobileEph = createEphemeralKeyPair((len) => new Uint8Array(randomBytes(len)));
    const clientNonce = randomBytes(16).toString('hex');
    sendClientFrame(ws, {
      type: 'pair.init',
      mobileId,
      mobileName: 'iPhone 5G',
      mobileEphPub: mobileEph.publicKeyHex,
      clientNonce,
    });
    const { frame: challenge } = await waitForFrame(ws);
    expect(challenge.type).toBe('pair.challenge');
    if (challenge.type !== 'pair.challenge') return;

    const mat = derivePairingMaterial({
      myPrivateKeyHex: mobileEph.privateKeyHex,
      peerPublicKeyHex: challenge.bridgeEphPub,
      pairingCode: capturedCode,
      mobileId,
      bridgeId: challenge.bridgeId,
      clientNonce,
      serverNonce: challenge.serverNonce,
    });
    sendClientFrame(ws, {
      type: 'pair.verify',
      sessionId: challenge.sessionId,
      proof: mat.clientProof,
    });
    const { frame: completed } = await waitForFrame(ws);
    expect(completed.type).toBe('pair.complete');

    const e2ee = new E2eeSession(
      'client',
      challenge.sessionId,
      deriveSessionKeys({
        myPrivateKeyHex: mobileEph.privateKeyHex,
        peerPublicKeyHex: challenge.bridgeEphPub,
        deviceSecretHex: mat.deviceSecret,
        sessionId: challenge.sessionId,
        clientNonce,
        serverNonce: challenge.serverNonce,
      }),
    );

    // Clear handshake payloads and inspect ONLY post-E2EE chat traffic seen by Relay
    observedRelayPayloads.length = 0;

    const secretPrompt = 'TOP_SECRET_PROMPT_42_NEVER_VISIBLE_TO_RELAY';
    sendClientFrame(
      ws,
      {
        type: 'chat.send',
        requestId: 'relay-c-1',
        model: 'qwen3.5:4b',
        messages: [{ role: 'user', content: secretPrompt }],
      },
      e2ee,
    );

    const receivedContent: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('relay chat timeout')), 5000);
      const onMsg = (raw: WebSocket.RawData) => {
        const decoded = decodeServerMessage(raw.toString('utf8'), e2ee);
        expect(decoded.encrypted).toBe(true);
        if (decoded.frame.type === 'chat.chunk' && decoded.frame.requestId === 'relay-c-1') {
          if (decoded.frame.chunk.type === 'content_delta') receivedContent.push(decoded.frame.chunk.text);
          if (decoded.frame.chunk.type === 'done') {
            clearTimeout(timer);
            ws.off('message', onMsg);
            resolve();
          }
        }
      };
      ws.on('message', onMsg);
    });

    expect(receivedContent.join('')).toBe('Hello OllaLink!');
    expect(observedRelayPayloads.length).toBeGreaterThan(2);

    // Zero-knowledge assertion: Relay MUST NEVER see plaintext prompt, response, or model name
    const allRelayWireText = observedRelayPayloads.join('\n');
    expect(allRelayWireText).not.toContain(secretPrompt);
    expect(allRelayWireText).not.toContain('Hello OllaLink!');
    expect(allRelayWireText).not.toContain('planning step');
    expect(allRelayWireText).not.toContain('qwen3.5:4b');
    expect(allRelayWireText).toContain('"mode":"e2ee-v1"');
  });
});
