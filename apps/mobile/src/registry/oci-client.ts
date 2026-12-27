import * as Device from 'expo-device';
import * as FileSystem from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  OCI_MANIFEST_ACCEPT,
  estimateOnDeviceMemory,
  extractOllamaManifestLayers,
  parseGgufHeader,
  parseModelReference,
  type MemoryPreflightEstimate,
  type ParsedModelReference,
} from '@ollalink/protocol';
import {
  deleteLocalModel,
  upsertLocalModel,
  type LocalModelRecord,
} from '../storage/database';

const MODELS_DIR_NAME = 'ollalink-models';
const HASH_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB constant RAM ceiling for SHA-256 verification
const OFFICIAL_OLLAMA_ORIGIN = 'https://registry.ollama.ai';

export type DownloadRouteLabel =
  | 'Mac 局域网秒传'
  | 'Mac 局域网代理'
  | '镜像加速'
  | '官方源';

export interface PreflightOptions {
  mirrorBaseUrl?: string | null;
}

export interface ModelPreflightPlan {
  ref: ParsedModelReference;
  canonicalId: string;
  downloadUrl: string;
  /** Original official HTTPS URL used when asking Mac Bridge for a LAN proxy ticket */
  officialSourceUrl: string;
  usedMirror: boolean;
  expectedDigest: string | null;
  sizeBytes: number;
  systemBlobUrl: string | null;
  paramsBlobUrl: string | null;
  memory: MemoryPreflightEstimate;
}

export type PullPhase = 'resolving' | 'downloading' | 'paused' | 'verifying' | 'error';

export interface ActivePullTask {
  modelId: string;
  phase: PullPhase;
  downloadedBytes: number;
  totalBytes: number;
  progress: number; // 0..1
  speedBytesPerSec: number;
  etaSeconds: number | null;
  routeLabel: DownloadRouteLabel;
  error?: string;
}

export interface StartDownloadOptions {
  lanAccelerator?: (req: {
    modelRef: string;
    digest?: string;
    sourceUrl: string;
  }) => Promise<{ url: string; cachedOnMac: boolean } | null>;
}

function normalizeMirrorOrigin(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return parsed.origin;
  } catch {
    return null;
  }
}

export function formatDownloadSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

export function formatEtaSeconds(etaSeconds: number | null): string {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds < 0) return '';
  if (etaSeconds < 60) return `剩余 ${Math.max(1, Math.round(etaSeconds))} 秒`;
  const mins = Math.floor(etaSeconds / 60);
  const secs = Math.round(etaSeconds % 60);
  if (mins < 60) return `剩余 ${mins} 分 ${secs} 秒`;
  const hours = Math.floor(mins / 60);
  return `剩余 ${hours} 小时 ${mins % 60} 分`;
}

function getModelsDirUri(): string {
  const base = FileSystem.documentDirectory;
  if (!base) {
    throw new Error('无法访问应用本地存储目录');
  }
  return `${base}${MODELS_DIR_NAME}/`;
}

async function ensureModelsDir(): Promise<string> {
  const dir = getModelsDirUri();
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir;
}

