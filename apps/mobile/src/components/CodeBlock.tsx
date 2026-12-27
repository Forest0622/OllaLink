import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';

interface CodeBlockProps {
  language: string;
  code: string;
}

export function CodeBlock({ language, code }: CodeBlockProps) {
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(code);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View
      style={[
        styles.wrapper,
        {
          backgroundColor: colors.bg.codeBlock,
          borderColor: colors.border.hairline,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: colors.border.hairline }]}>
        <Text
          style={[
            language ? styles.langMono : styles.langSans,
            { color: colors.text.secondary },
          ]}
        >
          {language || '代码'}
        </Text>
        <Pressable
          onPress={() => void handleCopy()}
          hitSlop={10}
          style={({ pressed }) => [styles.copyBtn, pressed && { opacity: 0.6 }]}
        >
          {copied ? (
            <Check size={13} strokeWidth={2} color={colors.text.primary} />
          ) : (
            <Copy size={13} strokeWidth={1.75} color={colors.text.secondary} />
          )}
          <Text
            style={[
              styles.copyText,
              { color: copied ? colors.text.primary : colors.text.secondary },
            ]}
          >
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.codeScroll}
      >
        <Text selectable style={[styles.codeText, { color: colors.text.primary }]}>
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderRadius: RADII.codeBlock,
    borderWidth: 1,
    marginVertical: 8,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  langMono: {
    fontFamily: FONTS.monoMedium,
    fontSize: 11.5,
    letterSpacing: -0.2,
  },
  langSans: {
    fontFamily: FONTS.sans,
    fontSize: 12,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  copyText: {
    fontFamily: FONTS.sans,
    fontSize: 11.5,
  },
  codeScroll: {
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  codeText: {
    fontFamily: FONTS.mono,
    fontSize: 12.5,
    lineHeight: 19.5,
  },
});
