import { execFile, type ExecFileOptions } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  E2eeSession,
  computeReconnectProof,
  constantTimeEqualHex,
  createEphemeralKeyPair,
  derivePairingMaterial,
  deriveSessionKeys,
} from '@ollalink/protocol';
import type { BridgeIdentity, BridgeStore, TrustedDevice } from './store.js';

const PAIRING_TTL_MS = 120_000;
const AUTH_TTL_MS = 30_000;
const MAX_PAIR_ATTEMPTS = 5;
const MAX_CONCURRENT_PAIR_SESSIONS = 5;

export interface PendingPairSession {
  sessionId: string;
  mobileId: string;
  mobileName: string;
  mobileEphPub: string;
  bridgeEphPriv: string;
  bridgeEphPub: string;
  clientNonce: string;
  serverNonce: string;
  pairingCode: string;
  attempts: number;
  expiresAtMs: number;
}

interface PendingAuthSession {
  sessionId: string;
  mobileId: string;
  clientNonce: string;
  serverNonce: string;
  mobileEphPub?: string;
  bridgeEphPriv?: string;
  expiresAtMs: number;
}

export interface PairingPromptEvent {
  sessionId: string;
  mobileName: string;
  pairingCode: string;
  expiresInSec: number;
}

export interface PairingManagerOptions {
  store: BridgeStore;
  displayName: string;
  enableNotifications: boolean;
  onPairingCode?: (event: PairingPromptEvent) => void;
}

export class PairingManager {
  readonly identity: BridgeIdentity;
  private readonly store: BridgeStore;
  private readonly displayName: string;
  private readonly enableNotifications: boolean;
  private readonly onPairingCode?: (event: PairingPromptEvent) => void;
  private readonly pairSessions = new Map<string, PendingPairSession>();
  private readonly authSessions = new Map<string, PendingAuthSession>();

