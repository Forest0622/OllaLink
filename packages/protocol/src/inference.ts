export type ProviderKind = 'on-device' | 'remote-mac';

export type HostPlatform = 'macos' | 'windows' | 'linux' | 'unknown';

export type ConnectionChannel = 'lan' | 'relay' | 'offline';

export type CanonicalRole = 'system' | 'user' | 'assistant';

export interface CanonicalMessage {
  role: CanonicalRole;
  content: string;
  /** Optional base64-encoded images (without data: URI prefix) for Vision models */
  images?: string[];
}

export interface RunningModelInfo {
  name: string;
  sizeBytes: number;
  sizeVramBytes: number;
  contextLength?: number;
  expiresAt?: string;
}

export interface RemotePullProgressEvent {
  model: string;
  status: string;
  completed?: number;
  total?: number;
  done: boolean;
  error?: string;
}

export interface ModelDescriptor {
  id: string;
  provider: ProviderKind;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  modifiedAt?: string;
  supportsThinking?: boolean;
  supportsVision?: boolean;
  isLoadedInMemory?: boolean;
}

export interface ChatOptions {
  numCtx?: number;
  temperature?: number;
  topP?: number;
}

export interface ChatRequest {
  conversationId: string;
  model: string;
  messages: CanonicalMessage[];
  options?: ChatOptions;
  signal: AbortSignal;
}

export type StreamChunk =
  | { type: 'thinking_delta'; text: string }
  | { type: 'content_delta'; text: string }
  | {
      type: 'metrics';
      evalCount: number;
      evalDurationMs: number;
      tokensPerSecond: number;
    }
  | { type: 'done'; finishReason: 'stop' | 'abort' | 'length' }
  | { type: 'error'; code: string; message: string };

export interface InferenceProvider {
  readonly kind: ProviderKind;
  listModels(): Promise<ModelDescriptor[]>;
  chatStream(req: ChatRequest): AsyncIterable<StreamChunk>;
}
