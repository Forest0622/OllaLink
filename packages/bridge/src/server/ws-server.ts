import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  E2eeSession,
  EncryptedEnvelopeSchema,
  parseClientEnvelope,
  wrapBridgeFrame,
  type BridgeFrame,
  type ClientFrame,
} from '@ollalink/protocol';
import type { BridgeConfig } from '../config.js';
import { MdnsAdvertiser } from '../mdns/advertiser.js';
import { BlobProxyManager } from '../ollama/blob-proxy.js';
import { LocalOllamaClient } from '../ollama/client.js';
import { PairingManager, type PairingPromptEvent } from '../pairing/manager.js';
import { BridgeStore } from '../pairing/store.js';
import { BridgeRelayClient, type RelayClientTransport } from '../relay/client.js';
import { handleLocalPairHttpRequest } from './pair-web.js';

export const BRIDGE_VERSION = '1.2.0';

interface ClientTransport {
  send(raw: string): void;
  close(code?: number, reason?: string): void;
}

interface ConnectionContext {
  transport: ClientTransport;
  via: 'lan' | 'relay';
  authenticatedMobileId: string | null;
  e2ee: E2eeSession | null;
  activeRequests: Map<string, AbortController>;
}

export interface BridgeServerOptions {
  config: BridgeConfig;
  onPairingCode?: (event: PairingPromptEvent) => void;
  logger?: (message: string) => void;
}

export class BridgeServer {
  readonly store: BridgeStore;
  readonly pairing: PairingManager;
  readonly ollama: LocalOllamaClient;
  readonly blobProxy: BlobProxyManager;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private mdns: MdnsAdvertiser | null = null;
  private relayClient: BridgeRelayClient | null = null;
  private readonly connections = new Set<ConnectionContext>();
  private readonly relayConnections = new Map<string, ConnectionContext>();
  private readonly log: (message: string) => void;
  private boundPort: number;

  constructor(private readonly options: BridgeServerOptions) {
    this.boundPort = options.config.port;
    this.log = options.logger ?? ((msg) => console.log(`[bridge] ${msg}`));
    this.store = new BridgeStore(options.config.dataDir);
    this.ollama = new LocalOllamaClient(options.config.ollamaBaseUrl);
    this.blobProxy = new BlobProxyManager(options.config.ollamaModelsDir);
    this.pairing = new PairingManager({
      store: this.store,
      displayName: options.config.displayName,
      enableNotifications: options.config.enableNotifications,
      onPairingCode: options.onPairingCode,
    });
  }

  get port(): number {
    return this.boundPort;
  }

  get relayRoomId(): string {
    return this.pairing.identity.relayRoomId;
  }

