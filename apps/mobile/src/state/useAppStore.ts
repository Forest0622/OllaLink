import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import { create } from 'zustand';
import type { CanonicalMessage, ModelDescriptor, ProviderKind } from '@ollalink/protocol';
import { MdnsDiscoveryScanner, type DiscoveredMac } from '../discovery/mdns';
import type { OnDeviceBackendKind } from '../providers/on-device';
import { ProviderRegistry } from '../providers/registry';
import {
  OciModelDownloader,
  cleanupOrphanPartFiles,
  downloadCompanionMmproj,
  preflightModelDownload,
  removeLocalModelFromDisk,
  type ActivePullTask,
  type ModelPreflightPlan,
} from '../registry/oci-client';
import {
  createConversation,
  deleteConversation,
  deleteMessage,
  deletePairedBridge,
  getSetting,
  initDatabase,
  insertMessage,
  listConversations,
  listLocalModels,
  listMessages,
  listPairedBridges,
  setSetting,
  updateConversation,
  updateMessage,
  upsertPairedBridge,
  type ConversationRecord,
  type LocalModelRecord,
  type MessageRecord,
  type PairedBridgeRecord,
} from '../storage/database';
import { deleteBridgeSecret } from '../storage/secure';
import type { ThemePreference } from '../theme/tokens';
import {
  BridgeClient,
  type ActiveBridgeInfo,
  type ConnectionStatus,
  type MacSystemStatusSnapshot,
  type PendingPairingSession,
} from '../transport/bridge-client';

const DEFAULT_RELAY_URL =
  (process.env.EXPO_PUBLIC_OLLALINK_RELAY_URL ?? '').trim().replace(/\/+$/, '');

export interface ComposerAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  uri: string;
  base64?: string;
  textContent?: string;
  sizeBytes?: number;
}

export interface ActiveRemotePullTask {
  model: string;
  status: string;
  completed?: number;
  total?: number;
}

const bridgeClient = new BridgeClient();
const providerRegistry = new ProviderRegistry(bridgeClient);
const mdnsScanner = new MdnsDiscoveryScanner();
const modelDownloader = new OciModelDownloader();

let activeAbortController: AbortController | null = null;
let activeRemotePullAbort: (() => void) | null = null;

export interface AppState {
  initialized: boolean;
  themePreference: ThemePreference;
  numCtx: number;
  defaultSystemPrompt: string;
  defaultTemperature: number;
  defaultTopP: number;
  relayUrl: string;
  registryMirrorUrl: string;
  androidGpuAcceleration: boolean;
  onDeviceBackend: OnDeviceBackendKind;
  androidGpuFallbackReason: string | null;

  // Per-conversation draft overrides (applied before first message creates the conversation)
  draftSystemPrompt: string | null;
  draftTemperature: number | null;
  draftTopP: number | null;

  // Discovery & Connection
  discoveredMacs: DiscoveredMac[];
  discoveryError: string | null;
  pairedBridges: PairedBridgeRecord[];
  connectionStatus: ConnectionStatus;
  activeBridge: ActiveBridgeInfo | null;
  pendingPairing: PendingPairingSession | null;
  pairingError: string | null;
  isPairingBusy: boolean;

  // Models & Remote Mac Compute Control
  remoteModels: ModelDescriptor[];
  macSystemStatus: MacSystemStatusSnapshot | null;
  macStatusLoading: boolean;
  unloadingRemoteModel: string | null;
  remotePullTask: ActiveRemotePullTask | null;
  remotePullError: string | null;
  localModels: LocalModelRecord[];
  loadedLocalModelId: string | null;
  activePull: ActivePullTask | null;
  pendingPullPreflight: ModelPreflightPlan | null;
  pullError: string | null;
  isResolvingPull: boolean;
  mmprojAttachTask: { modelId: string; phase: 'downloading' | 'verifying'; ratio: number } | null;
  mmprojAttachError: string | null;
  modelsLoading: boolean;
  modelsError: string | null;
  activeProvider: ProviderKind;
  activeModel: string | null;

  // Conversations & Chat
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  messages: MessageRecord[];
  scrollToMessageId: string | null;
  isStreaming: boolean;

  // Sheets & Navigation
  isDrawerOpen: boolean;
  isSidebarCollapsed: boolean;
  isModelPickerOpen: boolean;
  isDiscoveryOpen: boolean;
  isSettingsOpen: boolean;
  isParamsSheetOpen: boolean;

