import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { generateRemotePairCode } from '@ollalink/protocol';
import { renderSvgQr } from '../pairing/qr.js';

export interface LocalPairPageDeps {
  displayName: string;
  hostPlatform: string;
  fingerprint: string;
  relayUrl?: string;
  isRelayConfigured: () => boolean;
  registerRemotePairCode: (code: string, ttlSec?: number) => Promise<void>;
  getLatestPendingPairing: () => {
    sessionId: string;
    mobileName: string;
    pairingCode: string;
    expiresInSec: number;
  } | null;
  getPairedDeviceCount: () => number;
}

export function isLoopbackRemoteAddress(remoteAddress?: string): boolean {
  if (!remoteAddress) return false;
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPairPageHtml(deps: LocalPairPageDeps): string {
  const hostTitle = escapeHtml(deps.displayName);
  const fp = escapeHtml(deps.fingerprint);
  const platform = escapeHtml(deps.hostPlatform);
  const hasRelay = deps.isRelayConfigured();

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>OllaLink 配对 · ${hostTitle}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #FFFFFF;
      --surface: #F7F7F8;
      --elevated: #EFEFF1;
      --border: #E5E5E5;
      --border-strong: #D1D1D6;
      --fg: #111111;
      --fg-2: #666666;
      --fg-3: #9A9A9A;
      --btn-bg: #111111;
      --btn-fg: #FFFFFF;
      --dot: #4CAF7A;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #121212;
        --surface: #1E1E1E;
        --elevated: #262626;
        --border: #2A2A2A;
        --border-strong: #3A3A3A;
        --fg: #EDEDED;
        --fg-2: #8E8E93;
        --fg-3: #636366;
        --btn-bg: #FFFFFF;
        --btn-fg: #111111;
        --dot: #3D9970;
      }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--dot);
    }
    .meta {
      font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
      font-size: 12px;
      color: var(--fg-2);
    }
    .qr-wrap {
      background: #FFFFFF;
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 248px;
    }
    .qr-wrap svg {
      width: 224px;
      height: 224px;
      display: block;
    }
    .code-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 11px 14px;
      gap: 10px;
    }
    .mono {
      font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
      font-variant-numeric: tabular-nums;
    }
    .short-code {
      font-size: 15px;
      font-weight: 600;
      letter-spacing: 0.04em;
    }
    .countdown {
      font-size: 12px;
      color: var(--fg-2);
    }
    .otp-panel {
      display: none;
      background: var(--bg);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      padding: 16px;
      text-align: center;
      gap: 6px;
      flex-direction: column;
    }
    .otp-panel.visible {
      display: flex;
    }
    .otp-label {
      font-size: 12.5px;
      color: var(--fg-2);
    }
    .otp-digits {
      font-size: 34px;
      font-weight: 600;
      letter-spacing: 0.14em;
      color: var(--fg);
      margin: 4px 0;
    }
    .hint {
      font-size: 13px;
      line-height: 1.55;
      color: var(--fg-2);
    }
    .actions {
      display: flex;
      gap: 10px;
    }
    button {
      flex: 1;
      height: 40px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--btn-bg);
      color: var(--btn-fg);
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary {
      background: var(--bg);
      color: var(--fg);
    }
    button:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .error {
      font-size: 13px;
      line-height: 1.55;
      color: var(--fg-2);
      text-align: center;
      padding: 12px;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <div class="brand">
        <span class="dot"></span>
        <span>OllaLink · ${hostTitle}</span>
      </div>
      <div class="meta">${platform} · ${fp}</div>
    </div>

    <section id="otpPanel" class="otp-panel" aria-live="polite">
      <div class="otp-label" id="otpSource">收到配对请求，请在手机输入 6 位确认码</div>
      <div class="otp-digits mono" id="otpDigits">--- ---</div>
      <div class="otp-label mono" id="otpTtl"></div>
    </section>

    <div class="qr-wrap" id="qrWrap">
      <div class="error" id="qrStatus">${
        hasRelay
          ? '正在向加密中继注册配对二维码…'
          : '当前 Bridge 未配置远程中继（--relay / OLLALINK_RELAY_URL），仅支持局域网自动发现配对。'
      }</div>
    </div>

    <div class="code-row" id="codeRow" style="${hasRelay ? '' : 'display:none'}">
      <span class="short-code mono" id="shortCode">----</span>
      <span class="countdown mono" id="countdown">--s</span>
    </div>

    <p class="hint">
      打开手机 OllaLink → 顶部状态胶囊 → <strong>扫描远程配对二维码</strong>。扫码后本页面会自动弹出 6 位确认码（仅限本机 <code>127.0.0.1</code> 访问，端到端加密）。
    </p>

    <div class="actions">
      <button id="refreshBtn" type="button" ${hasRelay ? '' : 'disabled'}>刷新二维码</button>
      <button id="copyBtn" class="secondary" type="button" disabled>复制配对链接</button>
    </div>
  </main>

  <script>
    const hasRelay = ${hasRelay ? 'true' : 'false'};
    const qrWrap = document.getElementById('qrWrap');
    const shortCodeEl = document.getElementById('shortCode');
    const countdownEl = document.getElementById('countdown');
    const refreshBtn = document.getElementById('refreshBtn');
    const copyBtn = document.getElementById('copyBtn');
    const otpPanel = document.getElementById('otpPanel');
    const otpSource = document.getElementById('otpSource');
    const otpDigits = document.getElementById('otpDigits');
    const otpTtl = document.getElementById('otpTtl');

    let expiresAt = 0;
    let currentUri = '';

    async function generateQr() {
      if (!hasRelay) return;
      refreshBtn.disabled = true;
      copyBtn.disabled = true;
      qrWrap.innerHTML = '<div class="error">正在生成配对二维码…</div>';
      try {
        const res = await fetch('/pair/api/new', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        qrWrap.innerHTML = data.svg;
        shortCodeEl.textContent = data.code;
        currentUri = data.uri;
        expiresAt = Date.now() + (data.expiresInSec || 180) * 1000;
        copyBtn.disabled = false;
      } catch (err) {
        qrWrap.innerHTML = '<div class="error">生成失败：' + (err.message || err) + '</div>';
        shortCodeEl.textContent = '----';
      } finally {
        refreshBtn.disabled = false;
      }
    }

    async function pollStatus() {
      try {
        const res = await fetch('/pair/api/status');
        if (!res.ok) return;
        const data = await res.json();
        if (data.pending) {
          const c = String(data.pending.pairingCode || '');
          otpDigits.textContent = c.slice(0, 3) + ' ' + c.slice(3);
          otpSource.textContent = '来自「' + (data.pending.mobileName || '移动设备') + '」的配对请求';
          otpTtl.textContent = '剩余 ' + data.pending.expiresInSec + ' 秒';
          otpPanel.classList.add('visible');
        } else {
          otpPanel.classList.remove('visible');
        }
      } catch {}
    }

    setInterval(() => {
      if (!expiresAt) return;
      const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      countdownEl.textContent = left > 0 ? (left + 's') : '已过期';
    }, 500);

    setInterval(pollStatus, 1000);
    pollStatus();

    refreshBtn.addEventListener('click', generateQr);
    copyBtn.addEventListener('click', async () => {
      if (!currentUri) return;
      try {
        await navigator.clipboard.writeText(currentUri);
        const orig = copyBtn.textContent;
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = orig; }, 1500);
      } catch {}
    });

    if (hasRelay) {
      generateQr();
    }
  </script>
