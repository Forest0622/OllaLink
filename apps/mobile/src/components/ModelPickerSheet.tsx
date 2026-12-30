import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Device from 'expo-device';
import {
  AlertTriangle,
  Check,
  Download,
  Eye,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react-native';
import {
  evaluateOnDeviceModelFit,
  getDeviceOnDeviceSummary,
  type OnDeviceFitBadge,
  type OnDeviceFitTier,
  type ProviderKind,
} from '@ollalink/protocol';
import { formatDownloadSpeed, formatEtaSeconds } from '../registry/oci-client';
import { useAppStore } from '../state/useAppStore';
import { formatHostPlatformLabel, formatRemoteSegmentLabel } from '../theme/host';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII, formatBytes } from '../theme/tokens';
import { KeyboardAvoidContainer } from './KeyboardAvoidContainer';

const QUICK_ON_DEVICE_MODELS = [
  { id: 'qwen2.5:0.5b', approxBytes: 398_000_000, sizeLabel: '~398 MB' },
  { id: 'llama3.2:1b', approxBytes: 1_320_000_000, sizeLabel: '~1.3 GB' },
  { id: 'deepseek-r1:1.5b', approxBytes: 1_120_000_000, sizeLabel: '~1.1 GB' },
  { id: 'qwen3:1.7b', approxBytes: 1_400_000_000, sizeLabel: '~1.4 GB' },
  { id: 'moondream:latest', approxBytes: 1_740_000_000, sizeLabel: '~1.7 GB', vision: true },
  { id: 'qwen2.5:3b', approxBytes: 1_930_000_000, sizeLabel: '~1.9 GB' },
  { id: 'qwen3.5:4b', approxBytes: 2_700_000_000, sizeLabel: '~2.7 GB' },
  { id: 'qwen2.5:7b', approxBytes: 4_700_000_000, sizeLabel: '~4.7 GB' },
  { id: 'llama3.1:8b', approxBytes: 4_920_000_000, sizeLabel: '~4.9 GB' },
  { id: 'qwen2.5:14b', approxBytes: 9_000_000_000, sizeLabel: '~9.0 GB' },
] as const;

function FitBadge({
  tier,
  badge,
  borderColor,
  strongBorderColor,
  primaryColor,
  secondaryColor,
  mutedColor,
}: {
  tier: OnDeviceFitTier;
  badge: OnDeviceFitBadge;
  borderColor: string;
  strongBorderColor: string;
  primaryColor: string;
  secondaryColor: string;
  mutedColor: string;
}) {
  const textColor =
    tier === 'recommended' ? primaryColor : tier === 'tight' ? secondaryColor : mutedColor;
  const strokeColor = tier === 'recommended' ? strongBorderColor : borderColor;

  return (
    <View style={[styles.fitPill, { borderColor: strokeColor }]}>
      <Text style={[styles.fitPillText, { color: textColor }]}>{badge}</Text>
    </View>
  );
}

