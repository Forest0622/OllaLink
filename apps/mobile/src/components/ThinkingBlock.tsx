import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS } from '../theme/tokens';

interface ThinkingBlockProps {
  thinking: string;
  durationMs: number | null;
  /** True while this message is actively thinking before answer content starts. */
  isActivelyThinking: boolean;
}

function formatThoughtDuration(ms: number | null): string {
  if (!ms || ms < 100) return '0.1s';
  const secs = ms / 1000;
  return secs >= 10 ? `${Math.round(secs)}s` : `${secs.toFixed(1)}s`;
}

export function ThinkingBlock({
  thinking,
  durationMs,
  isActivelyThinking,
}: ThinkingBlockProps) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(isActivelyThinking);
  const [userToggled, setUserToggled] = useState(false);

  // Auto-expand while thinking streams, then auto-collapse as soon as formal answer begins
  useEffect(() => {
    if (!userToggled) {
      setExpanded(isActivelyThinking);
    }
  }, [isActivelyThinking, userToggled]);

  const handleToggle = () => {
    setUserToggled(true);
    setExpanded((prev) => !prev);
  };

  const durationLabel = formatThoughtDuration(durationMs);

  return (
    <View style={styles.container}>
      <Pressable
        onPress={handleToggle}
        hitSlop={8}
        style={({ pressed }) => [styles.headerRow, pressed && { opacity: 0.65 }]}
      >
        <Text style={[styles.headerTextSans, { color: colors.text.muted }]}>
          {isActivelyThinking ? '思考中 · ' : '已思考 '}
        </Text>
        <Text style={[styles.headerTextMono, { color: colors.text.muted }]}>
          {durationLabel}
        </Text>
        {expanded ? (
          <ChevronDown size={13} strokeWidth={1.75} color={colors.text.muted} />
        ) : (
          <ChevronRight size={13} strokeWidth={1.75} color={colors.text.muted} />
        )}
      </Pressable>

      {expanded && (
        <View style={[styles.body, { borderLeftColor: colors.border.hairline }]}>
          <Text selectable style={[styles.thinkingText, { color: colors.text.muted }]}>
            {thinking.trim()}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    alignSelf: 'flex-start',
  },
  headerTextSans: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
  },
  headerTextMono: {
    fontFamily: FONTS.mono,
    fontSize: 11.5,
    letterSpacing: -0.2,
    fontVariant: ['tabular-nums'],
  },
  body: {
    marginTop: 6,
    paddingLeft: 10,
    borderLeftWidth: 2,
  },
  thinkingText: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 19,
  },
});