</body>
</html>`;
}

/**
 * Handles local-loopback-only GUI pairing endpoints (`/pair`, `/pair/api/new`, `/pair/api/status`).
 * Any non-loopback request is strictly rejected with 403 Forbidden.
 */
export async function handleLocalPairHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: LocalPairPageDeps,
): Promise<boolean> {
  const urlPath = (req.url ?? '').split('?')[0] ?? '';
  if (urlPath !== '/pair' && urlPath !== '/pair/api/new' && urlPath !== '/pair/api/status') {
    return false;
  }

  if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'loopback_only' }));
    return true;
  }

  if (urlPath === '/pair' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(renderPairPageHtml(deps));
    return true;
  }

  if (urlPath === '/pair/api/status' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(
      JSON.stringify({
        displayName: deps.displayName,
        hostPlatform: deps.hostPlatform,
        fingerprint: deps.fingerprint,
        relayConfigured: deps.isRelayConfigured(),
        pairedDevices: deps.getPairedDeviceCount(),
        pending: deps.getLatestPendingPairing(),
      }),
    );
    return true;
  }

  if (urlPath === '/pair/api/new' && req.method === 'POST') {
    if (!deps.isRelayConfigured() || !deps.relayUrl) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未配置远程中继（--relay 或 OLLALINK_RELAY_URL）' }));
      return true;
    }
    try {
      const ttlSec = 180;
      const code = generateRemotePairCode((len) => new Uint8Array(randomBytes(len)));
      await deps.registerRemotePairCode(code, ttlSec);
      const uri = `ollalink://pair?code=${code}&relay=${encodeURIComponent(deps.relayUrl)}`;
      const svg = await renderSvgQr(uri);
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({ code, uri, svg, expiresInSec: ttlSec }));
    } catch (err) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : '注册远程配对短码失败',
        }),
      );
    }
    return true;
  }

  res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'method_not_allowed' }));
  return true;
}