  async start(): Promise<{
    port: number;
    bridgeId: string;
    fingerprint: string;
    relayRoomId: string;
    relayUrl?: string;
  }> {
    const httpServer = http.createServer((req, res) => {
      void (async () => {
        const handledPair = await handleLocalPairHttpRequest(req, res, {
          displayName: this.options.config.displayName,
          hostPlatform: this.options.config.hostPlatform,
          fingerprint: this.pairing.identity.fingerprint,
          relayUrl: this.options.config.relayUrl,
          isRelayConfigured: () => Boolean(this.relayClient && this.options.config.relayUrl),
          registerRemotePairCode: (code, ttlSec) => this.registerRemotePairCode(code, ttlSec),
          getLatestPendingPairing: () => this.pairing.getLatestPendingPairing(),
          getPairedDeviceCount: () => this.store.listDevices().length,
        });
        if (handledPair) return;

        const handledBlob = await this.blobProxy.handleHttpRequest(req, res);
        if (!handledBlob) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'not_found' }));
        }
      })().catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'internal_error' }));
        } else {
          res.end();
        }
      });
    });

    const wss = new WebSocketServer({
      server: httpServer,
      maxPayload: 20 * 1024 * 1024, // 20 MB cap for future multimodal attachments
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once('listening', resolve);
      httpServer.once('error', reject);
      httpServer.listen(this.options.config.port, this.options.config.host);
    });

    const address = httpServer.address() as AddressInfo;
    this.boundPort = address.port;
    this.httpServer = httpServer;
    this.wss = wss;

    wss.on('connection', (ws) => {
      const ctx: ConnectionContext = {
        transport: {
          send: (raw: string) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(raw);
            }
          },
          close: (code?: number, reason?: string) => {
            ws.close(code, reason);
          },
        },
        via: 'lan',
        authenticatedMobileId: null,
        e2ee: null,
        activeRequests: new Map(),
      };
      this.connections.add(ctx);

      ws.on('message', (data) => {
        const raw = typeof data === 'string' ? data : data.toString('utf8');
        void this.handleMessage(ctx, raw);
      });

      ws.on('close', () => {
        this.cleanupConnection(ctx);
      });
    });

    if (this.options.config.enableMdns) {
      this.mdns = new MdnsAdvertiser({
        port: this.boundPort,
        bridgeId: this.pairing.identity.bridgeId,
        displayName: this.options.config.displayName,
        fingerprint: this.pairing.identity.fingerprint,
        hostPlatform: this.options.config.hostPlatform,
      });
      await this.mdns.start();
    }

    if (this.options.config.relayUrl) {
      this.relayClient = new BridgeRelayClient(
        {
          relayUrl: this.options.config.relayUrl,
          roomId: this.pairing.identity.relayRoomId,
          roomToken: this.pairing.identity.relayToken,
        },
        {
          onClientOpen: (clientId, transport: RelayClientTransport) => {
            const ctx: ConnectionContext = {
              transport,
              via: 'relay',
              authenticatedMobileId: null,
              e2ee: null,
              activeRequests: new Map(),
            };
            this.connections.add(ctx);
            this.relayConnections.set(clientId, ctx);
          },
          onClientMessage: (clientId, raw) => {
            const ctx = this.relayConnections.get(clientId);
            if (ctx) {
              void this.handleMessage(ctx, raw);
            }
          },
          onClientClose: (clientId) => {
            const ctx = this.relayConnections.get(clientId);
            if (ctx) {
              this.relayConnections.delete(clientId);
              this.cleanupConnection(ctx);
            }
          },
          logger: this.log,
        },
      );
      this.relayClient.start();
    }

    return {
      port: this.boundPort,
      bridgeId: this.pairing.identity.bridgeId,
      fingerprint: this.pairing.identity.fingerprint,
      relayRoomId: this.pairing.identity.relayRoomId,
      relayUrl: this.options.config.relayUrl,
    };
  }

  async registerRemotePairCode(code: string, ttlSec = 120): Promise<void> {
    if (!this.relayClient) {
      throw new Error('Relay is not configured. Pass --relay <wss://...> or set OLLALINK_RELAY_URL.');
    }
    await this.relayClient.registerRemotePairCode(code, ttlSec);
  }

  async stop(): Promise<void> {
    if (this.relayClient) {
      this.relayClient.stop();
      this.relayClient = null;
    }
    if (this.mdns) {
      await this.mdns.stop();
      this.mdns = null;
    }

    for (const ctx of this.connections) {
      for (const controller of ctx.activeRequests.values()) {
        controller.abort();
      }
      ctx.transport.close(1001, 'Bridge shutting down');
    }
    this.connections.clear();
    this.relayConnections.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss?.close(() => resolve());
      });
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer?.close(() => resolve());
      });
      this.httpServer = null;
    }
  }

  /**
   * Revokes a paired device and immediately disconnects any active sessions for it.
   */
  revokeDevice(mobileId: string): boolean {
    const removed = this.store.revokeDevice(mobileId);
    this.blobProxy.revokeForDevice(mobileId);
    for (const ctx of this.connections) {
      if (ctx.authenticatedMobileId === mobileId) {
        for (const controller of ctx.activeRequests.values()) {
          controller.abort();
        }
        this.send(ctx, { type: 'auth.failed', reason: 'revoked' });
        ctx.transport.close(4003, 'Device revoked');
      }
    }
    return removed;
  }

  private cleanupConnection(ctx: ConnectionContext): void {
    for (const controller of ctx.activeRequests.values()) {
      controller.abort();
    }
    ctx.activeRequests.clear();
    this.connections.delete(ctx);
  }

  private sendPlaintext(ctx: ConnectionContext, frame: BridgeFrame): void {
    ctx.transport.send(wrapBridgeFrame(frame, 'lan-auth'));
  }

  private send(ctx: ConnectionContext, frame: BridgeFrame): void {
    if (ctx.e2ee) {
      const plaintext = wrapBridgeFrame(frame, 'e2ee-v1');
      ctx.transport.send(ctx.e2ee.encryptJson(plaintext));
    } else {
      this.sendPlaintext(ctx, frame);
    }
  }

  private async handleMessage(ctx: ConnectionContext, raw: string): Promise<void> {
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(raw);
    } catch {
      this.sendPlaintext(ctx, {
        type: 'error',
        code: 'INVALID_FRAME',
        message: 'Malformed JSON frame',
      });
      return;
    }

    let frame: ClientFrame;
    let wasEncrypted = false;

    const encCheck = EncryptedEnvelopeSchema.safeParse(parsedRaw);
    if (encCheck.success) {
      if (!ctx.e2ee) {
        this.sendPlaintext(ctx, {
          type: 'error',
          code: 'E2EE_NOT_ESTABLISHED',
          message: 'Encrypted frame received before session key negotiation',
        });
        return;
      }
      let decrypted: string;
      try {
        decrypted = ctx.e2ee.decryptEnvelope(encCheck.data);
      } catch (err) {
        this.sendPlaintext(ctx, {
          type: 'error',
          code: 'E2EE_DECRYPT_FAILED',
          message: err instanceof Error ? err.message : 'E2EE decryption failed',
        });
        return;
      }
      try {
        frame = parseClientEnvelope(decrypted).frame;
        wasEncrypted = true;
      } catch {
        this.send(ctx, {
          type: 'error',
          code: 'INVALID_FRAME',
          message: 'Malformed protocol frame',
        });
        return;
      }
    } else {
      try {
        frame = parseClientEnvelope(raw).frame;
      } catch {
        this.send(ctx, {
          type: 'error',
          code: 'INVALID_FRAME',
          message: 'Malformed protocol frame',
        });
        return;
      }
    }

    // Once E2EE is established, reject plaintext business commands (prevents downgrade attacks)
    if (
      ctx.e2ee &&
      !wasEncrypted &&
      frame.type !== 'pair.init' &&
      frame.type !== 'auth.hello'
    ) {
      this.send(ctx, {
        type: 'error',
        code: 'E2EE_REQUIRED',
        message: 'Plaintext frame rejected on E2EE-enabled session',
      });
      return;
    }

    switch (frame.type) {
      case 'ping': {
        const ollamaOnline = await this.ollama.isOnline();
        this.send(ctx, { type: 'pong', ts: frame.ts, ollamaOnline });
        return;
      }

      case 'pair.init': {
        ctx.e2ee = null;
        const result = this.pairing.initPairing({
          mobileId: frame.mobileId,
          mobileName: frame.mobileName,
          mobileEphPub: frame.mobileEphPub,
          clientNonce: frame.clientNonce,
        });
        if (!result.ok) {
          this.sendPlaintext(ctx, {
            type: 'pair.rejected',
            sessionId: 'rate-limited',
            reason: 'rate_limited',
          });
          return;
        }
        this.sendPlaintext(ctx, {
          type: 'pair.challenge',
          sessionId: result.sessionId,
          bridgeId: result.bridgeId,
          bridgeName: result.bridgeName,
          bridgePlatform: this.options.config.hostPlatform,
          bridgeFingerprint: result.bridgeFingerprint,
          bridgeEphPub: result.bridgeEphPub,
          serverNonce: result.serverNonce,
          expiresInSec: result.expiresInSec,
        });
        return;
      }

      case 'pair.verify': {
        const result = this.pairing.verifyPairing(frame.sessionId, frame.proof);
        if (!result.ok) {
          this.sendPlaintext(ctx, {
            type: 'pair.rejected',
            sessionId: frame.sessionId,
            reason: result.reason,
            remainingAttempts: result.remainingAttempts,
          });
          return;
        }
        ctx.authenticatedMobileId = result.device.mobileId;
        const ollamaOnline = await this.ollama.isOnline();
        this.log(
          `Paired and authenticated device "${result.device.mobileName}" (${result.device.mobileId}) via ${ctx.via.toUpperCase()} [e2ee-v1]`,
        );
        // Send pair.complete in plaintext handshake, then immediately activate E2EE for all subsequent frames
        this.sendPlaintext(ctx, {
          type: 'pair.complete',
          sessionId: frame.sessionId,
          bridgeId: this.pairing.identity.bridgeId,
          bridgeName: this.options.config.displayName,
          bridgePlatform: this.options.config.hostPlatform,
          bridgeFingerprint: this.pairing.identity.fingerprint,
          bridgeProof: result.bridgeProof,
          ollamaOnline,
          e2eeEnabled: true,
          relayRoomId: this.pairing.identity.relayRoomId,
          relayUrl: this.options.config.relayUrl,
        });
        ctx.e2ee = result.e2eeSession;
        return;
      }

      case 'auth.hello': {
        ctx.e2ee = null;
        const result = this.pairing.initAuth({
          mobileId: frame.mobileId,
          clientNonce: frame.clientNonce,
          mobileEphPub: frame.mobileEphPub,
        });
        if (!result.ok) {
          this.sendPlaintext(ctx, { type: 'auth.failed', reason: 'unknown_device' });
          return;
        }
        this.sendPlaintext(ctx, {
          type: 'auth.challenge',
          sessionId: result.sessionId,
          bridgeId: result.bridgeId,
          bridgeName: result.bridgeName,
          bridgePlatform: this.options.config.hostPlatform,
          bridgeFingerprint: result.bridgeFingerprint,
          serverNonce: result.serverNonce,
          bridgeEphPub: result.bridgeEphPub,
        });
        return;
      }

      case 'auth.verify': {
        const result = this.pairing.verifyAuth(frame.sessionId, frame.proof);
        if (!result.ok) {
          this.sendPlaintext(ctx, { type: 'auth.failed', reason: result.reason });
          return;
        }
        ctx.authenticatedMobileId = result.device.mobileId;
        const ollamaOnline = await this.ollama.isOnline();
        const e2eeEnabled = result.e2eeSession !== null;
        this.log(
          `Reconnected trusted device "${result.device.mobileName}" via ${ctx.via.toUpperCase()}${e2eeEnabled ? ' [e2ee-v1]' : ''}`,
        );
        // Send auth.ok as final handshake frame, then activate E2EE for all subsequent frames
        this.sendPlaintext(ctx, {
          type: 'auth.ok',
          sessionId: frame.sessionId,
          bridgeId: this.pairing.identity.bridgeId,
          bridgeName: this.options.config.displayName,
          bridgePlatform: this.options.config.hostPlatform,
          bridgeFingerprint: this.pairing.identity.fingerprint,
          ollamaOnline,
          bridgeVersion: BRIDGE_VERSION,
          e2eeEnabled,
          relayRoomId: this.pairing.identity.relayRoomId,
          relayUrl: this.options.config.relayUrl,
        });
        ctx.e2ee = result.e2eeSession;
        return;
      }

      case 'models.list': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before accessing Ollama models',
          });
          return;
        }
        const res = await this.ollama.listModels();
        this.send(ctx, {
          type: 'models.list.res',
          requestId: frame.requestId,
          models: res.models,
          ollamaOnline: res.ollamaOnline,
          error: res.error,
        });
        return;
      }

      case 'system.status': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before querying system status',
          });
          return;
        }
        const [ollamaVersion, ps] = await Promise.all([
          this.ollama.getVersion(),
          this.ollama.listRunningModels(),
        ]);
        this.send(ctx, {
          type: 'system.status.res',
          requestId: frame.requestId,
          ollamaOnline: ollamaVersion !== undefined || ps.ollamaOnline,
          ollamaVersion,
          bridgeVersion: BRIDGE_VERSION,
          hostPlatform: this.options.config.hostPlatform,
          via: ctx.via,
          runningModels: ps.runningModels,
        });
        return;
      }

      case 'models.ps': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before querying running models',
          });
          return;
        }
        const ps = await this.ollama.listRunningModels();
        this.send(ctx, {
          type: 'models.ps.res',
          requestId: frame.requestId,
          ollamaOnline: ps.ollamaOnline,
          runningModels: ps.runningModels,
        });
        return;
      }

      case 'models.unload': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before unloading models',
          });
          return;
        }
        const result = await this.ollama.unloadModel(frame.model);
        this.send(ctx, {
          type: 'models.unload.res',
          requestId: frame.requestId,
          model: frame.model,
          ok: result.ok,
          error: result.error,
        });
        return;
      }

      case 'models.pull': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before pulling models on remote host',
          });
          return;
        }
        const existing = ctx.activeRequests.get(frame.requestId);
        if (existing) existing.abort();
        const controller = new AbortController();
        ctx.activeRequests.set(frame.requestId, controller);

        try {
          await this.ollama.pullModelStream({
            model: frame.model,
            signal: controller.signal,
            onProgress: (ev) => {
              this.send(ctx, {
                type: 'models.pull.progress',
                requestId: frame.requestId,
                model: ev.model,
                status: ev.status,
                completed: ev.completed,
                total: ev.total,
                done: ev.done,
                error: ev.error,
              });
            },
          });
        } finally {
          ctx.activeRequests.delete(frame.requestId);
        }
        return;
      }

      case 'models.pull.abort': {
        if (!ctx.authenticatedMobileId) {
          return;
        }
        const controller = ctx.activeRequests.get(frame.requestId);
        if (controller) {
          controller.abort();
          ctx.activeRequests.delete(frame.requestId);
        }
        return;
      }

      case 'blob.ticket.req': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before requesting blob downloads',
          });
          return;
        }
        try {
          const issued = this.blobProxy.issueTicket({
            mobileId: ctx.authenticatedMobileId,
            digest: frame.digest,
            sourceUrl: frame.sourceUrl,
          });
          this.send(ctx, {
            type: 'blob.ticket.res',
            requestId: frame.requestId,
            ticket: issued.ticket,
            path: issued.path,
            cachedOnMac: issued.cachedOnMac,
            sizeBytes: issued.sizeBytes,
            expiresInSec: issued.expiresInSec,
          });
        } catch (err) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'BLOB_TICKET_FAILED',
            message: err instanceof Error ? err.message : 'Unable to issue blob download ticket',
          });
        }
        return;
      }

      case 'chat.send': {
        if (!ctx.authenticatedMobileId) {
          this.send(ctx, {
            type: 'error',
            requestId: frame.requestId,
            code: 'UNAUTHORIZED',
            message: 'Device must authenticate before sending chat requests',
          });
          return;
        }

        const existing = ctx.activeRequests.get(frame.requestId);
        if (existing) {
          existing.abort();
        }
        const controller = new AbortController();
        ctx.activeRequests.set(frame.requestId, controller);

        try {
          await this.ollama.chatStream({
            model: frame.model,
            messages: frame.messages,
            options: frame.options,
            signal: controller.signal,
            onChunk: (chunk) => {
              this.send(ctx, {
                type: 'chat.chunk',
                requestId: frame.requestId,
                chunk,
              });
            },
          });
        } finally {
          ctx.activeRequests.delete(frame.requestId);
        }
        return;
      }

      case 'chat.abort': {
        if (!ctx.authenticatedMobileId) {
          return;
        }
        const controller = ctx.activeRequests.get(frame.requestId);
        if (controller) {
          controller.abort();
          ctx.activeRequests.delete(frame.requestId);
        }
        return;
      }
    }
  }
}
