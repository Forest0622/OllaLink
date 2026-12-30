import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;
export const MDNS_SERVICE_TYPE = 'ollalink' as const;
export const MDNS_BONJOUR_TYPE = '_ollalink._tcp' as const;
export const DEFAULT_BRIDGE_PORT = 11435 as const;

export const HostPlatformSchema = z.enum(['macos', 'windows', 'linux', 'unknown']);

export const CanonicalMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
  images: z.array(z.string().max(12_000_000)).max(4).optional(),
});

export const RunningModelInfoSchema = z.object({
  name: z.string().min(1),
  sizeBytes: z.number().nonnegative(),
  sizeVramBytes: z.number().nonnegative(),
  contextLength: z.number().int().positive().optional(),
  expiresAt: z.string().optional(),
});

export const ChatOptionsSchema = z
  .object({
    numCtx: z.number().int().min(1024).max(262144).optional(),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
  })
  .optional();

export const ModelDescriptorSchema = z.object({
  id: z.string().min(1),
  provider: z.enum(['on-device', 'remote-mac']),
  sizeBytes: z.number().nonnegative().optional(),
  parameterSize: z.string().optional(),
  quantization: z.string().optional(),
  family: z.string().optional(),
  modifiedAt: z.string().optional(),
  supportsThinking: z.boolean().optional(),
  supportsVision: z.boolean().optional(),
  isLoadedInMemory: z.boolean().optional(),
});

export const StreamChunkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('thinking_delta'), text: z.string() }),
  z.object({ type: z.literal('content_delta'), text: z.string() }),
  z.object({
    type: z.literal('metrics'),
    evalCount: z.number().nonnegative(),
    evalDurationMs: z.number().nonnegative(),
    tokensPerSecond: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('done'),
    finishReason: z.enum(['stop', 'abort', 'length']),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
  }),
]);

export const ClientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pair.init'),
    mobileId: z.string().min(8).max(128),
    mobileName: z.string().min(1).max(128),
    mobileEphPub: z.string().regex(/^[0-9a-f]{64}$/i),
    clientNonce: z.string().regex(/^[0-9a-f]{32,64}$/i),
  }),
  z.object({
    type: z.literal('pair.verify'),
    sessionId: z.string().min(8).max(128),
    proof: z.string().regex(/^[0-9a-f]{64}$/i),
  }),
  z.object({
    type: z.literal('auth.hello'),
    mobileId: z.string().min(8).max(128),
    clientNonce: z.string().regex(/^[0-9a-f]{32,64}$/i),
    mobileEphPub: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  }),
  z.object({
    type: z.literal('auth.verify'),
    sessionId: z.string().min(8).max(128),
    proof: z.string().regex(/^[0-9a-f]{64}$/i),
  }),
  z.object({
    type: z.literal('models.list'),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('system.status'),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('models.ps'),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('models.unload'),
    requestId: z.string().min(1).max(128),
    model: z.string().min(1).max(256),
  }),
  z.object({
    type: z.literal('models.pull'),
    requestId: z.string().min(1).max(128),
    model: z.string().min(1).max(256),
  }),
  z.object({
    type: z.literal('models.pull.abort'),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('blob.ticket.req'),
    requestId: z.string().min(1).max(128),
    modelRef: z.string().min(1).max(512),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/i).optional(),
    sourceUrl: z.string().url(),
  }),
  z.object({
    type: z.literal('chat.send'),
    requestId: z.string().min(1).max(128),
    model: z.string().min(1).max(256),
    messages: z.array(CanonicalMessageSchema).min(1),
    options: ChatOptionsSchema,
  }),
  z.object({
    type: z.literal('chat.abort'),
    requestId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number(),
  }),
]);

