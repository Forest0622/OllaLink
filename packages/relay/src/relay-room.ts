/**
 * Pure in-memory zero-knowledge relay router shared by Cloudflare Durable Object
 * and Vitest unit tests.
 *
 * Security invariants:
 * - Never logs payloads, prompts, model names, or cryptographic keys.
 * - Never persists any message content to disk or Durable Object storage.
 * - Strictly forwards opaque frames between one authenticated Bridge socket
 *   and zero or more Mobile sockets in the same room.
 */
export interface RelaySocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type BridgeRelayEnvelope =
  | { relay: 'open'; clientId: string }
  | { relay: 'msg'; clientId: string; payload: string }
  | { relay: 'close'; clientId: string }
  | { relay: 'ping' }
  | { relay: 'pong' };

interface PendingPairEntry {
  roomId: string;
  expiresAtMs: number;
}

const MAX_PAIR_ENTRIES = 256;
const MAX_PAYLOAD_BYTES = 1024 * 1024 * 4; // 4 MB frame guard

export class RelayRoomCore {
  private bridgeSocket: RelaySocketLike | null = null;
  private bridgeToken: string | null = null;
  private readonly mobileSockets = new Map<string, RelaySocketLike>();
  private readonly pairCodes = new Map<string, PendingPairEntry>();

  attachBridge(socket: RelaySocketLike, token: string): { ok: true } | { ok: false; reason: string } {
    if (!token || token.length < 16) {
      return { ok: false, reason: 'invalid_token' };
    }
    if (this.bridgeToken && this.bridgeToken !== token) {
      return { ok: false, reason: 'unauthorized' };
    }
    this.bridgeToken = token;

    if (this.bridgeSocket && this.bridgeSocket !== socket) {
      try {
        this.bridgeSocket.close(4000, 'replaced_by_new_bridge');
      } catch {
        // Ignore close errors
      }
    }
    this.bridgeSocket = socket;
    return { ok: true };
  }

  detachBridge(socket: RelaySocketLike): void {
    if (this.bridgeSocket !== socket) return;
    this.bridgeSocket = null;
    for (const [clientId, mobile] of this.mobileSockets) {
      try {
        mobile.close(4404, 'bridge_disconnected');
      } catch {
        // Ignore
      }
      this.mobileSockets.delete(clientId);
    }
  }

  attachMobile(clientId: string, socket: RelaySocketLike): boolean {
    if (!this.bridgeSocket) {
      try {
        socket.close(4404, 'bridge_offline');
      } catch {
        // Ignore
      }
      return false;
    }
    this.mobileSockets.set(clientId, socket);
    this.sendToBridge({ relay: 'open', clientId });
    return true;
  }

  detachMobile(clientId: string): void {
    if (!this.mobileSockets.delete(clientId)) return;
    this.sendToBridge({ relay: 'close', clientId });
  }

  handleMobileMessage(clientId: string, opaquePayload: string): void {
    if (opaquePayload.length > MAX_PAYLOAD_BYTES) {
      const mobile = this.mobileSockets.get(clientId);
      mobile?.close(1009, 'payload_too_large');
      this.detachMobile(clientId);
      return;
    }
    if (!this.bridgeSocket) {
      const mobile = this.mobileSockets.get(clientId);
      mobile?.close(4404, 'bridge_offline');
      this.mobileSockets.delete(clientId);
      return;
    }
    this.sendToBridge({ relay: 'msg', clientId, payload: opaquePayload });
  }

  handleBridgeMessage(raw: string): void {
    if (raw.length > MAX_PAYLOAD_BYTES) return;
    let parsed: BridgeRelayEnvelope;
    try {
      parsed = JSON.parse(raw) as BridgeRelayEnvelope;
    } catch {
      return;
    }

    if (parsed.relay === 'ping') {
      this.sendToBridge({ relay: 'pong' });
      return;
    }

    if (parsed.relay === 'msg' && typeof parsed.clientId === 'string' && typeof parsed.payload === 'string') {
      const mobile = this.mobileSockets.get(parsed.clientId);
      if (mobile) {
        try {
          mobile.send(parsed.payload);
        } catch {
          this.detachMobile(parsed.clientId);
        }
      }
      return;
    }

    if (parsed.relay === 'close' && typeof parsed.clientId === 'string') {
      const mobile = this.mobileSockets.get(parsed.clientId);
      if (mobile) {
        this.mobileSockets.delete(parsed.clientId);
        try {
          mobile.close(1000, 'closed_by_bridge');
        } catch {
          // Ignore
        }
      }
    }
  }

