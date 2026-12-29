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

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [15, 40, 90, 180];

export interface AtomicWriteFsOps {
  writeFileSync: typeof fs.writeFileSync;
  renameSync: typeof fs.renameSync;
  copyFileSync: typeof fs.copyFileSync;
  unlinkSync: typeof fs.unlinkSync;
  chmodSync: typeof fs.chmodSync;
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Fallback busy wait if SharedArrayBuffer is unavailable
    }
  }
}

/**
 * Cross-platform atomic JSON write helper:
 * - Writes to a unique sibling `.tmp` file to avoid partial writes & concurrent collisions.
 * - Retries transient NTFS rename locks (`EPERM` / `EACCES` / `EBUSY`) on Windows,
 *   falling back to `copyFileSync` overwrite when an AV/indexer holds a handle.
 * - Always removes leftover `.tmp` files in `finally`.
 */
export function writeJsonAtomicSync(
  filePath: string,
  data: unknown,
  opts: {
    platform?: NodeJS.Platform;
    fsOps?: AtomicWriteFsOps;
    sleep?: (ms: number) => void;
  } = {},
): void {
  const platform = opts.platform ?? process.platform;
  const fsOps: AtomicWriteFsOps = opts.fsOps ?? {
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
    copyFileSync: fs.copyFileSync,
    unlinkSync: fs.unlinkSync,
    chmodSync: fs.chmodSync,
  };
  const sleep = opts.sleep ?? sleepSync;

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  let renamed = false;

  try {
    fsOps.writeFileSync(tmpPath, payload, { mode: 0o600 });

    let lastErr: unknown;
    for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
      try {
        fsOps.renameSync(tmpPath, filePath);
        renamed = true;
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (!code || !TRANSIENT_RENAME_CODES.has(code)) {
          throw err;
        }
        const delay = RENAME_RETRY_DELAYS_MS[attempt];
        if (delay !== undefined) {
          sleep(delay);
        }
      }
    }

    if (!renamed) {
      if (platform === 'win32') {
        fsOps.copyFileSync(tmpPath, filePath);
      } else {
        throw lastErr;
      }
    }

    if (platform !== 'win32') {
      try {
        fsOps.chmodSync(filePath, 0o600);
      } catch {
        // Ignore chmod errors on non-POSIX filesystems
      }
    }
  } finally {
    if (!renamed) {
      try {
        fsOps.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors if tmp file was already removed
      }
    }
  }
}

/**
 * File-backed store under ~/.ollalink (or Windows data dir) with strict POSIX permissions
 * (0700 dir, 0600 files) and Windows NTFS atomic-overwrite resilience.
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
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(this.dataDir, 0o700);
      } catch {
        // Ignore chmod issues on non-POSIX filesystems
      }
    }
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    this.ensureDir();
    writeJsonAtomicSync(filePath, data);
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