function sanitizeFileSlug(modelId: string): string {
  return modelId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

const BASE64_LOOKUP = (() => {
  const table = new Uint8Array(256);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  const len = clean.length;
  let padding = 0;
  if (len >= 2 && clean[len - 1] === '=') padding += 1;
  if (len >= 2 && clean[len - 2] === '=') padding += 1;
  const outLen = Math.floor((len * 3) / 4) - padding;
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const a = BASE64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = BASE64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = BASE64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0;
    const d = BASE64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0;

    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

async function fetchSmallTextBlob(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const text = await res.text();
    return text.trim() || null;
  } catch {
    return null;
  }
}

function extractStopWords(paramsJson: string | null): string[] {
  if (!paramsJson) return [];
  try {
    const parsed = JSON.parse(paramsJson) as { stop?: unknown };
    if (Array.isArray(parsed.stop)) {
      return parsed.stop.filter((s): s is string => typeof s === 'string' && s.length > 0);
    }
  } catch {
    // Ignore malformed params blob
  }
  return [];
}

/**
 * Resolves an Ollama OCI v2 manifest (with optional custom mirror fallback) or HF GGUF URL
 * and runs OOM pre-flight memory check before downloading multi-hundred-MB weights.
 */
export async function preflightModelDownload(
  rawInput: string,
  numCtx: number,
  options: PreflightOptions = {},
): Promise<ModelPreflightPlan> {
  const ref = parseModelReference(rawInput);
  const totalMem = Device.totalMemory ?? null;
  const customMirrorOrigin = normalizeMirrorOrigin(options.mirrorBaseUrl);

  if (ref.kind === 'hf-gguf') {
    let sizeBytes = 0;
    try {
      const head = await fetch(ref.url, { method: 'HEAD' });
      if (!head.ok) {
        throw new Error(`无法访问该 GGUF 链接（HTTP ${head.status}）`);
      }
      const lenHeader = head.headers.get('content-length');
      sizeBytes = lenHeader ? Number(lenHeader) || 0 : 0;
    } catch (err) {
      if (err instanceof Error && err.message.includes('HTTP')) {
        throw err;
      }
      throw new Error('网络异常，无法读取 Hugging Face 模型元数据');
    }

    return {
      ref,
      canonicalId: ref.canonicalId,
      downloadUrl: ref.url,
      officialSourceUrl: ref.url,
      usedMirror: false,
      expectedDigest: null,
      sizeBytes,
      systemBlobUrl: null,
      paramsBlobUrl: null,
      memory: estimateOnDeviceMemory({
        modelSizeBytes: sizeBytes,
        numCtx: Math.min(numCtx, 8192),
        totalDeviceMemoryBytes: totalMem,
      }),
    };
  }

  let res: Response | null = null;
  let usedMirror = false;

  if (customMirrorOrigin) {
    try {
      const mirrorManifestUrl = ref.manifestUrl.replace(OFFICIAL_OLLAMA_ORIGIN, customMirrorOrigin);
      const mirrorRes = await fetch(mirrorManifestUrl, {
        headers: { Accept: OCI_MANIFEST_ACCEPT },
      });
      if (mirrorRes.ok) {
        res = mirrorRes;
        usedMirror = true;
      }
    } catch {
      // Fall back to official registry below
    }
  }

  if (!res) {
    try {
      res = await fetch(ref.manifestUrl, {
        headers: { Accept: OCI_MANIFEST_ACCEPT },
      });
    } catch {
      throw new Error('无法连接 registry.ollama.ai，请检查网络或在设置中配置加速镜像');
    }
  }

  if (res.status === 404) {
    throw new Error(`未找到模型「${ref.canonicalId}」，请确认名称与标签（如 qwen2.5:0.5b）`);
  }
  if (!res.ok) {
    throw new Error(`拉取模型清单失败（HTTP ${res.status}）`);
  }

  const rawJson = (await res.json()) as unknown;
  const layers = extractOllamaManifestLayers(rawJson);

  const officialBlobUrl = ref.blobUrl(layers.model.digest);
  const downloadUrl =
    usedMirror && customMirrorOrigin
      ? officialBlobUrl.replace(OFFICIAL_OLLAMA_ORIGIN, customMirrorOrigin)
      : officialBlobUrl;

  const rewriteSmallBlob = (digest: string) => {
    const official = ref.blobUrl(digest);
    return usedMirror && customMirrorOrigin
      ? official.replace(OFFICIAL_OLLAMA_ORIGIN, customMirrorOrigin)
      : official;
  };

  return {
    ref,
    canonicalId: ref.canonicalId,
    downloadUrl,
    officialSourceUrl: officialBlobUrl,
    usedMirror,
    expectedDigest: layers.model.digest.toLowerCase(),
    sizeBytes: layers.model.size,
    systemBlobUrl: layers.system ? rewriteSmallBlob(layers.system.digest) : null,
    paramsBlobUrl: layers.params ? rewriteSmallBlob(layers.params.digest) : null,
    memory: estimateOnDeviceMemory({
      modelSizeBytes: layers.model.size,
      numCtx: Math.min(numCtx, 8192),
      totalDeviceMemoryBytes: totalMem,
    }),
  };
}

/**
 * Computes SHA-256 of a potentially multi-GB file in 4 MB streaming chunks
 * so mobile RAM stays flat and never triggers iOS Jetsam.
 */
async function computeFileSha256Streaming(
  fileUri: string,
  totalBytes: number,
  onProgress: (ratio: number) => void,
  shouldAbort: () => boolean,
): Promise<string> {
  const hasher = sha256.create();
  let offset = 0;

  while (offset < totalBytes) {
    if (shouldAbort()) {
      throw new Error('下载校验已取消');
    }
    const readLen = Math.min(HASH_CHUNK_BYTES, totalBytes - offset);
    const b64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
      position: offset,
      length: readLen,
    });
    const chunk = decodeBase64ToBytes(b64);
    hasher.update(chunk);
    offset += readLen;
    onProgress(Math.min(1, offset / Math.max(1, totalBytes)));
  }

  return `sha256:${bytesToHex(hasher.digest())}`;
}

