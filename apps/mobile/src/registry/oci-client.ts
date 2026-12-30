import { AppState, type NativeEventSubscription } from 'react-native';
import * as Device from 'expo-device';
import * as FileSystem from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  OCI_MANIFEST_ACCEPT,
  assertSafeTransportUrl,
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
  | '主机局域网秒传'
  | '主机局域网代理'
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
  /** Optional multimodal vision projector (mmproj) layer declared in Ollama OCI manifest */
  projectorDownloadUrl: string | null;
  projectorOfficialSourceUrl: string | null;
  projectorDigest: string | null;
  projectorSizeBytes: number;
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
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const match = withScheme.match(/^(https?):\/\/([^/?#]+)/i);
  if (!match || !match[1] || !match[2]) return null;
  const origin = `${match[1].toLowerCase()}://${match[2]}`;
  return assertSafeTransportUrl(origin);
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
    const res = await fetch(assertSafeTransportUrl(url));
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
    const safeUrl = assertSafeTransportUrl(ref.url);
    let sizeBytes = 0;
    try {
      const head = await fetch(safeUrl, { method: 'HEAD' });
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
      projectorDownloadUrl: null,
      projectorOfficialSourceUrl: null,
      projectorDigest: null,
      projectorSizeBytes: 0,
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

  const officialProjectorUrl = layers.projector
    ? ref.blobUrl(layers.projector.digest)
    : null;
  const projectorDownloadUrl =
    officialProjectorUrl && usedMirror && customMirrorOrigin
      ? officialProjectorUrl.replace(OFFICIAL_OLLAMA_ORIGIN, customMirrorOrigin)
      : officialProjectorUrl;
  const projectorSizeBytes = layers.projector?.size ?? 0;

  return {
    ref,
    canonicalId: ref.canonicalId,
    downloadUrl,
    officialSourceUrl: officialBlobUrl,
    usedMirror,
    expectedDigest: layers.model.digest.toLowerCase(),
    sizeBytes: layers.model.size,
    projectorDownloadUrl,
    projectorOfficialSourceUrl: officialProjectorUrl,
    projectorDigest: layers.projector ? layers.projector.digest.toLowerCase() : null,
    projectorSizeBytes,
    systemBlobUrl: layers.system ? rewriteSmallBlob(layers.system.digest) : null,
    paramsBlobUrl: layers.params ? rewriteSmallBlob(layers.params.digest) : null,
    memory: estimateOnDeviceMemory({
      modelSizeBytes: layers.model.size,
      projectorSizeBytes,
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
  private startOptions: StartDownloadOptions = {};
  private partUri: string | null = null;
  private finalUri: string | null = null;
  private projectorPartUri: string | null = null;
  private projectorFinalUri: string | null = null;
  private routeLabel: DownloadRouteLabel = '官方源';
  private isLanRoute = false;
  private activeDownloadStage: 'model' | 'projector' = 'model';
  private cancelled = false;
  private paused = false;
  private autoPausedForBackground = false;
  private appStateSub: NativeEventSubscription | null = null;
  private callbacks: PullControllerCallbacks | null = null;

  private lastSampleTimeMs = 0;
  private lastSampleBytes = 0;
  private smoothedSpeed = 0;

  private attachAppStateListener(): void {
    this.detachAppStateListener();
    this.appStateSub = AppState.addEventListener('change', (nextState) => {
      if (!this.resumable || !this.currentPlan || this.cancelled) return;
      if (nextState === 'background' || nextState === 'inactive') {
        // iOS terminates LAN HTTP connections when moved to background; proactively pause to preserve resumeData.
        if (this.isLanRoute && !this.paused) {
          this.autoPausedForBackground = true;
          void this.pause(true);
        }
      } else if (nextState === 'active') {
        if (this.autoPausedForBackground && this.paused) {
          this.autoPausedForBackground = false;
          void this.resume();
        }
      }
    });
  }

  private detachAppStateListener(): void {
    if (this.appStateSub) {
      this.appStateSub.remove();
      this.appStateSub = null;
    }
    this.autoPausedForBackground = false;
  }

  private async cleanupPartialFiles(): Promise<void> {
    if (this.partUri) {
      await FileSystem.deleteAsync(this.partUri, { idempotent: true });
    }
    if (this.projectorPartUri) {
      await FileSystem.deleteAsync(this.projectorPartUri, { idempotent: true });
    }
  }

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
    const projectorPartUri = `${dir}${slug}.mmproj.gguf.part`;
    const projectorFinalUri = `${dir}${slug}.mmproj.gguf`;

    this.cancelled = false;
    this.paused = false;
    this.autoPausedForBackground = false;
    this.activeDownloadStage = 'model';
    this.currentPlan = plan;
    this.startOptions = options;
    this.partUri = partUri;
    this.finalUri = finalUri;
    this.projectorPartUri = projectorPartUri;
    this.projectorFinalUri = projectorFinalUri;
    this.callbacks = callbacks;
    this.lastSampleTimeMs = Date.now();
    this.lastSampleBytes = 0;
    this.smoothedSpeed = 0;

    // Remove stale partial files from a previous failed attempt
    await this.cleanupPartialFiles();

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
          routeLabel = ticket.cachedOnMac ? '主机局域网秒传' : '主机局域网代理';
        }
      } catch {
        // Transparently fall back to direct/mirror URL
      }
    }
    this.routeLabel = routeLabel;
    effectiveUrl = assertSafeTransportUrl(effectiveUrl);
    this.isLanRoute = effectiveUrl.startsWith('http://');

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
      {
        sessionType: this.isLanRoute
          ? FileSystem.FileSystemSessionType.FOREGROUND
          : FileSystem.FileSystemSessionType.BACKGROUND,
      },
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
    this.attachAppStateListener();
    await this.runDownloadPromise(downloadResumable.downloadAsync());
  }

  async pause(isBackgroundAuto = false): Promise<void> {
    if (!this.resumable || !this.currentPlan || this.paused) return;
    this.paused = true;
    if (!isBackgroundAuto) {
      this.autoPausedForBackground = false;
    }
    try {
      await this.resumable.pauseAsync();
      const targetPart =
        this.activeDownloadStage === 'projector' ? this.projectorPartUri : this.partUri;
      const targetTotal =
        this.activeDownloadStage === 'projector'
          ? this.currentPlan.projectorSizeBytes
          : this.currentPlan.sizeBytes;
      const info = targetPart ? await FileSystem.getInfoAsync(targetPart) : null;
      const written = info && info.exists && 'size' in info ? info.size : this.lastSampleBytes;
      this.callbacks?.onUpdate({
        modelId:
          this.activeDownloadStage === 'projector'
            ? `${this.currentPlan.canonicalId} (mmproj)`
            : this.currentPlan.canonicalId,
        phase: 'paused',
        downloadedBytes: written,
        totalBytes: targetTotal,
        progress: targetTotal > 0 ? Math.min(1, written / targetTotal) : 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        routeLabel: this.routeLabel,
      });
    } catch {
      // Ignore pause errors if already finished or OS suspended socket
    }
  }

  async resume(): Promise<void> {
    if (!this.resumable || !this.currentPlan || !this.paused) return;
    this.paused = false;
    this.autoPausedForBackground = false;
    this.lastSampleTimeMs = Date.now();
    this.smoothedSpeed = 0;
    const targetPart =
      this.activeDownloadStage === 'projector' ? this.projectorPartUri : this.partUri;
    const targetTotal =
      this.activeDownloadStage === 'projector'
        ? this.currentPlan.projectorSizeBytes
        : this.currentPlan.sizeBytes;
    const info = targetPart ? await FileSystem.getInfoAsync(targetPart) : null;
    const written = info && info.exists && 'size' in info ? info.size : this.lastSampleBytes;
    this.lastSampleBytes = written;
    this.callbacks?.onUpdate({
      modelId:
        this.activeDownloadStage === 'projector'
          ? `${this.currentPlan.canonicalId} (mmproj)`
          : this.currentPlan.canonicalId,
      phase: 'downloading',
      downloadedBytes: written,
      totalBytes: targetTotal,
      progress: targetTotal > 0 ? Math.min(1, written / targetTotal) : 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      routeLabel: this.routeLabel,
    });
    await this.runDownloadPromise(this.resumable.resumeAsync());
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.paused = false;
    this.detachAppStateListener();
    if (this.resumable) {
      try {
        await this.resumable.cancelAsync();
      } catch {
        // Ignore cancel errors
      }
      this.resumable = null;
    }
    await this.cleanupPartialFiles();
    this.currentPlan = null;
    this.startOptions = {};
    this.partUri = null;
    this.finalUri = null;
    this.projectorPartUri = null;
    this.projectorFinalUri = null;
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

      // 3. Optional multimodal projector (mmproj) blob download & integrity check
      let mmprojPath: string | null = null;
      let mmprojDigest: string | null = null;
      let mmprojSizeBytes: number | null = null;

      if (
        plan.projectorDownloadUrl &&
        plan.projectorOfficialSourceUrl &&
        this.projectorPartUri &&
        this.projectorFinalUri
      ) {
        const projPart = this.projectorPartUri;
        const projFinal = this.projectorFinalUri;
        let projUrl = plan.projectorDownloadUrl;
        let projRoute: DownloadRouteLabel = plan.usedMirror ? '镜像加速' : '官方源';

        if (this.startOptions.lanAccelerator) {
          try {
            const ticket = await this.startOptions.lanAccelerator({
              modelRef: `${plan.canonicalId}:mmproj`,
              digest: plan.projectorDigest ?? undefined,
              sourceUrl: plan.projectorOfficialSourceUrl,
            });
            if (ticket?.url) {
              projUrl = ticket.url;
              projRoute = ticket.cachedOnMac ? '主机局域网秒传' : '主机局域网代理';
            }
          } catch {
            // Fall back to direct/mirror URL
          }
        }

        projUrl = assertSafeTransportUrl(projUrl);
        const projIsLan = projUrl.startsWith('http://');
        this.activeDownloadStage = 'projector';
        this.isLanRoute = projIsLan;
        const projDownload = FileSystem.createDownloadResumable(
          projUrl,
          projPart,
          {
            sessionType: projIsLan
              ? FileSystem.FileSystemSessionType.FOREGROUND
              : FileSystem.FileSystemSessionType.BACKGROUND,
          },
          (dp) => {
            if (this.cancelled || this.paused) return;
            const total =
              dp.totalBytesExpectedToWrite > 0
                ? dp.totalBytesExpectedToWrite
                : plan.projectorSizeBytes;
            const ratio = total > 0 ? Math.min(1, dp.totalBytesWritten / total) : 0;
            callbacks.onUpdate({
              modelId: `${plan.canonicalId} (mmproj)`,
              phase: 'downloading',
              downloadedBytes: dp.totalBytesWritten,
              totalBytes: total,
              progress: ratio,
              speedBytesPerSec: 0,
              etaSeconds: null,
              routeLabel: projRoute,
            });
          },
        );
        this.resumable = projDownload;
        const projRes = await projDownload.downloadAsync();
        if (this.cancelled || this.paused) return;
        if (!projRes || (projRes.status && projRes.status >= 400)) {
          throw new Error(`视觉投影层（mmproj）下载失败（HTTP ${projRes?.status ?? '未知'}）`);
        }

        const projInfo = await FileSystem.getInfoAsync(projPart);
        if (!projInfo.exists || !('size' in projInfo) || projInfo.size <= 0) {
          throw new Error('视觉投影层（mmproj）文件为空或已丢失');
        }
        const actualProjSize = projInfo.size;
        await inspectGgufHeaderOnDisk(projPart);

        let verifiedProjDigest = plan.projectorDigest ?? `size:${actualProjSize}`;
        if (plan.projectorDigest) {
          const computedProj = await computeFileSha256Streaming(
            projPart,
            actualProjSize,
            (ratio) => {
              callbacks.onUpdate({
                modelId: `${plan.canonicalId} (mmproj)`,
                phase: 'verifying',
                downloadedBytes: Math.round(actualProjSize * ratio),
                totalBytes: actualProjSize,
                progress: ratio,
                speedBytesPerSec: 0,
                etaSeconds: null,
                routeLabel: projRoute,
              });
            },
            () => this.cancelled,
          );
          if (computedProj.toLowerCase() !== plan.projectorDigest.toLowerCase()) {
            await FileSystem.deleteAsync(projPart, { idempotent: true });
            throw new Error('视觉投影层（mmproj）SHA-256 校验未通过，请重试');
          }
          verifiedProjDigest = computedProj;
        }

        const existingProjFinal = await FileSystem.getInfoAsync(projFinal);
        if (existingProjFinal.exists) {
          await FileSystem.deleteAsync(projFinal, { idempotent: true });
        }
        await FileSystem.moveAsync({ from: projPart, to: projFinal });

        mmprojPath = projFinal;
        mmprojDigest = verifiedProjDigest;
        mmprojSizeBytes = actualProjSize;
      }

      // 4. Fetch optional Ollama system prompt & stop words
      const [systemPrompt, paramsRaw] = await Promise.all([
        fetchSmallTextBlob(plan.systemBlobUrl),
        fetchSmallTextBlob(plan.paramsBlobUrl),
      ]);
      const stopWords = extractStopWords(paramsRaw);

      // 5. Atomic rename `.part` -> `.gguf` & persist to SQLite
      const existingFinal = await FileSystem.getInfoAsync(finalUri);
      if (existingFinal.exists) {
        await FileSystem.deleteAsync(finalUri, { idempotent: true });
      }
      await FileSystem.moveAsync({ from: partUri, to: finalUri });

      const record: LocalModelRecord = {
        modelId: plan.canonicalId,
        digest: verifiedDigest,
        ggufPath: finalUri,
        mmprojPath,
        mmprojDigest,
        mmprojSizeBytes,
        systemPrompt,
        stopWordsJson: stopWords.length > 0 ? JSON.stringify(stopWords) : null,
        sizeBytes: actualSize,
        architecture: headerInfo.architecture,
        downloadedAt: Date.now(),
      };
      upsertLocalModel(record);

      this.detachAppStateListener();
      this.resumable = null;
      this.currentPlan = null;
      this.startOptions = {};
      this.partUri = null;
      this.finalUri = null;
      this.projectorPartUri = null;
      this.projectorFinalUri = null;
      callbacks.onComplete(record);
    } catch (err) {
      if (this.cancelled || this.paused) {
        return;
      }

      // If iOS suspended the socket during a background transition, keep the task resumable instead of failing
      if (AppState.currentState !== 'active' && this.resumable) {
        this.paused = true;
        this.autoPausedForBackground = true;
        callbacks.onUpdate({
          modelId: plan.canonicalId,
          phase: 'paused',
          downloadedBytes: this.lastSampleBytes,
          totalBytes: plan.sizeBytes,
          progress: plan.sizeBytes > 0 ? Math.min(1, this.lastSampleBytes / plan.sizeBytes) : 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          routeLabel: this.routeLabel,
        });
        return;
      }

      // Unrecoverable error: immediately clean up half-downloaded `.part` files so zero junk remains on device
      this.detachAppStateListener();
      this.resumable = null;
      await this.cleanupPartialFiles();
      this.currentPlan = null;
      this.startOptions = {};
      this.partUri = null;
      this.finalUri = null;
      this.projectorPartUri = null;
      this.projectorFinalUri = null;

      const message = err instanceof Error ? err.message : '模型下载失败';
      callbacks.onError(plan.canonicalId, message);
    }
  }
}

/**
 * Sweeps any orphaned `.part` temporary model files left over from past crashes or
 * interrupted downloads on app startup so mobile storage stays spotless.
 */
export async function cleanupOrphanPartFiles(): Promise<number> {
  try {
    const dir = getModelsDirUri();
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) return 0;
    const entries = await FileSystem.readDirectoryAsync(dir);
    let removed = 0;
    for (const name of entries) {
      if (name.endsWith('.part')) {
        await FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true });
        removed += 1;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Downloads and attaches a companion Hugging Face `mmproj-*.gguf` vision projector
 * to an already-downloaded local GGUF model (useful for HF Gemma 3 / Qwen2.5-VL GGUFs).
 */
export async function downloadCompanionMmproj(
  model: LocalModelRecord,
  rawMmprojUrl: string,
  onProgress?: (phase: 'downloading' | 'verifying', ratio: number) => void,
  lanAccelerator?: StartDownloadOptions['lanAccelerator'],
): Promise<LocalModelRecord> {
  const parsed = parseModelReference(rawMmprojUrl);
  if (parsed.kind !== 'hf-gguf') {
    throw new Error('请粘贴 Hugging Face 上对应的 mmproj .gguf 文件直链');
  }

  const dir = await ensureModelsDir();
  const slug = sanitizeFileSlug(model.modelId);
  const partUri = `${dir}${slug}.mmproj.gguf.part`;
  const finalUri = `${dir}${slug}.mmproj.gguf`;

  await FileSystem.deleteAsync(partUri, { idempotent: true });

  let effectiveUrl = parsed.url;
  if (lanAccelerator) {
    try {
      const ticket = await lanAccelerator({
        modelRef: `${model.modelId}:mmproj`,
        sourceUrl: parsed.url,
      });
      if (ticket?.url) {
        effectiveUrl = ticket.url;
      }
    } catch {
      // Fall back to direct HF URL
    }
  }

  onProgress?.('downloading', 0);
  effectiveUrl = assertSafeTransportUrl(effectiveUrl);
  const resumable = FileSystem.createDownloadResumable(effectiveUrl, partUri, {}, (dp) => {
    const ratio =
      dp.totalBytesExpectedToWrite > 0
        ? Math.min(1, dp.totalBytesWritten / dp.totalBytesExpectedToWrite)
        : 0;
    onProgress?.('downloading', ratio);
  });

  const res = await resumable.downloadAsync();
  if (!res || (res.status && res.status >= 400)) {
    await FileSystem.deleteAsync(partUri, { idempotent: true });
    throw new Error(`mmproj 下载失败（HTTP ${res?.status ?? '未知'}）`);
  }

  const info = await FileSystem.getInfoAsync(partUri);
  if (!info.exists || !('size' in info) || info.size <= 0) {
    await FileSystem.deleteAsync(partUri, { idempotent: true });
    throw new Error('下载的 mmproj 文件为空');
  }

  onProgress?.('verifying', 0.5);
  await inspectGgufHeaderOnDisk(partUri);

  await FileSystem.deleteAsync(finalUri, { idempotent: true });
  await FileSystem.moveAsync({ from: partUri, to: finalUri });

  const updated: LocalModelRecord = {
    ...model,
    mmprojPath: finalUri,
    mmprojDigest: `size:${info.size}`,
    mmprojSizeBytes: info.size,
  };
  upsertLocalModel(updated);
  return updated;
}

export async function removeLocalModelFromDisk(model: LocalModelRecord): Promise<void> {
  await FileSystem.deleteAsync(model.ggufPath, { idempotent: true });
  await FileSystem.deleteAsync(`${model.ggufPath}.part`, { idempotent: true });
  if (model.mmprojPath) {
    await FileSystem.deleteAsync(model.mmprojPath, { idempotent: true });
    await FileSystem.deleteAsync(`${model.mmprojPath}.part`, { idempotent: true });
  }
  deleteLocalModel(model.modelId);
}
