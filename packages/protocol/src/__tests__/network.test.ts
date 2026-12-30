import { describe, expect, it } from 'vitest';
import { assertSafeTransportUrl, isPrivateLanHost } from '../network.js';

describe('network transport guard (RFC1918 + strict public TLS)', () => {
  it('recognizes RFC1918 private IPv4, emulator host, loopback, link-local, and .local', () => {
    expect(isPrivateLanHost('192.168.1.42')).toBe(true);
    expect(isPrivateLanHost('10.0.2.2')).toBe(true);
    expect(isPrivateLanHost('10.255.255.1')).toBe(true);
    expect(isPrivateLanHost('172.16.0.1')).toBe(true);
    expect(isPrivateLanHost('172.31.255.254')).toBe(true);
    expect(isPrivateLanHost('127.0.0.1')).toBe(true);
    expect(isPrivateLanHost('169.254.12.34')).toBe(true);
    expect(isPrivateLanHost('localhost')).toBe(true);
    expect(isPrivateLanHost('My-MacBook.local.')).toBe(true);
    expect(isPrivateLanHost('[::1]')).toBe(true);
    expect(isPrivateLanHost('[fe80::1%wlan0]')).toBe(true);
    expect(isPrivateLanHost('[fd12:3456:789a::1]')).toBe(true);
  });

  it('rejects public IPs, boundary-adjacent ranges, and public domains', () => {
    expect(isPrivateLanHost('8.8.8.8')).toBe(false);
    expect(isPrivateLanHost('1.1.1.1')).toBe(false);
    expect(isPrivateLanHost('172.15.255.255')).toBe(false);
    expect(isPrivateLanHost('172.32.0.1')).toBe(false);
    expect(isPrivateLanHost('192.169.0.1')).toBe(false);
    expect(isPrivateLanHost('999.168.1.1')).toBe(false);
    expect(isPrivateLanHost('registry.ollama.ai')).toBe(false);
    expect(isPrivateLanHost('ollalink-relay.example.workers.dev')).toBe(false);
    expect(isPrivateLanHost('local.example.com')).toBe(false);
    expect(isPrivateLanHost('')).toBe(false);
  });

  it('permits https:// and wss:// for any valid host', () => {
    expect(assertSafeTransportUrl('https://registry.ollama.ai/v2/library/qwen2.5/manifests/0.5b')).toBe(
      'https://registry.ollama.ai/v2/library/qwen2.5/manifests/0.5b',
    );
    expect(assertSafeTransportUrl('wss://ollalink-relay.example.workers.dev/ws/room?role=mobile')).toBe(
      'wss://ollalink-relay.example.workers.dev/ws/room?role=mobile',
    );
  });

  it('permits cleartext ws:// and http:// on private LAN targets', () => {
    expect(assertSafeTransportUrl('ws://192.168.1.20:11435')).toBe('ws://192.168.1.20:11435');
    expect(assertSafeTransportUrl('ws://10.0.2.2:11435')).toBe('ws://10.0.2.2:11435');
    expect(assertSafeTransportUrl('http://10.0.2.2:11435/blobs/ticket-123')).toBe(
      'http://10.0.2.2:11435/blobs/ticket-123',
    );
    expect(assertSafeTransportUrl('ws://MacBook.local:11435')).toBe('ws://MacBook.local:11435');
  });

  it('blocks cleartext http:// and ws:// on public domains and public IPs', () => {
    expect(() => assertSafeTransportUrl('http://registry.ollama.ai/v2/library/qwen2.5')).toThrow(
      /禁止使用明文/,
    );
    expect(() => assertSafeTransportUrl('ws://ollalink-relay.example.workers.dev/ws/room')).toThrow(
      /禁止使用明文/,
    );
    expect(() => assertSafeTransportUrl('http://8.8.8.8:11435/blobs/abc')).toThrow(/禁止使用明文/);
    expect(() => assertSafeTransportUrl('ftp://192.168.1.2/file')).toThrow(/无效的网络地址/);
  });
});
