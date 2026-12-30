import {
  ThinkingStreamParser,
  type CanonicalMessage,
  type ChatOptions,
  type ModelDescriptor,
  type RemotePullProgressEvent,
  type RunningModelInfo,
  type StreamChunk,
} from '@ollalink/protocol';
import { assertLoopbackOllamaUrl } from '../config.js';

interface OllamaTagModel {
  name: string;
  size?: number;
  modified_at?: string;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
  };
}

interface OllamaTagsResponse {
  models?: OllamaTagModel[];
}

interface OllamaPsModel {
  name: string;
  size?: number;
  size_vram?: number;
  context_length?: number;
  expires_at?: string;
}

interface OllamaPsResponse {
  models?: OllamaPsModel[];
}

interface OllamaPullStreamEvent {
  status?: string;
  completed?: number;
  total?: number;
  error?: string;
}

interface OllamaChatStreamEvent {
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
  };
  done?: boolean;
  done_reason?: string;
  eval_count?: number;
  eval_duration?: number;
  error?: string;
}

export interface LocalChatParams {
  model: string;
  messages: CanonicalMessage[];
  options?: ChatOptions;
  signal: AbortSignal;
  onChunk: (chunk: StreamChunk) => void;
}

/**
 * Strictly local loopback client talking to Ollama at 127.0.0.1:11434.
 */