export const BridgeFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pair.challenge'),
    sessionId: z.string().min(8).max(128),
    bridgeId: z.string().min(8).max(128),
    bridgeName: z.string().min(1).max(128),
    bridgePlatform: HostPlatformSchema.optional(),
    bridgeFingerprint: z.string().min(8).max(64),
    bridgeEphPub: z.string().regex(/^[0-9a-f]{64}$/i),
    serverNonce: z.string().regex(/^[0-9a-f]{32,64}$/i),
    expiresInSec: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('pair.complete'),
    sessionId: z.string().min(8).max(128),
    bridgeId: z.string().min(8).max(128),
    bridgeName: z.string().min(1).max(128),
    bridgePlatform: HostPlatformSchema.optional(),
    bridgeFingerprint: z.string().min(8).max(64),
    bridgeProof: z.string().regex(/^[0-9a-f]{64}$/i),
    ollamaOnline: z.boolean(),
    e2eeEnabled: z.boolean().optional(),
    relayRoomId: z.string().min(8).max(128).optional(),
    relayUrl: z.string().url().optional(),
  }),
  z.object({
    type: z.literal('pair.rejected'),
    sessionId: z.string().min(8).max(128),
    reason: z.enum(['invalid_code', 'expired', 'rate_limited', 'invalid_session']),
    remainingAttempts: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('auth.challenge'),
    sessionId: z.string().min(8).max(128),
    bridgeId: z.string().min(8).max(128),
    bridgeName: z.string().min(1).max(128),
    bridgePlatform: HostPlatformSchema.optional(),
    bridgeFingerprint: z.string().min(8).max(64),
    serverNonce: z.string().regex(/^[0-9a-f]{32,64}$/i),
    bridgeEphPub: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  }),
  z.object({
    type: z.literal('auth.ok'),
    sessionId: z.string().min(8).max(128),
    bridgeId: z.string().min(8).max(128),
    bridgeName: z.string().min(1).max(128),
    bridgePlatform: HostPlatformSchema.optional(),
    bridgeFingerprint: z.string().min(8).max(64),
    ollamaOnline: z.boolean(),
    bridgeVersion: z.string(),
    e2eeEnabled: z.boolean().optional(),
    relayRoomId: z.string().min(8).max(128).optional(),
    relayUrl: z.string().url().optional(),
  }),
  z.object({
    type: z.literal('auth.failed'),
    reason: z.enum(['unknown_device', 'invalid_proof', 'expired', 'revoked']),
  }),
  z.object({
    type: z.literal('models.list.res'),
    requestId: z.string().min(1).max(128),
    models: z.array(ModelDescriptorSchema),
    ollamaOnline: z.boolean(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('system.status.res'),
    requestId: z.string().min(1).max(128),
    ollamaOnline: z.boolean(),
    ollamaVersion: z.string().optional(),
    bridgeVersion: z.string(),
    hostPlatform: HostPlatformSchema.optional(),
    via: z.enum(['lan', 'relay']),
    runningModels: z.array(RunningModelInfoSchema),
  }),
  z.object({
    type: z.literal('models.ps.res'),
    requestId: z.string().min(1).max(128),
    ollamaOnline: z.boolean(),
    runningModels: z.array(RunningModelInfoSchema),
  }),
  z.object({
    type: z.literal('models.unload.res'),
    requestId: z.string().min(1).max(128),
    model: z.string().min(1),
    ok: z.boolean(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('models.pull.progress'),
    requestId: z.string().min(1).max(128),
    model: z.string().min(1),
    status: z.string(),
    completed: z.number().nonnegative().optional(),
    total: z.number().nonnegative().optional(),
    done: z.boolean(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('blob.ticket.res'),
    requestId: z.string().min(1).max(128),
    ticket: z.string().min(16),
    path: z.string().min(1),
    cachedOnMac: z.boolean(),
    sizeBytes: z.number().nonnegative().optional(),
    expiresInSec: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('chat.chunk'),
    requestId: z.string().min(1).max(128),
    chunk: StreamChunkSchema,
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number(),
    ollamaOnline: z.boolean(),
  }),
  z.object({
    type: z.literal('error'),
    requestId: z.string().optional(),
    code: z.string(),
    message: z.string(),
  }),
]);

export const WireEnvelopeModeSchema = z.enum(['lan-auth', 'e2ee-v1']);

export const ClientEnvelopeSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  mode: WireEnvelopeModeSchema,
  frame: ClientFrameSchema,
});

export const BridgeEnvelopeSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  mode: WireEnvelopeModeSchema,
  frame: BridgeFrameSchema,
});

export type ClientFrame = z.infer<typeof ClientFrameSchema>;
export type BridgeFrame = z.infer<typeof BridgeFrameSchema>;
export type WireEnvelopeMode = z.infer<typeof WireEnvelopeModeSchema>;
export type ClientEnvelope = z.infer<typeof ClientEnvelopeSchema>;
export type BridgeEnvelope = z.infer<typeof BridgeEnvelopeSchema>;

export function wrapClientFrame(
  frame: ClientFrame,
  mode: WireEnvelopeMode = 'lan-auth',
): string {
  const envelope: ClientEnvelope = { v: PROTOCOL_VERSION, mode, frame };
  return JSON.stringify(envelope);
}

export function wrapBridgeFrame(
  frame: BridgeFrame,
  mode: WireEnvelopeMode = 'lan-auth',
): string {
  const envelope: BridgeEnvelope = { v: PROTOCOL_VERSION, mode, frame };
  return JSON.stringify(envelope);
}

export function parseClientEnvelope(raw: string): ClientEnvelope {
  const parsed: unknown = JSON.parse(raw);
  return ClientEnvelopeSchema.parse(parsed);
}

export function parseBridgeEnvelope(raw: string): BridgeEnvelope {
  const parsed: unknown = JSON.parse(raw);
  return BridgeEnvelopeSchema.parse(parsed);
}
