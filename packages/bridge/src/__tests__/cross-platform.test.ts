import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LINUX_SYSTEMD_OLLAMA_MODELS_DIR,
  resolveDataDir,
  resolveDefaultDisplayName,
  resolveHostPlatform,
  resolveOllamaModelsDir,
} from '../config';
import {
  getLanIpv4Addresses,
  isVirtualOrIgnoredInterface,
  selectLanInterfaces,
} from '../mdns/advertiser';
import { BlobProxyManager } from '../ollama/blob-proxy';
import { sendDesktopPairingNotification } from '../pairing/manager';
import { BridgeStore, writeJsonAtomicSync, type AtomicWriteFsOps } from '../pairing/store';

function makeIpv4(address: string, internal = false): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:11:22:33:44:55',
    internal,
    cidr: `${address}/24`,
  };
}

describe('B-1: cross-platform virtual network interface filtering', () => {
  it('filters Linux container, bridge, VM, and VPN interfaces while keeping physical LAN NICs', () => {
    const linuxNets: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo: [makeIpv4('127.0.0.1', true)],
      docker0: [makeIpv4('172.17.0.1')],
      'br-9a8b7c6d5e4f': [makeIpv4('172.18.0.1')],
      veth1a2b3c4: [makeIpv4('169.254.12.34')],
      virbr0: [makeIpv4('192.168.122.1')],
      tailscale0: [makeIpv4('100.64.12.34')],
      wg0: [makeIpv4('10.8.0.2')],
      eth0: [makeIpv4('192.168.1.42')],
      wlp3s0: [makeIpv4('192.168.1.43')],
    };

    expect(selectLanInterfaces(linuxNets)).toEqual(['eth0', 'wlp3s0']);
    expect(getLanIpv4Addresses(linuxNets)).toEqual(['192.168.1.42', '192.168.1.43']);
  });

  it('filters Windows virtual adapters case-insensitively while keeping Wi-Fi and Ethernet', () => {
    const windowsNets: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      'Loopback Pseudo-Interface 1': [makeIpv4('127.0.0.1', true)],
      'vEthernet (WSL (Hyper-V firewall))': [makeIpv4('172.24.80.1')],
      'vEthernet (Default Switch)': [makeIpv4('172.29.112.1')],
      'VMware Network Adapter VMnet8': [makeIpv4('192.168.152.1')],
      'VirtualBox Host-Only Network': [makeIpv4('192.168.56.1')],
      'Hyper-V Virtual Ethernet Adapter #2': [makeIpv4('172.20.10.1')],
      Tailscale: [makeIpv4('100.88.1.5')],
      'Wi-Fi': [makeIpv4('192.168.50.108')],
      Ethernet: [makeIpv4('10.0.0.15')],
      'Ethernet 2': [makeIpv4('169.254.88.21')], // APIPA link-local should be excluded
    };

    expect(selectLanInterfaces(windowsNets)).toEqual(['Wi-Fi', 'Ethernet']);
    expect(getLanIpv4Addresses(windowsNets)).toEqual(['192.168.50.108', '10.0.0.15']);
    expect(isVirtualOrIgnoredInterface('vethernet (wsl)')).toBe(true);
    expect(isVirtualOrIgnoredInterface('VMWARE Network Adapter')).toBe(true);
    expect(isVirtualOrIgnoredInterface('Wi-Fi')).toBe(false);
  });

  it('filters macOS virtual/VPN/APIPA interfaces while keeping en0', () => {
    const macNets: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [makeIpv4('127.0.0.1', true)],
      utun4: [makeIpv4('198.18.0.1')],
      awdl0: [makeIpv4('192.168.99.1')],
      bridge100: [makeIpv4('192.168.64.1')],
      en13: [makeIpv4('169.254.22.10')],
      en0: [makeIpv4('192.168.1.25')],
    };

    expect(selectLanInterfaces(macNets)).toEqual(['en0']);
    expect(getLanIpv4Addresses(macNets)).toEqual(['192.168.1.25']);
  });
});

