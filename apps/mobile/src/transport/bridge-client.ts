import { Platform } from 'react-native';
import {
  DEFAULT_BRIDGE_PORT,
  E2eeSession,
  EncryptedEnvelopeSchema,
  assertSafeTransportUrl,
  computeReconnectProof,
  constantTimeEqualHex,
  createEphemeralKeyPair,
  derivePairingMaterial,
  deriveSessionKeys,
  parseBridgeEnvelope,
  parseRemotePairInput,
  wrapClientFrame,
  type BridgeFrame,
  type ChatRequest,
  type ClientFrame,
  type ConnectionChannel,
  type HostPlatform,
  type ModelDescriptor,
  type RemotePullProgressEvent,
  type RunningModelInfo,
  type StreamChunk,
} from '@ollalink/protocol';
import type { DiscoveredMac } from '../discovery/mdns';
import type { PairedBridgeRecord } from '../storage/database';
import {
  getBridgeSecret,
  getOrCreateMobileId,
  getRandomBytes,
  getRandomHex,
  saveBridgeSecret,
} from '../storage/secure';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface ActiveBridgeInfo {
  bridgeId: string;
  displayName: string;
  hostPlatform?: HostPlatform | null;
  host: string;
  port: number;
  fingerprint: string;
  channel: ConnectionChannel;
  ollamaOnline: boolean;
  e2eeEnabled: boolean;
  relayRoomId?: string | null;
  relayUrl?: string | null;
}

export interface PendingPairingSession {
  mac: DiscoveredMac;
  sessionId: string;
  bridgeId: string;
  bridgeName: string;
  bridgePlatform?: HostPlatform;
  bridgeFingerprint: string;
  bridgeEphPub: string;
  mobileEphPriv: string;
  mobileId: string;
  clientNonce: string;
  serverNonce: string;
  expiresInSec: number;
  viaChannel: ConnectionChannel;
  relayRoomId?: string | null;
  relayUrl?: string | null;
}

export interface LanBlobTicket {
  url: string;
  cachedOnMac: boolean;
  sizeBytes?: number;
}

export interface MacSystemStatusSnapshot {
  ollamaOnline: boolean;
  ollamaVersion?: string;
  bridgeVersion: string;
  hostPlatform?: HostPlatform;
  via: 'lan' | 'relay';
  runningModels: RunningModelInfo[];
  rttMs: number;
}

interface BridgeClientEvents {
  onStatusChange?: (status: ConnectionStatus, info: ActiveBridgeInfo | null) => void;
  onRevoked?: (bridgeId: string) => void;
  onBridgeMetadataUpdated?: (patch: {
    bridgeId: string;
    displayName: string;
    hostPlatform?: HostPlatform | null;
    fingerprint: string;
    relayRoomId?: string | null;
    relayUrl?: string | null;
  }) => void;
}

function normalizeRelayUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^(wss?|https?):\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `wss://${trimmed}`;
}