  constructor(options: PairingManagerOptions) {
    this.store = options.store;
    this.displayName = options.displayName;
    this.enableNotifications = options.enableNotifications;
    this.onPairingCode = options.onPairingCode;
    this.identity = this.store.getOrCreateIdentity();
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, session] of this.pairSessions) {
      if (session.expiresAtMs <= now) {
        this.pairSessions.delete(id);
      }
    }
    for (const [id, session] of this.authSessions) {
      if (session.expiresAtMs <= now) {
        this.authSessions.delete(id);
      }
    }
  }

  initPairing(input: {
    mobileId: string;
    mobileName: string;
    mobileEphPub: string;
    clientNonce: string;
  }):
    | {
        ok: true;
        sessionId: string;
        bridgeId: string;
        bridgeName: string;
        bridgeFingerprint: string;
        bridgeEphPub: string;
        serverNonce: string;
        expiresInSec: number;
      }
    | { ok: false; reason: 'rate_limited' } {
    this.pruneExpired();

    // Replace existing pending session for the same mobileId
    for (const [id, s] of this.pairSessions) {
      if (s.mobileId === input.mobileId) {
        this.pairSessions.delete(id);
      }
    }

    if (this.pairSessions.size >= MAX_CONCURRENT_PAIR_SESSIONS) {
      return { ok: false, reason: 'rate_limited' };
    }

    const sessionId = randomUUID();
    const bridgeEph = createEphemeralKeyPair((len) => new Uint8Array(randomBytes(len)));
    const serverNonce = randomBytes(16).toString('hex');
    const pairingCode = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresInSec = Math.floor(PAIRING_TTL_MS / 1000);

    this.pairSessions.set(sessionId, {
      sessionId,
      mobileId: input.mobileId,
      mobileName: input.mobileName,
      mobileEphPub: input.mobileEphPub,
      bridgeEphPriv: bridgeEph.privateKeyHex,
      bridgeEphPub: bridgeEph.publicKeyHex,
      clientNonce: input.clientNonce,
      serverNonce,
      pairingCode,
      attempts: 0,
      expiresAtMs: Date.now() + PAIRING_TTL_MS,
    });

    this.presentPairingCode({
      sessionId,
      mobileName: input.mobileName,
      pairingCode,
      expiresInSec,
    });

    return {
      ok: true,
      sessionId,
      bridgeId: this.identity.bridgeId,
      bridgeName: this.displayName,
      bridgeFingerprint: this.identity.fingerprint,
      bridgeEphPub: bridgeEph.publicKeyHex,
      serverNonce,
      expiresInSec,
    };
  }

  verifyPairing(
    sessionId: string,
    clientProof: string,
  ):
    | {
        ok: true;
        device: TrustedDevice;
        bridgeProof: string;
        e2eeSession: E2eeSession;
      }
    | {
        ok: false;
        reason: 'invalid_session' | 'expired' | 'invalid_code' | 'rate_limited';
        remainingAttempts?: number;
      } {
    this.pruneExpired();
    const session = this.pairSessions.get(sessionId);
    if (!session) {
      return { ok: false, reason: 'invalid_session' };
    }
    if (session.expiresAtMs <= Date.now()) {
      this.pairSessions.delete(sessionId);
      return { ok: false, reason: 'expired' };
    }
    if (session.attempts >= MAX_PAIR_ATTEMPTS) {
      this.pairSessions.delete(sessionId);
      return { ok: false, reason: 'rate_limited', remainingAttempts: 0 };
    }

    session.attempts += 1;

    const material = derivePairingMaterial({
      myPrivateKeyHex: session.bridgeEphPriv,
      peerPublicKeyHex: session.mobileEphPub,
      pairingCode: session.pairingCode,
      mobileId: session.mobileId,
      bridgeId: this.identity.bridgeId,
      clientNonce: session.clientNonce,
      serverNonce: session.serverNonce,
    });

    if (!constantTimeEqualHex(material.clientProof, clientProof)) {
      const remaining = Math.max(0, MAX_PAIR_ATTEMPTS - session.attempts);
      if (remaining === 0) {
        this.pairSessions.delete(sessionId);
        return { ok: false, reason: 'rate_limited', remainingAttempts: 0 };
      }
      return { ok: false, reason: 'invalid_code', remainingAttempts: remaining };
    }

    this.pairSessions.delete(sessionId);
    const nowIso = new Date().toISOString();
    const device: TrustedDevice = {
      mobileId: session.mobileId,
      mobileName: session.mobileName,
      deviceSecret: material.deviceSecret,
      pairedAt: nowIso,
      lastSeenAt: nowIso,
    };
    this.store.saveDevice(device);

    const sessionKeys = deriveSessionKeys({
      myPrivateKeyHex: session.bridgeEphPriv,
      peerPublicKeyHex: session.mobileEphPub,
      deviceSecretHex: device.deviceSecret,
      sessionId: session.sessionId,
      clientNonce: session.clientNonce,
      serverNonce: session.serverNonce,
    });
    const e2eeSession = new E2eeSession('bridge', session.sessionId, sessionKeys);

    return {
      ok: true,
      device,
      bridgeProof: material.bridgeProof,
      e2eeSession,
    };
  }

  initAuth(input: { mobileId: string; clientNonce: string; mobileEphPub?: string }):
    | {
        ok: true;
        sessionId: string;
        bridgeId: string;
        bridgeName: string;
        bridgeFingerprint: string;
        serverNonce: string;
        bridgeEphPub?: string;
      }
    | { ok: false; reason: 'unknown_device' } {
    this.pruneExpired();
    const device = this.store.getDevice(input.mobileId);
    if (!device) {
      return { ok: false, reason: 'unknown_device' };
    }

    const sessionId = randomUUID();
    const serverNonce = randomBytes(16).toString('hex');
    const bridgeEph = input.mobileEphPub
      ? createEphemeralKeyPair((len) => new Uint8Array(randomBytes(len)))
      : null;

    this.authSessions.set(sessionId, {
      sessionId,
      mobileId: input.mobileId,
      clientNonce: input.clientNonce,
      serverNonce,
      mobileEphPub: input.mobileEphPub,
      bridgeEphPriv: bridgeEph?.privateKeyHex,
      expiresAtMs: Date.now() + AUTH_TTL_MS,
    });

    return {
      ok: true,
      sessionId,
      bridgeId: this.identity.bridgeId,
      bridgeName: this.displayName,
      bridgeFingerprint: this.identity.fingerprint,
      serverNonce,
      bridgeEphPub: bridgeEph?.publicKeyHex,
    };
  }

  verifyAuth(
    sessionId: string,
    proof: string,
  ):
    | { ok: true; device: TrustedDevice; e2eeSession: E2eeSession | null }
    | { ok: false; reason: 'expired' | 'revoked' | 'invalid_proof' } {
    this.pruneExpired();
    const session = this.authSessions.get(sessionId);
    if (!session) {
      return { ok: false, reason: 'expired' };
    }
    this.authSessions.delete(sessionId);

    const device = this.store.getDevice(session.mobileId);
    if (!device) {
      return { ok: false, reason: 'revoked' };
    }

    const expected = computeReconnectProof({
      deviceSecretHex: device.deviceSecret,
      mobileId: device.mobileId,
      bridgeId: this.identity.bridgeId,
      clientNonce: session.clientNonce,
      serverNonce: session.serverNonce,
    });

    if (!constantTimeEqualHex(expected, proof)) {
      return { ok: false, reason: 'invalid_proof' };
    }

    this.store.touchDevice(device.mobileId);

    let e2eeSession: E2eeSession | null = null;
    if (session.mobileEphPub && session.bridgeEphPriv) {
      const keys = deriveSessionKeys({
        myPrivateKeyHex: session.bridgeEphPriv,
        peerPublicKeyHex: session.mobileEphPub,
        deviceSecretHex: device.deviceSecret,
        sessionId: session.sessionId,
        clientNonce: session.clientNonce,
        serverNonce: session.serverNonce,
      });
      e2eeSession = new E2eeSession('bridge', session.sessionId, keys);
    }

    return { ok: true, device, e2eeSession };
  }

  private presentPairingCode(event: PairingPromptEvent): void {
    const formatted = `${event.pairingCode.slice(0, 3)} ${event.pairingCode.slice(3)}`;
    if (this.onPairingCode) {
      this.onPairingCode(event);
    } else {
      const useColor = Boolean(process.stdout.isTTY);
      const bold = useColor ? '\x1b[1m' : '';
      const highlight = useColor ? '\x1b[1;7m' : '';
      const reset = useColor ? '\x1b[0m' : '';
      const safeMobile = event.mobileName.replace(/[\r\n]/g, ' ').slice(0, 48);

      console.log('');
      console.log('==============================================');
      console.log(`  ${bold}OllaLink 设备配对请求${reset}`);
      console.log(`  来源设备 : ${safeMobile}`);
      console.log(`  6 位确认码: ${highlight} ${formatted} ${reset}`);
      console.log(`  有效期   : ${event.expiresInSec} 秒（最多尝试 ${MAX_PAIR_ATTEMPTS} 次）`);
      console.log('==============================================');
      console.log('');
    }

    if (this.enableNotifications) {
      sendDesktopPairingNotification(event);
    }
  }

  /**
   * Returns the most recent active (unexpired) 6-digit pairing request so the local
   * loopback pairing page (`http://127.0.0.1:11435/pair`) can display the confirmation code live.
   */
  getLatestPendingPairing(): {
    sessionId: string;
    mobileName: string;
    pairingCode: string;
    expiresInSec: number;
  } | null {
    this.pruneExpired();
    let latest: PendingPairSession | null = null;
    for (const session of this.pairSessions.values()) {
      if (!latest || session.expiresAtMs > latest.expiresAtMs) {
        latest = session;
      }
    }
    if (!latest) return null;
    return {
      sessionId: latest.sessionId,
      mobileName: latest.mobileName,
      pairingCode: latest.pairingCode,
      expiresInSec: Math.max(0, Math.ceil((latest.expiresAtMs - Date.now()) / 1000)),
    };
  }
}

