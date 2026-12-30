import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  initLlama,
  type LlamaContext,
  type RNLlamaMessagePart,
  type RNLlamaOAICompatibleMessage,
} from 'llama.rn';
import {
  ThinkingStreamParser,
  type ChatRequest,
  type InferenceProvider,
  type ModelDescriptor,
  type ProviderKind,
  type StreamChunk,
} from '@ollalink/protocol';
import { getLocalModel, listLocalModels, type LocalModelRecord } from '../storage/database';

export type OnDeviceBackendKind = 'metal' | 'opencl' | 'cpu';

const DEFAULT_STOP_WORDS = [
  '</s>',
  '<|end|>',
  '<|eot_id|>',
  '<|end_of_text|>',
  '<|im_end|>',
  '<|EOT|>',
  '<|END_OF_TURN_TOKEN|>',
  '<|end_of_turn|>',
  '<|endoftext|>',
];

/**
 * Selects an optimal CPU thread count for Android heterogeneous big.LITTLE SoCs.
 * Oversubscribing efficiency cores typically slows matrix multiplication in llama.cpp,
 * so we target the prime/performance cluster (4 threads on 6-8+ core devices).
 */
export function resolveAndroidThreadCount(logicalCores?: number | null): number {
  const navConcurrency = (
    globalThis as { navigator?: { hardwareConcurrency?: unknown } }
  ).navigator?.hardwareConcurrency;
  const reported =
    typeof logicalCores === 'number' && Number.isFinite(logicalCores) && logicalCores > 0
      ? Math.floor(logicalCores)
      : typeof navConcurrency === 'number' &&
          Number.isFinite(navConcurrency) &&
          navConcurrency > 0
        ? Math.floor(navConcurrency)
        : null;

  if (!reported) return 4;
  if (reported >= 8) return 4;
  if (reported >= 6) return 4;
  if (reported >= 4) return 3;
  return Math.max(1, reported - 1);
}

class AsyncStreamQueue {
  private readonly items: StreamChunk[] = [];
  private readonly waiters: Array<(res: IteratorResult<StreamChunk>) => void> = [];
  private ended = false;

