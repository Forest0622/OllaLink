import { z } from 'zod';

export const OLLAMA_REGISTRY_ORIGIN = 'https://registry.ollama.ai';
export const OCI_MANIFEST_ACCEPT =
  'application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json';

export type ParsedModelReference =
  | {
      kind: 'ollama';
      repository: string;
      tag: string;
      canonicalId: string;
      manifestUrl: string;
      blobUrl: (digest: string) => string;
    }
  | {
      kind: 'hf-gguf';
      url: string;
      canonicalId: string;
      fileName: string;
    };

/**
 * Parses either an Ollama model reference (e.g. `qwen2.5:0.5b`, `library/qwen3:1.7b`,
 * `user/model:q4_k_m`) or a direct Hugging Face GGUF URL.
 */
export function parseModelReference(rawInput: string): ParsedModelReference {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请输入模型名称或 Hugging Face GGUF 链接');
  }

  // Direct Hugging Face GGUF link fallback
  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new Error('无效的模型下载链接');
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new Error('仅支持 HTTPS 安全模型下载链接');
    }

    const host = parsedUrl.hostname.toLowerCase();
    const isHuggingFace =
      host === 'huggingface.co' ||
      host.endsWith('.huggingface.co') ||
      host === 'hf-mirror.com' ||
      host.endsWith('.hf-mirror.com');

    if (!isHuggingFace || !parsedUrl.pathname.toLowerCase().endsWith('.gguf')) {
      throw new Error('直链目前仅支持 Hugging Face 的 .gguf 模型文件');
    }

    // Automatically convert `/blob/` web links to `/resolve/` raw download links
    const normalizedPath = parsedUrl.pathname.replace(/\/blob\//, '/resolve/');
    parsedUrl.pathname = normalizedPath;
    const segments = normalizedPath.split('/').filter(Boolean);
    const fileName = decodeURIComponent(segments[segments.length - 1] ?? 'model.gguf');
    const repoSlug = segments.length >= 2 ? `${segments[0]}/${segments[1]}` : 'hf';
    const shortName = fileName.replace(/\.gguf$/i, '');

    return {
      kind: 'hf-gguf',
      url: parsedUrl.toString(),
      canonicalId: `hf:${repoSlug}/${shortName}`,
      fileName,
    };
  }

  // Standard Ollama model reference: [namespace/]name[:tag]
  const normalized = trimmed.replace(/^ollama\s+(run|pull)\s+/i, '').trim();
  const [rawName, rawTag, extra] = normalized.split(':');
  if (!rawName || extra !== undefined) {
    throw new Error('模型名称格式不正确，例如 qwen2.5:0.5b 或 qwen3:1.7b');
  }

  const tag = (rawTag?.trim() || 'latest').toLowerCase();
  const nameLower = rawName.trim().toLowerCase();

  if (!/^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/.test(nameLower)) {
    throw new Error('模型名称包含不支持的字符');
  }
  if (!/^[a-z0-9._-]+$/.test(tag)) {
    throw new Error('模型标签包含不支持的字符');
  }

  const repository = nameLower.includes('/') ? nameLower : `library/${nameLower}`;
  const displayRepo = repository.startsWith('library/')
    ? repository.slice('library/'.length)
    : repository;

  return {
    kind: 'ollama',
    repository,
    tag,
    canonicalId: `${displayRepo}:${tag}`,
    manifestUrl: `${OLLAMA_REGISTRY_ORIGIN}/v2/${repository}/manifests/${tag}`,
    blobUrl: (digest: string) =>
      `${OLLAMA_REGISTRY_ORIGIN}/v2/${repository}/blobs/${encodeURIComponent(digest)}`,
  };
}

export const OciDescriptorSchema = z.object({
  mediaType: z.string(),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/i, 'Invalid sha256 digest'),
  size: z.number().int().nonnegative(),
});