export function ModelPickerSheet() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const isOpen = useAppStore((s) => s.isModelPickerOpen);
  const setOpen = useAppStore((s) => s.setModelPickerOpen);
  const setDiscoveryOpen = useAppStore((s) => s.setDiscoveryOpen);

  const activeProvider = useAppStore((s) => s.activeProvider);
  const activeModel = useAppStore((s) => s.activeModel);
  const numCtx = useAppStore((s) => s.numCtx);
  const remoteModels = useAppStore((s) => s.remoteModels);
  const localModels = useAppStore((s) => s.localModels);
  const loadedLocalModelId = useAppStore((s) => s.loadedLocalModelId);
  const activePull = useAppStore((s) => s.activePull);
  const pendingPullPreflight = useAppStore((s) => s.pendingPullPreflight);
  const pullError = useAppStore((s) => s.pullError);
  const isResolvingPull = useAppStore((s) => s.isResolvingPull);
  const mmprojAttachTask = useAppStore((s) => s.mmprojAttachTask);
  const mmprojAttachError = useAppStore((s) => s.mmprojAttachError);
  const modelsLoading = useAppStore((s) => s.modelsLoading);
  const modelsError = useAppStore((s) => s.modelsError);
  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const activeBridge = useAppStore((s) => s.activeBridge);
  const unloadingRemoteModel = useAppStore((s) => s.unloadingRemoteModel);
  const remotePullTask = useAppStore((s) => s.remotePullTask);
  const remotePullError = useAppStore((s) => s.remotePullError);

  const refreshRemoteModels = useAppStore((s) => s.refreshRemoteModels);
  const unloadRemoteModel = useAppStore((s) => s.unloadRemoteModel);
  const pullRemoteModelOnMac = useAppStore((s) => s.pullRemoteModelOnMac);
  const cancelRemotePullOnMac = useAppStore((s) => s.cancelRemotePullOnMac);
  const requestPullLocalModel = useAppStore((s) => s.requestPullLocalModel);
  const confirmPendingPull = useAppStore((s) => s.confirmPendingPull);
  const dismissPendingPull = useAppStore((s) => s.dismissPendingPull);
  const pausePullLocalModel = useAppStore((s) => s.pausePullLocalModel);
  const resumePullLocalModel = useAppStore((s) => s.resumePullLocalModel);
  const cancelPullLocalModel = useAppStore((s) => s.cancelPullLocalModel);
  const deleteLocalModelById = useAppStore((s) => s.deleteLocalModelById);
  const attachLocalModelMmproj = useAppStore((s) => s.attachLocalModelMmproj);
  const selectModel = useAppStore((s) => s.selectModel);

  const [tab, setTab] = useState<ProviderKind>(activeProvider);
  const [query, setQuery] = useState('');
  const [mmprojTargetId, setMmprojTargetId] = useState<string | null>(null);
  const [mmprojUrlDraft, setMmprojUrlDraft] = useState('');
  const anim = useRef(new Animated.Value(0)).current;

  const totalDeviceMemoryBytes = Device.totalMemory ?? null;
  const deviceRamSummary = useMemo(
    () => getDeviceOnDeviceSummary(totalDeviceMemoryBytes),
    [totalDeviceMemoryBytes],
  );
  const liveInputFit = useMemo(() => {
    if (tab !== 'on-device') return null;
    const trimmed = query.trim();
    if (!trimmed) return null;
    return evaluateOnDeviceModelFit({
      modelInput: trimmed,
      totalDeviceMemoryBytes,
      numCtx: Math.min(numCtx, 4096),
    });
  }, [tab, query, totalDeviceMemoryBytes, numCtx]);

  useEffect(() => {
    if (isOpen) {
      setTab(activeProvider);
      setMmprojTargetId(null);
      setMmprojUrlDraft('');
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [isOpen, activeProvider, anim]);

  const filteredRemote = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return remoteModels;
    return remoteModels.filter((m) => m.id.toLowerCase().includes(q));
  }, [remoteModels, query]);

  const filteredLocal = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return localModels;
    return localModels.filter((m) => m.modelId.toLowerCase().includes(q));
  }, [localModels, query]);

  const availableSuggestions = useMemo(() => {
    const downloadedSet = new Set(localModels.map((m) => m.modelId));
    const q = query.trim().toLowerCase();
    return QUICK_ON_DEVICE_MODELS.filter(
      (item) =>
        !downloadedSet.has(item.id) &&
        (!q || item.id.toLowerCase().includes(q)),
    );
  }, [localModels, query]);

  const handlePullQuery = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (tab === 'remote-mac') {
      if (connectionStatus === 'connected' && !remotePullTask) {
        void pullRemoteModelOnMac(trimmed);
      }
      return;
    }
    if (isResolvingPull) return;
    void requestPullLocalModel(trimmed);
  };

  const confirmDeleteLocal = (modelId: string, sizeBytes: number) => {
    Alert.alert(
      '删除本地模型',
      `确定删除「${modelId}」（${formatBytes(sizeBytes)}）并释放手机存储空间吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => void deleteLocalModelById(modelId),
        },
      ],
    );
  };

  if (!isOpen) return null;

  const sheetTranslateY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [28, 0],
  });

  const pullPercent = activePull ? Math.round(activePull.progress * 100) : 0;
  const remoteTabLabel = formatRemoteSegmentLabel(activeBridge?.hostPlatform);
  const remoteHostName = activeBridge?.displayName ?? formatHostPlatformLabel(activeBridge?.hostPlatform);
  const pullPhaseLabel =
    activePull?.phase === 'verifying'
      ? '校验 SHA-256'
      : activePull?.phase === 'paused'
        ? '已暂停'
        : '下载中';

  return (
    <View style={styles.modalRoot}>
      <KeyboardAvoidContainer
        style={[styles.overlay, layout.isTablet && styles.overlayTablet]}
        deductBottomInset={false}
      >
        <Animated.View style={[styles.backdrop, { opacity: anim }]}>
          <Pressable
            style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.bg.backdrop }]}
            onPress={() => setOpen(false)}
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.sheet,
            layout.isTablet && {
              width: layout.sheetMaxWidth,
              borderRadius: 18,
              borderWidth: 1,
              maxHeight: '78%',
              minHeight: 360,
              paddingTop: 14,
            },
            {
              backgroundColor: colors.bg.surface,
              borderColor: colors.border.hairline,
              paddingBottom: layout.isTablet ? 16 : Math.max(insets.bottom, 16),
              opacity: anim,
              transform: [{ translateY: sheetTranslateY }],
            },
          ]}
        >
          {!layout.isTablet && (
            <View style={styles.handleWrap}>
              <View style={[styles.handle, { backgroundColor: colors.border.strong }]} />
            </View>
          )}

          {/* Dual Segmented Control: On-Device | Remote Mac */}
          <View
            style={[
              styles.segmentContainer,
              {
                backgroundColor: colors.bg.canvas,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            {(['on-device', 'remote-mac'] as const).map((kind) => {
              const selected = tab === kind;
              return (
                <Pressable
                  key={kind}
                  onPress={() => setTab(kind)}
                  style={[
                    styles.segmentBtn,
                    selected && { backgroundColor: colors.bg.surfaceElevated },
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      { color: selected ? colors.text.primary : colors.text.secondary },
                    ]}
                  >
                    {kind === 'on-device' ? '手机本地' : remoteTabLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Search / Pull input */}
          <View style={[styles.searchRow, { borderBottomColor: colors.border.hairline }]}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={
                tab === 'remote-mac'
                  ? '搜索或输入模型名让远程主机拉取（如 qwen2.5vl:7b）…'
                  : '输入模型名（如 qwen2.5:0.5b）或 HF 链接…'
              }
              placeholderTextColor={colors.text.muted}
              selectionColor={colors.text.primary}
              cursorColor={colors.text.primary}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              onSubmitEditing={handlePullQuery}
              style={[styles.searchInput, { color: colors.text.primary }]}
            />
            {tab === 'remote-mac' && connectionStatus === 'connected' ? (
              <View style={styles.remoteSearchActions}>
                {query.trim().length > 0 && !remoteModels.some((m) => m.id === query.trim()) ? (
                  <Pressable
                    onPress={handlePullQuery}
                    disabled={remotePullTask !== null}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.pullBtn,
                      {
                        backgroundColor:
                          remotePullTask !== null
                            ? colors.action.disabledBg
                            : colors.action.primaryBg,
                      },
                      pressed && { opacity: 0.78 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.pullBtnText,
                        {
                          color:
                            remotePullTask !== null
                              ? colors.action.disabledFg
                              : colors.action.primaryFg,
                        },
                      ]}
                    >
                      远程拉取
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => void refreshRemoteModels()}
                  hitSlop={10}
                  style={({ pressed }) => [pressed && { opacity: 0.5 }]}
                >
                  <RefreshCw size={15} strokeWidth={1.75} color={colors.text.secondary} />
                </Pressable>
              </View>
            ) : tab === 'on-device' && query.trim().length > 0 ? (
              <Pressable
                onPress={handlePullQuery}
                disabled={isResolvingPull || activePull !== null}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.pullBtn,
                  {
                    backgroundColor:
                      isResolvingPull || activePull !== null
                        ? colors.action.disabledBg
                        : colors.action.primaryBg,
                  },
                  pressed && { opacity: 0.78 },
                ]}
              >
                {isResolvingPull ? (
                  <ActivityIndicator size="small" color={colors.action.primaryFg} />
                ) : (
                  <Text
                    style={[
                      styles.pullBtnText,
                      {
                        color:
                          activePull !== null
                            ? colors.action.disabledFg
                            : colors.action.primaryFg,
                      },
                    ]}
                  >
                    拉取
                  </Text>
                )}
              </Pressable>
            ) : null}
          </View>

          {/* Real-time on-device RAM & quantization recommendation strip */}
          {tab === 'on-device' && (deviceRamSummary || liveInputFit) ? (
            <View style={[styles.ramStrip, { borderBottomColor: colors.border.hairline }]}>
              {liveInputFit ? (
                <View style={styles.liveFitRow}>
                  <FitBadge
                    tier={liveInputFit.tier}
                    badge={liveInputFit.badge}
                    borderColor={colors.border.hairline}
                    strongBorderColor={colors.border.strong}
                    primaryColor={colors.text.primary}
                    secondaryColor={colors.text.secondary}
                    mutedColor={colors.text.muted}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.liveFitText, { color: colors.text.secondary }]}
                  >
                    预估 {formatBytes(liveInputFit.estimatedSizeBytes)}
                    {liveInputFit.parsedQuantization ? ` (${liveInputFit.parsedQuantization})` : ''} ·{' '}
                    {liveInputFit.hint}
                  </Text>
                </View>
              ) : (
                <Text style={[styles.ramSummaryText, { color: colors.text.muted }]}>
                  {deviceRamSummary}
                </Text>
              )}
            </View>
          ) : null}

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
          >
            {tab === 'on-device' ? (
              <>
                {/* OOM Pre-flight Warning */}
                {pendingPullPreflight ? (
                  <View
                    style={[
                      styles.preflightCard,
                      {
                        backgroundColor: colors.bg.canvas,
                        borderColor: colors.border.strong,
                      },
                    ]}
                  >
                    <View style={styles.preflightHeader}>
                      <AlertTriangle size={15} strokeWidth={1.85} color={colors.status.dangerText} />
                      <Text style={[styles.preflightTitle, { color: colors.status.dangerText }]}>
                        内存占用预警 · {pendingPullPreflight.canonicalId}
                      </Text>
                    </View>
                    <Text style={[styles.preflightDesc, { color: colors.text.secondary }]}>
                      模型体积{' '}
                      {formatBytes(
                        pendingPullPreflight.sizeBytes + pendingPullPreflight.projectorSizeBytes,
                      )}
                      {pendingPullPreflight.projectorSizeBytes > 0 ? '（含视觉 mmproj）' : ''}
                      ，预估峰值内存约{' '}
                      {formatBytes(pendingPullPreflight.memory.estimatedPeakBytes)}
                      {pendingPullPreflight.memory.totalDeviceMemoryBytes
                        ? `（设备总内存 ${formatBytes(pendingPullPreflight.memory.totalDeviceMemoryBytes)}）`
                        : ''}
                      。在手机上运行可能触发系统内存回收闪退，建议选用更小量化档位或改走远程主机。
                    </Text>
                    <View style={styles.preflightActions}>
                      <Pressable
                        onPress={dismissPendingPull}
                        style={[
                          styles.secondaryPill,
                          { borderColor: colors.border.hairline },
                        ]}
                      >
                        <Text style={[styles.secondaryPillText, { color: colors.text.secondary }]}>
                          取消
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          dismissPendingPull();
                          setTab('remote-mac');
                        }}
                        style={[
                          styles.secondaryPill,
                          { borderColor: colors.border.hairline },
                        ]}
                      >
                        <Text style={[styles.secondaryPillText, { color: colors.text.primary }]}>
                          改用{remoteTabLabel}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => void confirmPendingPull()}
                        style={[
                          styles.primarySmallPill,
                          { backgroundColor: colors.action.primaryBg },
                        ]}
                      >
                        <Text style={[styles.primarySmallPillText, { color: colors.action.primaryFg }]}>
                          仍要下载
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {/* Pull Error */}
                {pullError ? (
                  <Text style={[styles.errorBanner, { color: colors.status.dangerText }]}>
                    {pullError}
                  </Text>
                ) : null}

                {/* Active Pull Progress Bar (2px monochrome inline bar per DESIGN_SYSTEM.md) */}
                {activePull ? (
                  <View
                    style={[
                      styles.pullProgressCard,
                      {
                        backgroundColor: colors.bg.canvas,
                        borderColor: colors.border.hairline,
                      },
                    ]}
                  >
                    <View style={styles.pullProgressTop}>
                      <View style={styles.modelLeft}>
                        <Text
                          numberOfLines={1}
                          style={[styles.modelName, { color: colors.text.primary }]}
                        >
                          {activePull.modelId}
                        </Text>
                      </View>
                      <View style={styles.pullControls}>
                        <Text style={[styles.pullMetaMono, { color: colors.text.secondary }]}>
                          {pullPhaseLabel} · {pullPercent}%
                        </Text>
                        {activePull.phase === 'downloading' ? (
                          <Pressable
                            onPress={() => void pausePullLocalModel()}
                            hitSlop={8}
                            accessibilityLabel="暂停下载"
                            style={({ pressed }) => [pressed && { opacity: 0.55 }]}
                          >
                            <Pause size={14} strokeWidth={1.85} color={colors.text.primary} />
                          </Pressable>
                        ) : activePull.phase === 'paused' ? (
                          <Pressable
                            onPress={() => void resumePullLocalModel()}
                            hitSlop={8}
                            accessibilityLabel="继续下载"
                            style={({ pressed }) => [pressed && { opacity: 0.55 }]}
                          >
                            <Play size={14} strokeWidth={1.85} color={colors.text.primary} />
                          </Pressable>
                        ) : null}
                        <Pressable
                          onPress={() => void cancelPullLocalModel()}
                          hitSlop={8}
                          accessibilityLabel="取消下载"
                          style={({ pressed }) => [pressed && { opacity: 0.55 }]}
                        >
                          <X size={15} strokeWidth={1.85} color={colors.text.secondary} />
                        </Pressable>
                      </View>
                    </View>

                    <View
                      style={[
                        styles.progressTrack,
                        { backgroundColor: colors.border.hairline },
                      ]}
                    >
                      <View
                        style={[
                          styles.progressFill,
                          {
                            backgroundColor: colors.text.primary,
                            width: `${Math.max(2, pullPercent)}%`,
                          },
                        ]}
                      />
                    </View>

                    {activePull.totalBytes > 0 && (
                      <View style={styles.pullTelemetryRow}>
                        <Text style={[styles.pullBytesMono, { color: colors.text.muted }]}>
                          {formatBytes(activePull.downloadedBytes)} / {formatBytes(activePull.totalBytes)}
                          {activePull.phase === 'downloading' && activePull.speedBytesPerSec > 0
                            ? ` · ${formatDownloadSpeed(activePull.speedBytesPerSec)}`
                            : ''}
                          {activePull.phase === 'downloading' && activePull.etaSeconds !== null
                            ? ` · ${formatEtaSeconds(activePull.etaSeconds)}`
                            : ''}
                        </Text>
                        <Text style={[styles.pullRouteTag, { color: colors.text.secondary }]}>
                          {activePull.routeLabel}
                        </Text>
                      </View>
                    )}
                  </View>
                ) : null}

                {/* Downloaded Local Models */}
                {filteredLocal.length > 0 && (
                  <View style={styles.groupBlock}>
                    <Text style={[styles.groupHeader, { color: colors.text.muted }]}>
                      已下载（离线可用）
                    </Text>
                    {filteredLocal.map((model) => {
                      const isActive =
                        activeProvider === 'on-device' && activeModel === model.modelId;
                      const isLoaded = loadedLocalModelId === model.modelId;
                      const totalModelBytes = model.sizeBytes + (model.mmprojSizeBytes ?? 0);
                      const isEditingMmproj = mmprojTargetId === model.modelId;
                      const isAttachingThis = mmprojAttachTask?.modelId === model.modelId;
                      return (
                        <View key={model.modelId}>
                          <Pressable
                            onPress={() => selectModel('on-device', model.modelId)}
                            onLongPress={() => confirmDeleteLocal(model.modelId, totalModelBytes)}
                            style={({ pressed }) => [
                              styles.modelRow,
                              isActive && { backgroundColor: colors.bg.surfaceElevated },
                              pressed && { opacity: 0.7 },
                            ]}
                          >
                            <View style={styles.modelLeft}>
                              <Text
                                numberOfLines={1}
                                style={[styles.modelName, { color: colors.text.primary }]}
                              >
                                {model.modelId}
                              </Text>
                              {model.mmprojPath ? (
                                <View
                                  style={[
                                    styles.fitPill,
                                    { borderColor: colors.border.strong },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.fitPillText,
                                      { color: colors.text.primary },
                                    ]}
                                  >
                                    Vision
                                  </Text>
                                </View>
                              ) : null}
                              {isLoaded && (
                                <Text style={[styles.ramTag, { color: colors.text.muted }]}>
                                  内存中
                                </Text>
                              )}
                            </View>

                            <View style={styles.modelRight}>
                              <Text style={[styles.modelSize, { color: colors.text.secondary }]}>
                                {formatBytes(totalModelBytes)}
                              </Text>
                              {!model.mmprojPath && (
                                <Pressable
                                  onPress={() => {
                                    setMmprojTargetId(isEditingMmproj ? null : model.modelId);
                                    setMmprojUrlDraft('');
                                  }}
                                  hitSlop={8}
                                  accessibilityLabel="挂载视觉 mmproj"
                                  style={({ pressed }) => [pressed && { opacity: 0.5 }]}
                                >
                                  <Eye
                                    size={13.5}
                                    strokeWidth={1.75}
                                    color={isEditingMmproj ? colors.text.primary : colors.text.muted}
                                  />
                                </Pressable>
                              )}
                              {isActive ? (
                                <Check size={15} strokeWidth={2} color={colors.text.primary} />
                              ) : (
                                <Pressable
                                  onPress={() => confirmDeleteLocal(model.modelId, totalModelBytes)}
                                  hitSlop={8}
                                  accessibilityLabel="删除本地模型"
                                  style={({ pressed }) => [pressed && { opacity: 0.5 }]}
                                >
                                  <Trash2 size={13.5} strokeWidth={1.75} color={colors.text.muted} />
                                </Pressable>
                              )}
                            </View>
                          </Pressable>

                          {isEditingMmproj ? (
                            <View
                              style={[
                                styles.mmprojBox,
                                {
                                  backgroundColor: colors.bg.canvas,
                                  borderColor: colors.border.hairline,
                                },
                              ]}
                            >
                              <Text style={[styles.mmprojHint, { color: colors.text.secondary }]}>
                                为该模型挂载配套 Hugging Face 视觉投影权重（mmproj-*.gguf），即可离线识图：
                              </Text>
                              <View style={styles.mmprojInputRow}>
                                <TextInput
                                  value={mmprojUrlDraft}
                                  onChangeText={setMmprojUrlDraft}
                                  placeholder="https://huggingface.co/.../mmproj-model-f16.gguf"
                                  placeholderTextColor={colors.text.muted}
                                  selectionColor={colors.text.primary}
                                  cursorColor={colors.text.primary}
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                  style={[
                                    styles.mmprojInput,
                                    {
                                      color: colors.text.primary,
                                      borderColor: colors.border.hairline,
                                    },
                                  ]}
                                />
                                <Pressable
                                  disabled={!mmprojUrlDraft.trim() || Boolean(mmprojAttachTask)}
                                  onPress={() => {
                                    void attachLocalModelMmproj(
                                      model.modelId,
                                      mmprojUrlDraft.trim(),
                                    ).then((ok) => {
                                      if (ok) {
                                        setMmprojTargetId(null);
                                        setMmprojUrlDraft('');
                                      }
                                    });
                                  }}
                                  style={[
                                    styles.pullBtn,
                                    {
                                      backgroundColor:
                                        !mmprojUrlDraft.trim() || Boolean(mmprojAttachTask)
                                          ? colors.action.disabledBg
                                          : colors.action.primaryBg,
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.pullBtnText,
                                      {
                                        color:
                                          !mmprojUrlDraft.trim() || Boolean(mmprojAttachTask)
                                            ? colors.action.disabledFg
                                            : colors.action.primaryFg,
                                      },
                                    ]}
                                  >
                                    {isAttachingThis
                                      ? `${Math.round((mmprojAttachTask?.ratio ?? 0) * 100)}%`
                                      : '挂载'}
                                  </Text>
                                </Pressable>
                              </View>
                              {mmprojAttachError ? (
                                <Text
                                  style={[styles.mmprojErr, { color: colors.status.dangerText }]}
                                >
                                  {mmprojAttachError}
                                </Text>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                )}

                {/* Quick-Pull Suggestions (supports Mac LAN acceleration + registry.ollama.ai) */}
                {availableSuggestions.length > 0 && (
                  <View style={styles.groupBlock}>
                    <Text style={[styles.groupHeader, { color: colors.text.muted }]}>
                      {connectionStatus === 'connected' && activeBridge?.channel === 'lan'
                        ? `可拉取模型（已连 ${remoteHostName} · 自动启用局域网加速）`
                        : '可直连拉取（支持任意 Ollama 模型名或 HF GGUF 链接）'}
                    </Text>
                    {availableSuggestions.map((item) => {
                      const busy = isResolvingPull || activePull !== null;
                      const fit = evaluateOnDeviceModelFit({
                        modelInput: item.id,
                        sizeBytes: item.approxBytes,
                        totalDeviceMemoryBytes,
                        numCtx: Math.min(numCtx, 4096),
                      });
                      const isVisionItem = 'vision' in item && item.vision;
                      return (
                        <Pressable
                          key={item.id}
                          disabled={busy}
                          onPress={() => void requestPullLocalModel(item.id)}
                          style={({ pressed }) => [
                            styles.modelRow,
                            busy && { opacity: 0.45 },
                            pressed && { opacity: 0.7 },
                          ]}
                        >
                          <View style={styles.modelLeft}>
                            <Text
                              numberOfLines={1}
                              style={[styles.modelName, { color: colors.text.primary }]}
                            >
                              {item.id}
                            </Text>
                            {isVisionItem ? (
                              <View style={[styles.fitPill, { borderColor: colors.border.strong }]}>
                                <Text style={[styles.fitPillText, { color: colors.text.primary }]}>
                                  Vision
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <View style={styles.modelRight}>
                            <Text style={[styles.modelSize, { color: colors.text.muted }]}>
                              {item.sizeLabel}
                            </Text>
                            {fit ? (
                              <FitBadge
                                tier={fit.tier}
                                badge={fit.badge}
                                borderColor={colors.border.hairline}
                                strongBorderColor={colors.border.strong}
                                primaryColor={colors.text.primary}
                                secondaryColor={colors.text.secondary}
                                mutedColor={colors.text.muted}
                              />
                            ) : null}
                            <Download size={14} strokeWidth={1.75} color={colors.text.secondary} />
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </>
            ) : connectionStatus !== 'connected' ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptyTitle, { color: colors.text.primary }]}>
                  尚未连接远程主机
                </Text>
                <Text style={[styles.emptySub, { color: colors.text.secondary }]}>
                  请连接您的桌面主机（macOS / Windows / Linux），以获取并调用本机 Ollama 模型。
                </Text>
                <Pressable
                  onPress={() => {
                    setOpen(false);
                    setDiscoveryOpen(true);
                  }}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    { backgroundColor: colors.action.primaryBg },
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Text style={[styles.primaryBtnText, { color: colors.action.primaryFg }]}>
                    连接远程主机
                  </Text>
                </Pressable>
              </View>
            ) : modelsLoading && remoteModels.length === 0 ? (
              <View style={styles.emptyState}>
                <ActivityIndicator color={colors.text.secondary} />
              </View>
            ) : modelsError ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptySub, { color: colors.status.dangerText }]}>
                  {modelsError}
                </Text>
              </View>
            ) : filteredRemote.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptySub, { color: colors.text.secondary }]}>
                  {remoteModels.length === 0
                    ? `${remoteHostName} 上暂未检测到 Ollama 模型，请在主机终端执行 ollama pull qwen3.5:4b 拉取模型。`
                    : '未找到匹配的模型。'}
                </Text>
              </View>
            ) : (
              <>
                {remotePullError ? (
                  <Text style={[styles.errorBanner, { color: colors.status.dangerText }]}>
                    {remotePullError}
                  </Text>
                ) : null}

                {remotePullTask ? (
                  <View
                    style={[
                      styles.pullProgressCard,
                      {
                        backgroundColor: colors.bg.canvas,
                        borderColor: colors.border.hairline,
                      },
                    ]}
                  >
                    <View style={styles.pullProgressTop}>
                      <View style={styles.modelLeft}>
                        <Text
                          numberOfLines={1}
                          style={[styles.modelName, { color: colors.text.primary }]}
                        >
                          {remotePullTask.model}
                        </Text>
                      </View>
                      <View style={styles.pullControls}>
                        <Text style={[styles.pullMetaMono, { color: colors.text.secondary }]}>
                          {remotePullTask.total && remotePullTask.completed
                            ? `${Math.round((remotePullTask.completed / remotePullTask.total) * 100)}%`
                            : remotePullTask.status}
                        </Text>
                        <Pressable
                          onPress={cancelRemotePullOnMac}
                          hitSlop={8}
                          accessibilityLabel="取消远程拉取"
                          style={({ pressed }) => [pressed && { opacity: 0.55 }]}
                        >
                          <X size={15} strokeWidth={1.85} color={colors.text.secondary} />
                        </Pressable>
                      </View>
                    </View>
                    <View
                      style={[
                        styles.progressTrack,
                        { backgroundColor: colors.border.hairline },
                      ]}
                    >
                      <View
                        style={[
                          styles.progressFill,
                          {
                            backgroundColor: colors.text.primary,
                            width: `${
                              remotePullTask.total && remotePullTask.completed
                                ? Math.max(
                                    3,
                                    Math.min(
                                      100,
                                      Math.round(
                                        (remotePullTask.completed / remotePullTask.total) * 100,
                                      ),
                                    ),
                                  )
                                : 15
                            }%`,
                          },
                        ]}
                      />
                    </View>
                    <Text style={[styles.pullBytesMono, { color: colors.text.muted }]}>
                      {remoteHostName} 拉取 · {remotePullTask.status}
                      {remotePullTask.total && remotePullTask.completed
                        ? ` (${formatBytes(remotePullTask.completed)} / ${formatBytes(remotePullTask.total)})`
                        : ''}
                    </Text>
                  </View>
                ) : null}

                {filteredRemote.map((model) => {
                  const isActive =
                    activeProvider === 'remote-mac' && activeModel === model.id;
                  const isUnloading = unloadingRemoteModel === model.id;
                  return (
                    <Pressable
                      key={model.id}
                      onPress={() => selectModel('remote-mac', model.id)}
                      style={({ pressed }) => [
                        styles.modelRow,
                        isActive && { backgroundColor: colors.bg.surfaceElevated },
                        pressed && { opacity: 0.7 },
                      ]}
                    >
                      <View style={styles.modelLeft}>
                        <Text
                          numberOfLines={1}
                          style={[styles.modelName, { color: colors.text.primary }]}
                        >
                          {model.id}
                        </Text>
                        {model.isLoadedInMemory && (
                          <Pressable
                            onPress={() => void unloadRemoteModel(model.id)}
                            disabled={isUnloading}
                            hitSlop={6}
                            style={({ pressed }) => [
                              styles.unloadPill,
                              { borderColor: colors.border.hairline },
                              pressed && { opacity: 0.55 },
                            ]}
                          >
                            <Text style={[styles.ramTag, { color: colors.text.secondary }]}>
                              {isUnloading ? '释放中…' : '内存中 · 释放'}
                            </Text>
                          </Pressable>
                        )}
                      </View>

                      <View style={styles.modelRight}>
                        {model.sizeBytes ? (
                          <Text style={[styles.modelSize, { color: colors.text.secondary }]}>
                            {formatBytes(model.sizeBytes)}
                          </Text>
                        ) : null}
                        {isActive && (
                          <Check size={15} strokeWidth={2} color={colors.text.primary} />
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </>
            )}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidContainer>
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 30,
    elevation: 30,
  },
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  overlayTablet: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    borderTopLeftRadius: RADII.sheet,
    borderTopRightRadius: RADII.sheet,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    maxHeight: '76%',
    minHeight: '50%',
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 10,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  segmentContainer: {
    flexDirection: 'row',
    marginHorizontal: 16,
    padding: 3,
    borderRadius: 10,
    borderWidth: 1,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 7,
    alignItems: 'center',
  },
  segmentText: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
    marginTop: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontFamily: FONTS.sans,
    fontSize: 14,
    paddingVertical: 4,
  },
  ramStrip: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  ramSummaryText: {
    fontFamily: FONTS.mono,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  liveFitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  liveFitText: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
    flex: 1,
  },
  fitPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fitPillText: {
    fontFamily: FONTS.mono,
    fontSize: 10,
    letterSpacing: -0.2,
    fontVariant: ['tabular-nums'],
  },
  mmprojBox: {
    marginHorizontal: 8,
    marginBottom: 6,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    gap: 8,
  },
  mmprojHint: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
    lineHeight: 16.5,
  },
  mmprojInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  mmprojInput: {
    flex: 1,
    fontFamily: FONTS.mono,
    fontSize: 11.5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  mmprojErr: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
  },
  remoteSearchActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  unloadPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pullBtn: {
    paddingHorizontal: 12,
    height: 28,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 52,
  },
  pullBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    fontWeight: '600',
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 6,
  },
  groupBlock: {
    marginTop: 4,
    gap: 2,
  },
  groupHeader: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
    fontWeight: '500',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderRadius: 10,
  },
  modelLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    marginRight: 10,
  },
  modelName: {
    fontFamily: FONTS.monoMedium,
    fontSize: 13.5,
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  ramTag: {
    fontFamily: FONTS.sans,
    fontSize: 11,
  },
  modelRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  modelSize: {
    fontFamily: FONTS.mono,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  suggestionHint: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
  },
  pullProgressCard: {
    borderRadius: RADII.card,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 8,
    marginBottom: 4,
  },
  pullProgressTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  pullControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  pullMetaMono: {
    fontFamily: FONTS.mono,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 2,
    borderRadius: 1,
    overflow: 'hidden',
    width: '100%',
  },
  progressFill: {
    height: 2,
    borderRadius: 1,
  },
  pullTelemetryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  pullBytesMono: {
    fontFamily: FONTS.mono,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  pullRouteTag: {
    fontFamily: FONTS.sans,
    fontSize: 11,
    fontWeight: '500',
  },
  preflightCard: {
    borderRadius: RADII.card,
    borderWidth: 1,
    padding: 13,
    gap: 8,
    marginBottom: 6,
  },
  preflightHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  preflightTitle: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '600',
    flex: 1,
  },
  preflightDesc: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    lineHeight: 18,
  },
  preflightActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 2,
  },
  secondaryPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  secondaryPillText: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    fontWeight: '500',
  },
  primarySmallPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  primarySmallPillText: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    fontWeight: '600',
  },
  errorBanner: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    lineHeight: 18,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  emptyState: {
    paddingHorizontal: 20,
    paddingVertical: 28,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: {
    fontFamily: FONTS.sans,
    fontSize: 15,
    fontWeight: '600',
  },
  emptySub: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
  },
  primaryBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: RADII.pill,
  },
  primaryBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 14,
    fontWeight: '600',
  },
});