  push(chunk: StreamChunk): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: chunk, done: false });
    } else {
      this.items.push(chunk);
    }
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<StreamChunk> {
    return {
      next: (): Promise<IteratorResult<StreamChunk>> => {
        if (this.items.length > 0) {
          const item = this.items.shift()!;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.ended) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

function parseStoredStopWords(record: LocalModelRecord): string[] {
  if (!record.stopWordsJson) return DEFAULT_STOP_WORDS;
  try {
    const parsed = JSON.parse(record.stopWordsJson) as unknown;
    if (Array.isArray(parsed)) {
      const custom = parsed.filter((s): s is string => typeof s === 'string' && s.length > 0);
      return Array.from(new Set([...DEFAULT_STOP_WORDS, ...custom]));
    }
  } catch {
    // Fallback to default stop words
  }
  return DEFAULT_STOP_WORDS;
}

function formatLoadError(err: unknown, record: LocalModelRecord): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (
    lower.includes('architecture') ||
    lower.includes('unknown model') ||
    lower.includes('unsupported') ||
    lower.includes('failed to load model')
  ) {
    const archLabel = record.architecture ? `（${record.architecture}）` : '';
    return `当前内置 llama.rn 版本暂不支持该模型架构${archLabel}或权重不兼容，建议更新 App 或切换至「远程主机」运行。`;
  }
  if (lower.includes('memory') || lower.includes('alloc') || lower.includes('oom')) {
    return '设备可用内存不足，无法加载该本地模型，请尝试更小量化版本或切换至「远程主机」运行。';
  }
  if (lower.includes('jsi') || lower.includes('rnllama')) {
    return '端侧推理引擎尚未在当前原生客户端中就绪，请重新安装含 llama.rn 的原生构建包。';
  }
  return `本地模型加载失败：${raw}`;
}

/**
 * On-device inference provider powered by llama.rn (iOS Metal / Android CPU & optional OpenCL).
 * Keeps at most one LlamaContext resident in memory at a time to protect mobile RAM.
 */
export class OnDeviceProvider implements InferenceProvider {
  readonly kind: ProviderKind = 'on-device';

  private context: LlamaContext | null = null;
  private loadedModelId: string | null = null;
  private loadedNumCtx = 0;
  private loadedWithAndroidGpu = false;
  private multimodalLoadedModelId: string | null = null;

  private androidGpuAcceleration = false;
  private activeBackend: OnDeviceBackendKind = Platform.OS === 'ios' ? 'metal' : 'cpu';
  private lastGpuFallbackReason: string | null = null;

  getLoadedModelId(): string | null {
    return this.loadedModelId;
  }

  getActiveBackend(): OnDeviceBackendKind {
    return this.activeBackend;
  }

  getLastGpuFallbackReason(): string | null {
    return this.lastGpuFallbackReason;
  }

  getAndroidGpuAcceleration(): boolean {
    return this.androidGpuAcceleration;
  }

  setAndroidGpuAcceleration(enabled: boolean): void {
    this.androidGpuAcceleration = enabled;
    if (!enabled) {
      this.lastGpuFallbackReason = null;
    }
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const records = listLocalModels();
    return records.map((r) => ({
      id: r.modelId,
      provider: 'on-device',
      sizeBytes: r.sizeBytes + (r.mmprojSizeBytes ?? 0),
      family: r.architecture ?? undefined,
      supportsVision: Boolean(r.mmprojPath),
      isLoadedInMemory: this.loadedModelId === r.modelId,
    }));
  }

  async unload(modelId?: string): Promise<void> {
    if (!this.context) return;
    if (modelId && this.loadedModelId !== modelId) return;
    const ctx = this.context;
    const hadMultimodal = this.multimodalLoadedModelId !== null;
    this.context = null;
    this.loadedModelId = null;
    this.loadedNumCtx = 0;
    this.loadedWithAndroidGpu = false;
    this.multimodalLoadedModelId = null;
    this.activeBackend = Platform.OS === 'ios' ? 'metal' : 'cpu';
    if (hadMultimodal) {
      try {
        await ctx.releaseMultimodal();
      } catch {
        // Ignore multimodal release errors
      }
    }
    try {
      await ctx.release();
    } catch {
      // Ignore native release errors
    }
  }

  private async ensureContext(record: LocalModelRecord, requestedCtx: number): Promise<LlamaContext> {
    // Cap on-device context length conservatively to protect mobile Jetsam/LMK memory limits
    const effectiveCtx = Math.min(Math.max(2048, requestedCtx), 8192);
    const wantAndroidGpu = Platform.OS === 'android' && this.androidGpuAcceleration;

    if (
      this.context &&
      this.loadedModelId === record.modelId &&
      this.loadedNumCtx === effectiveCtx &&
      this.loadedWithAndroidGpu === wantAndroidGpu
    ) {
      return this.context;
    }

    await this.unload();

    const fileInfo = await FileSystem.getInfoAsync(record.ggufPath);
    if (!fileInfo.exists) {
      throw new Error(`本地模型文件不存在，请在模型列表中删除后重新下载「${record.modelId}」。`);
    }

    const hasProjector = Boolean(record.mmprojPath);

    if (Platform.OS === 'ios') {
      try {
        const ctx = await initLlama({
          model: record.ggufPath,
          use_mlock: false,
          n_ctx: effectiveCtx,
          n_gpu_layers: 99,
          flash_attn_type: 'auto',
          // llama.rn requires ctx_shift: false when attaching a multimodal projector (mmproj)
          ctx_shift: !hasProjector,
        });
        this.context = ctx;
        this.loadedModelId = record.modelId;
        this.loadedNumCtx = effectiveCtx;
        this.loadedWithAndroidGpu = false;
        this.multimodalLoadedModelId = null;
        this.activeBackend = ctx.gpu ? 'metal' : 'cpu';
        this.lastGpuFallbackReason = null;
        return ctx;
      } catch (err) {
        throw new Error(formatLoadError(err, record));
      }
    }

    // Android path: optimized thread count + optional OpenCL GPU with safe automatic CPU fallback
    const nThreads = resolveAndroidThreadCount();

    if (wantAndroidGpu) {
      try {
        const gpuCtx = await initLlama({
          model: record.ggufPath,
          use_mlock: false,
          n_ctx: effectiveCtx,
          n_threads: nThreads,
          n_gpu_layers: 99,
          // llama.rn recommends disabling flash_attn under Android OpenCL for stability
          flash_attn_type: 'off',
          ctx_shift: !hasProjector,
        });
        this.context = gpuCtx;
        this.loadedModelId = record.modelId;
        this.loadedNumCtx = effectiveCtx;
        this.loadedWithAndroidGpu = true;
        this.multimodalLoadedModelId = null;
        if (gpuCtx.gpu) {
          this.activeBackend = 'opencl';
          this.lastGpuFallbackReason = null;
        } else {
          this.activeBackend = 'cpu';
          this.lastGpuFallbackReason =
            gpuCtx.reasonNoGPU?.trim() || '当前设备或模型量化暂不支持 OpenCL，已自动回退 CPU 推理';
        }
        return gpuCtx;
      } catch (gpuErr) {
        const reason = gpuErr instanceof Error ? gpuErr.message : String(gpuErr);
        this.lastGpuFallbackReason = `OpenCL 初始化失败，已自动回退 CPU（${reason}）`;
        // Fall through cleanly to CPU load below
      }
    }

    try {
      const cpuCtx = await initLlama({
        model: record.ggufPath,
        use_mlock: false,
        n_ctx: effectiveCtx,
        n_threads: nThreads,
        n_gpu_layers: 0,
        flash_attn_type: 'auto',
        ctx_shift: !hasProjector,
      });
      this.context = cpuCtx;
      this.loadedModelId = record.modelId;
      this.loadedNumCtx = effectiveCtx;
      this.loadedWithAndroidGpu = wantAndroidGpu;
      this.multimodalLoadedModelId = null;
      this.activeBackend = 'cpu';
      if (!wantAndroidGpu) {
        this.lastGpuFallbackReason = null;
      }
      return cpuCtx;
    } catch (err) {
      throw new Error(formatLoadError(err, record));
    }
  }

  private async ensureMultimodal(ctx: LlamaContext, record: LocalModelRecord): Promise<void> {
    if (!record.mmprojPath) {
      throw new Error(
        `本地模型「${record.modelId}」不包含视觉投影层（mmproj），暂不支持离线识图。请切换至「远程主机」视觉模型，或在本地模型列表中挂载配套 mmproj。`,
      );
    }
    if (this.multimodalLoadedModelId === record.modelId) {
      return;
    }
    const mmprojInfo = await FileSystem.getInfoAsync(record.mmprojPath);
    if (!mmprojInfo.exists) {
      throw new Error('本地视觉投影层（mmproj）文件已丢失，请重新挂载或删除重下该模型。');
    }

    const useGpu =
      Platform.OS === 'ios' || (Platform.OS === 'android' && this.activeBackend === 'opencl');
    const ok = await ctx.initMultimodal({
      path: record.mmprojPath,
      use_gpu: useGpu,
      image_max_tokens: 512,
    });
    if (!ok) {
      throw new Error(
        '端侧视觉投影层（mmproj）初始化失败，当前内置 llama.rn 可能暂不支持该视觉架构，建议切换至「远程主机」识图。',
      );
    }
    const support = await ctx.getMultimodalSupport().catch(() => ({ vision: true, audio: false }));
    if (!support.vision) {
      await ctx.releaseMultimodal().catch(() => {});
      throw new Error('该投影层不包含图像视觉能力，请切换至「远程主机」识图。');
    }
    this.multimodalLoadedModelId = record.modelId;
  }

  chatStream(req: ChatRequest): AsyncIterable<StreamChunk> {
    const queue = new AsyncStreamQueue();

    const run = async () => {
      const record = getLocalModel(req.model);
      if (!record) {
        queue.push({
          type: 'error',
          code: 'LOCAL_MODEL_NOT_FOUND',
          message: `未找到本地模型「${req.model}」，请先在模型列表中下载。`,
        });
        queue.close();
        return;
      }

      if (req.signal.aborted) {
        queue.push({ type: 'done', finishReason: 'abort' });
        queue.close();
        return;
      }

      let ctx: LlamaContext;
      try {
        ctx = await this.ensureContext(record, req.options?.numCtx ?? 4096);
      } catch (err) {
        queue.push({
          type: 'error',
          code: 'LOCAL_LOAD_FAILED',
          message: err instanceof Error ? err.message : '加载本地模型失败',
        });
        queue.close();
        return;
      }

      if (req.signal.aborted) {
        queue.push({ type: 'done', finishReason: 'abort' });
        queue.close();
        return;
      }

      const hasImages = req.messages.some((m) => m.images && m.images.length > 0);
      if (hasImages) {
        try {
          await this.ensureMultimodal(ctx, record);
        } catch (err) {
          queue.push({
            type: 'error',
            code: 'LOCAL_VISION_UNAVAILABLE',
            message: err instanceof Error ? err.message : '端侧视觉模型初始化失败',
          });
          queue.close();
          return;
        }
      }

      const parser = new ThinkingStreamParser();
      const startedAt = Date.now();
      let tokenCount = 0;

      const onAbort = () => {
        void ctx.stopCompletion().catch(() => {
          // Ignore stop errors if already finished
        });
      };
      req.signal.addEventListener('abort', onAbort, { once: true });

      const messages: RNLlamaOAICompatibleMessage[] = [];
      const hasSystem = req.messages.some((m) => m.role === 'system');
      if (!hasSystem && record.systemPrompt) {
        messages.push({ role: 'system', content: record.systemPrompt });
      }
      for (const m of req.messages) {
        if (m.images && m.images.length > 0) {
          const parts: RNLlamaMessagePart[] = m.images.map((b64) => ({
            type: 'image_url',
            image_url: {
              url: b64.startsWith('data:') ? b64 : `data:image/jpeg;base64,${b64}`,
            },
          }));
          if (m.content) {
            parts.push({ type: 'text', text: m.content });
          }
          messages.push({ role: m.role, content: parts });
        } else {
          messages.push({ role: m.role, content: m.content });
        }
      }

      try {
        const result = await ctx.completion(
          {
            messages,
            n_predict: 2048,
            temperature: req.options?.temperature ?? 0.7,
            ...(req.options?.topP !== undefined ? { top_p: req.options.topP } : {}),
            stop: parseStoredStopWords(record),
          },
          (data) => {
            if (req.signal.aborted) return;
            const piece = data.token ?? '';
            if (!piece) return;
            tokenCount += 1;
            const events = parser.pushContent(piece);
            for (const ev of events) {
              if (ev.type === 'thinking') {
                queue.push({ type: 'thinking_delta', text: ev.text });
              } else {
                queue.push({ type: 'content_delta', text: ev.text });
              }
            }
          },
        );

        for (const ev of parser.flush()) {
          if (ev.type === 'thinking') {
            queue.push({ type: 'thinking_delta', text: ev.text });
          } else {
            queue.push({ type: 'content_delta', text: ev.text });
          }
        }

        const elapsedMs = Math.max(1, Date.now() - startedAt);
        const evalCount = result.tokens_predicted || tokenCount;
        const evalDurationMs = result.timings?.predicted_ms || elapsedMs;
        const tokensPerSecond =
          result.timings?.predicted_per_second && result.timings.predicted_per_second > 0
            ? result.timings.predicted_per_second
            : evalCount > 0
              ? (evalCount / evalDurationMs) * 1000
              : 0;

        if (evalCount > 0) {
          queue.push({
            type: 'metrics',
            evalCount,
            evalDurationMs,
            tokensPerSecond,
          });
        }

        queue.push({
          type: 'done',
          finishReason: req.signal.aborted || result.interrupted ? 'abort' : 'stop',
        });
      } catch (err) {
        if (req.signal.aborted) {
          queue.push({ type: 'done', finishReason: 'abort' });
        } else {
          queue.push({
            type: 'error',
            code: 'LOCAL_INFERENCE_ERROR',
            message: err instanceof Error ? err.message : '端侧推理出错',
          });
        }
      } finally {
        req.signal.removeEventListener('abort', onAbort);
        queue.close();
      }
    };

    void run();
    return queue;
  }
}