  // Actions
  bootstrap: () => Promise<void>;
  setThemePreference: (pref: ThemePreference) => void;
  setNumCtx: (numCtx: number) => void;
  setDefaultSystemPrompt: (prompt: string) => void;
  setDefaultTemperature: (temp: number) => void;
  setDefaultTopP: (topP: number) => void;
  setRelayUrl: (url: string) => void;
  setRegistryMirrorUrl: (url: string) => void;
  setAndroidGpuAcceleration: (enabled: boolean) => Promise<void>;
  setDrawerOpen: (open: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setModelPickerOpen: (open: boolean) => void;
  setDiscoveryOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setParamsSheetOpen: (open: boolean) => void;
  updateActiveConversationParams: (patch: {
    systemPrompt?: string | null;
    temperature?: number | null;
    topP?: number | null;
  }) => void;
  resetActiveConversationParams: () => void;

  refreshDiscovery: () => void;
  beginPairing: (mac: DiscoveredMac) => Promise<void>;
  beginRemoteCodePairing: (rawInput: string) => Promise<void>;
  cancelPairing: () => void;
  confirmPairingCode: (code: string) => Promise<boolean>;
  connectToPairedBridge: (bridge: PairedBridgeRecord) => Promise<void>;
  unpairBridge: (bridgeId: string) => Promise<void>;
  refreshRemoteModels: () => Promise<void>;
  refreshMacSystemStatus: () => Promise<void>;
  unloadRemoteModel: (modelId: string) => Promise<void>;
  pullRemoteModelOnMac: (modelName: string) => Promise<void>;
  cancelRemotePullOnMac: () => void;
  refreshLocalModels: () => void;
  requestPullLocalModel: (rawInput: string) => Promise<void>;
  confirmPendingPull: () => Promise<void>;
  dismissPendingPull: () => void;
  pausePullLocalModel: () => Promise<void>;
  resumePullLocalModel: () => Promise<void>;
  cancelPullLocalModel: () => Promise<void>;
  deleteLocalModelById: (modelId: string) => Promise<void>;
  attachLocalModelMmproj: (modelId: string, mmprojUrl: string) => Promise<boolean>;
  unloadLocalModel: () => Promise<void>;

  selectModel: (provider: ProviderKind, modelId: string) => void;
  startNewChat: () => void;
  selectConversation: (conversationId: string, focusMessageId?: string | null) => void;
  clearScrollToMessageId: () => void;
  removeConversation: (conversationId: string) => void;

  sendMessage: (text: string, attachments?: ComposerAttachment[]) => Promise<void>;
  regenerateMessage: (assistantMessageId: string) => Promise<void>;
  abortStreaming: () => void;
}

function deriveTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 36) return cleaned || '新对话';
  return `${cleaned.slice(0, 36)}…`;
}

