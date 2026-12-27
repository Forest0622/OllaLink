export { RelayRoom } from './relay-room.js';

export interface Env {
  RELAY_ROOM: DurableObjectNamespace;
}

const PAIR_REGISTRY_ROOM = '__ollalink_pair_registry__';

function corsHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response(
        JSON.stringify({
          service: 'ollalink-relay',
          mode: 'zero-knowledge-e2ee',
          status: 'ok',
        }),
        {
          headers: {
            'content-type': 'application/json',
            ...corsHeaders(),
          },
        },
      );
    }

    // Remote pairing short-code registry
    if (url.pathname === '/pair/register' || url.pathname.startsWith('/pair/resolve/')) {
      const id = env.RELAY_ROOM.idFromName(PAIR_REGISTRY_ROOM);
      const stub = env.RELAY_ROOM.get(id);
      const res = await stub.fetch(request);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders())) {
        headers.set(k, v);
      }
      return new Response(res.body, { status: res.status, headers });
    }

    // WebSocket relay room: /ws/<roomId>?role=bridge|mobile
    const wsMatch = url.pathname.match(/^\/ws\/([a-zA-Z0-9_-]{12,128})$/);
    if (wsMatch) {
      const roomId = wsMatch[1]!;
      const id = env.RELAY_ROOM.idFromName(`room:${roomId}`);
      const stub = env.RELAY_ROOM.get(id);
      return stub.fetch(request);
    }

    // Room status probe: /status/<roomId>
    const statusMatch = url.pathname.match(/^\/status\/([a-zA-Z0-9_-]{12,128})$/);
    if (statusMatch) {
      const roomId = statusMatch[1]!;
      const id = env.RELAY_ROOM.idFromName(`room:${roomId}`);
      const stub = env.RELAY_ROOM.get(id);
      return stub.fetch(new Request('https://relay.internal/status'));
    }

    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json', ...corsHeaders() },
    });
  },
};