function extractOriginParts(rawUrl: string): { scheme: string; hostPort: string } {
  const normalized = normalizeRelayUrl(rawUrl);
  const m = normalized.match(/^(wss?|https?):\/\/([^/?#]+)/i);
  if (!m || !m[1] || !m[2]) {
    throw new Error('中继服务器地址格式无效，请检查 wss:// 地址');
  }
  return { scheme: m[1].toLowerCase(), hostPort: m[2] };
}

function toRelayHttpOrigin(relayUrl: string): string {
  const { scheme, hostPort } = extractOriginParts(relayUrl);
  const httpScheme = scheme === 'ws' || scheme === 'http' ? 'http' : 'https';
  return `${httpScheme}://${hostPort}`;
}

function toRelayWsOrigin(relayUrl: string): string {
  const { scheme, hostPort } = extractOriginParts(relayUrl);
  const wsScheme = scheme === 'http' || scheme === 'ws' ? 'ws' : 'wss';
  return `${wsScheme}://${hostPort}`;
}

class AsyncChunkQueue {
  private readonly items: StreamChunk[] = [];
  private readonly waiters: Array<(res: IteratorResult<StreamChunk>) => void> = [];
  private ended = false;

  push(chunk: StreamChunk): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: chunk, done: false });
    } else {
      this.items.push(chunk);
    }
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<StreamChunk> {
    return {
      next: (): Promise<IteratorResult<StreamChunk>> => {
        if (this.items.length > 0) {
          const item = this.items.shift()!;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.ended) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

export class BridgeClient {
  private ws: WebSocket | null = null;
  private e2ee: E2eeSession | null = null;
  private status: ConnectionStatus = 'disconnected';
  private activeInfo: ActiveBridgeInfo | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTarget: PairedBridgeRecord | null = null;
  private shouldAutoReconnect = false;
  private defaultRelayUrl: string | null = null;

  private pendingPairing: PendingPairingSession | null = null;
  private pendingFrames: Array<{
    predicate: (frame: BridgeFrame) => boolean;
    resolve: (frame: BridgeFrame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private readonly chatStreams = new Map<string, AsyncChunkQueue>();
  private readonly pullListeners = new Map<
    string,
    {
      onProgress: (ev: RemotePullProgressEvent) => void;
      resolve: () => void;
      reject: (err: Error) => void;
    }
  >();
  private events: BridgeClientEvents = {};

  setEventHandlers(events: BridgeClientEvents): void {
    this.events = events;
  }

  setDefaultRelayUrl(url: string | null): void {
    const cleaned = url ? normalizeRelayUrl(url) : '';
    this.defaultRelayUrl = cleaned || null;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  getActiveInfo(): ActiveBridgeInfo | null {
    return this.activeInfo;
  }

  private setStatus(status: ConnectionStatus, info: ActiveBridgeInfo | null): void {
    this.status = status;
    this.activeInfo = info;
    this.events.onStatusChange?.(status, info);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private sendFrame(frame: ClientFrame): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('尚未连接到远程主机');
    }
    if (this.e2ee) {
      const plaintext = wrapClientFrame(frame, 'e2ee-v1');
      this.ws.send(this.e2ee.encryptJson(plaintext));
    } else {
      this.ws.send(wrapClientFrame(frame, 'lan-auth'));
    }
  }

  disconnect(): void {
    this.shouldAutoReconnect = false;
    this.reconnectTarget = null;
    this.pendingPairing = null;
    this.e2ee = null;
    this.clearTimers();
    this.rejectAllPending(new Error('连接已断开'));
    this.closeAllChatStreams('连接已关闭');
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
    this.setStatus('disconnected', null);
  }

  private rejectAllPending(err: Error): void {
    while (this.pendingFrames.length > 0) {
      const waiter = this.pendingFrames.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  private closeAllChatStreams(reason: string): void {
    for (const [reqId, queue] of this.chatStreams) {
      queue.push({ type: 'error', code: 'CONNECTION_LOST', message: reason });
      queue.close();
      this.chatStreams.delete(reqId);
    }
    for (const [reqId, listener] of this.pullListeners) {
      listener.reject(new Error(reason));
      this.pullListeners.delete(reqId);
    }
  }

  private openSocketUrl(wsUrl: string, label: string, timeoutMs = 5000): Promise<WebSocket> {
    const safeWsUrl = assertSafeTransportUrl(wsUrl);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
    this.e2ee = null;
    this.clearTimers();

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(safeWsUrl);
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.onclose = null;
          socket.onerror = null;
          socket.close();
          const workersHint = wsUrl.includes('.workers.dev')
            ? '（*.workers.dev 在国内蜂窝网可能受限，建议在 Cloudflare Workers 绑定自定义域名或检查网络）'
            : '';
          reject(new Error(`连接 ${label} 超时${workersHint}`));
        }
      }, timeoutMs);

      socket.onopen = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.ws = socket;
          resolve(socket);
        }
      };

      socket.onerror = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          const rawMsg =
            typeof (ev as { message?: unknown })?.message === 'string'
              ? (ev as { message: string }).message.trim()
              : '';
          reject(new Error(rawMsg ? `无法连接至 ${label}（${rawMsg}）` : `无法连接至 ${label}`));
        }
      };

      socket.onmessage = (event) => {
        const raw = typeof event.data === 'string' ? event.data : '';
        if (!raw) return;

        let frame: BridgeFrame;
        try {
          const parsed: unknown = JSON.parse(raw);
          const encCheck = EncryptedEnvelopeSchema.safeParse(parsed);
          if (encCheck.success) {
            if (!this.e2ee) return;
            const decrypted = this.e2ee.decryptEnvelope(encCheck.data);
            frame = parseBridgeEnvelope(decrypted).frame;
          } else {
            frame = parseBridgeEnvelope(raw).frame;
          }
        } catch {
          return;
        }
        this.handleIncomingFrame(frame);
      };

      socket.onclose = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          const code = (ev as { code?: number })?.code;
          const reason = (ev as { reason?: string })?.reason;
          if (code === 4404 || reason === 'bridge_offline') {
            reject(new Error('远程主机当前未在线，请确认电脑端 OllaLink Bridge 已启动并连上中继。'));
          } else {
            reject(
              new Error(
                reason ? `连接 ${label} 被关闭（${reason}）` : `连接 ${label} 已断开`,
              ),
            );
          }
          return;
        }
        this.clearTimers();
        this.e2ee = null;
        this.rejectAllPending(new Error('与远程主机的连接已关闭'));
        this.closeAllChatStreams('已与远程主机断开连接');
        if (this.ws === socket) {
          this.ws = null;
        }
        this.setStatus('disconnected', null);

        if (this.shouldAutoReconnect && this.reconnectTarget) {
          const target = this.reconnectTarget;
          this.reconnectTimer = setTimeout(() => {
            void this.connectAuthenticated(target).catch(() => {
              // Next retry will be triggered by mDNS discovery or manual reconnect
            });
          }, 3000);
        }
      };
    });
  }

  private handleIncomingFrame(frame: BridgeFrame): void {
    if (frame.type === 'chat.chunk') {
      const queue = this.chatStreams.get(frame.requestId);
      if (queue) {
        queue.push(frame.chunk);
        if (frame.chunk.type === 'done' || frame.chunk.type === 'error') {
          queue.close();
          this.chatStreams.delete(frame.requestId);
        }
      }
      return;
    }

    if (frame.type === 'models.pull.progress') {
      const listener = this.pullListeners.get(frame.requestId);
      if (listener) {
        listener.onProgress({
          model: frame.model,
          status: frame.status,
          completed: frame.completed,
          total: frame.total,
          done: frame.done,
          error: frame.error,
        });
        if (frame.done) {
          this.pullListeners.delete(frame.requestId);
          if (frame.error) {
            listener.reject(new Error(frame.error));
          } else {
            listener.resolve();
          }
        }
      }
      return;
    }

    if (frame.type === 'pong' && this.activeInfo) {
      if (this.activeInfo.ollamaOnline !== frame.ollamaOnline) {
        this.setStatus('connected', {
          ...this.activeInfo,
          ollamaOnline: frame.ollamaOnline,
        });
      }
      return;
    }

    if (frame.type === 'auth.failed' && frame.reason === 'revoked' && this.activeInfo) {
      const revokedId = this.activeInfo.bridgeId;
      this.shouldAutoReconnect = false;
      this.events.onRevoked?.(revokedId);
    }

    const idx = this.pendingFrames.findIndex((w) => w.predicate(frame));
    if (idx !== -1) {
      const waiter = this.pendingFrames.splice(idx, 1)[0]!;
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  }

  private waitForFrame(
    predicate: (frame: BridgeFrame) => boolean,
    timeoutMs = 10_000,
  ): Promise<BridgeFrame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pendingFrames.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) this.pendingFrames.splice(idx, 1);
        reject(new Error('等待远程主机响应超时'));
      }, timeoutMs);

      this.pendingFrames.push({ predicate, resolve, reject, timer });
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.sendFrame({ type: 'ping', ts: Date.now() });
        } catch {
          // Ignore heartbeat send error during disconnect transition
        }
      }
    }, 20_000);
  }

  /**
   * Step 1 of 6-digit pairing over LAN: opens direct WebSocket and requests a 6-digit code.
   */
  async startPairing(mac: DiscoveredMac): Promise<PendingPairingSession> {
    this.shouldAutoReconnect = false;
    this.setStatus('connecting', null);

    await this.openSocketUrl(`ws://${mac.host}:${mac.port}`, `${mac.host}:${mac.port}`, 5000);
    return this.runPairInitHandshake({
      mac,
      viaChannel: 'lan',
      relayRoomId: null,
      relayUrl: null,
    });
  }

  /**
   * Step 1 of remote pairing over Cloudflare zero-knowledge Relay using a short code
   * (`OLK-XXXX-XXXX`) or pasted `ollalink://pair?...` URI.
   */
  async startRemotePairing(
    rawInput: string,
    overrideRelayUrl?: string | null,
  ): Promise<PendingPairingSession> {
    const parsed = parseRemotePairInput(rawInput);
    if (!parsed) {
      throw new Error('请输入有效的远程配对短码（如 OLK-ABCD-1234）或 ollalink://pair 链接。');
    }

    const effectiveRelayUrl = normalizeRelayUrl(
      parsed.relayUrl ?? overrideRelayUrl ?? this.defaultRelayUrl ?? '',
    );
    if (!effectiveRelayUrl) {
      throw new Error('请先在「设置」中配置中继服务器地址（wss://），或粘贴含中继地址的完整链接。');
    }

    this.shouldAutoReconnect = false;
    this.setStatus('connecting', null);

    const httpOrigin = toRelayHttpOrigin(effectiveRelayUrl);
    const resolveUrl = assertSafeTransportUrl(
      `${httpOrigin}/pair/resolve/${encodeURIComponent(parsed.code)}`,
    );
    let res: Response;
    try {
      res = await fetch(resolveUrl);
    } catch {
      this.setStatus('disconnected', null);
      throw new Error('无法连接远程加密中继服务器，请检查网络连接或中继域名可达性。');
    }
    if (!res.ok) {
      this.setStatus('disconnected', null);
      throw new Error(
        res.status === 404
          ? '远程配对短码无效或已过期，请在主机端刷新二维码后重试。'
          : `无法解析远程配对短码（HTTP ${res.status}）`,
      );
    }
    const data = (await res.json()) as { roomId?: string };
    const roomId = data.roomId;
    if (!roomId) {
      this.setStatus('disconnected', null);
      throw new Error('中继服务器返回了无效的房间信息');
    }

    const wsOrigin = toRelayWsOrigin(effectiveRelayUrl);
    await this.openSocketUrl(
      `${wsOrigin}/ws/${encodeURIComponent(roomId)}?role=mobile`,
      '远程加密中继',
      12_000,
    );

    const placeholderMac: DiscoveredMac = {
      bridgeId: '',
      name: '远程主机',
      host: '',
      port: DEFAULT_BRIDGE_PORT,
      fingerprint: '',
      addresses: [],
    };

    return this.runPairInitHandshake({
      mac: placeholderMac,
      viaChannel: 'relay',
      relayRoomId: roomId,
      relayUrl: effectiveRelayUrl,
    });
  }

  private async runPairInitHandshake(opts: {
    mac: DiscoveredMac;
    viaChannel: ConnectionChannel;
    relayRoomId: string | null;
    relayUrl: string | null;
  }): Promise<PendingPairingSession> {
    const mobileId = await getOrCreateMobileId();
    const mobileEph = createEphemeralKeyPair(getRandomBytes);
    const clientNonce = getRandomHex(16);
    const mobileName = Platform.OS === 'ios' ? 'iPhone' : 'Android 设备';

    const responsePromise = this.waitForFrame(
      (f) => f.type === 'pair.challenge' || f.type === 'pair.rejected',
    );

    this.sendFrame({
      type: 'pair.init',
      mobileId,
      mobileName,
      mobileEphPub: mobileEph.publicKeyHex,
      clientNonce,
    });

    const frame = await responsePromise;
    if (frame.type === 'pair.rejected') {
      this.disconnect();
      throw new Error(
        frame.reason === 'rate_limited'
          ? '配对请求过于频繁，请稍后再试。'
          : '配对请求已被拒绝。',
      );
    }
    if (frame.type !== 'pair.challenge') {
      this.disconnect();
      throw new Error('收到来自远程主机的异常配对响应');
    }

    const resolvedPlatform = frame.bridgePlatform ?? opts.mac.hostPlatform;

    this.pendingPairing = {
      mac: {
        ...opts.mac,
        bridgeId: frame.bridgeId,
        name: frame.bridgeName,
        hostPlatform: resolvedPlatform,
        fingerprint: frame.bridgeFingerprint,
      },
      sessionId: frame.sessionId,
      bridgeId: frame.bridgeId,
      bridgeName: frame.bridgeName,
      bridgePlatform: resolvedPlatform,
      bridgeFingerprint: frame.bridgeFingerprint,
      bridgeEphPub: frame.bridgeEphPub,
      mobileEphPriv: mobileEph.privateKeyHex,
      mobileId,
      clientNonce,
      serverNonce: frame.serverNonce,
      expiresInSec: frame.expiresInSec,
      viaChannel: opts.viaChannel,
      relayRoomId: opts.relayRoomId,
      relayUrl: opts.relayUrl,
    };

    return this.pendingPairing;
  }

  /**
   * Step 2 of 6-digit pairing: verifies user-entered 6-digit code via X25519 + HMAC-SHA256,
   * saves deviceSecret to iOS Keychain, and immediately activates `e2ee-v1` AES-256-GCM session.
   */
  async submitPairingCode(code: string): Promise<{
    paired: PairedBridgeRecord;
    ollamaOnline: boolean;
  }> {
    const session = this.pendingPairing;
    if (!session || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('配对会话已过期，请重新点击主机发起配对。');
    }

    const material = derivePairingMaterial({
      myPrivateKeyHex: session.mobileEphPriv,
      peerPublicKeyHex: session.bridgeEphPub,
      pairingCode: code,
      mobileId: session.mobileId,
      bridgeId: session.bridgeId,
      clientNonce: session.clientNonce,
      serverNonce: session.serverNonce,
    });

    const responsePromise = this.waitForFrame(
      (f) => f.type === 'pair.complete' || f.type === 'pair.rejected',
    );

    this.sendFrame({
      type: 'pair.verify',
      sessionId: session.sessionId,
      proof: material.clientProof,
    });

    const frame = await responsePromise;
    if (frame.type === 'pair.rejected') {
      if (frame.reason === 'invalid_code') {
        const suffix =
          frame.remainingAttempts !== undefined
            ? `（还剩 ${frame.remainingAttempts} 次机会）`
            : '';
        throw new Error(`6 位确认码错误${suffix}`);
      }
      this.pendingPairing = null;
      throw new Error(
        frame.reason === 'expired'
          ? '确认码已过期，请重新点击主机获取新确认码。'
          : '错误次数过多，请重新点击主机发起配对。',
      );
    }

    if (frame.type !== 'pair.complete') {
      throw new Error('收到异常的配对校验响应');
    }

    if (!constantTimeEqualHex(frame.bridgeProof, material.bridgeProof)) {
      this.disconnect();
      throw new Error('远程主机身份真实性校验失败');
    }

    await saveBridgeSecret(frame.bridgeId, material.deviceSecret);
    this.pendingPairing = null;

    // Activate E2EE session for all post-handshake frames
    const e2eeEnabled = frame.e2eeEnabled !== false;
    if (e2eeEnabled) {
      const keys = deriveSessionKeys({
        myPrivateKeyHex: session.mobileEphPriv,
        peerPublicKeyHex: session.bridgeEphPub,
        deviceSecretHex: material.deviceSecret,
        sessionId: session.sessionId,
        clientNonce: session.clientNonce,
        serverNonce: session.serverNonce,
      });
      this.e2ee = new E2eeSession('client', session.sessionId, keys);
    }

    const now = Date.now();
    const effectiveRelayRoomId = frame.relayRoomId ?? session.relayRoomId ?? null;
    const effectiveRelayUrl = frame.relayUrl ?? session.relayUrl ?? this.defaultRelayUrl ?? null;
    const effectivePlatform = frame.bridgePlatform ?? session.bridgePlatform ?? session.mac.hostPlatform ?? null;

    const paired: PairedBridgeRecord = {
      bridgeId: frame.bridgeId,
      displayName: frame.bridgeName,
      hostPlatform: effectivePlatform,
      lanHost: session.mac.host,
      lanPort: session.mac.port,
      fingerprint: frame.bridgeFingerprint,
      relayRoomId: effectiveRelayRoomId,
      relayUrl: effectiveRelayUrl,
      lastSeenAt: now,
      createdAt: now,
    };

    this.reconnectTarget = paired;
    this.shouldAutoReconnect = true;
    this.startHeartbeat();
    this.setStatus('connected', {
      bridgeId: paired.bridgeId,
      displayName: paired.displayName,
      hostPlatform: effectivePlatform,
      host: paired.lanHost,
      port: paired.lanPort,
      fingerprint: paired.fingerprint,
      channel: session.viaChannel,
      ollamaOnline: frame.ollamaOnline,
      e2eeEnabled,
      relayRoomId: effectiveRelayRoomId,
      relayUrl: effectiveRelayUrl,
    });

    return { paired, ollamaOnline: frame.ollamaOnline };
  }

  /**
   * VPN-Free Dual-Path Reconnect:
   * 1. Probes LAN (`ws://host:port`) with fast 1500ms timeout when Relay fallback exists.
   * 2. Automatically falls back to Cloudflare zero-knowledge Relay (`wss://.../ws/<roomId>?role=mobile`).
   * 3. Negotiates ephemeral X25519 + persistent deviceSecret -> AES-256-GCM (`e2ee-v1`).
   */
  async connectAuthenticated(
    bridge: PairedBridgeRecord,
    overrideRelayUrl?: string | null,
  ): Promise<ActiveBridgeInfo> {
    const secret = await getBridgeSecret(bridge.bridgeId);
    if (!secret) {
      throw new Error('钥匙串中缺少配对密钥，请重新配对。');
    }

    this.reconnectTarget = bridge;
    this.shouldAutoReconnect = true;
    this.setStatus('connecting', null);

    const effectiveRelayUrl = normalizeRelayUrl(
      overrideRelayUrl ?? bridge.relayUrl ?? this.defaultRelayUrl ?? '',
    );
    const canTryRelay = Boolean(effectiveRelayUrl && bridge.relayRoomId);
    const canTryLan = Boolean(bridge.lanHost && bridge.lanPort > 0);

    let channel: ConnectionChannel = 'lan';

    if (canTryLan) {
      try {
        await this.openSocketUrl(
          `ws://${bridge.lanHost}:${bridge.lanPort}`,
          `${bridge.lanHost}:${bridge.lanPort}`,
          canTryRelay ? 1500 : 5000,
        );
        channel = 'lan';
      } catch (lanErr) {
        if (!canTryRelay) {
          this.setStatus('disconnected', null);
          throw lanErr;
        }
        const wsOrigin = toRelayWsOrigin(effectiveRelayUrl);
        await this.openSocketUrl(
          `${wsOrigin}/ws/${encodeURIComponent(bridge.relayRoomId!)}?role=mobile`,
          '远程加密中继',
          6000,
        );
        channel = 'relay';
      }
    } else if (canTryRelay) {
      const wsOrigin = toRelayWsOrigin(effectiveRelayUrl);
      await this.openSocketUrl(
        `${wsOrigin}/ws/${encodeURIComponent(bridge.relayRoomId!)}?role=mobile`,
        '远程加密中继',
        6000,
      );
      channel = 'relay';
    } else {
      this.setStatus('disconnected', null);
      throw new Error('缺少局域网地址或远程中继配置，无法连接远程主机。');
    }

    const mobileId = await getOrCreateMobileId();
    const clientNonce = getRandomHex(16);
    const mobileEph = createEphemeralKeyPair(getRandomBytes);

    const challengePromise = this.waitForFrame(
      (f) => f.type === 'auth.challenge' || f.type === 'auth.failed',
    );
    this.sendFrame({
      type: 'auth.hello',
      mobileId,
      clientNonce,
      mobileEphPub: mobileEph.publicKeyHex,
    });

    const challenge = await challengePromise;
    if (challenge.type === 'auth.failed') {
      this.shouldAutoReconnect = false;
      this.disconnect();
      if (challenge.reason === 'unknown_device' || challenge.reason === 'revoked') {
        this.events.onRevoked?.(bridge.bridgeId);
      }
      throw new Error('该设备已不被远程主机信任，请重新配对。');
    }
    if (challenge.type !== 'auth.challenge') {
      this.disconnect();
      throw new Error('收到异常的认证挑战响应');
    }

    const proof = computeReconnectProof({
      deviceSecretHex: secret,
      mobileId,
      bridgeId: challenge.bridgeId,
      clientNonce,
      serverNonce: challenge.serverNonce,
    });

    const okPromise = this.waitForFrame(
      (f) => f.type === 'auth.ok' || f.type === 'auth.failed',
    );
    this.sendFrame({ type: 'auth.verify', sessionId: challenge.sessionId, proof });

    const result = await okPromise;
    if (result.type !== 'auth.ok') {
      this.shouldAutoReconnect = false;
      this.disconnect();
      throw new Error('远程主机身份认证失败');
    }

    let e2eeEnabled = false;
    if (result.e2eeEnabled !== false && challenge.bridgeEphPub) {
      const keys = deriveSessionKeys({
        myPrivateKeyHex: mobileEph.privateKeyHex,
        peerPublicKeyHex: challenge.bridgeEphPub,
        deviceSecretHex: secret,
        sessionId: challenge.sessionId,
        clientNonce,
        serverNonce: challenge.serverNonce,
      });
      this.e2ee = new E2eeSession('client', challenge.sessionId, keys);
      e2eeEnabled = true;
    }

    const resolvedRelayRoomId = result.relayRoomId ?? bridge.relayRoomId ?? null;
    const resolvedRelayUrl = result.relayUrl ?? (effectiveRelayUrl || null);
    const resolvedPlatform = result.bridgePlatform ?? challenge.bridgePlatform ?? bridge.hostPlatform ?? null;

    if (
      resolvedRelayRoomId !== (bridge.relayRoomId ?? null) ||
      resolvedRelayUrl !== (bridge.relayUrl ?? null) ||
      resolvedPlatform !== (bridge.hostPlatform ?? null) ||
      result.bridgeName !== bridge.displayName
    ) {
      this.reconnectTarget = {
        ...bridge,
        displayName: result.bridgeName,
        hostPlatform: resolvedPlatform,
        fingerprint: result.bridgeFingerprint,
        relayRoomId: resolvedRelayRoomId,
        relayUrl: resolvedRelayUrl,
      };
      this.events.onBridgeMetadataUpdated?.({
        bridgeId: result.bridgeId,
        displayName: result.bridgeName,
        hostPlatform: resolvedPlatform,
        fingerprint: result.bridgeFingerprint,
        relayRoomId: resolvedRelayRoomId,
        relayUrl: resolvedRelayUrl,
      });
    }

    const info: ActiveBridgeInfo = {
      bridgeId: result.bridgeId,
      displayName: result.bridgeName,
      hostPlatform: resolvedPlatform,
      host: bridge.lanHost,
      port: bridge.lanPort,
      fingerprint: result.bridgeFingerprint,
      channel,
      ollamaOnline: result.ollamaOnline,
      e2eeEnabled,
      relayRoomId: resolvedRelayRoomId,
      relayUrl: resolvedRelayUrl,
    };

    this.startHeartbeat();
    this.setStatus('connected', info);
    return info;
  }

  /**
   * Requests an authenticated, short-lived LAN HTTP download ticket from Mac Bridge
   * so on-device GGUF downloads can stream directly from Mac's `~/.ollama/models/blobs`
   * or proxy via Mac's faster network (Phase 2.5).
   */
  async requestBlobTicket(input: {
    modelRef: string;
    digest?: string;
    sourceUrl: string;
  }): Promise<LanBlobTicket | null> {
    if (
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN ||
      this.status !== 'connected' ||
      !this.activeInfo ||
      this.activeInfo.channel !== 'lan' ||
      !this.activeInfo.host
    ) {
      return null;
    }

    const requestId = `blob-${Date.now()}-${getRandomHex(4)}`;
    const resPromise = this.waitForFrame(
      (f) =>
        (f.type === 'blob.ticket.res' && f.requestId === requestId) ||
        (f.type === 'error' && f.requestId === requestId),
      5000,
    );

    try {
      this.sendFrame({
        type: 'blob.ticket.req',
        requestId,
        modelRef: input.modelRef,
        digest: input.digest,
        sourceUrl: input.sourceUrl,
      });
      const frame = await resPromise;
      if (frame.type !== 'blob.ticket.res') {
        return null;
      }
      return {
        url: assertSafeTransportUrl(
          `http://${this.activeInfo.host}:${this.activeInfo.port}${frame.path}`,
        ),
        cachedOnMac: frame.cachedOnMac,
        sizeBytes: frame.sizeBytes,
      };
    } catch {
      return null;
    }
  }

  async listModels(): Promise<{ models: ModelDescriptor[]; ollamaOnline: boolean; error?: string }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'connected') {
      throw new Error('尚未连接到远程主机');
    }

    const requestId = `models-${Date.now()}-${getRandomHex(4)}`;
    const resPromise = this.waitForFrame(
      (f) =>
        (f.type === 'models.list.res' && f.requestId === requestId) ||
        (f.type === 'error' && f.requestId === requestId),
      10_000,
    );

    this.sendFrame({ type: 'models.list', requestId });
    const frame = await resPromise;
    if (frame.type === 'error') {
      throw new Error(frame.message);
    }
    if (frame.type !== 'models.list.res') {
      throw new Error('收到异常的模型列表响应');
    }

    if (this.activeInfo && this.activeInfo.ollamaOnline !== frame.ollamaOnline) {
      this.setStatus('connected', { ...this.activeInfo, ollamaOnline: frame.ollamaOnline });
    }

    return {
      models: frame.models,
      ollamaOnline: frame.ollamaOnline,
      error: frame.error,
    };
  }

  async getSystemStatus(): Promise<MacSystemStatusSnapshot> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'connected') {
      throw new Error('尚未连接到远程主机');
    }

    const requestId = `sys-${Date.now()}-${getRandomHex(4)}`;
    const startedAt = Date.now();
    const resPromise = this.waitForFrame(
      (f) =>
        (f.type === 'system.status.res' && f.requestId === requestId) ||
        (f.type === 'error' && f.requestId === requestId),
      8_000,
    );

    this.sendFrame({ type: 'system.status', requestId });
    const frame = await resPromise;
    const rttMs = Math.max(1, Date.now() - startedAt);
    if (frame.type === 'error') {
      throw new Error(frame.message);
    }
    if (frame.type !== 'system.status.res') {
      throw new Error('收到异常的系统状态响应');
    }
    return {
      ollamaOnline: frame.ollamaOnline,
      ollamaVersion: frame.ollamaVersion,
      bridgeVersion: frame.bridgeVersion,
      hostPlatform: frame.hostPlatform,
      via: frame.via,
      runningModels: frame.runningModels,
      rttMs,
    };
  }

  async unloadRemoteModel(model: string): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'connected') {
      throw new Error('尚未连接到远程主机');
    }

    const requestId = `unload-${Date.now()}-${getRandomHex(4)}`;
    const resPromise = this.waitForFrame(
      (f) =>
        (f.type === 'models.unload.res' && f.requestId === requestId) ||
        (f.type === 'error' && f.requestId === requestId),
      10_000,
    );

    this.sendFrame({ type: 'models.unload', requestId, model });
    const frame = await resPromise;
    if (frame.type === 'error') {
      throw new Error(frame.message);
    }
    if (frame.type !== 'models.unload.res' || !frame.ok) {
      throw new Error(frame.type === 'models.unload.res' ? (frame.error ?? '卸载失败') : '卸载模型失败');
    }
  }

  pullRemoteModel(
    model: string,
    onProgress: (ev: RemotePullProgressEvent) => void,
  ): { requestId: string; promise: Promise<void>; abort: () => void } {
    const requestId = `rpull-${Date.now()}-${getRandomHex(4)}`;

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'connected') {
      return {
        requestId,
        promise: Promise.reject(new Error('尚未连接到远程主机')),
        abort: () => {},
      };
    }

    const promise = new Promise<void>((resolve, reject) => {
      this.pullListeners.set(requestId, { onProgress, resolve, reject });
      try {
        this.sendFrame({ type: 'models.pull', requestId, model });
      } catch (err) {
        this.pullListeners.delete(requestId);
        reject(err instanceof Error ? err : new Error('发送拉取指令失败'));
      }
    });

    const abort = () => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.sendFrame({ type: 'models.pull.abort', requestId });
        } catch {
          // Ignore abort send failure
        }
      }
      const listener = this.pullListeners.get(requestId);
      if (listener) {
        this.pullListeners.delete(requestId);
        listener.reject(new Error('已取消拉取'));
      }
    };

    return { requestId, promise, abort };
  }

  chatStream(req: ChatRequest): AsyncIterable<StreamChunk> {
    const queue = new AsyncChunkQueue();

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== 'connected') {
      queue.push({
        type: 'error',
        code: 'NOT_CONNECTED',
        message: '尚未连接到远程主机，请点击顶部状态胶囊进行连接。',
      });
      queue.close();
      return queue;
    }

    const requestId = `chat-${Date.now()}-${getRandomHex(4)}`;
    this.chatStreams.set(requestId, queue);

    const onAbort = () => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.sendFrame({ type: 'chat.abort', requestId });
        } catch {
          // Ignore abort send errors on closed socket
        }
      }
    };

    if (req.signal.aborted) {
      queue.push({ type: 'done', finishReason: 'abort' });
      queue.close();
      this.chatStreams.delete(requestId);
      return queue;
    }

    req.signal.addEventListener('abort', onAbort, { once: true });

    try {
      this.sendFrame({
        type: 'chat.send',
        requestId,
        model: req.model,
        messages: req.messages,
        options: req.options,
      });
    } catch (err) {
      queue.push({
        type: 'error',
        code: 'SEND_FAILED',
        message: err instanceof Error ? err.message : '发送消息失败',
      });
      queue.close();
      this.chatStreams.delete(requestId);
      return queue;
    }

    return {
      [Symbol.asyncIterator]: () => {
        const iter = queue[Symbol.asyncIterator]();
        return {
          next: async () => {
            const res = await iter.next();
            if (res.done) {
              req.signal.removeEventListener('abort', onAbort);
              this.chatStreams.delete(requestId);
            }
            return res;
          },
        };
      },
    };
  }
}