export const OciManifestSchema = z.object({
  schemaVersion: z.number().int().min(1),
  mediaType: z.string().optional(),
  config: OciDescriptorSchema.optional(),
  layers: z.array(OciDescriptorSchema).min(1),
});

export type OciDescriptor = z.infer<typeof OciDescriptorSchema>;
export type OciManifest = z.infer<typeof OciManifestSchema>;

export interface OllamaModelManifestLayers {
  model: OciDescriptor;
  template?: OciDescriptor;
  system?: OciDescriptor;
  params?: OciDescriptor;
}

export function extractOllamaManifestLayers(raw: unknown): OllamaModelManifestLayers {
  const manifest = OciManifestSchema.parse(raw);
  const model = manifest.layers.find((l) => l.mediaType === 'application/vnd.ollama.image.model');
  if (!model) {
    throw new Error('该模型 Manifest 中未包含可运行的 GGUF 权重层');
  }

  return {
    model,
    template: manifest.layers.find((l) => l.mediaType === 'application/vnd.ollama.image.template'),
    system: manifest.layers.find((l) => l.mediaType === 'application/vnd.ollama.image.system'),
    params: manifest.layers.find((l) => l.mediaType === 'application/vnd.ollama.image.params'),
  };
}

export type MemoryRiskLevel = 'safe' | 'warning' | 'danger';

export interface MemoryPreflightEstimate {
  modelSizeBytes: number;
  kvCacheBytes: number;
  estimatedPeakBytes: number;
  totalDeviceMemoryBytes: number | null;
  memoryRatio: number | null;
  level: MemoryRiskLevel;
  recommendedNumCtx: number;
}

/**
 * Estimates peak RAM/VRAM footprint on mobile (model weights * 1.2 + KV cache)
 * and evaluates iOS Jetsam / Android LMK OOM risk.
 */
export function estimateOnDeviceMemory(input: {
  modelSizeBytes: number;
  numCtx: number;
  totalDeviceMemoryBytes: number | null;
}): MemoryPreflightEstimate {
  const safeCtx = Math.max(1024, input.numCtx);
  const sizeGb = Math.max(0.25, input.modelSizeBytes / 1_000_000_000);
  // Approximate KV cache per 1k context tokens scaled by model parameter size
  const kvPer1kBytes = Math.max(12_000_000, Math.min(96_000_000, Math.round(sizeGb * 18_000_000)));
  const kvCacheBytes = Math.round((safeCtx / 1024) * kvPer1kBytes);
  const estimatedPeakBytes = Math.round(input.modelSizeBytes * 1.2) + kvCacheBytes;

  const total = input.totalDeviceMemoryBytes;
  if (!total || total <= 0) {
    return {
      modelSizeBytes: input.modelSizeBytes,
      kvCacheBytes,
      estimatedPeakBytes,
      totalDeviceMemoryBytes: null,
      memoryRatio: null,
      level: 'safe',
      recommendedNumCtx: Math.min(safeCtx, 4096),
    };
  }

  const ratio = estimatedPeakBytes / total;
  const level: MemoryRiskLevel =
    ratio >= 0.65 ? 'danger' : ratio >= 0.5 ? 'warning' : 'safe';

  // Suggest a conservative context window that keeps peak usage under 55% of RAM
  const budgetForKv = Math.max(0, total * 0.55 - input.modelSizeBytes * 1.2);
  const maxSafeCtx = Math.max(2048, Math.floor(budgetForKv / kvPer1kBytes) * 1024);
  const recommendedNumCtx = Math.min(safeCtx, maxSafeCtx, 8192);

  return {
    modelSizeBytes: input.modelSizeBytes,
    kvCacheBytes,
    estimatedPeakBytes,
    totalDeviceMemoryBytes: total,
    memoryRatio: ratio,
    level,
    recommendedNumCtx,
  };
}

export interface GgufHeaderInfo {
  version: number;
  tensorCount: number;
  metadataKvCount: number;
  architecture?: string;
  name?: string;
}

const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian

