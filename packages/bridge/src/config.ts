import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BRIDGE_PORT } from '@ollalink/protocol';

export interface BridgeConfig {
  port: number;
  host: string;
  ollamaBaseUrl: string;
  ollamaModelsDir: string;
  dataDir: string;
  displayName: string;
  enableMdns: boolean;
  enableNotifications: boolean;
  relayUrl?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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

  const defaultName = os.hostname().replace(/\.local$/i, '') || 'Mac';
  const rawRelay = overrides.relayUrl ?? process.env.OLLALINK_RELAY_URL;
  const relayUrl = rawRelay?.trim() ? rawRelay.trim().replace(/\/+$/, '') : undefined;

  return {
    port,
    host: overrides.host ?? '0.0.0.0',
    ollamaBaseUrl,
    ollamaModelsDir:
      overrides.ollamaModelsDir ??
      process.env.OLLAMA_MODELS ??
      path.join(os.homedir(), '.ollama', 'models'),
    dataDir: overrides.dataDir ?? process.env.OLLALINK_DATA_DIR ?? path.join(os.homedir(), '.ollalink'),
    displayName: overrides.displayName ?? process.env.OLLALINK_NAME ?? defaultName,
    enableMdns: overrides.enableMdns ?? true,
    enableNotifications: overrides.enableNotifications ?? process.platform === 'darwin',
    relayUrl,
  };
}
