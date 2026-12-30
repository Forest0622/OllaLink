import { Platform } from 'react-native';
import { MDNS_SERVICE_TYPE, isPrivateLanHost, type HostPlatform } from '@ollalink/protocol';
import Zeroconf, { ImplType, type Service, type ZeroconfError } from 'react-native-zeroconf';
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

const IPV4_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;

function sanitizeAddress(raw: string): string {
  // Android NsdManager can append interface zone suffix (e.g. fe80::1%wlan0) or leading slash
  return raw.trim().replace(/^\/+/, '').replace(/%.*$/, '');
}

function cleanTxtValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Strip any stray NUL bytes from Android byte[] TXT decoding
  const cleaned = value.replace(/\0/g, '').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeServiceNameKey(name: string): string {
  return name.trim().replace(/\.$/, '').toLowerCase();
}

function isUsableLanIpv4(addr: string): boolean {
  if (!IPV4_REGEX.test(addr)) return false;
  if (addr === '0.0.0.0' || addr.startsWith('127.')) return false;
  return true;
}

function pickBestIpv4(service: Service): string | null {
  const rawCandidates = [
    ...(Array.isArray(service.ipv4) ? service.ipv4 : []),
    ...(Array.isArray(service.addresses) ? service.addresses : []),
  ];
  const cleaned = Array.from(new Set(rawCandidates.map(sanitizeAddress).filter(Boolean)));

  // Prefer RFC1918 private LAN IPv4 addresses first
  const privateIpv4 = cleaned.find((addr) => isUsableLanIpv4(addr) && isPrivateLanHost(addr));
  if (privateIpv4) return privateIpv4;

  const anyIpv4 = cleaned.find((addr) => isUsableLanIpv4(addr));
  if (anyIpv4) return anyIpv4;

  if (service.host) {
    const cleanedHost = service.host.trim().replace(/\.$/, '');
    if (cleanedHost && cleanedHost !== 'localhost' && cleanedHost !== '127.0.0.1') {
      return cleanedHost;
    }
  }
  return cleaned[0] ?? null;
}

function isTransientAndroidNsdError(err: unknown): boolean {
  if (Platform.OS !== 'android') return false;
  const zErr = err as Partial<ZeroconfError> | null | undefined;
  const code = zErr?.code;
  const message = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  return (
    code === 'TIMEOUT' ||
    code === 3 || // NsdManager.FAILURE_ALREADY_ACTIVE
    code === 5 || // NsdManager.FAILURE_OPERATION_NOT_RUNNING
    message.includes('timed out') ||
    message.includes('already active') ||
    message.includes('not running')
  );
}

/**
 * Wraps react-native-zeroconf (iOS Bonjour / Android NsdManager)
 * to discover `_ollalink._tcp.` bridges on the local Wi-Fi network.
 */
export class MdnsDiscoveryScanner {
  private zeroconf: Zeroconf | null = null;
  private readonly devices = new Map<string, DiscoveredMac>();
  private readonly serviceNameToBridgeId = new Map<string, string>();
  private scanning = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  private runScan(zc: Zeroconf): void {
    zc.scan({
      type: MDNS_SERVICE_TYPE,
      protocol: 'tcp',
      domain: 'local.',
      ...(Platform.OS === 'android'
        ? { implType: ImplType.NSD, resolveTimeout: 6 }
        : { resolveTimeout: 5 }),
    });
  }

  start(callbacks: DiscoveryCallbacks): void {
    if (this.scanning) return;

    try {
      const zc = new Zeroconf();
      this.zeroconf = zc;
      this.scanning = true;

      zc.on('resolved', (service: Service) => {
        const host = pickBestIpv4(service);
        if (!host || !service.port) return;

        const txt = (service.txt ?? {}) as Record<string, unknown>;
        const bridgeId = cleanTxtValue(txt.id) ?? `${host}:${service.port}`;
        const rawServiceName = (service.name ?? '').trim();
        const name = cleanTxtValue(txt.name) ?? (rawServiceName || host);
        const fingerprint = cleanTxtValue(txt.fp) ?? '--------';
        const hostPlatform = normalizeHostPlatform(cleanTxtValue(txt.os));

        const addresses = Array.from(
          new Set(
            (service.addresses ?? [host])
              .map(sanitizeAddress)
              .filter((addr) => addr.length > 0),
          ),
        );

        if (rawServiceName) {
          this.serviceNameToBridgeId.set(normalizeServiceNameKey(rawServiceName), bridgeId);
        }

        this.devices.set(bridgeId, {
          bridgeId,
          name,
          host,
          port: service.port,
          fingerprint,
          hostPlatform,
          addresses: addresses.length > 0 ? addresses : [host],
        });
        callbacks.onUpdate(Array.from(this.devices.values()));
      });

      zc.on('remove', (serviceName: string) => {
        const normalized = normalizeServiceNameKey(serviceName);
        let changed = false;

        const mappedId = this.serviceNameToBridgeId.get(normalized);
        if (mappedId && this.devices.delete(mappedId)) {
          this.serviceNameToBridgeId.delete(normalized);
          changed = true;
        } else {
          for (const [id, dev] of this.devices) {
            if (normalizeServiceNameKey(dev.name) === normalized) {
              this.devices.delete(id);
              changed = true;
            }
          }
        }

        if (changed) {
          callbacks.onUpdate(Array.from(this.devices.values()));
        }
      });

      zc.on('error', (err: unknown) => {
        // Android NsdManager emits transient timeouts / already-active codes during restarts;
        // avoid wiping an otherwise working discovery experience.
        if (isTransientAndroidNsdError(err)) {
          return;
        }
        callbacks.onError?.(err instanceof Error ? err.message : String(err));
      });

      if (Platform.OS === 'android' && typeof zc.checkLocalNetworkAccess === 'function') {
        void zc
          .checkLocalNetworkAccess({ type: MDNS_SERVICE_TYPE, protocol: 'tcp', request: true })
          .catch(() => 'unknown')
          .finally(() => {
            if (this.zeroconf === zc && this.scanning) {
              this.runScan(zc);
            }
          });
      } else {
        this.runScan(zc);
      }
    } catch (err) {
      this.scanning = false;
      callbacks.onError?.(
        err instanceof Error
          ? err.message
          : '局域网设备自动发现需要使用原生客户端构建包',
      );
    }
  }

  refresh(): void {
    const zc = this.zeroconf;
    if (!zc) return;

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    try {
      zc.stop();
    } catch {
      // Ignore stop error before restart
    }

    if (Platform.OS === 'android') {
      // Android NsdManager stops asynchronously; wait briefly to avoid FAILURE_ALREADY_ACTIVE
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.zeroconf !== zc || !this.scanning) return;
        try {
          this.runScan(zc);
        } catch {
          // Ignore refresh error
        }
      }, 220);
    } else {
      try {
        this.runScan(zc);
      } catch {
        // Ignore refresh error
      }
    }
  }

  stop(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (!this.zeroconf) return;
    try {
      this.zeroconf.stop();
      this.zeroconf.removeDeviceListeners();
    } catch {
      // Ignore stop error
    }
    this.zeroconf = null;
    this.scanning = false;
    this.serviceNameToBridgeId.clear();
  }
}
