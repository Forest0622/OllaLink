import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeShortFingerprint } from '@ollalink/protocol';

export interface BridgeIdentity {
  bridgeId: string;
  fingerprint: string;
  relayRoomId: string;
  relayToken: string;
  createdAt: string;
}

export interface TrustedDevice {
  mobileId: string;
  mobileName: string;
  deviceSecret: string;
  pairedAt: string;
  lastSeenAt: string;
}

interface TrustedDevicesFile {
  version: 1;
  devices: Record<string, TrustedDevice>;
}

/**
 * File-backed store under ~/.ollalink with strict POSIX permissions (0700 dir, 0600 files).
 */
export class BridgeStore {
  private readonly identityPath: string;
  private readonly devicesPath: string;

  constructor(private readonly dataDir: string) {
    this.identityPath = path.join(dataDir, 'identity.json');
    this.devicesPath = path.join(dataDir, 'trusted-devices.json');
    this.ensureDir();
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
    try {
      fs.chmodSync(this.dataDir, 0o700);
    } catch {
      // Ignore chmod issues on non-POSIX filesystems
    }
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    this.ensureDir();
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Ignore on non-POSIX
    }
  }

  getOrCreateIdentity(): BridgeIdentity {
    if (fs.existsSync(this.identityPath)) {
      const raw = fs.readFileSync(this.identityPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<BridgeIdentity>;
      if (parsed.bridgeId && parsed.fingerprint) {
        if (parsed.relayRoomId && parsed.relayToken) {
          return parsed as BridgeIdentity;
        }
        // Seamlessly upgrade Phase 1 identity.json with persistent relay credentials
        const upgraded: BridgeIdentity = {
          bridgeId: parsed.bridgeId,
          fingerprint: parsed.fingerprint,
          relayRoomId: parsed.relayRoomId ?? `rm-${randomBytes(16).toString('hex')}`,
          relayToken: parsed.relayToken ?? randomBytes(24).toString('hex'),
          createdAt: parsed.createdAt ?? new Date().toISOString(),
        };
        this.writeJsonAtomic(this.identityPath, upgraded);
        return upgraded;
      }
    }

    const bridgeId = randomUUID();
    const identity: BridgeIdentity = {
      bridgeId,
      fingerprint: computeShortFingerprint(`ollalink-bridge:${bridgeId}`),
      relayRoomId: `rm-${randomBytes(16).toString('hex')}`,
      relayToken: randomBytes(24).toString('hex'),
      createdAt: new Date().toISOString(),
    };
    this.writeJsonAtomic(this.identityPath, identity);
    return identity;
  }

  private readDevicesFile(): TrustedDevicesFile {
    if (!fs.existsSync(this.devicesPath)) {
      return { version: 1, devices: {} };
    }
    const raw = fs.readFileSync(this.devicesPath, 'utf8');
    const parsed = JSON.parse(raw) as TrustedDevicesFile;
    return {
      version: 1,
      devices: parsed.devices ?? {},
    };
  }

  listDevices(): TrustedDevice[] {
    const file = this.readDevicesFile();
    return Object.values(file.devices).sort((a, b) =>
      b.lastSeenAt.localeCompare(a.lastSeenAt),
    );
  }

  getDevice(mobileId: string): TrustedDevice | undefined {
    const file = this.readDevicesFile();
    return file.devices[mobileId];
  }

  saveDevice(device: TrustedDevice): void {
    const file = this.readDevicesFile();
    file.devices[device.mobileId] = device;
    this.writeJsonAtomic(this.devicesPath, file);
  }

  touchDevice(mobileId: string): void {
    const file = this.readDevicesFile();
    const existing = file.devices[mobileId];
    if (existing) {
      existing.lastSeenAt = new Date().toISOString();
      this.writeJsonAtomic(this.devicesPath, file);
    }
  }

  revokeDevice(mobileId: string): boolean {
    const file = this.readDevicesFile();
    if (!file.devices[mobileId]) {
      return false;
    }
    delete file.devices[mobileId];
    this.writeJsonAtomic(this.devicesPath, file);
    return true;
  }
}
