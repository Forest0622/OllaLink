import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import * as Haptics from 'expo-haptics';
import { ArrowLeft, Laptop, Monitor, QrCode, RefreshCw, Server, X } from 'lucide-react-native';
import { DEFAULT_BRIDGE_PORT, type HostPlatform } from '@ollalink/protocol';
import { useAppStore } from '../state/useAppStore';
import { formatHostPlatformLabel } from '../theme/host';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';
import { KeyboardAvoidContainer } from './KeyboardAvoidContainer';
import { QrScannerOverlay } from './QrScannerOverlay';

function HostPlatformIcon({
  platform,
  color,
  size = 18,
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

export function DiscoverySheet() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const insets = useSafeAreaInsets();

  const isOpen = useAppStore((s) => s.isDiscoveryOpen);
  const setOpen = useAppStore((s) => s.setDiscoveryOpen);
  const discoveredMacs = useAppStore((s) => s.discoveredMacs);
  const discoveryError = useAppStore((s) => s.discoveryError);
  const pairedBridges = useAppStore((s) => s.pairedBridges);
  const activeBridge = useAppStore((s) => s.activeBridge);
  const pendingPairing = useAppStore((s) => s.pendingPairing);
  const pairingError = useAppStore((s) => s.pairingError);
  const isPairingBusy = useAppStore((s) => s.isPairingBusy);

  const refreshDiscovery = useAppStore((s) => s.refreshDiscovery);
  const beginPairing = useAppStore((s) => s.beginPairing);
  const beginRemoteCodePairing = useAppStore((s) => s.beginRemoteCodePairing);
  const cancelPairing = useAppStore((s) => s.cancelPairing);
  const confirmPairingCode = useAppStore((s) => s.confirmPairingCode);
  const connectToPairedBridge = useAppStore((s) => s.connectToPairedBridge);

  const [code, setCode] = useState('');
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [remoteInput, setRemoteInput] = useState('');
  const [manualHost, setManualHost] = useState('');
  const [manualPort, setManualPort] = useState(String(DEFAULT_BRIDGE_PORT));
  const otpInputRef = useRef<TextInput>(null);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isOpen) {
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [isOpen, anim]);

  useEffect(() => {
    if (pendingPairing) {
      setCode('');
      setTimeout(() => otpInputRef.current?.focus(), 120);
    }
  }, [pendingPairing]);

  useEffect(() => {
    if (!isOpen) {
      setShowManualFallback(false);
      setIsScannerOpen(false);
      setCode('');
    }
  }, [isOpen]);

  const handleCodeChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (digits.length === 6) {
      void submitCode(digits);
    }
  };

  const submitCode = async (digits: string) => {
    if (digits.length !== 6 || isPairingBusy) return;
    const ok = await confirmPairingCode(digits);
    if (ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCode('');
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setCode('');
      setTimeout(() => otpInputRef.current?.focus(), 80);
    }
  };

  const handleRemoteCodeConnect = () => {
    const trimmed = remoteInput.trim();
    if (!trimmed || isPairingBusy) return;
    void beginRemoteCodePairing(trimmed);
  };

  const handleQrScanned = (payload: string) => {
    setIsScannerOpen(false);
    setRemoteInput(payload);
    void beginRemoteCodePairing(payload);
  };

  const handleManualLanConnect = () => {
    const host = manualHost.trim();
    const port = Number(manualPort.trim()) || DEFAULT_BRIDGE_PORT;
    if (!host) return;
    void beginPairing({
      bridgeId: `manual-${host}:${port}`,
      name: host,
      host,
      port,
      fingerprint: 'manual',
      addresses: [host],
    });
  };

  if (!isOpen) return null;

  const sheetTranslateY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [28, 0],
  });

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
              maxHeight: '82%',
              paddingTop: 6,
            },
            {
              backgroundColor: colors.bg.surface,
              borderColor: colors.border.hairline,
              paddingBottom: layout.isTablet ? 18 : Math.max(insets.bottom, 18),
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

          <View style={styles.header}>
            {pendingPairing ? (
              <Pressable onPress={cancelPairing} hitSlop={10}>
                <ArrowLeft size={19} strokeWidth={1.75} color={colors.text.primary} />
              </Pressable>
            ) : (
              <Text style={[styles.title, { color: colors.text.primary }]}>
                连接远程主机
              </Text>
            )}

            <View style={styles.headerRight}>
              {!pendingPairing && (
                <Pressable onPress={refreshDiscovery} hitSlop={10}>
                  <RefreshCw size={16} strokeWidth={1.75} color={colors.text.secondary} />
                </Pressable>
              )}
              <Pressable onPress={() => setOpen(false)} hitSlop={10}>
                <X size={19} strokeWidth={1.75} color={colors.text.secondary} />
              </Pressable>
            </View>
          </View>

          {pendingPairing ? (
            /* 6-Digit Confirmation Code Entry View */
            <View style={styles.otpContainer}>
              <Text style={[styles.otpDeviceTitle, { color: colors.text.primary }]}>
                {pendingPairing.bridgeName}
              </Text>
              <Text style={[styles.otpSubtitle, { color: colors.text.secondary }]}>
                请输入主机终端或系统通知中显示的 6 位确认码
              </Text>

              <Pressable
                onPress={() => otpInputRef.current?.focus()}
                style={styles.otpBoxesRow}
              >
                {[0, 1, 2, 3, 4, 5].map((idx) => {
                  const char = code[idx] ?? '';
                  const isFocusedBox = code.length === idx;
                  return (
                    <View
                      key={idx}
                      style={[
                        styles.otpBox,
                        idx === 2 && { marginRight: 10 },
                        {
                          backgroundColor: colors.bg.canvas,
                          borderColor: isFocusedBox
                            ? colors.border.strong
                            : colors.border.hairline,
                        },
                      ]}
                    >
                      <Text style={[styles.otpChar, { color: colors.text.primary }]}>
                        {char}
                      </Text>
                    </View>
                  );
                })}
              </Pressable>

              <TextInput
                ref={otpInputRef}
                value={code}
                onChangeText={handleCodeChange}
                selectionColor={colors.text.primary}
                cursorColor={colors.text.primary}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                maxLength={12}
                style={styles.hiddenOtpInput}
              />

              {pairingError ? (
                <Text style={[styles.errorText, { color: colors.status.dangerText }]}>
                  {pairingError}
                </Text>
              ) : (
                <Text style={[styles.fpHint, { color: colors.text.muted }]}>
                  指纹 {pendingPairing.bridgeFingerprint} ·{' '}
                  {pendingPairing.viaChannel === 'relay' ? '远程中继' : '局域网'} · X25519 + AES-256-GCM 端到端加密
                </Text>
              )}

              <Pressable
                onPress={() => void submitCode(code)}
                disabled={code.length !== 6 || isPairingBusy}
                style={({ pressed }) => [
                  styles.confirmBtn,
                  {
                    backgroundColor:
                      code.length === 6
                        ? colors.action.primaryBg
                        : colors.action.disabledBg,
                  },
                  pressed && { opacity: 0.8 },
                ]}
              >
                {isPairingBusy ? (
                  <ActivityIndicator size="small" color={colors.action.primaryFg} />
                ) : (
                  <Text
                    style={[
                      styles.confirmBtnText,
                      {
                        color:
                          code.length === 6
                            ? colors.action.primaryFg
                            : colors.action.disabledFg,
                      },
                    ]}
                  >
                    确认配对
                  </Text>
                )}
              </Pressable>
            </View>
          ) : (
            /* Auto-Discovered LAN Macs List */
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[styles.scanHint, { color: colors.text.muted }]}>
                正在扫描局域网设备（_ollalink._tcp）…
              </Text>

              {discoveryError ? (
                <Text style={[styles.errorText, { color: colors.status.dangerText }]}>
                  {discoveryError}
                </Text>
              ) : null}

              {pairingError ? (
                <Text style={[styles.errorText, { color: colors.status.dangerText }]}>
                  {pairingError}
                </Text>
              ) : null}

              {discoveredMacs.length > 0 ? (
                <View style={styles.deviceList}>
                  {discoveredMacs.map((mac) => {
                    const isPaired = pairedBridges.some((b) => b.bridgeId === mac.bridgeId);
                    const isConnected = activeBridge?.bridgeId === mac.bridgeId;
                    const platformPrefix =
                      mac.hostPlatform && mac.hostPlatform !== 'unknown'
                        ? `${formatHostPlatformLabel(mac.hostPlatform)} · `
                        : '';
                    return (
                      <Pressable
                        key={mac.bridgeId}
                        disabled={isPairingBusy}
                        onPress={() => void beginPairing(mac)}
                        style={({ pressed }) => [
                          styles.deviceCard,
                          {
                            backgroundColor: colors.bg.canvas,
                            borderColor: colors.border.hairline,
                          },
                          pressed && { opacity: 0.72 },
                        ]}
                      >
                        <HostPlatformIcon
                          platform={mac.hostPlatform}
                          color={colors.text.primary}
                        />
                        <View style={styles.deviceMeta}>
                          <Text style={[styles.deviceName, { color: colors.text.primary }]}>
                            {mac.name}
                          </Text>
                          <Text style={[styles.deviceSub, { color: colors.text.secondary }]}>
                            {isConnected
                              ? `${platformPrefix}已连接 · ${activeBridge?.channel === 'relay' ? '远程中继' : '局域网'}${activeBridge?.e2eeEnabled ? ' · E2EE' : ''} · ${mac.host}`
                              : isPaired
                                ? `${platformPrefix}已配对 · 局域网已发现 · ${mac.host}`
                                : `${platformPrefix}局域网已发现 · ${mac.host}`}
                          </Text>
                        </View>
                        {isConnected && (
                          <View
                            style={[
                              styles.onlineDot,
                              { backgroundColor: colors.status.onlineDot },
                            ]}
                          />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <View
                  style={[
                    styles.emptyCard,
                    {
                      backgroundColor: colors.bg.canvas,
                      borderColor: colors.border.hairline,
                    },
                  ]}
                >
                  <Text style={[styles.emptyTitle, { color: colors.text.primary }]}>
                    暂未发现局域网主机
                  </Text>
                  <Text style={[styles.emptyDesc, { color: colors.text.secondary }]}>
                    请确保手机与电脑主机（macOS / Windows / Linux）处于同一 Wi-Fi，并在主机终端运行 OllaLink Bridge。
                  </Text>
                </View>
              )}

              {/* Previously paired hosts not currently in mDNS results */}
              {pairedBridges
                .filter((b) => !discoveredMacs.some((d) => d.bridgeId === b.bridgeId))
                .map((bridge) => {
                  const platformPrefix =
                    bridge.hostPlatform && bridge.hostPlatform !== 'unknown'
                      ? `${formatHostPlatformLabel(bridge.hostPlatform)} · `
                      : '';
                  return (
                    <Pressable
                      key={bridge.bridgeId}
                      onPress={() => void connectToPairedBridge(bridge)}
                      style={({ pressed }) => [
                        styles.deviceCard,
                        {
                          backgroundColor: colors.bg.canvas,
                          borderColor: colors.border.hairline,
                          marginTop: 8,
                        },
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <HostPlatformIcon
                        platform={bridge.hostPlatform}
                        color={colors.text.secondary}
                      />
                      <View style={styles.deviceMeta}>
                        <Text style={[styles.deviceName, { color: colors.text.primary }]}>
                          {bridge.displayName}
                        </Text>
                        <Text style={[styles.deviceSub, { color: colors.text.muted }]}>
                          {activeBridge?.bridgeId === bridge.bridgeId
                            ? `${platformPrefix}已连接 · ${activeBridge.channel === 'relay' ? '远程中继' : '局域网'}${activeBridge.e2eeEnabled ? ' · E2EE' : ''}`
                            : bridge.relayRoomId
                              ? `${platformPrefix}已保存 · 支持 5G/外网加密中继`
                              : `${platformPrefix}已保存 · ${bridge.lanHost}:${bridge.lanPort}`}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}

              {/* Remote QR scan, short-code pairing & AP-isolated manual LAN fallback */}
              <View style={[styles.fallbackDivider, { borderTopColor: colors.border.hairline }]}>
                <Pressable
                  onPress={() => setIsScannerOpen(true)}
                  disabled={isPairingBusy}
                  style={({ pressed }) => [
                    styles.scanQrBtn,
                    {
                      backgroundColor: colors.bg.canvas,
                      borderColor: colors.border.strong,
                    },
                    pressed && { opacity: 0.72 },
                  ]}
                >
                  <QrCode size={16} strokeWidth={1.75} color={colors.text.primary} />
                  <Text style={[styles.scanQrBtnText, { color: colors.text.primary }]}>
                    扫描远程配对二维码（5G / 异地免 VPN）
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => setShowManualFallback((prev) => !prev)}
                  style={({ pressed }) => [styles.fallbackTrigger, pressed && { opacity: 0.65 }]}
                >
                  <Text style={[styles.fallbackText, { color: colors.text.secondary }]}>
                    手动输入远程短码 / 局域网地址
                  </Text>
                </Pressable>

                {showManualFallback && (
                  <View style={styles.manualBox}>
                    <Text style={[styles.manualHint, { color: colors.text.muted }]}>
                      远程跨网配对：在主机终端运行 pair --remote，将短码（OLK-XXXX-XXXX）或 ollalink://pair 链接粘贴于此（免 VPN，端到端加密）：
                    </Text>
                    <TextInput
                      value={remoteInput}
                      onChangeText={setRemoteInput}
                      placeholder="OLK-XXXX-XXXX 或 ollalink://pair?..."
                      placeholderTextColor={colors.text.muted}
                      selectionColor={colors.text.primary}
                      cursorColor={colors.text.primary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[
                        styles.manualInput,
                        {
                          color: colors.text.primary,
                          backgroundColor: colors.bg.canvas,
                          borderColor: colors.border.hairline,
                        },
                      ]}
                    />
                    <Pressable
                      onPress={handleRemoteCodeConnect}
                      disabled={!remoteInput.trim() || isPairingBusy}
                      style={({ pressed }) => [
                        styles.manualBtn,
                        {
                          backgroundColor: remoteInput.trim()
                            ? colors.action.primaryBg
                            : colors.action.disabledBg,
                        },
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.confirmBtnText,
                          {
                            color: remoteInput.trim()
                              ? colors.action.primaryFg
                              : colors.action.disabledFg,
                          },
                        ]}
                      >
                        通过远程加密中继配对
                      </Text>
                    </Pressable>

                    <View
                      style={{
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border.hairline,
                        marginVertical: 4,
                      }}
                    />

                    <Text style={[styles.manualHint, { color: colors.text.muted }]}>
                      若同一局域网开启了 AP 隔离屏蔽 mDNS，可直接输入主机局域网地址配对：
                    </Text>
                    <View style={styles.manualRow}>
                      <TextInput
                        value={manualHost}
                        onChangeText={setManualHost}
                        placeholder="192.168.1.8"
                        placeholderTextColor={colors.text.muted}
                        selectionColor={colors.text.primary}
                        cursorColor={colors.text.primary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={[
                          styles.manualInput,
                          {
                            flex: 2,
                            color: colors.text.primary,
                            backgroundColor: colors.bg.canvas,
                            borderColor: colors.border.hairline,
                          },
                        ]}
                      />
                      <TextInput
                        value={manualPort}
                        onChangeText={setManualPort}
                        placeholder="11435"
                        placeholderTextColor={colors.text.muted}
                        selectionColor={colors.text.primary}
                        cursorColor={colors.text.primary}
                        keyboardType="number-pad"
                        style={[
                          styles.manualInput,
                          {
                            flex: 1,
                            color: colors.text.primary,
                            backgroundColor: colors.bg.canvas,
                            borderColor: colors.border.hairline,
                          },
                        ]}
                      />
                    </View>
                    <Pressable
                      onPress={handleManualLanConnect}
                      disabled={!manualHost.trim() || isPairingBusy}
                      style={({ pressed }) => [
                        styles.manualBtn,
                        {
                          backgroundColor: manualHost.trim()
                            ? colors.action.primaryBg
                            : colors.action.disabledBg,
                        },
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.confirmBtnText,
                          {
                            color: manualHost.trim()
                              ? colors.action.primaryFg
                              : colors.action.disabledFg,
                          },
                        ]}
                      >
                        通过局域网地址配对
                      </Text>
                    </Pressable>
                  </View>
                )}
              </View>
            </ScrollView>
          )}
        </Animated.View>
      </KeyboardAvoidContainer>

      <QrScannerOverlay
        visible={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScanned={handleQrScanned}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 40,
    elevation: 40,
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
    maxHeight: '82%',
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  title: {
    fontFamily: FONTS.sans,
    fontSize: 17,
    fontWeight: '600',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  scanHint: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    marginBottom: 12,
  },
  deviceList: {
    gap: 8,
  },
  deviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 12,
  },
  deviceMeta: {
    flex: 1,
    gap: 3,
  },
  deviceName: {
    fontFamily: FONTS.sans,
    fontSize: 15,
    fontWeight: '500',
  },
  deviceSub: {
    fontFamily: FONTS.sans,
    fontSize: 12,
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  emptyCard: {
    padding: 18,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 6,
  },
  emptyTitle: {
    fontFamily: FONTS.sans,
    fontSize: 14.5,
    fontWeight: '500',
  },
  emptyDesc: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 19,
  },
  fallbackDivider: {
    marginTop: 18,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  scanQrBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  scanQrBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  fallbackTrigger: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  fallbackText: {
    fontFamily: FONTS.sans,
    fontSize: 13,
  },
  manualBox: {
    marginTop: 12,
    gap: 10,
  },
  manualHint: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    lineHeight: 17,
  },
  manualRow: {
    flexDirection: 'row',
    gap: 8,
  },
  manualInput: {
    fontFamily: FONTS.mono,
    fontSize: 13.5,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  manualBtn: {
    paddingVertical: 11,
    borderRadius: RADII.pill,
    alignItems: 'center',
  },
  otpContainer: {
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 14,
    alignItems: 'center',
  },
  otpDeviceTitle: {
    fontFamily: FONTS.sans,
    fontSize: 16,
    fontWeight: '600',
  },
  otpSubtitle: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 20,
  },
  otpBoxesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  otpBox: {
    width: 44,
    height: 54,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  otpChar: {
    fontFamily: FONTS.monoSemiBold,
    fontSize: 25,
    fontVariant: ['tabular-nums'],
  },
  hiddenOtpInput: {
    position: 'absolute',
    opacity: 0,
    width: 1,
    height: 1,
  },
  fpHint: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    marginTop: 14,
  },
  errorText: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    marginTop: 12,
    textAlign: 'center',
  },
  confirmBtn: {
    marginTop: 18,
    width: '100%',
    height: 44,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 14.5,
    fontWeight: '600',
  },
});