async function startPlanDownload(
  plan: ModelPreflightPlan,
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
): Promise<void> {
  const canAccelerateViaLan =
    get().connectionStatus === 'connected' && get().activeBridge?.channel === 'lan';

  await modelDownloader.start(
    plan,
    {
      onUpdate: (task) => {
        set({ activePull: task });
      },
      onComplete: (record) => {
        const updated = listLocalModels();
        const shouldAutoSelect = !get().activeModel || get().activeProvider === 'on-device';
        if (shouldAutoSelect) {
          setSetting('lastActiveProvider', 'on-device');
          setSetting('lastActiveModel', record.modelId);
        }
        set({
          localModels: updated,
          activePull: null,
          pullError: null,
          ...(shouldAutoSelect
            ? { activeProvider: 'on-device' as ProviderKind, activeModel: record.modelId }
            : {}),
        });
      },
      onError: (_modelId, message) => {
        set({
          activePull: null,
          pullError: message,
        });
      },
    },
    canAccelerateViaLan
      ? {
          lanAccelerator: (req) => bridgeClient.requestBlobTicket(req),
        }
      : undefined,
  );
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  themePreference: 'system',
  numCtx: 32768,
  defaultSystemPrompt: '',
  defaultTemperature: 0.7,
  defaultTopP: 0.9,
  relayUrl: '',
  registryMirrorUrl: '',
  androidGpuAcceleration: false,
  onDeviceBackend: Platform.OS === 'ios' ? 'metal' : 'cpu',
  androidGpuFallbackReason: null,

  draftSystemPrompt: null,
  draftTemperature: null,
  draftTopP: null,

  discoveredMacs: [],
  discoveryError: null,
  pairedBridges: [],
  connectionStatus: 'disconnected',
  activeBridge: null,
  pendingPairing: null,
  pairingError: null,
  isPairingBusy: false,

  remoteModels: [],
  macSystemStatus: null,
  macStatusLoading: false,
  unloadingRemoteModel: null,
  remotePullTask: null,
  remotePullError: null,
  localModels: [],
  loadedLocalModelId: null,
  activePull: null,
  pendingPullPreflight: null,
  pullError: null,
  isResolvingPull: false,
  mmprojAttachTask: null,
  mmprojAttachError: null,
  modelsLoading: false,
  modelsError: null,
  activeProvider: 'remote-mac',
  activeModel: null,

  conversations: [],
  activeConversationId: null,
  messages: [],
  scrollToMessageId: null,
  isStreaming: false,

  isDrawerOpen: false,
  isSidebarCollapsed: false,
  isModelPickerOpen: false,
  isDiscoveryOpen: false,
  isSettingsOpen: false,
  isParamsSheetOpen: false,

  bootstrap: async () => {
    if (get().initialized) return;

    initDatabase();
    void cleanupOrphanPartFiles();

    const savedTheme = getSetting('theme') as ThemePreference | null;
    const savedNumCtx = getSetting('numCtx');
    const savedSystemPrompt = getSetting('defaultSystemPrompt') ?? '';
    const savedTemperature = getSetting('defaultTemperature');
    const savedTopP = getSetting('defaultTopP');
    const storedRelaySetting = getSetting('relayUrl');
    const savedRelayUrl =
      storedRelaySetting !== null ? storedRelaySetting : DEFAULT_RELAY_URL;
    const savedMirrorUrl = getSetting('registryMirrorUrl') ?? '';
    const savedAndroidGpu = getSetting('androidGpuAcceleration') === '1';
    const savedProvider = getSetting('lastActiveProvider') as ProviderKind | null;
    const savedModel = getSetting('lastActiveModel');
    const conversations = listConversations();
    const pairedBridges = listPairedBridges();
    const localModels = listLocalModels();

    bridgeClient.setDefaultRelayUrl(savedRelayUrl || null);
    providerRegistry.onDevice.setAndroidGpuAcceleration(savedAndroidGpu);

    const parsedTemp = savedTemperature !== null ? Number(savedTemperature) : 0.7;
    const parsedTopP = savedTopP !== null ? Number(savedTopP) : 0.9;

    const resolvedProvider: ProviderKind =
      savedProvider === 'on-device' || savedProvider === 'remote-mac'
        ? savedProvider
        : 'remote-mac';

    const resolvedModel =
      resolvedProvider === 'on-device'
        ? localModels.some((m) => m.modelId === savedModel)
          ? savedModel
          : (localModels[0]?.modelId ?? null)
        : savedModel;

    set({
      initialized: true,
      themePreference:
        savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system'
          ? savedTheme
          : 'system',
      numCtx: savedNumCtx ? Number(savedNumCtx) || 32768 : 32768,
      defaultSystemPrompt: savedSystemPrompt,
      defaultTemperature:
        Number.isFinite(parsedTemp) && parsedTemp >= 0 && parsedTemp <= 2 ? parsedTemp : 0.7,
      defaultTopP:
        Number.isFinite(parsedTopP) && parsedTopP >= 0 && parsedTopP <= 1 ? parsedTopP : 0.9,
      relayUrl: savedRelayUrl,
      registryMirrorUrl: savedMirrorUrl,
      androidGpuAcceleration: savedAndroidGpu,
      onDeviceBackend: providerRegistry.onDevice.getActiveBackend(),
      androidGpuFallbackReason: providerRegistry.onDevice.getLastGpuFallbackReason(),
      activeProvider: resolvedProvider,
      activeModel: resolvedModel,
      conversations,
      pairedBridges,
      localModels,
      loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
    });

    bridgeClient.setEventHandlers({
      onStatusChange: (status, info) => {
        set({
          connectionStatus: status,
          activeBridge: info,
          ...(status !== 'connected' ? { macSystemStatus: null } : {}),
        });
        if (status === 'connected') {
          void get().refreshRemoteModels();
          void get().refreshMacSystemStatus();
        }
      },
      onRevoked: (bridgeId) => {
        void get().unpairBridge(bridgeId);
      },
      onBridgeMetadataUpdated: (patch) => {
        const existing = get().pairedBridges.find((b) => b.bridgeId === patch.bridgeId);
        if (!existing) return;
        upsertPairedBridge({
          ...existing,
          displayName: patch.displayName,
          hostPlatform: patch.hostPlatform ?? existing.hostPlatform ?? null,
          fingerprint: patch.fingerprint,
          relayRoomId: patch.relayRoomId ?? existing.relayRoomId ?? null,
          relayUrl: patch.relayUrl ?? existing.relayUrl ?? null,
          lastSeenAt: Date.now(),
        });
        set({ pairedBridges: listPairedBridges() });
      },
    });

    mdnsScanner.start({
      onUpdate: (devices) => {
        set({ discoveredMacs: devices, discoveryError: null });

        // Auto-reconnect when a paired Mac appears on LAN (or silently upgrade Relay -> LAN when idle!)
        const state = get();
        const shouldConnectLan =
          (state.connectionStatus === 'disconnected' && !state.pendingPairing) ||
          (state.connectionStatus === 'connected' &&
            state.activeBridge?.channel === 'relay' &&
            !state.isStreaming);

        if (shouldConnectLan) {
          for (const discovered of devices) {
            const paired = state.pairedBridges.find((b) => b.bridgeId === discovered.bridgeId);
            if (paired) {
              const updated: PairedBridgeRecord = {
                ...paired,
                displayName: discovered.name,
                hostPlatform: discovered.hostPlatform ?? paired.hostPlatform ?? null,
                lanHost: discovered.host,
                lanPort: discovered.port,
                lastSeenAt: Date.now(),
              };
              upsertPairedBridge(updated);
              set({ pairedBridges: listPairedBridges() });
              void get().connectToPairedBridge(updated);
              break;
            }
          }
        }
      },
      onError: (err) => set({ discoveryError: err }),
    });

    // Also optimistically attempt reconnect to most recently paired Mac via cached LAN IP
    const latestBridge = pairedBridges[0];
    if (latestBridge) {
      void get().connectToPairedBridge(latestBridge);
    }
  },

  setThemePreference: (pref) => {
    setSetting('theme', pref);
    set({ themePreference: pref });
  },

  setNumCtx: (numCtx) => {
    setSetting('numCtx', String(numCtx));
    set({ numCtx });
  },

  setDefaultSystemPrompt: (prompt) => {
    setSetting('defaultSystemPrompt', prompt);
    set({ defaultSystemPrompt: prompt });
  },

  setDefaultTemperature: (temp) => {
    const clamped = Math.max(0, Math.min(2, Number(temp.toFixed(2))));
    setSetting('defaultTemperature', String(clamped));
    set({ defaultTemperature: clamped });
  },

  setDefaultTopP: (topP) => {
    const clamped = Math.max(0, Math.min(1, Number(topP.toFixed(2))));
    setSetting('defaultTopP', String(clamped));
    set({ defaultTopP: clamped });
  },

  setRelayUrl: (url) => {
    const cleaned = url.trim().replace(/\/+$/, '');
    setSetting('relayUrl', cleaned);
    bridgeClient.setDefaultRelayUrl(cleaned || null);
    set({ relayUrl: cleaned });
  },

  setRegistryMirrorUrl: (url) => {
    const cleaned = url.trim().replace(/\/+$/, '');
    setSetting('registryMirrorUrl', cleaned);
    set({ registryMirrorUrl: cleaned });
  },

  setAndroidGpuAcceleration: async (enabled) => {
    setSetting('androidGpuAcceleration', enabled ? '1' : '0');
    providerRegistry.onDevice.setAndroidGpuAcceleration(enabled);
    await providerRegistry.onDevice.unload();
    set({
      androidGpuAcceleration: enabled,
      loadedLocalModelId: null,
      onDeviceBackend: providerRegistry.onDevice.getActiveBackend(),
      androidGpuFallbackReason: providerRegistry.onDevice.getLastGpuFallbackReason(),
    });
  },

  setDrawerOpen: (open) => set({ isDrawerOpen: open }),
  toggleSidebarCollapsed: () => set((s) => ({ isSidebarCollapsed: !s.isSidebarCollapsed })),
  setModelPickerOpen: (open) => {
    set({ isModelPickerOpen: open });
    if (open && get().connectionStatus === 'connected') {
      void get().refreshRemoteModels();
    }
  },
  setDiscoveryOpen: (open) => {
    set({ isDiscoveryOpen: open, pairingError: null });
    if (open) {
      mdnsScanner.refresh();
    } else if (get().pendingPairing) {
      set({ pendingPairing: null });
    }
  },
  setSettingsOpen: (open) => {
    set({ isSettingsOpen: open });
    if (open && get().connectionStatus === 'connected') {
      void get().refreshMacSystemStatus();
    }
  },
  setParamsSheetOpen: (open) => set({ isParamsSheetOpen: open }),

  updateActiveConversationParams: (patch) => {
    const activeId = get().activeConversationId;
    if (activeId) {
      updateConversation(activeId, patch);
      set({ conversations: listConversations() });
      return;
    }
    set((prev) => ({
      draftSystemPrompt:
        patch.systemPrompt !== undefined ? patch.systemPrompt : prev.draftSystemPrompt,
      draftTemperature:
        patch.temperature !== undefined ? patch.temperature : prev.draftTemperature,
      draftTopP: patch.topP !== undefined ? patch.topP : prev.draftTopP,
    }));
  },

  resetActiveConversationParams: () => {
    get().updateActiveConversationParams({
      systemPrompt: null,
      temperature: null,
      topP: null,
    });
  },

  refreshDiscovery: () => {
    mdnsScanner.refresh();
  },

  beginPairing: async (mac) => {
    // If already paired with this Mac, skip 6-digit code and reconnect directly
    const existing = get().pairedBridges.find((b) => b.bridgeId === mac.bridgeId);
    if (existing) {
      const updated: PairedBridgeRecord = {
        ...existing,
        displayName: mac.name,
        hostPlatform: mac.hostPlatform ?? existing.hostPlatform ?? null,
        lanHost: mac.host,
        lanPort: mac.port,
        lastSeenAt: Date.now(),
      };
      upsertPairedBridge(updated);
      set({ pairedBridges: listPairedBridges(), pairingError: null });
      await get().connectToPairedBridge(updated);
      if (get().connectionStatus === 'connected') {
        set({ isDiscoveryOpen: false });
      }
      return;
    }

    set({ isPairingBusy: true, pairingError: null });
    try {
      const session = await bridgeClient.startPairing(mac);
      set({ pendingPairing: session, isPairingBusy: false });
    } catch (err) {
      set({
        isPairingBusy: false,
        pendingPairing: null,
        pairingError: err instanceof Error ? err.message : '无法连接到远程主机',
      });
    }
  },

  beginRemoteCodePairing: async (rawInput) => {
    set({ isPairingBusy: true, pairingError: null });
    try {
      const session = await bridgeClient.startRemotePairing(rawInput, get().relayUrl || null);
      if (session.relayUrl && !get().relayUrl) {
        get().setRelayUrl(session.relayUrl);
      }
      set({ pendingPairing: session, isPairingBusy: false });
    } catch (err) {
      set({
        isPairingBusy: false,
        pendingPairing: null,
        pairingError: err instanceof Error ? err.message : '远程配对连接失败',
      });
    }
  },

  cancelPairing: () => {
    if (get().connectionStatus !== 'connected') {
      bridgeClient.disconnect();
    }
    set({ pendingPairing: null, pairingError: null, isPairingBusy: false });
  },

  confirmPairingCode: async (code) => {
    set({ isPairingBusy: true, pairingError: null });
    try {
      const { paired } = await bridgeClient.submitPairingCode(code);
      upsertPairedBridge(paired);
      set({
        pairedBridges: listPairedBridges(),
        pendingPairing: null,
        isPairingBusy: false,
        isDiscoveryOpen: false,
      });
      await get().refreshRemoteModels();
      return true;
    } catch (err) {
      set({
        isPairingBusy: false,
        pairingError: err instanceof Error ? err.message : '确认码校验失败',
      });
      return false;
    }
  },

  connectToPairedBridge: async (bridge) => {
    try {
      const info = await bridgeClient.connectAuthenticated(bridge, get().relayUrl || null);
      upsertPairedBridge({
        ...bridge,
        displayName: info.displayName,
        hostPlatform: info.hostPlatform ?? bridge.hostPlatform ?? null,
        fingerprint: info.fingerprint,
        relayRoomId: info.relayRoomId ?? bridge.relayRoomId ?? null,
        relayUrl: info.relayUrl ?? bridge.relayUrl ?? null,
        lastSeenAt: Date.now(),
      });
      set({ pairedBridges: listPairedBridges(), pairingError: null });
    } catch (err) {
      set({
        pairingError: err instanceof Error ? err.message : '无法重连至远程主机',
      });
    }
  },

  unpairBridge: async (bridgeId) => {
    if (get().activeBridge?.bridgeId === bridgeId) {
      bridgeClient.disconnect();
    }
    await deleteBridgeSecret(bridgeId);
    deletePairedBridge(bridgeId);
    set({
      pairedBridges: listPairedBridges(),
      remoteModels: get().activeBridge?.bridgeId === bridgeId ? [] : get().remoteModels,
    });
  },

  refreshRemoteModels: async () => {
    if (get().connectionStatus !== 'connected') return;
    set({ modelsLoading: true, modelsError: null });
    try {
      const models = await providerRegistry.get('remote-mac').listModels();
      const currentProvider = get().activeProvider;
      const currentModel = get().activeModel;
      const stillExists =
        currentProvider === 'remote-mac' &&
        currentModel &&
        models.some((m) => m.id === currentModel);
      const nextModel =
        currentProvider === 'on-device'
          ? currentModel
          : stillExists
            ? currentModel
            : (models[0]?.id ?? currentModel);
      if (currentProvider === 'remote-mac' && nextModel) {
        setSetting('lastActiveModel', nextModel);
      }
      set({
        remoteModels: models,
        activeModel: nextModel,
        modelsLoading: false,
      });
    } catch (err) {
      set({
        modelsLoading: false,
        modelsError: err instanceof Error ? err.message : '加载模型列表失败',
      });
    }
  },

  refreshMacSystemStatus: async () => {
    if (get().connectionStatus !== 'connected') return;
    set({ macStatusLoading: true });
    try {
      const status = await bridgeClient.getSystemStatus();
      set({ macSystemStatus: status, macStatusLoading: false });
    } catch {
      set({ macStatusLoading: false });
    }
  },

  unloadRemoteModel: async (modelId) => {
    if (get().connectionStatus !== 'connected' || get().unloadingRemoteModel) return;
    set({ unloadingRemoteModel: modelId });
    try {
      await bridgeClient.unloadRemoteModel(modelId);
      await Promise.all([get().refreshMacSystemStatus(), get().refreshRemoteModels()]);
    } finally {
      set({ unloadingRemoteModel: null });
    }
  },

  pullRemoteModelOnMac: async (rawModel) => {
    const model = rawModel.trim();
    if (!model || get().connectionStatus !== 'connected' || get().remotePullTask) return;

    set({
      remotePullTask: { model, status: '正在向远程主机发起拉取…' },
      remotePullError: null,
    });

    const handle = bridgeClient.pullRemoteModel(model, (ev) => {
      if (!ev.done) {
        set({
          remotePullTask: {
            model: ev.model,
            status: ev.status,
            completed: ev.completed,
            total: ev.total,
          },
        });
      }
    });
    activeRemotePullAbort = handle.abort;

    try {
      await handle.promise;
      activeRemotePullAbort = null;
      set({ remotePullTask: null, remotePullError: null });
      await Promise.all([get().refreshRemoteModels(), get().refreshMacSystemStatus()]);
    } catch (err) {
      activeRemotePullAbort = null;
      const msg = err instanceof Error ? err.message : '远程主机拉取模型失败';
      set({
        remotePullTask: null,
        remotePullError: msg === '已取消拉取' ? null : msg,
      });
    }
  },

  cancelRemotePullOnMac: () => {
    if (activeRemotePullAbort) {
      activeRemotePullAbort();
      activeRemotePullAbort = null;
    }
    set({ remotePullTask: null, remotePullError: null });
  },

  refreshLocalModels: () => {
    set({
      localModels: listLocalModels(),
      loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
    });
  },

  requestPullLocalModel: async (rawInput) => {
    if (get().isResolvingPull) return;
    set({ isResolvingPull: true, pullError: null, pendingPullPreflight: null });
    try {
      const plan = await preflightModelDownload(rawInput, get().numCtx, {
        mirrorBaseUrl: get().registryMirrorUrl || null,
      });
      set({ isResolvingPull: false });

      if (plan.memory.level === 'warning' || plan.memory.level === 'danger') {
        set({ pendingPullPreflight: plan });
        return;
      }

      await startPlanDownload(plan, set, get);
    } catch (err) {
      set({
        isResolvingPull: false,
        pullError: err instanceof Error ? err.message : '解析模型失败',
      });
    }
  },

  confirmPendingPull: async () => {
    const plan = get().pendingPullPreflight;
    if (!plan) return;
    set({ pendingPullPreflight: null, pullError: null });
    await startPlanDownload(plan, set, get);
  },

  dismissPendingPull: () => set({ pendingPullPreflight: null }),

  pausePullLocalModel: async () => {
    await modelDownloader.pause();
  },

  resumePullLocalModel: async () => {
    await modelDownloader.resume();
  },

  cancelPullLocalModel: async () => {
    await modelDownloader.cancel();
    set({ activePull: null, pullError: null });
  },

  deleteLocalModelById: async (modelId) => {
    const target = get().localModels.find((m) => m.modelId === modelId);
    if (!target) return;
    await providerRegistry.onDevice.unload(modelId);
    await removeLocalModelFromDisk(target);
    const remaining = listLocalModels();
    const isCurrent = get().activeProvider === 'on-device' && get().activeModel === modelId;
    const nextModel = isCurrent ? (remaining[0]?.modelId ?? null) : get().activeModel;
    if (isCurrent && nextModel) {
      setSetting('lastActiveModel', nextModel);
    }
    set({
      localModels: remaining,
      loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
      activeModel: nextModel,
    });
  },

  attachLocalModelMmproj: async (modelId, mmprojUrl) => {
    const target = get().localModels.find((m) => m.modelId === modelId);
    if (!target || get().mmprojAttachTask) return false;

    const canAccelerateViaLan =
      get().connectionStatus === 'connected' && get().activeBridge?.channel === 'lan';

    set({
      mmprojAttachTask: { modelId, phase: 'downloading', ratio: 0 },
      mmprojAttachError: null,
    });

    try {
      await providerRegistry.onDevice.unload(modelId);
      await downloadCompanionMmproj(
        target,
        mmprojUrl,
        (phase, ratio) => {
          set({ mmprojAttachTask: { modelId, phase, ratio } });
        },
        canAccelerateViaLan
          ? (req) => bridgeClient.requestBlobTicket(req)
          : undefined,
      );
      set({
        localModels: listLocalModels(),
        loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
        mmprojAttachTask: null,
        mmprojAttachError: null,
      });
      return true;
    } catch (err) {
      set({
        mmprojAttachTask: null,
        mmprojAttachError: err instanceof Error ? err.message : '挂载 mmproj 失败',
      });
      return false;
    }
  },

  unloadLocalModel: async () => {
    await providerRegistry.onDevice.unload();
    set({
      loadedLocalModelId: null,
      onDeviceBackend: providerRegistry.onDevice.getActiveBackend(),
      androidGpuFallbackReason: providerRegistry.onDevice.getLastGpuFallbackReason(),
    });
  },

  selectModel: (provider, modelId) => {
    setSetting('lastActiveProvider', provider);
    setSetting('lastActiveModel', modelId);
    const activeConvId = get().activeConversationId;
    if (activeConvId) {
      updateConversation(activeConvId, {
        activeProvider: provider,
        activeModel: modelId,
      });
    }
    set({
      activeProvider: provider,
      activeModel: modelId,
      conversations: listConversations(),
      isModelPickerOpen: false,
    });
  },

  startNewChat: () => {
    get().abortStreaming();
    set({
      activeConversationId: null,
      messages: [],
      scrollToMessageId: null,
      draftSystemPrompt: null,
      draftTemperature: null,
      draftTopP: null,
      isDrawerOpen: false,
    });
  },

  selectConversation: (conversationId, focusMessageId = null) => {
    get().abortStreaming();
    const conv = get().conversations.find((c) => c.id === conversationId);
    const msgs = listMessages(conversationId);
    set({
      activeConversationId: conversationId,
      messages: msgs,
      scrollToMessageId: focusMessageId,
      draftSystemPrompt: null,
      draftTemperature: null,
      draftTopP: null,
      activeProvider: conv?.activeProvider ?? get().activeProvider,
      activeModel: conv?.activeModel ?? get().activeModel,
      isDrawerOpen: false,
    });
  },

  clearScrollToMessageId: () => set({ scrollToMessageId: null }),

  removeConversation: (conversationId) => {
    deleteConversation(conversationId);
    const remaining = listConversations();
    const isCurrent = get().activeConversationId === conversationId;
    set({
      conversations: remaining,
      activeConversationId: isCurrent ? null : get().activeConversationId,
      messages: isCurrent ? [] : get().messages,
    });
  },

  abortStreaming: () => {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
  },

  sendMessage: async (rawText, attachments = []) => {
    const trimmed = rawText.trim();
    if ((!trimmed && attachments.length === 0) || get().isStreaming) return;

    const imageBase64s = attachments
      .filter((a) => a.kind === 'image' && Boolean(a.base64))
      .map((a) => a.base64!);
    const fileAttachments = attachments.filter((a) => a.kind === 'file');

    // Display text in chat bubble (compact attachment tags + user prompt)
    const displayTags = attachments.map((a) =>
      a.kind === 'image' ? `[图片: ${a.name}]` : `[文件: ${a.name}]`,
    );
    const displayText = [displayTags.join(' '), trimmed].filter(Boolean).join('\n');

    // Model prompt text (embeds attached code/text files cleanly inside fenced blocks)
    const fileBlocks = fileAttachments
      .map((f) => {
        const body = (f.textContent ?? '').slice(0, 32_000);
        return `【附件文件：${f.name}】\n\`\`\`\n${body}\n\`\`\``;
      })
      .join('\n\n');
    const promptForModel = [fileBlocks, trimmed || (imageBase64s.length > 0 ? '请分析附带的图片内容。' : '')]
      .filter(Boolean)
      .join('\n\n');

    const text = displayText;

    const state = get();
    const providerKind = state.activeProvider;
    const model = state.activeModel;

    if (providerKind === 'remote-mac' && state.connectionStatus !== 'connected') {
      set({ isDiscoveryOpen: true });
      return;
    }
    if (!model) {
      set({ isModelPickerOpen: true });
      return;
    }

    const now = Date.now();
    let conversationId = state.activeConversationId;
    const activeConv = conversationId
      ? state.conversations.find((c) => c.id === conversationId)
      : null;

    const effectiveSystemPrompt =
      (activeConv?.systemPrompt !== undefined && activeConv?.systemPrompt !== null
        ? activeConv.systemPrompt
        : state.draftSystemPrompt !== null
          ? state.draftSystemPrompt
          : state.defaultSystemPrompt
      ).trim();
    const effectiveTemperature =
      activeConv?.temperature ?? state.draftTemperature ?? state.defaultTemperature;
    const effectiveTopP =
      activeConv?.topP ?? state.draftTopP ?? state.defaultTopP;

    if (!conversationId) {
      conversationId = Crypto.randomUUID();
      createConversation({
        id: conversationId,
        title: deriveTitle(trimmed || displayText),
        activeProvider: providerKind,
        activeModel: model,
        systemPrompt: state.draftSystemPrompt,
        temperature: state.draftTemperature,
        topP: state.draftTopP,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      updateConversation(conversationId, {
        activeProvider: providerKind,
        activeModel: model,
        updatedAt: now,
      });
    }

    const userMsg: MessageRecord = {
      id: Crypto.randomUUID(),
      conversationId,
      role: 'user',
      content: text,
      thinking: null,
      thoughtDurationMs: null,
      provider: null,
      model: null,
      tokensPerSecond: null,
      status: 'complete',
      createdAt: now,
    };
    insertMessage(userMsg);

    const assistantMsgId = Crypto.randomUUID();
    const assistantMsg: MessageRecord = {
      id: assistantMsgId,
      conversationId,
      role: 'assistant',
      content: '',
      thinking: null,
      thoughtDurationMs: null,
      provider: providerKind,
      model,
      tokensPerSecond: null,
      status: 'streaming',
      createdAt: now + 1,
    };
    insertMessage(assistantMsg);

    const historyForModel: CanonicalMessage[] = [
      ...(effectiveSystemPrompt
        ? [{ role: 'system' as const, content: effectiveSystemPrompt }]
        : []),
      ...state.messages
        .filter((m) => m.status !== 'error' && (m.content.trim().length > 0 || m.role === 'user'))
        .map((m) => ({ role: m.role, content: m.content })),
      {
        role: 'user',
        content: promptForModel,
        ...(imageBase64s.length > 0 ? { images: imageBase64s } : {}),
      },
    ];

    set({
      activeConversationId: conversationId,
      conversations: listConversations(),
      messages: [...state.messages, userMsg, assistantMsg],
      draftSystemPrompt: null,
      draftTemperature: null,
      draftTopP: null,
      isStreaming: true,
    });

    const controller = new AbortController();
    activeAbortController = controller;

    let accThinking = '';
    let accContent = '';
    let thinkingStartedAt: number | null = null;
    let thoughtDurationMs: number | null = null;
    let tokPerSec: number | null = null;
    let finalStatus: MessageRecord['status'] = 'complete';

    const updateAssistantInState = () => {
      set((prev) => ({
        messages: prev.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: accContent,
                thinking: accThinking || null,
                thoughtDurationMs,
                tokensPerSecond: tokPerSec,
                status: finalStatus === 'complete' && prev.isStreaming ? 'streaming' : finalStatus,
              }
            : m,
        ),
      }));
    };

    try {
      const provider = providerRegistry.get(providerKind);
      const stream = provider.chatStream({
        conversationId,
        model,
        messages: historyForModel,
        options: {
          numCtx: get().numCtx,
          temperature: effectiveTemperature,
          topP: effectiveTopP,
        },
        signal: controller.signal,
      });

      for await (const chunk of stream) {
        if (chunk.type === 'thinking_delta') {
          if (thinkingStartedAt === null) {
            thinkingStartedAt = Date.now();
          }
          accThinking += chunk.text;
          thoughtDurationMs = Math.max(100, Date.now() - thinkingStartedAt);
          updateAssistantInState();
        } else if (chunk.type === 'content_delta') {
          if (thinkingStartedAt !== null && accContent.length === 0) {
            thoughtDurationMs = Math.max(100, Date.now() - thinkingStartedAt);
          }
          accContent += chunk.text;
          updateAssistantInState();
        } else if (chunk.type === 'metrics') {
          tokPerSec = chunk.tokensPerSecond;
          updateAssistantInState();
        } else if (chunk.type === 'error') {
          finalStatus = 'error';
          if (!accContent) {
            accContent = chunk.message;
          }
          updateAssistantInState();
        } else if (chunk.type === 'done') {
          finalStatus = chunk.finishReason === 'abort' ? 'aborted' : 'complete';
        }
      }
    } catch (err) {
      finalStatus = controller.signal.aborted ? 'aborted' : 'error';
      if (!accContent && finalStatus === 'error') {
        accContent = err instanceof Error ? err.message : '推理请求失败';
      }
    } finally {
      activeAbortController = null;
      updateMessage(assistantMsgId, {
        content: accContent,
        thinking: accThinking || null,
        thoughtDurationMs,
        tokensPerSecond: tokPerSec,
        status: finalStatus,
      });
      updateConversation(conversationId, { updatedAt: Date.now() });

      set((prev) => ({
        isStreaming: false,
        loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
        onDeviceBackend: providerRegistry.onDevice.getActiveBackend(),
        androidGpuFallbackReason: providerRegistry.onDevice.getLastGpuFallbackReason(),
        conversations: listConversations(),
        messages: prev.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: accContent,
                thinking: accThinking || null,
                thoughtDurationMs,
                tokensPerSecond: tokPerSec,
                status: finalStatus,
              }
            : m,
        ),
      }));
    }
  },

  regenerateMessage: async (assistantMessageId) => {
    const state = get();
    if (state.isStreaming || !state.activeConversationId) return;

    const targetIdx = state.messages.findIndex(
      (m) => m.id === assistantMessageId && m.role === 'assistant',
    );
    if (targetIdx === -1) return;

    const providerKind = state.activeProvider;
    const model = state.activeModel;
    if (providerKind === 'remote-mac' && state.connectionStatus !== 'connected') {
      set({ isDiscoveryOpen: true });
      return;
    }
    if (!model) {
      set({ isModelPickerOpen: true });
      return;
    }

    const conversationId = state.activeConversationId;
    // Remove target assistant message and any subsequent messages so regeneration stays consistent
    const keptMessages = state.messages.slice(0, targetIdx);
    for (const removed of state.messages.slice(targetIdx)) {
      deleteMessage(removed.id);
    }

    const now = Date.now();
    const newAssistantId = Crypto.randomUUID();
    const newAssistantMsg: MessageRecord = {
      id: newAssistantId,
      conversationId,
      role: 'assistant',
      content: '',
      thinking: null,
      thoughtDurationMs: null,
      provider: providerKind,
      model,
      tokensPerSecond: null,
      status: 'streaming',
      createdAt: now,
    };
    insertMessage(newAssistantMsg);
    updateConversation(conversationId, {
      activeProvider: providerKind,
      activeModel: model,
      updatedAt: now,
    });

    const activeConv = state.conversations.find((c) => c.id === conversationId);
    const effectiveSystemPrompt = (
      activeConv?.systemPrompt !== undefined && activeConv?.systemPrompt !== null
        ? activeConv.systemPrompt
        : state.defaultSystemPrompt
    ).trim();
    const effectiveTemperature = activeConv?.temperature ?? state.defaultTemperature;
    const effectiveTopP = activeConv?.topP ?? state.defaultTopP;

    const historyForModel: CanonicalMessage[] = [
      ...(effectiveSystemPrompt
        ? [{ role: 'system' as const, content: effectiveSystemPrompt }]
        : []),
      ...keptMessages
        .filter((m) => m.status !== 'error' && (m.content.trim().length > 0 || m.role === 'user'))
        .map((m) => ({ role: m.role, content: m.content })),
    ];

    if (historyForModel.filter((m) => m.role !== 'system').length === 0) return;

    set({
      messages: [...keptMessages, newAssistantMsg],
      isStreaming: true,
    });

    const controller = new AbortController();
    activeAbortController = controller;

    let accThinking = '';
    let accContent = '';
    let thinkingStartedAt: number | null = null;
    let thoughtDurationMs: number | null = null;
    let tokPerSec: number | null = null;
    let finalStatus: MessageRecord['status'] = 'complete';

    const updateAssistantInState = () => {
      set((prev) => ({
        messages: prev.messages.map((m) =>
          m.id === newAssistantId
            ? {
                ...m,
                content: accContent,
                thinking: accThinking || null,
                thoughtDurationMs,
                tokensPerSecond: tokPerSec,
                status: finalStatus === 'complete' && prev.isStreaming ? 'streaming' : finalStatus,
              }
            : m,
        ),
      }));
    };

    try {
      const provider = providerRegistry.get(providerKind);
      const stream = provider.chatStream({
        conversationId,
        model,
        messages: historyForModel,
        options: {
          numCtx: get().numCtx,
          temperature: effectiveTemperature,
          topP: effectiveTopP,
        },
        signal: controller.signal,
      });

      for await (const chunk of stream) {
        if (chunk.type === 'thinking_delta') {
          if (thinkingStartedAt === null) {
            thinkingStartedAt = Date.now();
          }
          accThinking += chunk.text;
          thoughtDurationMs = Math.max(100, Date.now() - thinkingStartedAt);
          updateAssistantInState();
        } else if (chunk.type === 'content_delta') {
          if (thinkingStartedAt !== null && accContent.length === 0) {
            thoughtDurationMs = Math.max(100, Date.now() - thinkingStartedAt);
          }
          accContent += chunk.text;
          updateAssistantInState();
        } else if (chunk.type === 'metrics') {
          tokPerSec = chunk.tokensPerSecond;
          updateAssistantInState();
        } else if (chunk.type === 'error') {
          finalStatus = 'error';
          if (!accContent) {
            accContent = chunk.message;
          }
          updateAssistantInState();
        } else if (chunk.type === 'done') {
          finalStatus = chunk.finishReason === 'abort' ? 'aborted' : 'complete';
        }
      }
    } catch (err) {
      finalStatus = controller.signal.aborted ? 'aborted' : 'error';
      if (!accContent && finalStatus === 'error') {
        accContent = err instanceof Error ? err.message : '推理请求失败';
      }
    } finally {
      activeAbortController = null;
      updateMessage(newAssistantId, {
        content: accContent,
        thinking: accThinking || null,
        thoughtDurationMs,
        tokensPerSecond: tokPerSec,
        status: finalStatus,
      });
      updateConversation(conversationId, { updatedAt: Date.now() });

      set((prev) => ({
        isStreaming: false,
        loadedLocalModelId: providerRegistry.onDevice.getLoadedModelId(),
        onDeviceBackend: providerRegistry.onDevice.getActiveBackend(),
        androidGpuFallbackReason: providerRegistry.onDevice.getLastGpuFallbackReason(),
        conversations: listConversations(),
        messages: prev.messages.map((m) =>
          m.id === newAssistantId
            ? {
                ...m,
                content: accContent,
                thinking: accThinking || null,
                thoughtDurationMs,
                tokensPerSecond: tokPerSec,
                status: finalStatus,
              }
            : m,
        ),
      }));
    }
  },
}));