describe('B-2: cross-platform config, hostname fallback & directory resolution', () => {
  it('resolves host platform and non-Mac default display name fallback', () => {
    expect(resolveHostPlatform('darwin')).toBe('macos');
    expect(resolveHostPlatform('win32')).toBe('windows');
    expect(resolveHostPlatform('linux')).toBe('linux');
    expect(resolveHostPlatform('freebsd')).toBe('unknown');

    expect(resolveDefaultDisplayName('Studio-Mac.local')).toBe('Studio-Mac');
    expect(resolveDefaultDisplayName('DESKTOP-RTX4090')).toBe('DESKTOP-RTX4090');
    expect(resolveDefaultDisplayName('   ')).toBe('OllaLink Host');
    expect(resolveDefaultDisplayName('')).toBe('OllaLink Host');
  });

  it('probes Linux Ollama models dir in order: OLLAMA_MODELS -> ~/.ollama/models -> /usr/share/ollama/.ollama/models', () => {
    // 1. OLLAMA_MODELS wins unconditionally
    expect(
      resolveOllamaModelsDir({
        platform: 'linux',
        homedir: '/home/ubuntu',
        env: { OLLAMA_MODELS: '/mnt/nvme/ollama-models' },
        existsSync: () => true,
      }),
    ).toBe('/mnt/nvme/ollama-models');

    // 2. User ~/.ollama/models/blobs wins when populated
    expect(
      resolveOllamaModelsDir({
        platform: 'linux',
        homedir: '/home/ubuntu',
        env: {},
        existsSync: (p) =>
          p === '/home/ubuntu/.ollama/models/blobs' ||
          p === `${LINUX_SYSTEMD_OLLAMA_MODELS_DIR}/blobs`,
      }),
    ).toBe('/home/ubuntu/.ollama/models');

    // 3. Falls back to systemd /usr/share/ollama/.ollama/models when user dir has no blobs
    expect(
      resolveOllamaModelsDir({
        platform: 'linux',
        homedir: '/home/ubuntu',
        env: {},
        existsSync: (p) =>
          p === '/home/ubuntu/.ollama/models' ||
          p === `${LINUX_SYSTEMD_OLLAMA_MODELS_DIR}/blobs`,
      }),
    ).toBe(LINUX_SYSTEMD_OLLAMA_MODELS_DIR);

    // 4. Falls back to systemd dir if user dir does not exist at all
    expect(
      resolveOllamaModelsDir({
        platform: 'linux',
        homedir: '/home/ubuntu',
        env: {},
        existsSync: (p) => p === LINUX_SYSTEMD_OLLAMA_MODELS_DIR,
      }),
    ).toBe(LINUX_SYSTEMD_OLLAMA_MODELS_DIR);

    // 5. Defaults to ~/.ollama/models when neither exists yet
    expect(
      resolveOllamaModelsDir({
        platform: 'linux',
        homedir: '/home/ubuntu',
        env: {},
        existsSync: () => false,
      }),
    ).toBe('/home/ubuntu/.ollama/models');
  });

  it('resolves Windows models dir and data dir (%USERPROFILE%\\.ollalink & %LOCALAPPDATA%\\OllaLink)', () => {
    expect(
      resolveOllamaModelsDir({
        platform: 'win32',
        homedir: 'C:\\Users\\Alice',
        env: {},
      }),
    ).toBe('C:\\Users\\Alice\\.ollama\\models');

    // Fresh Windows install defaults to %USERPROFILE%\.ollalink
    expect(
      resolveDataDir({
        platform: 'win32',
        homedir: 'C:\\Users\\Alice',
        env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
        existsSync: () => false,
      }),
    ).toBe('C:\\Users\\Alice\\.ollalink');

    // Honors existing %LOCALAPPDATA%\OllaLink if %USERPROFILE%\.ollalink does not exist
    expect(
      resolveDataDir({
        platform: 'win32',
        homedir: 'C:\\Users\\Alice',
        env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
        existsSync: (p) => p === 'C:\\Users\\Alice\\AppData\\Local\\OllaLink',
      }),
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\OllaLink');

    // Explicit OLLALINK_DATA_DIR always wins
    expect(
      resolveDataDir({
        platform: 'win32',
        homedir: 'C:\\Users\\Alice',
        env: { OLLALINK_DATA_DIR: 'D:\\OllaLinkData' },
        existsSync: () => false,
      }),
    ).toBe('D:\\OllaLinkData');
  });
});

describe('B-3: cross-platform pairing notifications', () => {
  it('uses osascript on macOS with sanitized device name', () => {
    const runner = vi.fn();
    const sent = sendDesktopPairingNotification(
      { mobileName: 'iPhone "Pro" $(whoami)', pairingCode: '123456' },
      { platform: 'darwin', runner },
    );
    expect(sent).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]?.[0]).toBe('osascript');
    const script = runner.mock.calls[0]?.[1]?.[1] ?? '';
    expect(script).toContain('123 456');
    expect(script).not.toContain('$(whoami)');
  });

  it('uses notify-send on Linux desktop and silently skips headless Linux', () => {
    const headlessRunner = vi.fn();
    const skipped = sendDesktopPairingNotification(
      { mobileName: 'iPhone 16', pairingCode: '654321' },
      { platform: 'linux', env: {}, runner: headlessRunner },
    );
    expect(skipped).toBe(false);
    expect(headlessRunner).not.toHaveBeenCalled();

    const desktopRunner = vi.fn();
    const sent = sendDesktopPairingNotification(
      { mobileName: 'iPhone 16', pairingCode: '654321' },
      { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, runner: desktopRunner },
    );
    expect(sent).toBe(true);
    expect(desktopRunner).toHaveBeenCalledTimes(1);
    expect(desktopRunner.mock.calls[0]?.[0]).toBe('notify-send');
    expect(desktopRunner.mock.calls[0]?.[1]).toContain('确认码：654 321（来自 iPhone 16）');
  });

  it('uses powershell.exe with env vars on Windows (zero script injection)', () => {
    const runner = vi.fn();
    const sent = sendDesktopPairingNotification(
      { mobileName: "Phone'; Start-Process calc; #", pairingCode: '908172' },
      { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, runner },
    );
    expect(sent).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]?.[0]).toBe('powershell.exe');
    const execOpts = runner.mock.calls[0]?.[2];
    expect(execOpts?.windowsHide).toBe(true);
    expect(execOpts?.env?.OLLALINK_NOTIFY_BODY).toContain('908 172');
    expect(execOpts?.env?.OLLALINK_NOTIFY_BODY).not.toContain("'");
  });
});

