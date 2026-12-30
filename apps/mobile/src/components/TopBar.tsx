import React from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { Menu, PanelLeft, SlidersHorizontal, SquarePen } from 'lucide-react-native';
import { useAppStore } from '../state/useAppStore';
import { formatHostShortTag } from '../theme/host';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';

export function TopBar() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const activeBridge = useAppStore((s) => s.activeBridge);
  const activeProvider = useAppStore((s) => s.activeProvider);
  const loadedLocalModelId = useAppStore((s) => s.loadedLocalModelId);
  const onDeviceBackend = useAppStore((s) => s.onDeviceBackend);
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const conversations = useAppStore((s) => s.conversations);
  const draftSystemPrompt = useAppStore((s) => s.draftSystemPrompt);
  const draftTemperature = useAppStore((s) => s.draftTemperature);
  const draftTopP = useAppStore((s) => s.draftTopP);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const toggleSidebarCollapsed = useAppStore((s) => s.toggleSidebarCollapsed);
  const setDiscoveryOpen = useAppStore((s) => s.setDiscoveryOpen);
  const setParamsSheetOpen = useAppStore((s) => s.setParamsSheetOpen);
  const startNewChat = useAppStore((s) => s.startNewChat);

  const activeConv = activeConversationId
    ? conversations.find((c) => c.id === activeConversationId)
    : null;
  const hasParamOverride = activeConv
    ? activeConv.systemPrompt != null ||
      activeConv.temperature != null ||
      activeConv.topP != null
    : draftSystemPrompt != null || draftTemperature != null || draftTopP != null;

  const isOnline = connectionStatus === 'connected' && activeBridge !== null;
  const isLocalMode = activeProvider === 'on-device';

  let statusLabel = '未连接';
  if (isLocalMode) {
    const backendTag =
      onDeviceBackend === 'metal'
        ? 'Metal'
        : onDeviceBackend === 'opencl'
          ? 'OpenCL'
          : 'CPU';
    statusLabel = loadedLocalModelId ? `本地 · ${backendTag}` : '本地 · 离线可用';
  } else if (isOnline) {
    const channelLabel = activeBridge.channel === 'lan' ? '局域网' : '中继';
    const hostTag = formatHostShortTag(activeBridge.hostPlatform);
    statusLabel = activeBridge.ollamaOnline
      ? `${hostTag} · ${channelLabel}`
      : `${hostTag} · Ollama 离线`;
  } else if (connectionStatus === 'connecting') {
    statusLabel = '连接中…';
  }

  return (
    <Pressable
      onPress={Keyboard.dismiss}
      style={[
        styles.container,
        {
          backgroundColor: colors.bg.canvas,
          paddingHorizontal: layout.isTablet ? 20 : 14,
          height: layout.isTablet ? 52 : 46,
        },
      ]}
    >
      <Pressable
        onPress={() => (layout.isWideSplit ? toggleSidebarCollapsed() : setDrawerOpen(true))}
        hitSlop={12}
        accessibilityLabel={layout.isWideSplit ? '切换侧边栏' : '打开侧边栏'}
        style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.5 }]}
      >
        {layout.isWideSplit ? (
          <PanelLeft size={19} strokeWidth={1.75} color={colors.text.primary} />
        ) : (
          <Menu size={19} strokeWidth={1.75} color={colors.text.primary} />
        )}
      </Pressable>

      <Pressable
        onPress={() => setDiscoveryOpen(true)}
        hitSlop={8}
        accessibilityLabel="连接状态"
        style={({ pressed }) => [
          styles.badge,
          {
            backgroundColor: colors.bg.surface,
            borderColor: colors.border.hairline,
          },
          pressed && { opacity: 0.7 },
        ]}
      >
        <View
          style={[
            styles.dot,
            {
              backgroundColor:
                isLocalMode || (isOnline && activeBridge.ollamaOnline)
                  ? colors.status.onlineDot
                  : colors.status.offlineDot,
            },
          ]}
        />
        <Text
          numberOfLines={1}
          style={[styles.badgeText, { color: colors.text.secondary }]}
        >
          {statusLabel}
        </Text>
      </Pressable>

      <View style={styles.rightActions}>
        <Pressable
          onPress={() => setParamsSheetOpen(true)}
          hitSlop={10}
          accessibilityLabel="本次对话参数"
          style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.5 }]}
        >
          <SlidersHorizontal size={17} strokeWidth={1.75} color={colors.text.primary} />
          {hasParamOverride ? (
            <View style={[styles.overrideDot, { backgroundColor: colors.text.primary }]} />
          ) : null}
        </Pressable>

        <Pressable
          onPress={startNewChat}
          hitSlop={12}
          accessibilityLabel="新建对话"
          style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.5 }]}
        >
          <SquarePen size={18} strokeWidth={1.75} color={colors.text.primary} />
        </Pressable>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 46,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  overrideDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
    maxWidth: '64%',
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 0.1,
    fontVariant: ['tabular-nums'],
  },
});
