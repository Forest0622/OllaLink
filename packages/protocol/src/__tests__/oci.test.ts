import { describe, expect, it } from 'vitest';
import {
  estimateOnDeviceMemory,
  extractOllamaManifestLayers,
  parseGgufHeader,
  parseModelReference,
} from '../index';

function buildMinimalGguf(kvs: Array<{ key: string; value: string }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    chunks.push(b);
  };
  const pushU64 = (n: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setUint32(0, n >>> 0, true);
    new DataView(b.buffer).setUint32(4, Math.floor(n / 0x100000000), true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const raw = enc.encode(s);
    pushU64(raw.length);
    chunks.push(raw);
  };

  chunks.push(enc.encode('GGUF'));
  pushU32(3); // GGUF v3
  pushU64(42); // tensor count
  pushU64(kvs.length);
  for (const kv of kvs) {
    pushStr(kv.key);
    pushU32(8); // STRING
    pushStr(kv.value);
  }

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

describe('@ollalink/protocol OCI v2 & GGUF helpers', () => {
  it('parses official Ollama model references and namespaced models', () => {
    const ref1 = parseModelReference('qwen2.5:0.5b');
    expect(ref1.kind).toBe('ollama');
    if (ref1.kind === 'ollama') {
      expect(ref1.repository).toBe('library/qwen2.5');
      expect(ref1.tag).toBe('0.5b');
      expect(ref1.canonicalId).toBe('qwen2.5:0.5b');
      expect(ref1.manifestUrl).toBe('https://registry.ollama.ai/v2/library/qwen2.5/manifests/0.5b');
    }

    const ref2 = parseModelReference('ollama pull Qwen3');
    expect(ref2.kind).toBe('ollama');
    if (ref2.kind === 'ollama') {
      expect(ref2.repository).toBe('library/qwen3');
      expect(ref2.tag).toBe('latest');
    }

    const ref3 = parseModelReference('deepseek/r1:1.5b');
    expect(ref3.kind).toBe('ollama');
    if (ref3.kind === 'ollama') {
      expect(ref3.repository).toBe('deepseek/r1');
      expect(ref3.canonicalId).toBe('deepseek/r1:1.5b');
    }
  });

  it('parses Hugging Face GGUF direct links and normalizes /blob/ to /resolve/', () => {
    const ref = parseModelReference(
      'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/blob/main/qwen2.5-0.5b-instruct-q4_k_m.gguf',
    );
    expect(ref.kind).toBe('hf-gguf');
    if (ref.kind === 'hf-gguf') {
      expect(ref.url).toContain('/resolve/main/');
      expect(ref.fileName).toBe('qwen2.5-0.5b-instruct-q4_k_m.gguf');
      expect(ref.canonicalId).toContain('hf:Qwen/Qwen2.5-0.5B-Instruct-GGUF');
    }
  });

  it('extracts GGUF model, template, and system layers from OCI v2 manifest', () => {
    const layers = extractOllamaManifestLayers({
      schemaVersion: 2,
      mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
      layers: [
        {
          mediaType: 'application/vnd.ollama.image.model',
          digest: 'sha256:' + 'a'.repeat(64),
          size: 397807936,
        },
        {
          mediaType: 'application/vnd.ollama.image.system',
          digest: 'sha256:' + 'b'.repeat(64),
          size: 68,
        },
      ],
    });
    expect(layers.model.size).toBe(397807936);
    expect(layers.system?.size).toBe(68);
  });

  it('evaluates mobile OOM memory pre-flight thresholds accurately', () => {
    const safe = estimateOnDeviceMemory({
      modelSizeBytes: 400_000_000,
      numCtx: 4096,
      totalDeviceMemoryBytes: 8_000_000_000,
    });
    expect(safe.level).toBe('safe');

    const danger = estimateOnDeviceMemory({
      modelSizeBytes: 8_900_000_000,
      numCtx: 32768,
      totalDeviceMemoryBytes: 8_000_000_000,
    });
    expect(danger.level).toBe('danger');
  });

  it('parses GGUF v3 header metadata and rejects invalid magic bytes', () => {
    const gguf = buildMinimalGguf([
      { key: 'general.architecture', value: 'qwen2' },
      { key: 'general.name', value: 'Qwen2.5-0.5B-Instruct' },
    ]);
    const info = parseGgufHeader(gguf);
    expect(info.version).toBe(3);
    expect(info.tensorCount).toBe(42);
    expect(info.architecture).toBe('qwen2');
    expect(info.name).toBe('Qwen2.5-0.5B-Instruct');

    expect(() => parseGgufHeader(new Uint8Array(32))).toThrow();
  });
});
