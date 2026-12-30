import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Cpu,
  Globe,
  HardDrive,
  Info,
  Laptop,
  Monitor,
  RefreshCw,
  Server,
  SlidersHorizontal,
  SunMoon,
  X,
} from 'lucide-react-native';
import type { HostPlatform } from '@ollalink/protocol';
import { useAppStore } from '../state/useAppStore';
import { formatHostPlatformLabel } from '../theme/host';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import {
  CONTEXT_LENGTH_STEPS,
  FONTS,
  RADII,
  TEMPERATURE_STEPS,
  TOP_P_STEPS,
  formatBytes,
  formatContextLabel,
  type ThemePreference,
} from '../theme/tokens';

function HostPlatformIcon({
  platform,
  color,
  size = 17,
}: {
  platform?: HostPlatform | null;
  color: string;
  size?: number;
}) {
  if (platform === 'windows') {
    return <Monitor size={size} strokeWidth={1.75} color={color} />;
  }
  if (platform === 'linux') {
    return <Server size={size} strokeWidth={1.75} color={color} />;
  }
  return <Laptop size={size} strokeWidth={1.75} color={color} />;
}

export function SettingsModal() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const setOpen = useAppStore((s) => s.setSettingsOpen);

  const themePreference = useAppStore((s) => s.themePreference);
  const setThemePreference = useAppStore((s) => s.setThemePreference);
  const numCtx = useAppStore((s) => s.numCtx);
  const setNumCtx = useAppStore((s) => s.setNumCtx);
  const defaultSystemPrompt = useAppStore((s) => s.defaultSystemPrompt);
  const setDefaultSystemPrompt = useAppStore((s) => s.setDefaultSystemPrompt);
  const defaultTemperature = useAppStore((s) => s.defaultTemperature);
  const setDefaultTemperature = useAppStore((s) => s.setDefaultTemperature);
  const defaultTopP = useAppStore((s) => s.defaultTopP);
  const setDefaultTopP = useAppStore((s) => s.setDefaultTopP);
  const relayUrl = useAppStore((s) => s.relayUrl);
  const setRelayUrl = useAppStore((s) => s.setRelayUrl);
  const registryMirrorUrl = useAppStore((s) => s.registryMirrorUrl);
  const setRegistryMirrorUrl = useAppStore((s) => s.setRegistryMirrorUrl);
  const pairedBridges = useAppStore((s) => s.pairedBridges);
  const activeBridge = useAppStore((s) => s.activeBridge);
  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const macSystemStatus = useAppStore((s) => s.macSystemStatus);
  const macStatusLoading = useAppStore((s) => s.macStatusLoading);
  const unloadingRemoteModel = useAppStore((s) => s.unloadingRemoteModel);
  const refreshMacSystemStatus = useAppStore((s) => s.refreshMacSystemStatus);
  const unloadRemoteModel = useAppStore((s) => s.unloadRemoteModel);
  const unpairBridge = useAppStore((s) => s.unpairBridge);
  const localModels = useAppStore((s) => s.localModels);
  const loadedLocalModelId = useAppStore((s) => s.loadedLocalModelId);
  const androidGpuAcceleration = useAppStore((s) => s.androidGpuAcceleration);
  const onDeviceBackend = useAppStore((s) => s.onDeviceBackend);
  const androidGpuFallbackReason = useAppStore((s) => s.androidGpuFallbackReason);
  const setAndroidGpuAcceleration = useAppStore((s) => s.setAndroidGpuAcceleration);
  const deleteLocalModelById = useAppStore((s) => s.deleteLocalModelById);
  const unloadLocalModel = useAppStore((s) => s.unloadLocalModel);
  const anim = useRef(new Animated.Value(0)).current;

  const [relayDraft, setRelayDraft] = useState(relayUrl);
  const [mirrorDraft, setMirrorDraft] = useState(registryMirrorUrl);
  const [networkSavedNotice, setNetworkSavedNotice] = useState(false);

  const totalLocalBytes = localModels.reduce(
    (sum, m) => sum + m.sizeBytes + (m.mmprojSizeBytes ?? 0),
    0,
  );

  const confirmDeleteModel = (modelId: string, sizeBytes: number) => {
    Alert.alert(
      '删除本地模型',
      `确定删除「${modelId}」（${formatBytes(sizeBytes)}）并释放手机存储吗？`,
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

  useEffect(() => {
    if (isOpen) {
      setRelayDraft(relayUrl);
      setMirrorDraft(registryMirrorUrl);
      setNetworkSavedNotice(false);
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [isOpen, relayUrl, registryMirrorUrl, anim]);

  const handleSaveNetworkSettings = () => {
    setRelayUrl(relayDraft);
    setRegistryMirrorUrl(mirrorDraft);
    setNetworkSavedNotice(true);
    setTimeout(() => setNetworkSavedNotice(false), 2000);
  };

  if (!isOpen) return null;

  const confirmUnpair = (bridgeId: string, name: string) => {
    const keystoreLabel = Platform.OS === 'ios' ? '钥匙串' : '系统安全存储';
    Alert.alert(
      '解除配对',
      `确定移除「${name}」并删除${keystoreLabel}中的配对密钥吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '解除配对',
          style: 'destructive',
          onPress: () => void unpairBridge(bridgeId),
        },
      ],
    );
  };

  const pageTranslateY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [24, 0],
  });

  return (
    <View style={[styles.modalRoot, layout.isTablet && styles.tabletOverlay]}>
      {layout.isTablet && (
        <Animated.View style={[StyleSheet.absoluteFillObject, { opacity: anim }]}>
          <Pressable
            style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.bg.backdrop }]}
            onPress={() => setOpen(false)}
          />
        </Animated.View>
      )}
      <Animated.View
        style={[
          layout.isTablet ? styles.tabletCard : styles.phoneRoot,
          {
            backgroundColor: colors.bg.canvas,
            borderColor: colors.border.hairline,
            ...(layout.isTablet
              ? { width: layout.settingsMaxWidth, maxHeight: '86%' }
              : { paddingTop: insets.top, paddingBottom: insets.bottom }),
            opacity: anim,
            transform: [{ translateY: pageTranslateY }],
          },
        ]}
      >
        <View style={styles.container}>
        <View style={[styles.header, { borderBottomColor: colors.border.hairline }]}>
          <Text style={[styles.title, { color: colors.text.primary }]}>设置</Text>
          <Pressable
            onPress={() => setOpen(false)}
            hitSlop={12}
            style={({ pressed }) => [pressed && { opacity: 0.55 }]}
          >
            <X size={20} strokeWidth={1.75} color={colors.text.primary} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {/* Appearance */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            外观
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            <View style={styles.rowHeader}>
              <SunMoon size={17} strokeWidth={1.75} color={colors.text.secondary} />
              <Text style={[styles.rowTitle, { color: colors.text.primary }]}>主题</Text>
            </View>
            <View
              style={[
                styles.segmentRow,
                {
                  backgroundColor: colors.bg.canvas,
                  borderColor: colors.border.hairline,
                },
              ]}
            >
              {(['system', 'light', 'dark'] as ThemePreference[]).map((pref) => {
                const selected = themePreference === pref;
                return (
                  <Pressable
                    key={pref}
                    onPress={() => setThemePreference(pref)}
                    style={[
                      styles.segmentItem,
                      selected && { backgroundColor: colors.bg.surfaceElevated },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentLabel,
                        { color: selected ? colors.text.primary : colors.text.secondary },
                      ]}
                    >
                      {pref === 'system' ? '跟随系统' : pref === 'light' ? '浅色' : '深色'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Context Length (Matches Ollama Desktop stepped selector) */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            推理参数
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            <View style={styles.rowHeader}>
              <SlidersHorizontal size={17} strokeWidth={1.75} color={colors.text.secondary} />
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  上下文长度
                </Text>
                <Text style={[styles.monoValue, { color: colors.text.secondary }]}>
                  {formatContextLabel(numCtx)}
                </Text>
              </View>
            </View>
            <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
              决定模型在生成回复时能够记忆的对话上下文窗口大小。
            </Text>

            <View style={styles.stepsTrackWrap}>
              <View
                style={[styles.stepsTrack, { backgroundColor: colors.border.hairline }]}
              />
              <View style={styles.stepsRow}>
                {CONTEXT_LENGTH_STEPS.map((step) => {
                  const selected = numCtx === step;
                  return (
                    <Pressable
                      key={step}
                      onPress={() => setNumCtx(step)}
                      hitSlop={8}
                      style={styles.stepItem}
                    >
                      <View
                        style={[
                          styles.stepDot,
                          {
                            backgroundColor: selected
                              ? colors.action.primaryBg
                              : colors.border.strong,
                            width: selected ? 14 : 7,
                            height: selected ? 14 : 7,
                            borderRadius: selected ? 7 : 3.5,
                          },
                        ]}
                      />
                      <Text
                        style={[
                          styles.stepLabel,
                          {
                            color: selected ? colors.text.primary : colors.text.muted,
                            fontWeight: selected ? '600' : '400',
                          },
                        ]}
                      >
                        {formatContextLabel(step)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View
              style={{
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.border.hairline,
                marginTop: 6,
                paddingTop: 12,
                gap: 8,
              }}
            >
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  温度（Temperature）
                </Text>
                <Text style={[styles.monoValue, { color: colors.text.secondary }]}>
                  {defaultTemperature.toFixed(1)}
                </Text>
              </View>
              <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
                数值越低回答越严谨确定，数值越高发散与创造性越强。
              </Text>
              <View style={styles.stepsTrackWrap}>
                <View
                  style={[styles.stepsTrack, { backgroundColor: colors.border.hairline }]}
                />
                <View style={styles.stepsRow}>
                  {TEMPERATURE_STEPS.map((step) => {
                    const selected = Math.abs(defaultTemperature - step) < 0.05;
                    return (
                      <Pressable
                        key={step}
                        onPress={() => setDefaultTemperature(step)}
                        hitSlop={8}
                        style={styles.stepItem}
                      >
                        <View
                          style={[
                            styles.stepDot,
                            {
                              backgroundColor: selected
                                ? colors.action.primaryBg
                                : colors.border.strong,
                              width: selected ? 14 : 7,
                              height: selected ? 14 : 7,
                              borderRadius: selected ? 7 : 3.5,
                            },
                          ]}
                        />
                        <Text
                          style={[
                            styles.stepLabel,
                            {
                              color: selected ? colors.text.primary : colors.text.muted,
                              fontWeight: selected ? '600' : '400',
                            },
                          ]}
                        >
                          {step.toFixed(1)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>

            <View
              style={{
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.border.hairline,
                marginTop: 6,
                paddingTop: 12,
                gap: 8,
              }}
            >
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  核采样（Top-P）
                </Text>
                <Text style={[styles.monoValue, { color: colors.text.secondary }]}>
                  {defaultTopP.toFixed(2)}
                </Text>
              </View>
              <View style={styles.stepsTrackWrap}>
                <View
                  style={[styles.stepsTrack, { backgroundColor: colors.border.hairline }]}
                />
                <View style={styles.stepsRow}>
                  {TOP_P_STEPS.map((step) => {
                    const selected = Math.abs(defaultTopP - step) < 0.02;
                    return (
                      <Pressable
                        key={step}
                        onPress={() => setDefaultTopP(step)}
                        hitSlop={8}
                        style={styles.stepItem}
                      >
                        <View
                          style={[
                            styles.stepDot,
                            {
                              backgroundColor: selected
                                ? colors.action.primaryBg
                                : colors.border.strong,
                              width: selected ? 14 : 7,
                              height: selected ? 14 : 7,
                              borderRadius: selected ? 7 : 3.5,
                            },
                          ]}
                        />
                        <Text
                          style={[
                            styles.stepLabel,
                            {
                              color: selected ? colors.text.primary : colors.text.muted,
                              fontWeight: selected ? '600' : '400',
                            },
                          ]}
                        >
                          {step.toFixed(2)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>

            <View
              style={{
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.border.hairline,
                marginTop: 6,
                paddingTop: 12,
                gap: 8,
              }}
            >
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  默认 System Prompt
                </Text>
                {defaultSystemPrompt.trim().length > 0 ? (
                  <Pressable
                    onPress={() => setDefaultSystemPrompt('')}
                    hitSlop={8}
                    style={({ pressed }) => [pressed && { opacity: 0.6 }]}
                  >
                    <Text style={[styles.monoValue, { color: colors.text.muted }]}>清空</Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
                作用于全部新对话（可在顶栏参数入口按单次对话覆盖），端侧与远程主机统一生效。
              </Text>
              <TextInput
                value={defaultSystemPrompt}
                onChangeText={setDefaultSystemPrompt}
                placeholder="例如：请始终使用简洁、准确的中文技术表达回答问题。"
                placeholderTextColor={colors.text.muted}
                selectionColor={colors.text.primary}
                cursorColor={colors.text.primary}
                multiline
                maxLength={4000}
                style={[
                  styles.urlInput,
                  {
                    minHeight: 74,
                    maxHeight: 136,
                    textAlignVertical: 'top',
                    fontFamily: FONTS.sans,
                    color: colors.text.primary,
                    backgroundColor: colors.bg.canvas,
                    borderColor: colors.border.hairline,
                  },
                ]}
              />
            </View>
          </View>

          {/* Remote Host Compute & VRAM Management (Phase 4) */}
          {connectionStatus === 'connected' && activeBridge ? (
            <>
              <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
                远程主机算力与显存
              </Text>
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: colors.bg.surface,
                    borderColor: colors.border.hairline,
                  },
                ]}
              >
                <View style={styles.rowHeader}>
                  <Cpu size={17} strokeWidth={1.75} color={colors.text.secondary} />
                  <View style={styles.rowTitleGroup}>
                    <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                      {activeBridge.displayName}
                    </Text>
                    <Pressable
                      onPress={() => void refreshMacSystemStatus()}
                      hitSlop={10}
                      disabled={macStatusLoading}
                      style={({ pressed }) => [pressed && { opacity: 0.5 }]}
                    >
                      <RefreshCw size={14} strokeWidth={1.75} color={colors.text.secondary} />
                    </Pressable>
                  </View>
                </View>

                <Text style={[styles.monoMeta, { color: colors.text.secondary }]}>
                  {activeBridge.hostPlatform && activeBridge.hostPlatform !== 'unknown'
                    ? `${formatHostPlatformLabel(activeBridge.hostPlatform)} · `
                    : ''}
                  通道：{activeBridge.channel === 'relay' ? '零知识加密中继' : '局域网直连'}
                  {macSystemStatus?.rttMs ? ` · ${macSystemStatus.rttMs} ms` : ''}
                  {macSystemStatus?.ollamaVersion ? ` · Ollama ${macSystemStatus.ollamaVersion}` : ''}
                </Text>

                {macSystemStatus && macSystemStatus.runningModels.length > 0 ? (
                  macSystemStatus.runningModels.map((rm, idx) => {
                    const busy = unloadingRemoteModel === rm.name;
                    return (
                      <View
                        key={rm.name}
                        style={[
                          styles.pairedRow,
                          {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: colors.border.hairline,
                            paddingTop: 10,
                            marginTop: idx === 0 ? 2 : 6,
                          },
                        ]}
                      >
                        <View style={styles.pairedMeta}>
                          <Text style={[styles.modelTitleMono, { color: colors.text.primary }]}>
                            {rm.name}
                          </Text>
                          <Text style={[styles.monoMeta, { color: colors.text.secondary }]}>
                            驻留显存 {formatBytes(rm.sizeVramBytes)}
                            {rm.contextLength ? ` · ${formatContextLabel(rm.contextLength)} 上下文` : ''}
                          </Text>
                        </View>
                        <Pressable
                          onPress={() => void unloadRemoteModel(rm.name)}
                          disabled={busy}
                          hitSlop={8}
                          style={({ pressed }) => [pressed && { opacity: 0.55 }]}
                        >
                          <Text style={[styles.unpairText, { color: colors.text.primary }]}>
                            {busy ? '释放中…' : '卸载释放'}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })
                ) : (
                  <Text style={[styles.rowSub, { color: colors.text.muted }]}>
                    当前主机内存中无常驻模型（发送对话后将按需加载）。
                  </Text>
                )}
              </View>
            </>
          ) : null}

          {/* Paired Devices */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            已配对设备与密钥
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            {pairedBridges.length === 0 ? (
              <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
                暂无已配对的远程主机，可点击主界面顶部状态胶囊自动发现局域网主机。
              </Text>
            ) : (
              pairedBridges.map((bridge, idx) => {
                const isConnected = activeBridge?.bridgeId === bridge.bridgeId;
                const platformPrefix =
                  bridge.hostPlatform && bridge.hostPlatform !== 'unknown'
                    ? `${formatHostPlatformLabel(bridge.hostPlatform)} · `
                    : '';
                return (
                  <View
                    key={bridge.bridgeId}
                    style={[
                      styles.pairedRow,
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border.hairline,
                        paddingTop: 12,
                        marginTop: 12,
                      },
                    ]}
                  >
                    <HostPlatformIcon
                      platform={bridge.hostPlatform}
                      color={colors.text.primary}
                    />
                    <View style={styles.pairedMeta}>
                      <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                        {bridge.displayName}
                      </Text>
                      <Text style={[styles.monoMeta, { color: colors.text.secondary }]}>
                        {platformPrefix}
                        {isConnected
                          ? `${activeBridge?.channel === 'relay' ? '中继' : '局域网'} · 在线${activeBridge?.e2eeEnabled ? ' · E2EE' : ''}`
                          : bridge.relayRoomId
                            ? `局域网 / 中继就绪`
                            : `${bridge.lanHost}:${bridge.lanPort}`}{' '}
                        · 指纹 {bridge.fingerprint}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => confirmUnpair(bridge.bridgeId, bridge.displayName)}
                      hitSlop={8}
                      style={({ pressed }) => [pressed && { opacity: 0.6 }]}
                    >
                      <Text style={[styles.unpairText, { color: colors.status.dangerText }]}>
                        解除配对
                      </Text>
                    </Pressable>
                  </View>
                );
              })
            )}
          </View>

          {/* Remote Relay & Download Acceleration */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            远程中继与下载加速
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            <View style={styles.rowHeader}>
              <Globe size={17} strokeWidth={1.75} color={colors.text.secondary} />
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  零知识加密中继（免 VPN）
                </Text>
                {networkSavedNotice ? (
                  <Text style={[styles.monoValue, { color: colors.text.primary }]}>已保存</Text>
                ) : null}
              </View>
            </View>
            <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
              填入您部署的 Cloudflare Workers 中继地址（wss://...），离开 Wi-Fi 切到 5G 时自动无缝加密回连远程主机。
            </Text>
            <TextInput
              value={relayDraft}
              onChangeText={setRelayDraft}
              placeholder="wss://ollalink-relay.your-name.workers.dev"
              placeholderTextColor={colors.text.muted}
              selectionColor={colors.text.primary}
              cursorColor={colors.text.primary}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.urlInput,
                {
                  color: colors.text.primary,
                  backgroundColor: colors.bg.canvas,
                  borderColor: colors.border.hairline,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: colors.text.secondary }]}>
              自定义模型镜像源（可选，留空默认直连并优先走主机局域网加速）
            </Text>
            <TextInput
              value={mirrorDraft}
              onChangeText={setMirrorDraft}
              placeholder="https://registry.ollama.ai"
              placeholderTextColor={colors.text.muted}
              selectionColor={colors.text.primary}
              cursorColor={colors.text.primary}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.urlInput,
                {
                  color: colors.text.primary,
                  backgroundColor: colors.bg.canvas,
                  borderColor: colors.border.hairline,
                },
              ]}
            />

            <Pressable
              onPress={handleSaveNetworkSettings}
              style={({ pressed }) => [
                styles.saveBtn,
                { backgroundColor: colors.action.primaryBg },
                pressed && { opacity: 0.8 },
              ]}
            >
              <Text style={[styles.saveBtnText, { color: colors.action.primaryFg }]}>
                保存网络配置
              </Text>
            </Pressable>
          </View>

          {/* Local Models Storage Management */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            本地模型
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            <View style={styles.rowHeader}>
              <HardDrive size={17} strokeWidth={1.75} color={colors.text.secondary} />
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                  端侧存储占用
                </Text>
                <Text style={[styles.monoValue, { color: colors.text.secondary }]}>
                  {totalLocalBytes > 0 ? formatBytes(totalLocalBytes) : '0 MB'}
                </Text>
              </View>
            </View>
            {loadedLocalModelId ? (
              <View style={styles.loadedBar}>
                <Text style={[styles.monoMeta, { color: colors.text.secondary }]}>
                  当前驻留内存：{loadedLocalModelId}（
                  {onDeviceBackend === 'metal'
                    ? 'Metal'
                    : onDeviceBackend === 'opencl'
                      ? 'OpenCL'
                      : 'CPU'}
                  ）
                </Text>
                <Pressable
                  onPress={() => void unloadLocalModel()}
                  hitSlop={8}
                  style={({ pressed }) => [pressed && { opacity: 0.6 }]}
                >
                  <Text style={[styles.unpairText, { color: colors.text.primary }]}>
                    释放内存
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {Platform.OS === 'android' ? (
              <View
                style={{
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border.hairline,
                  paddingTop: 10,
                  gap: 8,
                }}
              >
                <View style={styles.rowTitleGroup}>
                  <Text style={[styles.rowTitle, { color: colors.text.primary }]}>
                    Android 端侧加速后端
                  </Text>
                  <Text style={[styles.monoValue, { color: colors.text.secondary }]}>
                    {androidGpuAcceleration ? 'OpenCL（实验性）' : 'CPU（推荐）'}
                  </Text>
                </View>
                <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
                  默认使用多核 CPU 以兼容所有安卓机型；骁龙 Adreno 700+ 设备可尝试开启 OpenCL GPU 加速，若不兼容将自动安全回退至 CPU。
                </Text>
                <View
                  style={[
                    styles.segmentRow,
                    {
                      backgroundColor: colors.bg.canvas,
                      borderColor: colors.border.hairline,
                    },
                  ]}
                >
                  {(
                    [
                      { key: false, label: 'CPU 安全模式' },
                      { key: true, label: 'OpenCL GPU' },
                    ] as const
                  ).map((opt) => {
                    const selected = androidGpuAcceleration === opt.key;
                    return (
                      <Pressable
                        key={String(opt.key)}
                        onPress={() => void setAndroidGpuAcceleration(opt.key)}
                        style={[
                          styles.segmentItem,
                          selected && { backgroundColor: colors.bg.surfaceElevated },
                        ]}
                      >
                        <Text
                          style={[
                            styles.segmentLabel,
                            { color: selected ? colors.text.primary : colors.text.secondary },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {androidGpuFallbackReason ? (
                  <Text style={[styles.monoMeta, { color: colors.text.muted }]}>
                    回退提示：{androidGpuFallbackReason}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {localModels.length === 0 ? (
              <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
                暂无已下载的本地 GGUF 模型，可在底部模型选择器切换至「手机本地」直接拉取。
              </Text>
            ) : (
              localModels.map((model, idx) => (
                <View
                  key={model.modelId}
                  style={[
                    styles.pairedRow,
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: colors.border.hairline,
                      paddingTop: 12,
                      marginTop: 12,
                    },
                  ]}
                >
                  <View style={styles.pairedMeta}>
                    <Text style={[styles.modelTitleMono, { color: colors.text.primary }]}>
                      {model.modelId}
                    </Text>
                    <Text style={[styles.monoMeta, { color: colors.text.secondary }]}>
                      {formatBytes(model.sizeBytes + (model.mmprojSizeBytes ?? 0))}
                      {model.architecture ? ` · ${model.architecture}` : ''}
                      {model.mmprojPath ? ' · Vision' : ''}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() =>
                      confirmDeleteModel(
                        model.modelId,
                        model.sizeBytes + (model.mmprojSizeBytes ?? 0),
                      )
                    }
                    hitSlop={8}
                    style={({ pressed }) => [pressed && { opacity: 0.6 }]}
                  >
                    <Text style={[styles.unpairText, { color: colors.status.dangerText }]}>
                      删除
                    </Text>
                  </Pressable>
                </View>
              ))
            )}
          </View>

          {/* About */}
          <Text style={[styles.sectionHeader, { color: colors.text.muted }]}>
            关于
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.hairline,
              },
            ]}
          >
            <View style={styles.rowHeader}>
              <Info size={17} strokeWidth={1.75} color={colors.text.secondary} />
              <View style={styles.rowTitleGroup}>
                <Text style={[styles.rowTitle, { color: colors.text.primary }]}>OllaLink</Text>
                <Text style={[styles.monoValue, { color: colors.text.secondary }]}>v1.2.0</Text>
              </View>
            </View>
            <Text style={[styles.rowSub, { color: colors.text.secondary }]}>
              独立、非官方的开源 Ollama 移动端客户端，与 Ollama 官方团队无隶属关系。基于 MIT 协议开源。
            </Text>
          </View>
        </ScrollView>
      </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    elevation: 50,
  },
  phoneRoot: {
    flex: 1,
  },
  tabletOverlay: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  tabletCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
  },
  container: {
    flex: 1,
  },
  header: {
    height: 52,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontFamily: FONTS.sans,
    fontSize: 17,
    fontWeight: '600',
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
  sectionHeader: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 0.2,
    marginTop: 20,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  card: {
    borderRadius: RADII.card,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowTitle: {
    fontFamily: FONTS.sans,
    fontSize: 15,
    fontWeight: '500',
  },
  rowSub: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 19,
  },
  monoValue: {
    fontFamily: FONTS.mono,
    fontSize: 12.5,
    fontVariant: ['tabular-nums'],
  },
  segmentRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 9,
    borderWidth: 1,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 6,
    alignItems: 'center',
  },
  segmentLabel: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  stepsTrackWrap: {
    marginTop: 6,
    paddingTop: 6,
  },
  stepsTrack: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: 13,
    height: 2,
  },
  stepsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  stepItem: {
    alignItems: 'center',
    gap: 8,
    minWidth: 34,
  },
  stepDot: {},
  stepLabel: {
    fontFamily: FONTS.mono,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  pairedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  pairedMeta: {
    flex: 1,
    gap: 2,
  },
  monoMeta: {
    fontFamily: FONTS.sans,
    fontSize: 12,
  },
  unpairText: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  loadedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modelTitleMono: {
    fontFamily: FONTS.monoMedium,
    fontSize: 13.5,
    letterSpacing: -0.2,
  },
  fieldLabel: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    marginTop: 4,
  },
  urlInput: {
    fontFamily: FONTS.mono,
    fontSize: 12.5,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
  },
  saveBtn: {
    marginTop: 2,
    height: 38,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '600',
  },
});
