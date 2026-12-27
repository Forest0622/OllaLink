#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { generateRemotePairCode } from '@ollalink/protocol';
import { resolveBridgeConfig } from './config.js';
import { BridgeStore } from './pairing/store.js';
import { BRIDGE_VERSION, BridgeServer } from './server/ws-server.js';

function getLanIpv4Addresses(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (
        net.family === 'IPv4' &&
        !net.internal &&
        !net.address.startsWith('169.254.') &&
        !net.address.startsWith('198.18.') &&
        !net.address.startsWith('198.19.')
      ) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

function parseCliArgs(argv: string[]): {
  command: string;
  subcommand?: string;
  targetId?: string;
  port?: number;
  name?: string;
  relay?: string;
  noMdns: boolean;
  remotePair: boolean;
} {
  const args = argv.slice(2);
  let port: number | undefined;
  let name: string | undefined;
  let relay: string | undefined;
  let noMdns = false;
  let remotePair = false;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (arg === '--name' && args[i + 1]) {
      name = args[++i];
    } else if (arg === '--relay' && args[i + 1]) {
      relay = args[++i];
    } else if (arg === '--no-mdns') {
      noMdns = true;
    } else if (arg === '--remote') {
      remotePair = true;
    } else if (arg && !arg.startsWith('--')) {
      positional.push(arg);
    }
  }

  return {
    command: positional[0] ?? 'start',
    subcommand: positional[1],
    targetId: positional[2],
    port,
    name,
    relay,
    noMdns,
    remotePair,
  };
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv);
  const config = resolveBridgeConfig({
    port: cli.port,
    displayName: cli.name,
    relayUrl: cli.relay,
    enableMdns: !cli.noMdns,
  });

  if (cli.command === 'devices') {
    const store = new BridgeStore(config.dataDir);
    if (cli.subcommand === 'list' || !cli.subcommand) {
      const devices = store.listDevices();
      if (devices.length === 0) {
        console.log('No paired devices.');
        return;
      }
      console.log('Paired devices:');
      for (const d of devices) {
        console.log(`  - ${d.mobileName} (${d.mobileId})  lastSeen=${d.lastSeenAt}`);
      }
      return;
    }

    if (cli.subcommand === 'revoke' && cli.targetId) {
      const removed = store.revokeDevice(cli.targetId);
      console.log(
        removed
          ? `Revoked device ${cli.targetId}. Restart running bridge if currently active.`
          : `Device ${cli.targetId} not found.`,
      );
      return;
    }

    console.error('Usage: ollalink-bridge devices [list | revoke <mobileId>]');
    process.exitCode = 1;
    return;
  }

  const server = new BridgeServer({ config });
  const info = await server.start();
  const ollamaOnline = await server.ollama.isOnline();
  const lanIps = getLanIpv4Addresses();

  console.log('');
  console.log(`OllaLink Bridge v${BRIDGE_VERSION}`);
  console.log(`  Device      : ${config.displayName}`);
  console.log(`  Fingerprint : ${info.fingerprint}`);
  console.log(`  Listening   : ws://0.0.0.0:${info.port}${lanIps.length ? ` (LAN: ${lanIps.join(', ')})` : ''}`);
  console.log(`  mDNS        : ${config.enableMdns ? `_ollalink._tcp.local. (port ${info.port})` : 'disabled'}`);
  console.log(`  Relay       : ${info.relayUrl ? `${info.relayUrl} (room ${info.relayRoomId})` : 'not configured (set --relay or OLLALINK_RELAY_URL)'}`);
  console.log(`  Ollama      : ${config.ollamaBaseUrl} (${ollamaOnline ? 'online' : 'offline - start Ollama locally'})`);
  console.log('  Security    : Local loopback Ollama only; X25519 + AES-256-GCM (e2ee-v1)');
  console.log('');

  if (cli.command === 'pair' || cli.remotePair) {
    if (!info.relayUrl) {
      console.error('[bridge] Remote pairing requires --relay <wss://...> or OLLALINK_RELAY_URL.');
      await server.stop();
      process.exit(1);
    }
    const pairCode = generateRemotePairCode((len) => new Uint8Array(randomBytes(len)));
    await server.registerRemotePairCode(pairCode, 180);
    const pairUri = `ollalink://pair?code=${pairCode}&relay=${encodeURIComponent(info.relayUrl)}`;
    console.log('┌──────────────────────────────────────────────────────────┐');
    console.log('│  OllaLink 远程中继配对（有效期 180 秒）                   │');
    console.log(`│  远程短码 : ${pairCode.padEnd(44)} │`);
    console.log(`│  配对链接 : ${pairUri.slice(0, 44).padEnd(44)} │`);
    if (pairUri.length > 44) {
      console.log(`│             ${pairUri.slice(44, 88).padEnd(44)} │`);
    }
    console.log('└──────────────────────────────────────────────────────────┘');
    console.log('');
    console.log('在手机「连接 Mac → 手动输入配对码」粘贴上方短码或链接即可发起 E2EE 配对。');
    console.log('');
  } else {
    console.log('Open OllaLink on your iPhone (same Wi-Fi or via Relay) to connect.');
    console.log('');
  }

  const shutdown = async () => {
    console.log('\n[bridge] Shutting down...');
    await server.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[bridge] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