async function inspectGgufHeaderOnDisk(fileUri: string): Promise<{ architecture: string | null }> {
  const b64 = await FileSystem.readAsStringAsync(fileUri, {
    encoding: FileSystem.EncodingType.Base64,
    position: 0,
    length: 65536,
  });
  const headerBytes = decodeBase64ToBytes(b64);
  const parsed = parseGgufHeader(headerBytes);
  return { architecture: parsed.architecture ?? null };
}

export interface PullControllerCallbacks {
  onUpdate: (task: ActivePullTask) => void;
  onComplete: (record: LocalModelRecord) => void;
  onError: (modelId: string, message: string) => void;
}

/**
 * Manages a single active resumable model download with:
 * - Mac Bridge LAN blob acceleration (SSD cache hit or Mac proxy stream)
 * - Smoothed real-time speed (MB/s) & ETA telemetry
 * - Pause/resume/cancel
 * - Post-download GGUF header + 4 MB streaming SHA-256 integrity verification
 */
export class OciModelDownloader {
  private resumable: FileSystem.DownloadResumable | null = null;
  private currentPlan: ModelPreflightPlan | null = null;
  private partUri: string | null = null;
  private finalUri: string | null = null;
  private routeLabel: DownloadRouteLabel = '官方源';
  private cancelled = false;
  private paused = false;
  private callbacks: PullControllerCallbacks | null = null;

  private lastSampleTimeMs = 0;
  private lastSampleBytes = 0;
  private smoothedSpeed = 0;