export interface DesktopNotificationRunner {
  (
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: Error | null) => void,
  ): void;
}

function sanitizeNotificationText(input: string): string {
  return input
    .replace(/[\r\n\t\0]/g, ' ')
    .replace(/["'\\$`<>]/g, '')
    .trim()
    .slice(0, 64);
}

const WINDOWS_NOTIFY_PS_SCRIPT = [
  'try {',
  '  Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop;',
  '  Add-Type -AssemblyName System.Drawing -ErrorAction Stop;',
  '  $n = New-Object System.Windows.Forms.NotifyIcon;',
  '  $n.Icon = [System.Drawing.SystemIcons]::Information;',
  '  $n.BalloonTipTitle = $env:OLLALINK_NOTIFY_TITLE;',
  '  $n.BalloonTipText = $env:OLLALINK_NOTIFY_BODY;',
  '  $n.Visible = $true;',
  '  $n.ShowBalloonTip(8000);',
  '  Start-Sleep -Milliseconds 3000;',
  '  $n.Dispose();',
  '} catch {}',
].join(' ');

export function sendDesktopPairingNotification(
  event: Pick<PairingPromptEvent, 'mobileName' | 'pairingCode'>,
  opts: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    runner?: DesktopNotificationRunner;
  } = {},
): boolean {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const runner: DesktopNotificationRunner =
    opts.runner ?? ((file, args, options, cb) => execFile(file, args, options, (err) => cb(err)));

  const formatted = `${event.pairingCode.slice(0, 3)} ${event.pairingCode.slice(3)}`;
  const safeName = sanitizeNotificationText(event.mobileName) || 'Mobile Device';
  const title = 'OllaLink 配对请求';
  const body = `确认码：${formatted}（来自 ${safeName}）`;

  if (platform === 'darwin') {
    const script = `display notification "${body}" with title "${title}"`;
    runner('osascript', ['-e', script], { timeout: 5000 }, () => {
      // Non-fatal if macOS notifications are restricted in terminal environment
    });
    return true;
  }

  if (platform === 'linux') {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
      return false;
    }
    runner(
      'notify-send',
      ['--app-name=OllaLink', '--expire-time=10000', title, body],
      { timeout: 5000 },
      () => {
        // Silent degradation if notify-send (libnotify) is not installed
      },
    );
    return true;
  }

  if (platform === 'win32') {
    runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WINDOWS_NOTIFY_PS_SCRIPT],
      {
        timeout: 8000,
        windowsHide: true,
        env: {
          ...env,
          OLLALINK_NOTIFY_TITLE: title,
          OLLALINK_NOTIFY_BODY: body,
        },
      },
      () => {
        // Silent degradation in headless / restricted Windows sessions
      },
    );
    return true;
  }

  return false;
}
