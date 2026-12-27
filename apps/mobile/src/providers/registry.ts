import type {
  ChatRequest,
  InferenceProvider,
  ModelDescriptor,
  ProviderKind,
  StreamChunk,
} from '@ollalink/protocol';
import type { BridgeClient } from '../transport/bridge-client';
import { OnDeviceProvider } from './on-device';

export class RemoteMacProvider implements InferenceProvider {
  readonly kind: ProviderKind = 'remote-mac';

  constructor(private readonly client: BridgeClient) {}

  async listModels(): Promise<ModelDescriptor[]> {
    const res = await this.client.listModels();
    return res.models;
  }

  chatStream(req: ChatRequest): AsyncIterable<StreamChunk> {
    return this.client.chatStream(req);
  }
}

export class ProviderRegistry {
  readonly onDevice: OnDeviceProvider;
  readonly remoteMac: RemoteMacProvider;
  private readonly providers: Record<ProviderKind, InferenceProvider>;

  constructor(bridgeClient: BridgeClient) {
    this.remoteMac = new RemoteMacProvider(bridgeClient);
    this.onDevice = new OnDeviceProvider();
    this.providers = {
      'remote-mac': this.remoteMac,
      'on-device': this.onDevice,
    };
  }

  get(kind: ProviderKind): InferenceProvider {
    return this.providers[kind];
  }
}