  async start(
    plan: ModelPreflightPlan,
    callbacks: PullControllerCallbacks,
    options: StartDownloadOptions = {},
  ): Promise<void> {
    await this.cancel();

    const dir = await ensureModelsDir();
    const slug = sanitizeFileSlug(plan.canonicalId);
    const partUri = `${dir}${slug}.gguf.part`;
    const finalUri = `${dir}${slug}.gguf`;

    this.cancelled = false;
    this.paused = false;
    this.currentPlan = plan;
    this.partUri = partUri;
    this.finalUri = finalUri;
    this.callbacks = callbacks;
    this.lastSampleTimeMs = Date.now();
    this.lastSampleBytes = 0;
    this.smoothedSpeed = 0;

    // Remove stale partial file from a previous failed attempt
    const existingPart = await FileSystem.getInfoAsync(partUri);
    if (existingPart.exists) {
      await FileSystem.deleteAsync(partUri, { idempotent: true });
    }

    // Attempt Mac Bridge LAN acceleration first when connected over Wi-Fi LAN
    let effectiveUrl = plan.downloadUrl;
    let routeLabel: DownloadRouteLabel = plan.usedMirror ? '镜像加速' : '官方源';

    if (options.lanAccelerator) {
      try {
        const ticket = await options.lanAccelerator({
          modelRef: plan.canonicalId,
          digest: plan.expectedDigest ?? undefined,
          sourceUrl: plan.officialSourceUrl,
        });
        if (ticket?.url) {
          effectiveUrl = ticket.url;
          routeLabel = ticket.cachedOnMac ? 'Mac 局域网秒传' : 'Mac 局域网代理';
        }
      } catch {
        // Transparently fall back to direct/mirror URL
      }
    }
    this.routeLabel = routeLabel;

    callbacks.onUpdate({
      modelId: plan.canonicalId,
      phase: 'downloading',
      downloadedBytes: 0,
      totalBytes: plan.sizeBytes,
      progress: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      routeLabel,
    });

    const downloadResumable = FileSystem.createDownloadResumable(
      effectiveUrl,
      partUri,
      {},
      (dp) => {
        if (this.cancelled || this.paused) return;
        const now = Date.now();
        const dtMs = now - this.lastSampleTimeMs;
        // Throttle UI updates & smooth speed over >= 250ms windows
        if (dtMs < 250 && dp.totalBytesWritten < dp.totalBytesExpectedToWrite) {
          return;
        }
        const deltaBytes = Math.max(0, dp.totalBytesWritten - this.lastSampleBytes);
        if (dtMs > 0 && deltaBytes > 0) {
          const instantSpeed = (deltaBytes * 1000) / dtMs;
          this.smoothedSpeed =
            this.smoothedSpeed > 0
              ? this.smoothedSpeed * 0.65 + instantSpeed * 0.35
              : instantSpeed;
        }
        this.lastSampleTimeMs = now;
        this.lastSampleBytes = dp.totalBytesWritten;

        const total = dp.totalBytesExpectedToWrite > 0 ? dp.totalBytesExpectedToWrite : plan.sizeBytes;
        const ratio = total > 0 ? Math.min(1, dp.totalBytesWritten / total) : 0;
        const remaining = Math.max(0, total - dp.totalBytesWritten);
        const etaSeconds =
          this.smoothedSpeed > 1024 && remaining > 0
            ? Math.ceil(remaining / this.smoothedSpeed)
            : null;

        callbacks.onUpdate({
          modelId: plan.canonicalId,
          phase: 'downloading',
          downloadedBytes: dp.totalBytesWritten,
          totalBytes: total,
          progress: ratio,
          speedBytesPerSec: this.smoothedSpeed,
          etaSeconds,
          routeLabel: this.routeLabel,
        });
      },
    );

    this.resumable = downloadResumable;
    await this.runDownloadPromise(downloadResumable.downloadAsync());
  }

  async pause(): Promise<void> {
    if (!this.resumable || !this.currentPlan || this.paused) return;
    this.paused = true;
    try {
      await this.resumable.pauseAsync();
      const info = this.partUri ? await FileSystem.getInfoAsync(this.partUri) : null;
      const written = info && info.exists && 'size' in info ? info.size : 0;
      const total = this.currentPlan.sizeBytes;
      this.callbacks?.onUpdate({
        modelId: this.currentPlan.canonicalId,
        phase: 'paused',
        downloadedBytes: written,
        totalBytes: total,
        progress: total > 0 ? Math.min(1, written / total) : 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        routeLabel: this.routeLabel,
      });
    } catch {
      // Ignore pause errors if already finished
    }
  }

  async resume(): Promise<void> {
    if (!this.resumable || !this.currentPlan || !this.paused) return;
    this.paused = false;
    this.lastSampleTimeMs = Date.now();
    this.smoothedSpeed = 0;
    const info = this.partUri ? await FileSystem.getInfoAsync(this.partUri) : null;
    const written = info && info.exists && 'size' in info ? info.size : 0;
    this.lastSampleBytes = written;
    this.callbacks?.onUpdate({
      modelId: this.currentPlan.canonicalId,
      phase: 'downloading',
      downloadedBytes: written,
      totalBytes: this.currentPlan.sizeBytes,
      progress: this.currentPlan.sizeBytes > 0 ? Math.min(1, written / this.currentPlan.sizeBytes) : 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      routeLabel: this.routeLabel,
    });
    await this.runDownloadPromise(this.resumable.resumeAsync());
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.paused = false;
    if (this.resumable) {
      try {
        await this.resumable.cancelAsync();
      } catch {
        // Ignore cancel errors
      }
      this.resumable = null;
    }
    if (this.partUri) {
      await FileSystem.deleteAsync(this.partUri, { idempotent: true });
    }
    this.currentPlan = null;
    this.partUri = null;
    this.finalUri = null;
  }