export class LocalOllamaClient {
  readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = assertLoopbackOllamaUrl(baseUrl);
  }

  async isOnline(): Promise<boolean> {
    const version = await this.getVersion();
    return version !== undefined;
  }

  async getVersion(): Promise<string | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch(`${this.baseUrl}/api/version`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) return undefined;
      const data = (await res.json().catch(() => ({}))) as { version?: string };
      return data.version ?? 'unknown';
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async listRunningModels(): Promise<{ ollamaOnline: boolean; runningModels: RunningModelInfo[] }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/ps`, { method: 'GET' });
      if (!res.ok) {
        return { ollamaOnline: false, runningModels: [] };
      }
      const psJson = (await res.json()) as OllamaPsResponse;
      const runningModels: RunningModelInfo[] = (psJson.models ?? []).map((m) => ({
        name: m.name,
        sizeBytes: m.size ?? 0,
        sizeVramBytes: m.size_vram ?? m.size ?? 0,
        contextLength: m.context_length,
        expiresAt: m.expires_at,
      }));
      return { ollamaOnline: true, runningModels };
    } catch {
      return { ollamaOnline: false, runningModels: [] };
    }
  }

  async unloadModel(model: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: '', keep_alive: 0, stream: false }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: text || `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach local Ollama',
      };
    }
  }

  async pullModelStream(params: {
    model: string;
    signal: AbortSignal;
    onProgress: (event: RemotePullProgressEvent) => void;
  }): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: params.model, stream: true }),
        signal: params.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        params.onProgress({
          model: params.model,
          status: 'error',
          done: true,
          error: text || `Ollama pull failed (HTTP ${res.status})`,
        });
        return;
      }

      if (!res.body) {
        params.onProgress({
          model: params.model,
          status: 'success',
          done: true,
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let lineBuffer = '';
      let emittedDone = false;

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev: OllamaPullStreamEvent;
        try {
          ev = JSON.parse(trimmed) as OllamaPullStreamEvent;
        } catch {
          return;
        }

        if (ev.error) {
          params.onProgress({
            model: params.model,
            status: 'error',
            done: true,
            error: ev.error,
          });
          emittedDone = true;
          return;
        }

        const isSuccess = ev.status === 'success';
        params.onProgress({
          model: params.model,
          status: ev.status ?? 'pulling',
          completed: ev.completed,
          total: ev.total,
          done: isSuccess,
        });
        if (isSuccess) emittedDone = true;
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuffer += decoder.decode(value, { stream: true });
        let nl = lineBuffer.indexOf('\n');
        while (nl !== -1) {
          handleLine(lineBuffer.slice(0, nl));
          lineBuffer = lineBuffer.slice(nl + 1);
          nl = lineBuffer.indexOf('\n');
        }
      }

      lineBuffer += decoder.decode();
      if (lineBuffer.trim()) handleLine(lineBuffer);

      if (!emittedDone) {
        params.onProgress({
          model: params.model,
          status: 'success',
          done: true,
        });
      }
    } catch (err) {
      if (params.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        params.onProgress({
          model: params.model,
          status: 'aborted',
          done: true,
          error: '拉取已取消',
        });
        return;
      }
      params.onProgress({
        model: params.model,
        status: 'error',
        done: true,
        error: err instanceof Error ? err.message : 'Ollama pull failed',
      });
    }
  }

  async listModels(): Promise<{ models: ModelDescriptor[]; ollamaOnline: boolean; error?: string }> {
    try {
      const [tagsRes, psRes] = await Promise.all([
        fetch(`${this.baseUrl}/api/tags`, { method: 'GET' }),
        fetch(`${this.baseUrl}/api/ps`, { method: 'GET' }).catch(() => null),
      ]);

      if (!tagsRes.ok) {
        return {
          models: [],
          ollamaOnline: false,
          error: `Ollama returned HTTP ${tagsRes.status}`,
        };
      }

      const tagsJson = (await tagsRes.json()) as OllamaTagsResponse;
      const loadedNames = new Set<string>();
      if (psRes && psRes.ok) {
        const psJson = (await psRes.json()) as OllamaPsResponse;
        for (const m of psJson.models ?? []) {
          loadedNames.add(m.name);
        }
      }

      const models: ModelDescriptor[] = (tagsJson.models ?? []).map((m) => ({
        id: m.name,
        provider: 'remote-mac',
        sizeBytes: m.size,
        parameterSize: m.details?.parameter_size,
        quantization: m.details?.quantization_level,
        family: m.details?.family,
        modifiedAt: m.modified_at,
        isLoadedInMemory: loadedNames.has(m.name),
      }));

      return { models, ollamaOnline: true };
    } catch (err) {
      return {
        models: [],
        ollamaOnline: false,
        error: err instanceof Error ? err.message : 'Unable to reach local Ollama',
      };
    }
  }

  async chatStream(params: LocalChatParams): Promise<void> {
    const parser = new ThinkingStreamParser();
    const startedAt = Date.now();
    let approxTokens = 0;

    try {
      const ollamaOptions: Record<string, number> = {};
      if (params.options?.numCtx) {
        ollamaOptions.num_ctx = params.options.numCtx;
      }
      if (params.options?.temperature !== undefined) {
        ollamaOptions.temperature = params.options.temperature;
      }
      if (params.options?.topP !== undefined) {
        ollamaOptions.top_p = params.options.topP;
      }

      const sanitizedMessages = params.messages.map((m) =>
        m.images && m.images.length > 0
          ? { role: m.role, content: m.content, images: m.images }
          : { role: m.role, content: m.content },
      );

      const res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: params.model,
          messages: sanitizedMessages,
          stream: true,
          ...(Object.keys(ollamaOptions).length > 0 ? { options: ollamaOptions } : {}),
        }),
        signal: params.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        params.onChunk({
          type: 'error',
          code: `OLLAMA_HTTP_${res.status}`,
          message: bodyText || `Ollama request failed with status ${res.status}`,
        });
        return;
      }

      if (!res.body) {
        params.onChunk({
          type: 'error',
          code: 'OLLAMA_EMPTY_BODY',
          message: 'Ollama returned an empty response stream',
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let lineBuffer = '';
      let emittedDone = false;

      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) return;

        let ev: OllamaChatStreamEvent;
        try {
          ev = JSON.parse(trimmed) as OllamaChatStreamEvent;
        } catch {
          return;
        }

        if (ev.error) {
          params.onChunk({
            type: 'error',
            code: 'OLLAMA_STREAM_ERROR',
            message: ev.error,
          });
          emittedDone = true;
          return;
        }

        if (ev.message?.thinking) {
          approxTokens += 1;
          for (const parsed of parser.pushNativeThinking(ev.message.thinking)) {
            params.onChunk({
              type: parsed.type === 'thinking' ? 'thinking_delta' : 'content_delta',
              text: parsed.text,
            });
          }
        }

        if (ev.message?.content) {
          approxTokens += 1;
          for (const parsed of parser.pushContent(ev.message.content)) {
            params.onChunk({
              type: parsed.type === 'thinking' ? 'thinking_delta' : 'content_delta',
              text: parsed.text,
            });
          }
        }

        if (ev.done) {
          for (const flushed of parser.flush()) {
            params.onChunk({
              type: flushed.type === 'thinking' ? 'thinking_delta' : 'content_delta',
              text: flushed.text,
            });
          }

          const evalCount = ev.eval_count ?? approxTokens;
          const evalDurationMs =
            ev.eval_duration !== undefined
              ? Math.max(1, Math.round(ev.eval_duration / 1_000_000))
              : Math.max(1, Date.now() - startedAt);
          const tokensPerSecond =
            evalDurationMs > 0 ? Number(((evalCount / evalDurationMs) * 1000).toFixed(1)) : 0;

          params.onChunk({
            type: 'metrics',
            evalCount,
            evalDurationMs,
            tokensPerSecond,
          });

          const finishReason = ev.done_reason === 'length' ? 'length' : 'stop';
          params.onChunk({ type: 'done', finishReason });
          emittedDone = true;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuffer += decoder.decode(value, { stream: true });

        let newlineIdx = lineBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = lineBuffer.slice(0, newlineIdx);
          lineBuffer = lineBuffer.slice(newlineIdx + 1);
          handleLine(line);
          newlineIdx = lineBuffer.indexOf('\n');
        }
      }

      lineBuffer += decoder.decode();
      if (lineBuffer.trim()) {
        handleLine(lineBuffer);
      }

      if (!emittedDone) {
        for (const flushed of parser.flush()) {
          params.onChunk({
            type: flushed.type === 'thinking' ? 'thinking_delta' : 'content_delta',
            text: flushed.text,
          });
        }
        params.onChunk({ type: 'done', finishReason: 'stop' });
      }
    } catch (err) {
      if (params.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        for (const flushed of parser.flush()) {
          params.onChunk({
            type: flushed.type === 'thinking' ? 'thinking_delta' : 'content_delta',
            text: flushed.text,
          });
        }
        params.onChunk({ type: 'done', finishReason: 'abort' });
        return;
      }

      params.onChunk({
        type: 'error',
        code: 'OLLAMA_UNREACHABLE',
        message: err instanceof Error ? err.message : 'Failed to connect to local Ollama',
      });
    }
  }
}