  registerPairCode(code: string, roomId: string, ttlSec = 120, nowMs = Date.now()): void {
    this.prunePairCodes(nowMs);
    const normalized = code.trim().toUpperCase();
    if (this.pairCodes.size >= MAX_PAIR_ENTRIES) {
      const oldestKey = this.pairCodes.keys().next().value;
      if (oldestKey) this.pairCodes.delete(oldestKey);
    }
    this.pairCodes.set(normalized, {
      roomId,
      expiresAtMs: nowMs + Math.min(300, Math.max(30, ttlSec)) * 1000,
    });
  }

  resolvePairCode(code: string, nowMs = Date.now()): string | null {
    this.prunePairCodes(nowMs);
    const entry = this.pairCodes.get(code.trim().toUpperCase());
    if (!entry || entry.expiresAtMs <= nowMs) {
      return null;
    }
    return entry.roomId;
  }

  isBridgeOnline(): boolean {
    return this.bridgeSocket !== null;
  }

  private prunePairCodes(nowMs: number): void {
    for (const [k, v] of this.pairCodes) {
      if (v.expiresAtMs <= nowMs) {
        this.pairCodes.delete(k);
      }
    }
  }

  private sendToBridge(env: BridgeRelayEnvelope): void {
    if (!this.bridgeSocket) return;
    try {
      this.bridgeSocket.send(JSON.stringify(env));
    } catch {
      this.bridgeSocket = null;
    }
  }
}

/**
 * Cloudflare Durable Object wrapping RelayRoomCore.
 * Uses pure in-memory WebSockets; zero message content is logged or persisted.
 */
export class RelayRoom {
  private readonly core = new RelayRoomCore();

  constructor(private readonly _state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Ephemeral remote pairing code registry (in-memory only, 120s TTL)
    if (url.pathname === '/pair/register' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as {
        code?: string;
        roomId?: string;
        ttlSec?: number;
      } | null;

      if (
        !body?.code ||
        !/^OLK-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(body.code) ||
        !body.roomId ||
        !/^[a-zA-Z0-9_-]{12,128}$/.test(body.roomId)
      ) {
        return new Response(JSON.stringify({ error: 'invalid_request' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }

      this.core.registerPairCode(body.code, body.roomId, body.ttlSec ?? 120);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname.startsWith('/pair/resolve/') && request.method === 'GET') {
      const code = decodeURIComponent(url.pathname.slice('/pair/resolve/'.length));
      const roomId = this.core.resolvePairCode(code);
      if (!roomId) {
        return new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ roomId }), {
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname === '/status') {
      return new Response(JSON.stringify({ bridgeOnline: this.core.isBridgeOnline() }), {
        headers: { 'content-type': 'application/json' },
      });
    }

    // WebSocket upgrade for /ws/<roomId>?role=bridge|mobile
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const role = url.searchParams.get('role');
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    if (role === 'bridge') {
      const token = url.searchParams.get('token') ?? '';
      const attached = this.core.attachBridge(server, token);
      if (!attached.ok) {
        server.close(4401, attached.reason);
        return new Response(null, { status: 101, webSocket: client });
      }

      server.addEventListener('message', (event) => {
        if (typeof event.data === 'string') {
          this.core.handleBridgeMessage(event.data);
        }
      });
      server.addEventListener('close', () => {
        this.core.detachBridge(server);
      });
      server.addEventListener('error', () => {
        this.core.detachBridge(server);
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    if (role === 'mobile') {
      const clientId = crypto.randomUUID();
      if (!this.core.attachMobile(clientId, server)) {
        return new Response(null, { status: 101, webSocket: client });
      }

      server.addEventListener('message', (event) => {
        if (typeof event.data === 'string') {
          this.core.handleMobileMessage(clientId, event.data);
        }
      });
      server.addEventListener('close', () => {
        this.core.detachMobile(clientId);
      });
      server.addEventListener('error', () => {
        this.core.detachMobile(clientId);
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    server.close(4400, 'invalid_role');
    return new Response(null, { status: 101, webSocket: client });
  }
}