  private async runDownloadPromise(
    promise: Promise<FileSystem.FileSystemDownloadResult | undefined>,
  ): Promise<void> {
    const plan = this.currentPlan;
    const partUri = this.partUri;
    const finalUri = this.finalUri;
    const callbacks = this.callbacks;
    if (!plan || !partUri || !finalUri || !callbacks) return;

    try {
      const result = await promise;
      if (this.cancelled || this.paused) {
        return;
      }
      if (!result || (result.status && result.status >= 400)) {
        throw new Error(`模型下载失败（HTTP ${result?.status ?? '未知'}）`);
      }

      const fileInfo = await FileSystem.getInfoAsync(partUri);
      if (!fileInfo.exists || !('size' in fileInfo) || fileInfo.size <= 0) {
        throw new Error('下载的文件为空或已丢失');
      }

      const actualSize = fileInfo.size;

      // 1. Validate GGUF binary header & extract general.architecture
      callbacks.onUpdate({
        modelId: plan.canonicalId,
        phase: 'verifying',
        downloadedBytes: actualSize,
        totalBytes: actualSize,
        progress: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        routeLabel: this.routeLabel,
      });

      const headerInfo = await inspectGgufHeaderOnDisk(partUri);

      // 2. Streaming SHA-256 verification against OCI Manifest digest
      let verifiedDigest = plan.expectedDigest ?? `size:${actualSize}`;
      if (plan.expectedDigest) {
        const computed = await computeFileSha256Streaming(
          partUri,
          actualSize,
          (ratio) => {
            callbacks.onUpdate({
              modelId: plan.canonicalId,
              phase: 'verifying',
              downloadedBytes: Math.round(actualSize * ratio),
              totalBytes: actualSize,
              progress: ratio,
              speedBytesPerSec: 0,
              etaSeconds: null,
              routeLabel: this.routeLabel,
            });
          },
          () => this.cancelled,
        );

        if (computed.toLowerCase() !== plan.expectedDigest.toLowerCase()) {
          await FileSystem.deleteAsync(partUri, { idempotent: true });
          throw new Error('SHA-256 完整性校验未通过，临时文件已自动清理，请重试');
        }
        verifiedDigest = computed;
      }

      // 3. Fetch optional Ollama system prompt & stop words
      const [systemPrompt, paramsRaw] = await Promise.all([
        fetchSmallTextBlob(plan.systemBlobUrl),
        fetchSmallTextBlob(plan.paramsBlobUrl),
      ]);
      const stopWords = extractStopWords(paramsRaw);

      // 4. Atomic rename `.part` -> `.gguf` & persist to SQLite
      const existingFinal = await FileSystem.getInfoAsync(finalUri);
      if (existingFinal.exists) {
        await FileSystem.deleteAsync(finalUri, { idempotent: true });
      }
      await FileSystem.moveAsync({ from: partUri, to: finalUri });

      const record: LocalModelRecord = {
        modelId: plan.canonicalId,
        digest: verifiedDigest,
        ggufPath: finalUri,
        systemPrompt,
        stopWordsJson: stopWords.length > 0 ? JSON.stringify(stopWords) : null,
        sizeBytes: actualSize,
        architecture: headerInfo.architecture,
        downloadedAt: Date.now(),
      };
      upsertLocalModel(record);

      this.resumable = null;
      this.currentPlan = null;
      this.partUri = null;
      this.finalUri = null;
      callbacks.onComplete(record);
    } catch (err) {
      if (this.cancelled || this.paused) {
        return;
      }
      const message = err instanceof Error ? err.message : '模型下载失败';
      callbacks.onError(plan.canonicalId, message);
    }
  }
}

export async function removeLocalModelFromDisk(model: LocalModelRecord): Promise<void> {
  await FileSystem.deleteAsync(model.ggufPath, { idempotent: true });
  await FileSystem.deleteAsync(`${model.ggufPath}.part`, { idempotent: true });
  deleteLocalModel(model.modelId);
}