const GGUF_SCALAR_SIZES: Record<number, number> = {
  0: 1, // UINT8
  1: 1, // INT8
  2: 2, // UINT16
  3: 2, // INT16
  4: 4, // UINT32
  5: 4, // INT32
  6: 4, // FLOAT32
  7: 1, // BOOL
  10: 8, // UINT64
  11: 8, // INT64
  12: 8, // FLOAT64
};

function readUint64AsNumber(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

function decodeUtf8(bytes: Uint8Array, start: number, length: number): string {
  const slice = bytes.subarray(start, start + length);
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  }
  let out = '';
  for (let i = 0; i < slice.length; i++) {
    out += String.fromCharCode(slice[i] ?? 0);
  }
  return out;
}

/**
 * Parses the leading header bytes (typically first 64 KB) of a GGUF v2/v3 file
 * to validate magic bytes and extract `general.architecture` & `general.name`
 * before handing the file to native `llama.rn`.
 */
export function parseGgufHeader(bytes: Uint8Array): GgufHeaderInfo {
  if (bytes.byteLength < 24) {
    throw new Error('文件头部数据不完整，不是有效的 GGUF 模型文件');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GGUF_MAGIC) {
    throw new Error('文件签名校验失败，不是有效的 GGUF 模型文件');
  }

  const version = view.getUint32(4, true);
  if (version < 2 || version > 3) {
    throw new Error(`暂不支持 GGUF v${version} 格式文件`);
  }

  const tensorCount = readUint64AsNumber(view, 8);
  const metadataKvCount = readUint64AsNumber(view, 16);

  let offset = 24;
  let architecture: string | undefined;
  let name: string | undefined;

  const skipValue = (typeId: number): boolean => {
    const fixed = GGUF_SCALAR_SIZES[typeId];
    if (fixed !== undefined) {
      if (offset + fixed > bytes.byteLength) return false;
      offset += fixed;
      return true;
    }
    if (typeId === 8) {
      // STRING
      if (offset + 8 > bytes.byteLength) return false;
      const len = readUint64AsNumber(view, offset);
      offset += 8;
      if (len < 0 || offset + len > bytes.byteLength) return false;
      offset += len;
      return true;
    }
    if (typeId === 9) {
      // ARRAY
      if (offset + 12 > bytes.byteLength) return false;
      const elemType = view.getUint32(offset, true);
      const count = readUint64AsNumber(view, offset + 4);
      offset += 12;
      const elemFixed = GGUF_SCALAR_SIZES[elemType];
      if (elemFixed !== undefined) {
        const totalBytes = count * elemFixed;
        if (offset + totalBytes > bytes.byteLength) return false;
        offset += totalBytes;
        return true;
      }
      for (let j = 0; j < count; j++) {
        if (!skipValue(elemType)) return false;
      }
      return true;
    }
    return false;
  };

  for (let i = 0; i < metadataKvCount; i++) {
    if (offset + 8 > bytes.byteLength) break;
    const keyLen = readUint64AsNumber(view, offset);
    offset += 8;
    if (keyLen <= 0 || offset + keyLen + 4 > bytes.byteLength) break;
    const key = decodeUtf8(bytes, offset, keyLen);
    offset += keyLen;

    const valueType = view.getUint32(offset, true);
    offset += 4;

    if ((key === 'general.architecture' || key === 'general.name') && valueType === 8) {
      if (offset + 8 > bytes.byteLength) break;
      const valLen = readUint64AsNumber(view, offset);
      offset += 8;
      if (offset + valLen > bytes.byteLength) break;
      const value = decodeUtf8(bytes, offset, valLen);
      offset += valLen;
      if (key === 'general.architecture') architecture = value;
      if (key === 'general.name') name = value;
      if (architecture && name) break;
    } else if (!skipValue(valueType)) {
      break;
    }
  }

  return {
    version,
    tensorCount,
    metadataKvCount,
    architecture,
    name,
  };
}
