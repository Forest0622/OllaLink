import React, { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { ArrowDown, Check, Copy, RotateCcw } from 'lucide-react-native';
import { useAppStore } from '../state/useAppStore';
import type { MessageRecord } from '../storage/database';
import { formatHostShortTag } from '../theme/host';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';
import { MarkdownContent } from './MarkdownContent';
import { OllaLinkLogo } from './OllaLinkLogo';
import { ThinkingBlock } from './ThinkingBlock';

export function MessageList() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const messages = useAppStore((s) => s.messages);
  const scrollToMessageId = useAppStore((s) => s.scrollToMessageId);
  const clearScrollToMessageId = useAppStore((s) => s.clearScrollToMessageId);
  const isStreaming = useAppStore((s) => s.isStreaming);
  const activeProvider = useAppStore((s) => s.activeProvider);
  const activeModel = useAppStore((s) => s.activeModel);
  const activeBridge = useAppStore((s) => s.activeBridge);
  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const setDiscoveryOpen = useAppStore((s) => s.setDiscoveryOpen);
  const setModelPickerOpen = useAppStore((s) => s.setModelPickerOpen);
  const regenerateMessage = useAppStore((s) => s.regenerateMessage);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const listRef = useRef<FlatList<MessageRecord>>(null);
  const autoFollowRef = useRef(true);
  const prevMsgCountRef = useRef(messages.length);

  // Re-enable auto-follow when the user sends a new message or switches conversations
  useEffect(() => {
    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;

    if (messages.length === 0) {
      autoFollowRef.current = true;
      setShowScrollToBottom(false);
      return;
    }

    if (scrollToMessageId) {
      const targetIdx = messages.findIndex((m) => m.id === scrollToMessageId);
      if (targetIdx !== -1) {
        autoFollowRef.current = false;
        const timer = setTimeout(() => {
          listRef.current?.scrollToIndex({
            index: targetIdx,
            animated: true,
            viewPosition: 0.25,
          });
          clearScrollToMessageId();
        }, 80);
        return () => clearTimeout(timer);
      }
      clearScrollToMessageId();
    }

    if (messages.length !== prevCount) {
      autoFollowRef.current = true;
      setShowScrollToBottom(false);
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: prevCount > 0 });
      });
    }
  }, [messages, scrollToMessageId, clearScrollToMessageId]);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom =
      contentSize.height - (contentOffset.y + layoutMeasurement.height);

    if (distanceFromBottom > 56) {
      autoFollowRef.current = false;
      if (!showScrollToBottom) {
        setShowScrollToBottom(true);
      }
    } else if (distanceFromBottom <= 28) {
      autoFollowRef.current = true;
      if (showScrollToBottom) {
        setShowScrollToBottom(false);
      }
    }
  };

  const handleScrollBeginDrag = () => {
    // Pause auto-follow immediately when the user touches to drag so we never fight their finger
    autoFollowRef.current = false;
  };

  const handleContentSizeChange = () => {
    if (autoFollowRef.current && messages.length > 0) {
      listRef.current?.scrollToEnd({ animated: false });
    }
  };

  const jumpToBottom = () => {
    autoFollowRef.current = true;
    setShowScrollToBottom(false);
    listRef.current?.scrollToEnd({ animated: true });
  };

  const handleCopyMessage = async (msg: MessageRecord) => {
    if (!msg.content.trim()) return;
    await Clipboard.setStringAsync(msg.content);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopiedId(msg.id);
    setTimeout(() => {
      setCopiedId((curr) => (curr === msg.id ? null : curr));
    }, 1500);
  };

  if (messages.length === 0) {
    const remoteTag = formatHostShortTag(activeBridge?.hostPlatform);
    const providerPrefix = activeProvider === 'on-device' ? '本地' : remoteTag;
    const isConnected = connectionStatus === 'connected';

    return (
      <Pressable onPress={Keyboard.dismiss} style={styles.emptyContainer}>
        <OllaLinkLogo size={42} color={colors.text.primary} />
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            if (!activeModel) {
              if (!isConnected && activeProvider === 'remote-mac') {
                setDiscoveryOpen(true);
              } else {
                setModelPickerOpen(true);
              }
            }
          }}
        >
          {activeModel ? (
            <View style={styles.emptyModelRow}>
              <Text style={[styles.emptyPrefixSans, { color: colors.text.secondary }]}>
                {providerPrefix} ·{' '}
              </Text>
              <Text style={[styles.emptyModelMono, { color: colors.text.secondary }]}>
                {activeModel}
              </Text>
            </View>
          ) : (
            <Text style={[styles.emptyPromptSans, { color: colors.text.secondary }]}>
              {activeProvider === 'on-device'
                ? '点击下方下载或选择本地模型'
                : isConnected
                  ? '请在下方选择模型'
                  : '点击连接远程主机开始对话'}
            </Text>
          )}
        </Pressable>
      </Pressable>
    );
  }

  return (
    <View style={styles.listWrapper}>
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.listContent,
          layout.isTablet && {
            width: '100%',
            maxWidth: layout.contentMaxWidth,
            alignSelf: 'center',
            paddingHorizontal: 24,
          },
        ]}
        ListFooterComponent={
          <Pressable onPress={Keyboard.dismiss} style={styles.listFooterSpacer} />
        }
        ListFooterComponentStyle={styles.listFooterFlex}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onScrollBeginDrag={handleScrollBeginDrag}
        onContentSizeChange={handleContentSizeChange}
        onScrollToIndexFailed={(info) => {
          const offset = Math.max(0, info.averageItemLength * info.index);
          listRef.current?.scrollToOffset({ offset, animated: false });
          setTimeout(() => {
            listRef.current?.scrollToIndex({
              index: info.index,
              animated: true,
              viewPosition: 0.25,
            });
          }, 120);
        }}
        renderItem={({ item, index }) => {
        if (item.role === 'user') {
          return (
            <Pressable onPress={Keyboard.dismiss} style={styles.userRow}>
              <View
                style={[
                  styles.userBubble,
                  {
                    backgroundColor: colors.bg.surface,
                  },
                ]}
              >
                <Text selectable style={[styles.userText, { color: colors.text.primary }]}>
                  {item.content}
                </Text>
              </View>
            </Pressable>
          );
        }

        const isLastMessage = index === messages.length - 1;
        const isLastStreaming = isStreaming && isLastMessage;
        const isActivelyThinking =
          isLastStreaming && Boolean(item.thinking) && item.content.length === 0;
        const providerTag =
          item.provider === 'on-device'
            ? '本地'
            : formatHostShortTag(activeBridge?.hostPlatform);
        const isCopied = copiedId === item.id;

        return (
          <Pressable onPress={Keyboard.dismiss} style={styles.assistantBlock}>
            {Boolean(item.thinking) && (
              <ThinkingBlock
                thinking={item.thinking ?? ''}
                durationMs={item.thoughtDurationMs}
                isActivelyThinking={isActivelyThinking}
              />
            )}

            {item.content.length > 0 ? (
              <MarkdownContent content={item.content} />
            ) : isLastStreaming && !item.thinking ? (
              <Text style={[styles.streamingDot, { color: colors.text.muted }]}>●</Text>
            ) : null}

            {item.status === 'error' && (
              <Text style={[styles.errorNote, { color: colors.status.dangerText }]}>
                请求失败
              </Text>
            )}

            {!isLastStreaming && (
              <View style={styles.footerRow}>
                <View style={styles.metaGroup}>
                  {item.model ? (
                    <>
                      <Text style={[styles.metaSans, { color: colors.text.muted }]}>
                        {providerTag} ·{' '}
                      </Text>
                      <Text style={[styles.metaMono, { color: colors.text.muted }]}>
                        {item.model}
                      </Text>
                    </>
                  ) : null}
                  {item.tokensPerSecond && item.tokensPerSecond > 0 ? (
                    <Text style={[styles.metaMono, { color: colors.text.muted }]}>
                      {` · ${item.tokensPerSecond.toFixed(1)} tok/s`}
                    </Text>
                  ) : null}
                  {item.status === 'aborted' ? (
                    <Text style={[styles.metaSans, { color: colors.text.muted }]}>
                      {' · 已停止'}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.actionIcons}>
                  {item.content.trim().length > 0 && (
                    <Pressable
                      onPress={() => void handleCopyMessage(item)}
                      hitSlop={10}
                      accessibilityLabel="复制回复"
                      style={({ pressed }) => [styles.microBtn, pressed && { opacity: 0.5 }]}
                    >
                      {isCopied ? (
                        <Check size={13} strokeWidth={2} color={colors.text.primary} />
                      ) : (
                        <Copy size={13} strokeWidth={1.75} color={colors.text.muted} />
                      )}
                    </Pressable>
                  )}
                  {isLastMessage && (
                    <Pressable
                      onPress={() => {
                        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        void regenerateMessage(item.id);
                      }}
                      hitSlop={10}
                      accessibilityLabel="重新生成"
                      style={({ pressed }) => [styles.microBtn, pressed && { opacity: 0.5 }]}
                    >
                      <RotateCcw size={13} strokeWidth={1.75} color={colors.text.muted} />
                    </Pressable>
                  )}
                </View>
              </View>
            )}
          </Pressable>
        );
      }}
      />

      {showScrollToBottom && (
        <Pressable
          onPress={jumpToBottom}
          hitSlop={10}
          accessibilityLabel="回到底部"
          style={({ pressed }) => [
            styles.scrollBottomBtn,
            {
              backgroundColor: colors.bg.surface,
              borderColor: colors.border.strong,
            },
            pressed && { opacity: 0.72 },
          ]}
        >
          <ArrowDown size={15} strokeWidth={2} color={colors.text.primary} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  listWrapper: {
    flex: 1,
  },
  scrollBottomBtn: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 56,
    gap: 14,
  },
  emptyModelRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  emptyPrefixSans: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    fontWeight: '500',
  },
  emptyModelMono: {
    fontFamily: FONTS.monoMedium,
    fontSize: 12.5,
    letterSpacing: -0.2,
  },
  emptyPromptSans: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 20,
  },
  listFooterFlex: {
    flexGrow: 1,
  },
  listFooterSpacer: {
    flex: 1,
    minHeight: 40,
  },
  userRow: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '82%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: RADII.userBubble,
    borderBottomRightRadius: 6,
  },
  userText: {
    fontFamily: FONTS.sans,
    fontSize: 15.5,
    lineHeight: 22.5,
  },
  assistantBlock: {
    width: '100%',
  },
  streamingDot: {
    fontSize: 10,
    marginTop: 4,
  },
  errorNote: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    marginTop: 6,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 9,
    gap: 12,
  },
  metaGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    flex: 1,
  },
  metaSans: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
  },
  metaMono: {
    fontFamily: FONTS.mono,
    fontSize: 11,
    letterSpacing: -0.2,
    fontVariant: ['tabular-nums'],
  },
  actionIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  microBtn: {
    padding: 2,
  },
});
