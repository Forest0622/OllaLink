import { WebSocket } from 'ws';

export interface RelayClientTransport {
  send(raw: string): void;
  close(code?: number, reason?: string): void;
}

export interface RelayClientHandlers {
  onClientOpen: (clientId: string, transport: RelayClientTransport) => void;
  onClientMessage: (clientId: string, raw: string) => void;
  onClientClose: (clientId: string) => void;
  onStatusChange?: (connected: boolean) => void;
  logger?: (msg: string) => void;
}

type RelayWireEnvelope =
  | { relay: 'open'; clientId: string }
  | { relay: 'msg'; clientId: string; payload: string }
  | { relay: 'close'; clientId: string }
  | { relay: 'pong' };

export function toRelayHttpOrigin(relayUrl: string): string {
  const parsed = new URL(relayUrl);
  if (parsed.protocol === 'wss:') parsed.protocol = 'https:';
  else if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  return parsed.origin;
}

export function toRelayWsOrigin(relayUrl: string): string {
  const parsed = new URL(relayUrl);
  if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  else if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  return parsed.origin;
}

/**
 * Maintains an outbound WebSocket tunnel from Mac Bridge to Cloudflare Workers Relay,
 * multiplexing zero-knowledge E2EE virtual mobile sockets without opening inbound ports or VPN.
 */
export class BridgeRelayClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectDelayMs = 1500;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly activeClients = new Set<string>();

  constructor(
    private readonly options: {
      relayUrl: string;
      roomId: string;
      roomToken: string;
    },
    private readonly handlers: RelayClientHandlers,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    for (const clientId of this.activeClients) {
      this.handlers.onClientClose(clientId);
    }
    this.activeClients.clear();
    if (this.ws) {
      this.ws.close(1000, 'Bridge stopping');
      this.ws = null;
    }
  }

  async registerRemotePairCode(code: string, ttlSec = 120): Promise<void> {
    const httpOrigin = toRelayHttpOrigin(this.options.relayUrl);
    const res = await fetch(`${httpOrigin}/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        roomId: this.options.roomId,
        ttlSec,
      }),
    });
    if (!res.ok) {
      throw new Error(`Relay pair code registration failed (HTTP ${res.status})`);
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    this.clearTimers();

    const wsOrigin = toRelayWsOrigin(this.options.relayUrl);
    const url = `${wsOrigin}/ws/${encodeURIComponent(this.options.roomId)}?role=bridge&token=${encodeURIComponent(this.options.roomToken)}`;
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.on('open', () => {
      this.reconnectDelayMs = 1500;
      this.handlers.onStatusChange?.(true);
      this.handlers.logger?.(`Connected to zero-knowledge Relay (${wsOrigin})`);
      this.heartbeatTimer = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ relay: 'ping' }));
        }
      }, 25_000);
    });

    socket.on('message', (data) => {
      const raw = typeof data === 'string' ? data : data.toString('utf8');
      let env: RelayWireEnvelope;
      try {
        env = JSON.parse(raw) as RelayWireEnvelope;
      } catch {
        return;
      }

      if (env.relay === 'open') {
        this.activeClients.add(env.clientId);
        const transport: RelayClientTransport = {
          send: (payload: string) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ relay: 'msg', clientId: env.clientId, payload }));
            }
          },
          close: () => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ relay: 'close', clientId: env.clientId }));
            }
          },
        };
        this.handlers.onClientOpen(env.clientId, transport);
      } else if (env.relay === 'msg') {
        this.handlers.onClientMessage(env.clientId, env.payload);
      } else if (env.relay === 'close') {
        this.activeClients.delete(env.clientId);
        this.handlers.onClientClose(env.clientId);
      }
    });

    socket.on('close', () => {
      this.clearTimers();
      if (this.ws === socket) {
        this.ws = null;
      }
      for (const clientId of this.activeClients) {
        this.handlers.onClientClose(clientId);
      }
      this.activeClients.clear();
      this.handlers.onStatusChange?.(false);

      if (!this.stopped) {
        const delay = this.reconnectDelayMs;
        this.reconnectDelayMs = Math.min(30_000, Math.round(this.reconnectDelayMs * 1.7));
        this.reconnectTimer = setTimeout(() => this.connect(), delay);
      }
    });

    socket.on('error', () => {
      // Handled via close + exponential backoff reconnect
    });
  }
}
