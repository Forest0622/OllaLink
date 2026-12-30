const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIpv4(host: string): [number, number, number, number] | null {
  const m = IPV4_REGEX.exec(host);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) {
    return null;
  }
  return [a, b, c, d];
}

function normalizeHostname(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  // Strip IPv6 zone identifier (e.g. fe80::1%wlan0 or fe80::1%25wlan0)
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  // Strip trailing DNS root dot
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host;
}

/**
 * Returns true if `rawHost` refers to a private local network target where
 * cleartext `ws://` (carrying `e2ee-v1` encrypted frames) or LAN `http://`
 * (`/blobs/:ticket`) is permitted:
 * - Loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`)
 * - mDNS local domain (`*.local`)
 * - RFC1918 private IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)
 * - IPv4 Link-Local (`169.254.0.0/16`)
 * - IPv6 Unique Local (`fc00::/7`) & Link-Local (`fe80::/10`)
 */
export function isPrivateLanHost(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (!host) return false;

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }

  const ipv4 = parseIpv4(host);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 10) return true; // 10.0.0.0/8 (includes Android emulator 10.0.2.2)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    return false;
  }

  if (host.includes(':')) {
    if (host === '::1') return true;
    const firstHextet = host.split(':')[0] ?? '';
    if (/^f[cd][0-9a-f]{2}$/.test(firstHextet)) return true; // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]$/.test(firstHextet)) return true; // fe80::/10 link-local
    return false;
  }

  return false;
}

function extractSchemeAndHost(rawUrl: string): { scheme: string; host: string } | null {
  const trimmed = rawUrl.trim();
  const match = /^(https?|wss?):\/\/([^/?#]+)/i.exec(trimmed);
  if (!match || !match[1] || !match[2]) return null;
  const scheme = match[1].toLowerCase();
  const authority = match[2];

  // Strip optional userinfo (`user:pass@`)
  const atIdx = authority.lastIndexOf('@');
  const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
  if (!hostPort) return null;

  if (hostPort.startsWith('[')) {
    const endBracket = hostPort.indexOf(']');
    if (endBracket === -1) return null;
    return { scheme, host: hostPort.slice(0, endBracket + 1) };
  }

  const colonIdx = hostPort.indexOf(':');
  const host = colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
  return host ? { scheme, host } : null;
}

/**
 * Enforces OllaLink's transport security policy across iOS and Android:
 * - Public origins MUST use TLS (`https://` or `wss://`).
 * - Cleartext `http://` and `ws://` are strictly restricted to RFC1918 private LAN,
 *   loopback, link-local, or `.local` mDNS hosts.
 */
export function assertSafeTransportUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = extractSchemeAndHost(trimmed);
  if (!parsed) {
    throw new Error(`无效的网络地址：${trimmed || '(空)'}`);
  }

  if (parsed.scheme === 'https' || parsed.scheme === 'wss') {
    return trimmed;
  }

  if (isPrivateLanHost(parsed.host)) {
    return trimmed;
  }

  throw new Error(
    `出于安全策略，公网主机（${parsed.host}）禁止使用明文 ${parsed.scheme}:// 连接，仅私有局域网允许明文传输，请改用 ${parsed.scheme === 'ws' ? 'wss://' : 'https://'}。`,
  );
}
