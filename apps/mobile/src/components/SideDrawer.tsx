import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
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
import { ChevronRight, Search, Settings, SquarePen, X } from 'lucide-react-native';
import { useAppStore } from '../state/useAppStore';
import {
  searchConversations,
  type ConversationRecord,
  type ConversationSearchHit,
} from '../storage/database';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';

interface DateSection {
  label: string;
  items: ConversationRecord[];
}

function groupByDate(conversations: ConversationRecord[]): DateSection[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOf7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const today: ConversationRecord[] = [];
  const yesterday: ConversationRecord[] = [];
  const prev7: ConversationRecord[] = [];
  const older: ConversationRecord[] = [];

  for (const c of conversations) {
    if (c.updatedAt >= startOfToday) today.push(c);
    else if (c.updatedAt >= startOfYesterday) yesterday.push(c);
    else if (c.updatedAt >= startOf7Days) prev7.push(c);
    else older.push(c);
  }

  const sections: DateSection[] = [];
  if (today.length) sections.push({ label: '今天', items: today });
  if (yesterday.length) sections.push({ label: '昨天', items: yesterday });
  if (prev7.length) sections.push({ label: '最近 7 天', items: prev7 });
  if (older.length) sections.push({ label: '更早', items: older });
  return sections;
}

function HighlightedSnippet({
  text,
  query,
  baseColor,
  matchColor,
}: {
  text: string;
  query: string;
  baseColor: string;
  matchColor: string;
}) {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return (
      <Text numberOfLines={2} style={[styles.hitSnippet, { color: baseColor }]}>
        {text}
      </Text>
    );
  }

  const escaped = tokens
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length);
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);

  return (
    <Text numberOfLines={2} style={[styles.hitSnippet, { color: baseColor }]}>
      {parts.map((part, idx) => {
        const isMatch = tokens.some((t) => part.toLowerCase() === t.toLowerCase());
        return (
          <Text
            key={idx}
            style={isMatch ? { color: matchColor, fontWeight: '600' } : undefined}
          >
            {part}
          </Text>
        );
      })}
    </Text>
  );
}

