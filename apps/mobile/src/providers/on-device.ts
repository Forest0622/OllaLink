import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { initLlama, type LlamaContext, type RNLlamaOAICompatibleMessage } from 'llama.rn';
import {
  ThinkingStreamParser,
  type ChatRequest,
  type InferenceProvider,
  type ModelDescriptor,
  type ProviderKind,
  type StreamChunk,
} from '@ollalink/protocol';
import { getLocalModel, listLocalModels, type LocalModelRecord } from '../storage/database';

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
    return `当前内置 llama.rn 版本暂不支持该模型架构${archLabel}或权重不兼容，建议更新 App 或切换至「远程 Mac」运行。`;
  }
  if (lower.includes('memory') || lower.includes('alloc') || lower.includes('oom')) {
    return '设备可用内存不足，无法加载该本地模型，请尝试更小量化版本或切换至「远程 Mac」运行。';
  }
  if (lower.includes('jsi') || lower.includes('rnllama')) {
    return '端侧推理引擎尚未在当前原生客户端中就绪，请重新安装含 llama.rn 的 Dev Client。';
  }
  return `本地模型加载失败：${raw}`;
}

/**
 * On-device inference provider powered by llama.rn (iOS Metal / Android Vulkan).
 * Keeps at most one LlamaContext resident in memory at a time to protect mobile RAM.
 */
export class OnDeviceProvider implements InferenceProvider {
  readonly kind: ProviderKind = 'on-device';

  private context: LlamaContext | null = null;
  private loadedModelId: string | null = null;
  private loadedNumCtx = 0;

  getLoadedModelId(): string | null {
    return this.loadedModelId;
  }

  async listModels(): Promise<ModelDescriptor[]> {
    const records = listLocalModels();
    return records.map((r) => ({
      id: r.modelId,
      provider: 'on-device',
      sizeBytes: r.sizeBytes,
      family: r.architecture ?? undefined,
      isLoadedInMemory: this.loadedModelId === r.modelId,
    }));
  }

  async unload(modelId?: string): Promise<void> {
    if (!this.context) return;
    if (modelId && this.loadedModelId !== modelId) return;
    const ctx = this.context;
    this.context = null;
    this.loadedModelId = null;
    this.loadedNumCtx = 0;
    try {
      await ctx.release();
    } catch {
      // Ignore native release errors
    }
  }

  private async ensureContext(record: LocalModelRecord, requestedCtx: number): Promise<LlamaContext> {
    // Cap on-device context length conservatively to protect iOS Jetsam memory limits
    const effectiveCtx = Math.min(Math.max(2048, requestedCtx), 8192);

    if (
      this.context &&
      this.loadedModelId === record.modelId &&
      this.loadedNumCtx === effectiveCtx
    ) {
      return this.context;
    }

    await this.unload();

    const fileInfo = await FileSystem.getInfoAsync(record.ggufPath);
    if (!fileInfo.exists) {
      throw new Error(`本地模型文件不存在，请在模型列表中删除后重新下载「${record.modelId}」。`);
    }

    try {
      const ctx = await initLlama({
        model: record.ggufPath,
        use_mlock: false,
        n_ctx: effectiveCtx,
        n_gpu_layers: Platform.OS === 'ios' ? 99 : 0,
        flash_attn_type: 'auto',
      });
      this.context = ctx;
      this.loadedModelId = record.modelId;
      this.loadedNumCtx = effectiveCtx;
      return ctx;
    } catch (err) {
      throw new Error(formatLoadError(err, record));
    }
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
        messages.push({ role: m.role, content: m.content });
      }

      try {
        const result = await ctx.completion(
          {
            messages,
            n_predict: 2048,
            temperature: req.options?.temperature ?? 0.7,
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
