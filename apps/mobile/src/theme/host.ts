import type { HostPlatform } from '@ollalink/protocol';

/**
 * Normalizes untrusted platform strings (e.g. from mDNS TXT or SQLite) into HostPlatform.
 */
export function normalizeHostPlatform(raw?: string | null): HostPlatform | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'macos' || lower === 'darwin' || lower === 'mac') return 'macos';
  if (lower === 'windows' || lower === 'win32' || lower === 'pc') return 'windows';
  if (lower === 'linux') return 'linux';
  if (lower === 'unknown') return 'unknown';
  return undefined;
}

/**
 * Concise platform badge label matching DESIGN_SYSTEM.md's restrained typography:
 * Mac / PC / Linux / 远程主机
 */
export function formatHostPlatformLabel(platform?: HostPlatform | null): string {
  switch (platform) {
    case 'macos':
      return 'Mac';
    case 'windows':
      return 'PC';
    case 'linux':
      return 'Linux';
    default:
      return '远程主机';
  }
}

/**
 * Ultra-short prefix for compact spaces (TopBar status pill, message footer metadata).
 */
export function formatHostShortTag(platform?: HostPlatform | null): string {
  switch (platform) {
    case 'macos':
      return 'Mac';
    case 'windows':
      return 'PC';
    case 'linux':
      return 'Linux';
    default:
      return '远程';
  }
}

/**
 * Segmented control label for the remote provider tab in ModelPickerSheet.
 */
export function formatRemoteSegmentLabel(platform?: HostPlatform | null): string {
  switch (platform) {
    case 'macos':
      return '远程 Mac';
    case 'windows':
      return '远程 PC';
    case 'linux':
      return '远程 Linux';
    default:
      return '远程主机';
  }
}
