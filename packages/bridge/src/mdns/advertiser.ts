import os from 'node:os';
import ciao, { type CiaoService, type Protocol, type Responder } from '@homebridge/ciao';
import { MDNS_SERVICE_TYPE, PROTOCOL_VERSION } from '@ollalink/protocol';

const IGNORED_IFACE_PREFIXES = ['lo', 'utun', 'tun', 'tap', 'ppp', 'awdl', 'llw', 'anpi', 'anri', 'bridge'];

function isUsableLanIpv4(address: string): boolean {
  // Exclude link-local (169.254.0.0/16, e.g. USB iPhone en13) and benchmarking/TUN (198.18.0.0/15)
  if (address.startsWith('169.254.')) return false;
  if (address.startsWith('198.18.') || address.startsWith('198.19.')) return false;
  return true;
}

function selectLanInterfaces(): string[] {
  const nets = os.networkInterfaces();
  const names: string[] = [];
  for (const [name, entries] of Object.entries(nets)) {
    if (IGNORED_IFACE_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    const hasLanV4 = (entries ?? []).some(
      (net) => net.family === 'IPv4' && !net.internal && isUsableLanIpv4(net.address),
    );
    if (hasLanV4) {
      names.push(name);
    }
  }
  return names;
}

export interface MdnsAdvertiserOptions {
  port: number;
  bridgeId: string;
  displayName: string;
  fingerprint: string;
}

/**
 * Publishes `_ollalink._tcp.local.` over Bonjour/mDNS so iOS and Android devices
 * on the same LAN automatically discover this Mac without typing an IP address.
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
      },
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
