import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BRIDGE_PORT, type HostPlatform } from '@ollalink/protocol';

export interface BridgeConfig {
  port: number;
  host: string;
  ollamaBaseUrl: string;
  ollamaModelsDir: string;
  dataDir: string;
  displayName: string;
  hostPlatform: HostPlatform;
  enableMdns: boolean;
  enableNotifications: boolean;
  relayUrl?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const LINUX_SYSTEMD_OLLAMA_MODELS_DIR = '/usr/share/ollama/.ollama/models';

export function resolveHostPlatform(platform: NodeJS.Platform = process.platform): HostPlatform {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  return 'unknown';
}

export function resolveDefaultDisplayName(hostname: string = os.hostname()): string {
  const cleaned = hostname.replace(/\.local$/i, '').trim();
  return cleaned || 'OllaLink Host';
}

function pathModuleFor(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function resolveOllamaModelsDir(
  opts: {
    override?: string;
    platform?: NodeJS.Platform;
    homedir?: string;
    env?: NodeJS.ProcessEnv;
    existsSync?: (p: string) => boolean;
  } = {},
): string {
  const override = opts.override?.trim();
  if (override) return override;

  const env = opts.env ?? process.env;
  const envModels = env.OLLAMA_MODELS?.trim();
  if (envModels) return envModels;

  const platform = opts.platform ?? process.platform;
  const p = pathModuleFor(platform);
  const homedir = opts.homedir ?? os.homedir();
  const userModelsDir = p.join(homedir, '.ollama', 'models');

  if (platform === 'linux') {
    const exists = opts.existsSync ?? fs.existsSync;
    const userBlobsDir = p.join(userModelsDir, 'blobs');
    const systemdBlobsDir = p.join(LINUX_SYSTEMD_OLLAMA_MODELS_DIR, 'blobs');

    if (exists(userBlobsDir)) return userModelsDir;
    if (exists(systemdBlobsDir)) return LINUX_SYSTEMD_OLLAMA_MODELS_DIR;
    if (exists(userModelsDir)) return userModelsDir;
    if (exists(LINUX_SYSTEMD_OLLAMA_MODELS_DIR)) return LINUX_SYSTEMD_OLLAMA_MODELS_DIR;
  }

  return userModelsDir;
}

export function resolveDataDir(
  opts: {
    override?: string;
    platform?: NodeJS.Platform;
    homedir?: string;
    env?: NodeJS.ProcessEnv;
    existsSync?: (p: string) => boolean;
  } = {},
): string {
  const override = opts.override?.trim();
  if (override) return override;

  const env = opts.env ?? process.env;
  const envDataDir = env.OLLALINK_DATA_DIR?.trim();
  if (envDataDir) return envDataDir;

  const platform = opts.platform ?? process.platform;
  const p = pathModuleFor(platform);
  const homedir = (opts.homedir ?? os.homedir()).trim();

  if (platform === 'win32') {
    const exists = opts.existsSync ?? fs.existsSync;
    const userProfileDir = homedir ? p.join(homedir, '.ollalink') : '';
    const localAppData = env.LOCALAPPDATA?.trim();
    const localAppDataDir = localAppData ? p.join(localAppData, 'OllaLink') : '';

    if (userProfileDir && exists(userProfileDir)) return userProfileDir;
    if (localAppDataDir && exists(localAppDataDir)) return localAppDataDir;
    if (userProfileDir) return userProfileDir;
    if (localAppDataDir) return localAppDataDir;
  }

  return p.join(homedir || os.homedir(), '.ollalink');
}

/**
 * Enforces the hard security rule that OllaLink Bridge ONLY talks to a local
 * loopback Ollama instance (default http://127.0.0.1:11434).
 */
export function assertLoopbackOllamaUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Ollama URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported Ollama URL protocol: "${parsed.protocol}"`);
  }

  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Security policy violation: Bridge only connects to loopback Ollama (127.0.0.1 / localhost). Refused "${parsed.hostname}".`,
    );
  }

  return parsed.origin;
}

export function resolveBridgeConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  const rawOllama = overrides.ollamaBaseUrl ?? process.env.OLLALINK_OLLAMA_URL ?? 'http://127.0.0.1:11434';
  const ollamaBaseUrl = assertLoopbackOllamaUrl(rawOllama);

  const envPort = process.env.OLLALINK_PORT ? Number(process.env.OLLALINK_PORT) : undefined;
  const port = overrides.port ?? envPort ?? DEFAULT_BRIDGE_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid bridge port: ${port}`);
  }

  const defaultName = resolveDefaultDisplayName();
  const rawRelay = overrides.relayUrl ?? process.env.OLLALINK_RELAY_URL;
  const relayUrl = rawRelay?.trim() ? rawRelay.trim().replace(/\/+$/, '') : undefined;

  return {
    port,
    host: overrides.host ?? '0.0.0.0',
    ollamaBaseUrl,
    ollamaModelsDir: resolveOllamaModelsDir({ override: overrides.ollamaModelsDir }),
    dataDir: resolveDataDir({ override: overrides.dataDir }),
    displayName: overrides.displayName ?? process.env.OLLALINK_NAME ?? defaultName,
    hostPlatform: overrides.hostPlatform ?? resolveHostPlatform(),
    enableMdns: overrides.enableMdns ?? true,
    enableNotifications:
      overrides.enableNotifications ?? process.env.OLLALINK_NO_NOTIFY !== '1',
    relayUrl,
  };
}
