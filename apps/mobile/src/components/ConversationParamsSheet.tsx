import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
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
import { RotateCcw, X } from 'lucide-react-native';
import { useAppStore } from '../state/useAppStore';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII, TEMPERATURE_STEPS, TOP_P_STEPS } from '../theme/tokens';
import { KeyboardAvoidContainer } from './KeyboardAvoidContainer';

/**
 * Lightweight per-conversation override sheet for System Prompt, Temperature, and Top-P.
 * Falls back transparently to global defaults configured in SettingsModal.
 */
export function ConversationParamsSheet() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const insets = useSafeAreaInsets();

  const isOpen = useAppStore((s) => s.isParamsSheetOpen);
  const setOpen = useAppStore((s) => s.setParamsSheetOpen);
  const conversations = useAppStore((s) => s.conversations);
  const activeConversationId = useAppStore((s) => s.activeConversationId);

  const defaultSystemPrompt = useAppStore((s) => s.defaultSystemPrompt);
  const defaultTemperature = useAppStore((s) => s.defaultTemperature);
  const defaultTopP = useAppStore((s) => s.defaultTopP);

  const draftSystemPrompt = useAppStore((s) => s.draftSystemPrompt);
  const draftTemperature = useAppStore((s) => s.draftTemperature);
  const draftTopP = useAppStore((s) => s.draftTopP);

  const updateActiveConversationParams = useAppStore((s) => s.updateActiveConversationParams);
  const resetActiveConversationParams = useAppStore((s) => s.resetActiveConversationParams);

  const activeConv = useMemo(
    () => (activeConversationId ? conversations.find((c) => c.id === activeConversationId) ?? null : null),
    [conversations, activeConversationId],
  );

  const overrideSystemPrompt = activeConv ? (activeConv.systemPrompt ?? null) : draftSystemPrompt;
  const overrideTemperature = activeConv ? (activeConv.temperature ?? null) : draftTemperature;
  const overrideTopP = activeConv ? (activeConv.topP ?? null) : draftTopP;

  const hasAnyOverride =
    overrideSystemPrompt !== null || overrideTemperature !== null || overrideTopP !== null;

  const effectiveTemperature = overrideTemperature ?? defaultTemperature;
  const effectiveTopP = overrideTopP ?? defaultTopP;

  const [promptDraft, setPromptDraft] = useState('');
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isOpen) {
      setPromptDraft(overrideSystemPrompt ?? defaultSystemPrompt);
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [isOpen, overrideSystemPrompt, defaultSystemPrompt, anim]);

  const handlePromptChange = (next: string) => {
    setPromptDraft(next);
    if (next === defaultSystemPrompt && overrideSystemPrompt === null) {
      return;
    }
    updateActiveConversationParams({
      systemPrompt: next === defaultSystemPrompt ? null : next,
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
            <View style={styles.titleRow}>
              <Text style={[styles.title, { color: colors.text.primary }]}>本次对话参数</Text>
              {hasAnyOverride ? (
                <Text style={[styles.overrideTag, { color: colors.text.secondary, borderColor: colors.border.strong }]}>
                  已覆盖
                </Text>
              ) : (
                <Text style={[styles.inheritTag, { color: colors.text.muted }]}>跟随全局</Text>
              )}
            </View>

            <View style={styles.headerRight}>
              {hasAnyOverride ? (
                <Pressable
                  onPress={() => {
                    resetActiveConversationParams();
                    setPromptDraft(defaultSystemPrompt);
                  }}
                  hitSlop={10}
                  accessibilityLabel="恢复全局默认"
                  style={({ pressed }) => [styles.resetBtn, pressed && { opacity: 0.6 }]}
                >
                  <RotateCcw size={14} strokeWidth={1.75} color={colors.text.secondary} />
                  <Text style={[styles.resetText, { color: colors.text.secondary }]}>恢复默认</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => setOpen(false)} hitSlop={10}>
                <X size={19} strokeWidth={1.75} color={colors.text.secondary} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* System Prompt */}
            <View style={styles.section}>
              <View style={styles.labelRow}>
                <Text style={[styles.label, { color: colors.text.primary }]}>System Prompt</Text>
                <Text style={[styles.monoVal, { color: colors.text.muted }]}>
                  {overrideSystemPrompt !== null ? '本次覆盖' : '继承全局'}
                </Text>
              </View>
              <TextInput
                value={promptDraft}
                onChangeText={handlePromptChange}
                placeholder="为当前对话设定角色、输出格式或约束（留空则无系统提示词）…"
                placeholderTextColor={colors.text.muted}
                selectionColor={colors.text.primary}
                cursorColor={colors.text.primary}
                multiline
                maxLength={4000}
                style={[
                  styles.promptInput,
                  {
                    color: colors.text.primary,
                    backgroundColor: colors.bg.canvas,
                    borderColor: colors.border.hairline,
                  },
                ]}
              />
            </View>

            {/* Temperature stepped selector */}
            <View style={styles.section}>
              <View style={styles.labelRow}>
                <Text style={[styles.label, { color: colors.text.primary }]}>温度（Temperature）</Text>
                <Text style={[styles.monoVal, { color: colors.text.secondary }]}>
                  {effectiveTemperature.toFixed(1)}
                  {overrideTemperature !== null ? ' · 覆盖' : ''}
                </Text>
              </View>
              <View style={styles.stepsTrackWrap}>
                <View style={[styles.stepsTrack, { backgroundColor: colors.border.hairline }]} />
                <View style={styles.stepsRow}>
                  {TEMPERATURE_STEPS.map((step) => {
                    const selected = Math.abs(effectiveTemperature - step) < 0.05;
                    return (
                      <Pressable
                        key={step}
                        onPress={() =>
                          updateActiveConversationParams({
                            temperature: Math.abs(step - defaultTemperature) < 0.05 ? null : step,
                          })
                        }
                        hitSlop={8}
                        style={styles.stepItem}
                      >
                        <View
                          style={{
                            backgroundColor: selected
                              ? colors.action.primaryBg
                              : colors.border.strong,
                            width: selected ? 14 : 7,
                            height: selected ? 14 : 7,
                            borderRadius: selected ? 7 : 3.5,
                          }}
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

            {/* Top-P stepped selector */}
            <View style={styles.section}>
              <View style={styles.labelRow}>
                <Text style={[styles.label, { color: colors.text.primary }]}>核采样（Top-P）</Text>
                <Text style={[styles.monoVal, { color: colors.text.secondary }]}>
                  {effectiveTopP.toFixed(2)}
                  {overrideTopP !== null ? ' · 覆盖' : ''}
                </Text>
              </View>
              <View style={styles.stepsTrackWrap}>
                <View style={[styles.stepsTrack, { backgroundColor: colors.border.hairline }]} />
                <View style={styles.stepsRow}>
                  {TOP_P_STEPS.map((step) => {
                    const selected = Math.abs(effectiveTopP - step) < 0.02;
                    return (
                      <Pressable
                        key={step}
                        onPress={() =>
                          updateActiveConversationParams({
                            topP: Math.abs(step - defaultTopP) < 0.02 ? null : step,
                          })
                        }
                        hitSlop={8}
                        style={styles.stepItem}
                      >
                        <View
                          style={{
                            backgroundColor: selected
                              ? colors.action.primaryBg
                              : colors.border.strong,
                            width: selected ? 14 : 7,
                            height: selected ? 14 : 7,
                            borderRadius: selected ? 7 : 3.5,
                          }}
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

            <Text style={[styles.footnote, { color: colors.text.muted }]}>
              同时作用于「手机本地」与「远程主机」推理；未单独修改的项将自动跟随设置中的全局默认值。
            </Text>
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidContainer>
    </View>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 45,
    elevation: 45,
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
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontFamily: FONTS.sans,
    fontSize: 17,
    fontWeight: '600',
  },
  overrideTag: {
    fontFamily: FONTS.mono,
    fontSize: 10.5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inheritTag: {
    fontFamily: FONTS.sans,
    fontSize: 12,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  resetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  resetText: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingBottom: 14,
    gap: 18,
  },
  section: {
    gap: 8,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  label: {
    fontFamily: FONTS.sans,
    fontSize: 14,
    fontWeight: '500',
  },
  monoVal: {
    fontFamily: FONTS.mono,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  promptInput: {
    fontFamily: FONTS.sans,
    fontSize: 14,
    lineHeight: 20,
    minHeight: 84,
    maxHeight: 150,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    textAlignVertical: 'top',
  },
  stepsTrackWrap: {
    marginTop: 4,
    paddingTop: 6,
  },
  stepsTrack: {
    position: 'absolute',
    left: 18,
    right: 18,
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
    minWidth: 38,
  },
  stepLabel: {
    fontFamily: FONTS.mono,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  footnote: {
    fontFamily: FONTS.sans,
    fontSize: 12,
    lineHeight: 17,
  },
});