export function SidebarPanel({ embedded = false }: { embedded?: boolean }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const setOpen = useAppStore((s) => s.setDrawerOpen);
  const setDiscoveryOpen = useAppStore((s) => s.setDiscoveryOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const conversations = useAppStore((s) => s.conversations);
  const activeConversationId = useAppStore((s) => s.activeConversationId);
  const selectConversation = useAppStore((s) => s.selectConversation);
  const removeConversation = useAppStore((s) => s.removeConversation);
  const startNewChat = useAppStore((s) => s.startNewChat);

  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const activeBridge = useAppStore((s) => s.activeBridge);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchHits, setSearchHits] = useState<ConversationSearchHit[]>([]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      setSearchHits(searchConversations(trimmed, 30));
    }, 80);
    return () => clearTimeout(timer);
  }, [searchQuery, conversations]);

  const sections = useMemo(() => groupByDate(conversations), [conversations]);
  const isOnline = connectionStatus === 'connected' && activeBridge !== null;
  const isSearching = searchQuery.trim().length > 0;

  const confirmDelete = (conv: ConversationRecord) => {
    Alert.alert('删除对话', `确定删除「${conv.title}」？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => removeConversation(conv.id),
      },
    ]);
  };

  return (
    <View
      style={[
        styles.panelInner,
        {
          paddingTop: Math.max(insets.top, 14),
          paddingBottom: Math.max(insets.bottom, 14),
          paddingLeft: embedded ? Math.max(insets.left, 0) : 0,
        },
      ]}
    >
      <View style={styles.header}>
        <Text style={[styles.brand, { color: colors.text.primary }]}>OllaLink</Text>
        <Pressable
          onPress={startNewChat}
          hitSlop={10}
          accessibilityLabel="新建对话"
          style={({ pressed }) => [pressed && { opacity: 0.55 }]}
        >
          <SquarePen size={18} strokeWidth={1.75} color={colors.text.primary} />
        </Pressable>
      </View>

      {/* Restrained single-line offline FTS5 search bar */}
      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: colors.bg.surface,
              borderColor: searchFocused ? colors.border.strong : colors.border.hairline,
            },
          ]}
        >
          <Search size={14} strokeWidth={1.75} color={colors.text.muted} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="搜索历史对话"
            placeholderTextColor={colors.text.muted}
            selectionColor={colors.text.primary}
            cursorColor={colors.text.primary}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[styles.searchInput, { color: colors.text.primary }]}
          />
          {searchQuery.length > 0 ? (
            <Pressable
              onPress={() => setSearchQuery('')}
              hitSlop={8}
              accessibilityLabel="清空搜索"
              style={({ pressed }) => [pressed && { opacity: 0.55 }]}
            >
              <X size={14} strokeWidth={1.85} color={colors.text.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView
        style={styles.historyScroll}
        contentContainerStyle={styles.historyContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {isSearching ? (
          searchHits.length === 0 ? (
            <Text style={[styles.emptyHistory, { color: colors.text.muted }]}>
              未找到匹配的历史记录
            </Text>
          ) : (
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.text.muted }]}>
                匹配结果（{searchHits.length}）
              </Text>
              {searchHits.map((hit) => {
                const isActive = hit.conversationId === activeConversationId;
                return (
                  <Pressable
                    key={`${hit.conversationId}:${hit.matchedMessageId ?? 'title'}`}
                    onPress={() => {
                      setSearchQuery('');
                      selectConversation(hit.conversationId, hit.matchedMessageId);
                    }}
                    style={({ pressed }) => [
                      styles.hitRow,
                      isActive && { backgroundColor: colors.bg.surfaceElevated },
                      pressed && { opacity: 0.7 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.convTitle, { color: colors.text.primary }]}
                    >
                      {hit.title}
                    </Text>
                    {hit.matchSource === 'message' ? (
                      <HighlightedSnippet
                        text={hit.snippet}
                        query={searchQuery}
                        baseColor={colors.text.muted}
                        matchColor={colors.text.primary}
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )
        ) : sections.length === 0 ? (
          <Text style={[styles.emptyHistory, { color: colors.text.muted }]}>
            暂无对话记录
          </Text>
        ) : (
          sections.map((section) => (
            <View key={section.label} style={styles.section}>
              <Text style={[styles.sectionLabel, { color: colors.text.muted }]}>
                {section.label}
              </Text>
              {section.items.map((conv) => {
                const isActive = conv.id === activeConversationId;
                return (
                  <Pressable
                    key={conv.id}
                    onPress={() => selectConversation(conv.id)}
                    onLongPress={() => confirmDelete(conv)}
                    style={({ pressed }) => [
                      styles.convRow,
                      isActive && { backgroundColor: colors.bg.surfaceElevated },
                      pressed && { opacity: 0.7 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.convTitle,
                        { color: isActive ? colors.text.primary : colors.text.secondary },
                      ]}
                    >
                      {conv.title}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.border.hairline }]}>
        <Pressable
          onPress={() => {
            if (!embedded) setOpen(false);
            setDiscoveryOpen(true);
          }}
          style={({ pressed }) => [
            styles.macCapsule,
            {
              backgroundColor: colors.bg.surface,
              borderColor: colors.border.hairline,
            },
            pressed && { opacity: 0.75 },
          ]}
        >
          <View
            style={[
              styles.dot,
              {
                backgroundColor:
                  isOnline && activeBridge.ollamaOnline
                    ? colors.status.onlineDot
                    : colors.status.offlineDot,
              },
            ]}
          />
          <Text numberOfLines={1} style={[styles.macName, { color: colors.text.primary }]}>
            {isOnline ? activeBridge.displayName : '连接远程主机'}
          </Text>
          <Text style={[styles.macChannel, { color: colors.text.secondary }]}>
            {isOnline ? (activeBridge.channel === 'lan' ? '局域网' : '中继') : ''}
          </Text>
          <ChevronRight size={14} strokeWidth={1.75} color={colors.text.muted} />
        </Pressable>

        <Pressable
          onPress={() => {
            if (!embedded) setOpen(false);
            setSettingsOpen(true);
          }}
          style={({ pressed }) => [styles.settingsRow, pressed && { opacity: 0.65 }]}
        >
          <Settings size={17} strokeWidth={1.75} color={colors.text.secondary} />
          <Text style={[styles.settingsText, { color: colors.text.primary }]}>设置</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function SideDrawer() {
  const { colors } = useTheme();
  const isOpen = useAppStore((s) => s.isDrawerOpen);
  const setOpen = useAppStore((s) => s.setDrawerOpen);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isOpen) {
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 200,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [isOpen, anim]);

  if (!isOpen) return null;

  const drawerTranslateX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [-28, 0],
  });

  return (
    <View style={styles.modalRoot}>
      <View style={styles.root}>
        <Animated.View
          style={[
            styles.drawer,
            {
              backgroundColor: colors.bg.sidebar,
              borderRightColor: colors.border.hairline,
              opacity: anim,
              transform: [{ translateX: drawerTranslateX }],
            },
          ]}
        >
          <SidebarPanel />
        </Animated.View>

        <Animated.View style={[styles.backdrop, { opacity: anim }]}>
          <Pressable
            style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.bg.backdrop }]}
            onPress={() => setOpen(false)}
          />
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 20,
    elevation: 20,
  },
  root: {
    flex: 1,
    flexDirection: 'row',
  },
  drawer: {
    width: '78%',
    maxWidth: 310,
    borderRightWidth: 1,
  },
  panelInner: {
    flex: 1,
    justifyContent: 'space-between',
  },
  backdrop: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  brand: {
    fontFamily: FONTS.sans,
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  searchWrap: {
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 7,
  },
  searchInput: {
    flex: 1,
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    paddingVertical: 0,
  },
  historyScroll: {
    flex: 1,
  },
  historyContent: {
    paddingHorizontal: 10,
    paddingBottom: 16,
  },
  emptyHistory: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    paddingHorizontal: 10,
    paddingTop: 12,
  },
  section: {
    marginTop: 10,
    gap: 2,
  },
  sectionLabel: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
    fontWeight: '500',
    paddingHorizontal: 10,
    marginBottom: 4,
  },
  convRow: {
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 9,
  },
  hitRow: {
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 9,
    gap: 3,
  },
  convTitle: {
    fontFamily: FONTS.sans,
    fontSize: 14.5,
  },
  hitSnippet: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    lineHeight: 16.5,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 12,
    gap: 8,
  },
  macCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.card,
    borderWidth: 1,
    gap: 8,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  macName: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
    flex: 1,
  },
  macChannel: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
  },
  settingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 9,
    gap: 10,
  },
  settingsText: {
    fontFamily: FONTS.sans,
    fontSize: 14.5,
  },
});