describe('B-4: Windows NTFS atomic write resilience & BlobProxy cross-platform cache hit', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves zero leftover .tmp files across repeated overwrites in BridgeStore', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-store-test-'));
    cleanupDirs.push(tmpDir);

    const store = new BridgeStore(tmpDir);
    const id1 = store.getOrCreateIdentity();
    const id2 = store.getOrCreateIdentity();
    expect(id2.bridgeId).toBe(id1.bridgeId);

    for (let i = 0; i < 10; i++) {
      store.saveDevice({
        mobileId: 'mob-1',
        mobileName: `iPhone #${i}`,
        deviceSecret: 'a'.repeat(64),
        pairedAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      });
      store.touchDevice('mob-1');
    }

    expect(store.getDevice('mob-1')?.mobileName).toBe('iPhone #9');
    expect(store.revokeDevice('mob-1')).toBe(true);
    expect(store.listDevices()).toHaveLength(0);

    const leftoverTmp = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    expect(leftoverTmp).toEqual([]);
  });

  it('retries transient EPERM/EBUSY renameSync locks and recovers cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-ntfs-retry-'));
    cleanupDirs.push(tmpDir);
    const target = path.join(tmpDir, 'trusted-devices.json');
    fs.writeFileSync(target, '{"version":1,"devices":{}}\n');

    let renameAttempts = 0;
    const fsOps: AtomicWriteFsOps = {
      writeFileSync: fs.writeFileSync,
      renameSync: (from, to) => {
        renameAttempts += 1;
        if (renameAttempts <= 2) {
          const err = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
          throw err;
        }
        fs.renameSync(from, to);
      },
      copyFileSync: fs.copyFileSync,
      unlinkSync: fs.unlinkSync,
      chmodSync: fs.chmodSync,
    };

    writeJsonAtomicSync(target, { ok: true, count: 2 }, {
      platform: 'win32',
      fsOps,
      sleep: () => {},
    });

    expect(renameAttempts).toBe(3);
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ ok: true, count: 2 });
    expect(fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('falls back to copyFileSync on persistent win32 EPERM and cleans up temp file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-ntfs-fallback-'));
    cleanupDirs.push(tmpDir);
    const target = path.join(tmpDir, 'identity.json');
    fs.writeFileSync(target, '{"old":true}\n');

    const copySpy = vi.fn(fs.copyFileSync);
    const chmodSpy = vi.fn(fs.chmodSync);
    const fsOps: AtomicWriteFsOps = {
      writeFileSync: fs.writeFileSync,
      renameSync: () => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      },
      copyFileSync: copySpy,
      unlinkSync: fs.unlinkSync,
      chmodSync: chmodSpy,
    };

    writeJsonAtomicSync(target, { upgraded: true }, {
      platform: 'win32',
      fsOps,
      sleep: () => {},
    });

    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(chmodSpy).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ upgraded: true });
    expect(fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('serves cached Ollama blobs with HTTP 206 Range across custom model directory layouts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-blob-cross-'));
    cleanupDirs.push(tmpDir);

    const modelsDir = path.join(tmpDir, 'usr', 'share', 'ollama', '.ollama', 'models');
    const blobsDir = path.join(modelsDir, 'blobs');
    fs.mkdirSync(blobsDir, { recursive: true });

    const digest = `sha256:${'b'.repeat(64)}`;
    const payload = Buffer.from('OLLALINK_CROSS_PLATFORM_BLOB_CACHE_PAYLOAD_206');
    fs.writeFileSync(path.join(blobsDir, digest.replace(':', '-')), payload);

    const proxy = new BlobProxyManager(modelsDir);
    const issued = proxy.issueTicket({
      mobileId: 'mob-linux-check',
      digest,
      sourceUrl: `https://registry.ollama.ai/v2/library/qwen2.5/blobs/${digest}`,
    });
    expect(issued.cachedOnMac).toBe(true);
    expect(issued.sizeBytes).toBe(payload.length);

    const server = http.createServer((req, res) => {
      void proxy.handleHttpRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}${issued.path}`, {
        headers: { Range: 'bytes=9-22' },
      });
      expect(res.status).toBe(206);
      expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe(
        payload.subarray(9, 23).toString('utf8'),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
