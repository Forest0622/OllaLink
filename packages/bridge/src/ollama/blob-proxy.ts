import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';

const TICKET_TTL_MS = 15 * 60 * 1000; // 15 minutes
const ALLOWED_UPSTREAM_HOSTS = new Set([
  'registry.ollama.ai',
  'huggingface.co',
  'hf-mirror.com',
]);

interface BlobTicketEntry {
  ticket: string;
  mobileId: string;
  digest?: string;
  sourceUrl: string;
  cachedFilePath: string | null;
  sizeBytes?: number;
  expiresAtMs: number;
}

function isAllowedSourceUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      ALLOWED_UPSTREAM_HOSTS.has(host) ||
      host.endsWith('.huggingface.co') ||
      host.endsWith('.hf-mirror.com') ||
      host.endsWith('.ollama.ai')
    );
  } catch {
    return false;
  }
}

/**
 * Authenticated LAN blob accelerator for Phase 2.5:
 * 1. If the requested digest already exists in Mac's `~/.ollama/models/blobs/sha256-...`,
 *    streams directly from Mac SSD over LAN (30–80 MB/s) with full HTTP Range support.
 * 2. Otherwise proxies the allowed HTTPS upstream blob through the Mac's faster network/proxy.
 * Strictly requires a short-lived random ticket minted only inside an authenticated E2EE session.
 */
export class BlobProxyManager {
  private readonly tickets = new Map<string, BlobTicketEntry>();

  constructor(private readonly ollamaModelsDir: string) {}

  issueTicket(input: {
    mobileId: string;
    digest?: string;
    sourceUrl: string;
  }): {
    ticket: string;
    path: string;
    cachedOnMac: boolean;
    sizeBytes?: number;
    expiresInSec: number;
  } {
    this.pruneExpired();

    if (!isAllowedSourceUrl(input.sourceUrl)) {
      throw new Error('Unsupported model download source host');
    }

    let cachedFilePath: string | null = null;
    let sizeBytes: number | undefined;

    if (input.digest && /^sha256:[a-f0-9]{64}$/i.test(input.digest)) {
      const filename = input.digest.toLowerCase().replace(':', '-');
      const candidate = path.join(this.ollamaModelsDir, 'blobs', filename);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && stat.size > 0) {
          cachedFilePath = candidate;
          sizeBytes = stat.size;
        }
      } catch {
        // Not cached locally on Mac; will stream-proxy from upstream
      }
    }

    const ticket = randomBytes(24).toString('hex');
    this.tickets.set(ticket, {
      ticket,
      mobileId: input.mobileId,
      digest: input.digest,
      sourceUrl: input.sourceUrl,
      cachedFilePath,
      sizeBytes,
      expiresAtMs: Date.now() + TICKET_TTL_MS,
    });

    return {
      ticket,
      path: `/blobs/${ticket}`,
      cachedOnMac: cachedFilePath !== null,
      sizeBytes,
      expiresInSec: Math.floor(TICKET_TTL_MS / 1000),
    };
  }

  revokeForDevice(mobileId: string): void {
    for (const [k, v] of this.tickets) {
      if (v.mobileId === mobileId) {
        this.tickets.delete(k);
      }
    }
  }

  async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const urlPath = (req.url ?? '').split('?')[0] ?? '';
    if (!urlPath.startsWith('/blobs/')) {
      return false;
    }
    const match = urlPath.match(/^\/blobs\/([a-f0-9]{48})$/i);
    if (!match) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_or_expired_ticket' }));
      return true;
    }

    this.pruneExpired();
    const ticket = match[1]!;
    const entry = this.tickets.get(ticket);
    if (!entry || entry.expiresAtMs <= Date.now()) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_or_expired_ticket' }));
      return true;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return true;
    }

    if (entry.cachedFilePath) {
      await this.serveLocalFile(entry.cachedFilePath, req, res);
      return true;
    }

    await this.proxyUpstream(entry.sourceUrl, req, res);
    return true;
  }

  private async serveLocalFile(
    filePath: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.writeHead(404);
      res.end();
      return;
    }

    const total = stat.size;
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'content-range': `bytes */${total}` });
          res.end();
          return;
        }
        const chunkLen = end - start + 1;
        res.writeHead(206, {
          'content-type': 'application/octet-stream',
          'content-length': String(chunkLen),
          'content-range': `bytes ${start}-${end}/${total}`,
          'accept-ranges': 'bytes',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(filePath, { start, end });
        stream.pipe(res);
        req.once('close', () => stream.destroy());
        return;
      }
    }

    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(total),
      'accept-ranges': 'bytes',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
    req.once('close', () => stream.destroy());
  }

  private async proxyUpstream(
    sourceUrl: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const controller = new AbortController();
    req.once('close', () => controller.abort());

    const headers: Record<string, string> = {};
    if (req.headers.range) {
      headers.range = req.headers.range;
    }

    try {
      const upstream = await fetch(sourceUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });

      const outHeaders: Record<string, string> = {
        'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
        'accept-ranges': 'bytes',
      };
      const cl = upstream.headers.get('content-length');
      if (cl) outHeaders['content-length'] = cl;
      const cr = upstream.headers.get('content-range');
      if (cr) outHeaders['content-range'] = cr;

      res.writeHead(upstream.status, outHeaders);
      if (req.method === 'HEAD' || !upstream.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(upstream.body as never);
      nodeStream.on('error', () => {
        // Ignore expected AbortError when mobile client pauses/disconnects mid-download
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
      req.once('close', () => nodeStream.destroy());
    } catch {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream_proxy_failed' }));
      } else {
        res.end();
      }
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.tickets) {
      if (v.expiresAtMs <= now) {
        this.tickets.delete(k);
      }
    }
  }
}
