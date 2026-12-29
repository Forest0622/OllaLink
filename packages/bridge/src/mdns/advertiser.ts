import os from 'node:os';
import ciao, { type CiaoService, type Protocol, type Responder } from '@homebridge/ciao';
import { MDNS_SERVICE_TYPE, PROTOCOL_VERSION, type HostPlatform } from '@ollalink/protocol';

export const IGNORED_IFACE_PREFIXES = [
  // POSIX / macOS virtual, loopback, tunnel & Apple peer-to-peer interfaces
  'lo',
  'utun',
  'tun',
  'tap',
  'ppp',
  'awdl',
  'llw',
  'anpi',
  'anri',
  'bridge',
  // Linux containers, virtual bridges & VPN tunnels
  'docker',
  'br-',
  'veth',
  'virbr',
  'cni',
  'flannel',
  'podman',
  'tailscale',
  'wg',
  'vmnet',
  'vboxnet',
] as const;

export const IGNORED_IFACE_SUBSTRINGS = [
  // Windows virtual switches, WSL, hypervisors, loopback & VPN adapters (case-insensitive)
  'vethernet',
  'wsl',
  'vmware',
  'virtualbox',
  'hyper-v',
  'loopback',
  'tailscale',
  'wireguard',
] as const;

export function isVirtualOrIgnoredInterface(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (IGNORED_IFACE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  if (IGNORED_IFACE_SUBSTRINGS.some((token) => lower.includes(token))) {
    return true;
  }
  return false;
}

export function isUsableLanIpv4(address: string): boolean {
  // Exclude loopback (127.0.0.0/8), link-local/APIPA (169.254.0.0/16), and benchmarking/TUN (198.18.0.0/15)
  if (address.startsWith('127.')) return false;
  if (address.startsWith('169.254.')) return false;
  if (address.startsWith('198.18.') || address.startsWith('198.19.')) return false;
  return true;
}

export function selectLanInterfaces(
  nets: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const names: string[] = [];
  for (const [name, entries] of Object.entries(nets)) {
    if (isVirtualOrIgnoredInterface(name)) continue;
    const hasLanV4 = (entries ?? []).some(
      (net) => net.family === 'IPv4' && !net.internal && isUsableLanIpv4(net.address),
    );
    if (hasLanV4) {
      names.push(name);
    }
  }
  return names;
}

export function getLanIpv4Addresses(
  nets: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const ips: string[] = [];
  for (const [name, entries] of Object.entries(nets)) {
    if (isVirtualOrIgnoredInterface(name)) continue;
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal && isUsableLanIpv4(net.address)) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

export interface MdnsAdvertiserOptions {
  port: number;
  bridgeId: string;
  displayName: string;
  fingerprint: string;
  hostPlatform?: HostPlatform;
}

/**
 * Publishes `_ollalink._tcp.local.` over Bonjour/mDNS so mobile devices
 * on the same LAN automatically discover this host without typing an IP address.
 */
export class MdnsAdvertiser {
  private responder: Responder | null = null;
  private service: CiaoService | null = null;

  constructor(private readonly options: MdnsAdvertiserOptions) {}

  async start(): Promise<void> {
    if (this.service) return;

    const lanInterfaces = selectLanInterfaces();
    this.responder = ciao.getResponder(
      lanInterfaces.length > 0 ? { interface: lanInterfaces, excludeIpv6Only: true } : undefined,
    );
    this.service = this.responder.createService({
      name: this.options.displayName,
      type: MDNS_SERVICE_TYPE,
      protocol: 'tcp' as Protocol,
      port: this.options.port,
      txt: {
        v: String(PROTOCOL_VERSION),
        id: this.options.bridgeId,
        name: this.options.displayName,
        fp: this.options.fingerprint,
        os: this.options.hostPlatform ?? 'unknown',
      },
    });
    this.service.on('name-change', () => {
      // Prevent noisy stderr warnings when mDNS resolves a transient name collision after quick restarts
    });

    await this.service.advertise();
  }

  async stop(): Promise<void> {
    if (this.service) {
      try {
        await this.service.end();
      } catch {
        // Ignore shutdown errors
      }
      this.service = null;
    }
    if (this.responder) {
      try {
        await this.responder.shutdown();
      } catch {
        // Ignore shutdown errors
      }
      this.responder = null;
    }
  }
}
