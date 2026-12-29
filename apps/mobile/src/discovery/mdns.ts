import { MDNS_SERVICE_TYPE, type HostPlatform } from '@ollalink/protocol';
import Zeroconf, { type Service } from 'react-native-zeroconf';
import { normalizeHostPlatform } from '../theme/host';

export interface DiscoveredMac {
  bridgeId: string;
  name: string;
  host: string;
  port: number;
  fingerprint: string;
  hostPlatform?: HostPlatform;
  addresses: string[];
}

export interface DiscoveryCallbacks {
  onUpdate: (devices: DiscoveredMac[]) => void;
  onError?: (error: string) => void;
}

function pickBestIpv4(service: Service): string | null {
  const candidates = service.addresses ?? [];
  const ipv4 = candidates.find((addr) => /^\d{1,3}(\.\d{1,3}){3}$/.test(addr));
  if (ipv4) return ipv4;
  if (service.host) return service.host.replace(/\.$/, '');
  return candidates[0] ?? null;
}

/**
 * Wraps react-native-zeroconf (iOS NSNetServiceBrowser / Android NsdManager)
 * to discover `_ollalink._tcp.` bridges on the local Wi-Fi network.
 */
export class MdnsDiscoveryScanner {
  private zeroconf: Zeroconf | null = null;
  private readonly devices = new Map<string, DiscoveredMac>();
  private scanning = false;

  start(callbacks: DiscoveryCallbacks): void {
    if (this.scanning) return;

    try {
      const zc = new Zeroconf();
      this.zeroconf = zc;
      this.scanning = true;

      zc.on('resolved', (service: Service) => {
        const host = pickBestIpv4(service);
        if (!host || !service.port) return;

        const txt = (service.txt ?? {}) as Record<string, string | undefined>;
        const bridgeId = txt.id ?? `${host}:${service.port}`;
        const name = txt.name ?? service.name ?? host;
        const fingerprint = txt.fp ?? '--------';
        const hostPlatform = normalizeHostPlatform(txt.os);

        this.devices.set(bridgeId, {
          bridgeId,
          name,
          host,
          port: service.port,
          fingerprint,
          hostPlatform,
          addresses: service.addresses ?? [host],
        });
        callbacks.onUpdate(Array.from(this.devices.values()));
      });

      zc.on('remove', (serviceName: string) => {
        let changed = false;
        for (const [id, dev] of this.devices) {
          if (dev.name === serviceName) {
            this.devices.delete(id);
            changed = true;
          }
        }
        if (changed) {
          callbacks.onUpdate(Array.from(this.devices.values()));
        }
      });

      zc.on('error', (err: unknown) => {
        callbacks.onError?.(err instanceof Error ? err.message : String(err));
      });

      zc.scan(MDNS_SERVICE_TYPE, 'tcp', 'local.');
    } catch (err) {
      this.scanning = false;
      callbacks.onError?.(
        err instanceof Error
          ? err.message
          : '局域网设备自动发现需要使用原生 Expo Dev Client 构建',
      );
    }
  }

  refresh(): void {
    if (!this.zeroconf) return;
    try {
      this.zeroconf.stop();
      this.zeroconf.scan(MDNS_SERVICE_TYPE, 'tcp', 'local.');
    } catch {
      // Ignore refresh error
    }
  }

  stop(): void {
    if (!this.zeroconf) return;
    try {
      this.zeroconf.stop();
      this.zeroconf.removeDeviceListeners();
    } catch {
      // Ignore stop error
    }
    this.zeroconf = null;
    this.scanning = false;
  }
}
