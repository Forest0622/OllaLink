import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, type ColorPalette } from '../theme/tokens';
import { CodeBlock } from './CodeBlock';

type Block =
  | { type: 'code'; language: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; items: Array<{ marker: string; text: string }> }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const LIST_RE = /^(\s*[-*+]|\s*\d+\.)\s+(.*)$/;
const HR_RE = /^(\*{3,}|-{3,}|_{3,})\s*$/;

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const startIdx = i;
    const line = lines[i] ?? '';

    // Fenced code block (handles unclosed fences during live streaming)
    const fenceMatch = line.match(/^```(\S*)\s*$/);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').match(/^```\s*$/)) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (HR_RE.test(line.trim())) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1]?.length ?? 1,
        text: headingMatch[2] ?? '',
      });
      i += 1;
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        rows.push(splitTableRow(lines[i] ?? ''));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (line.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) {
        quoteLines.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    // Bullet or numbered list (supports empty trailing text during live streaming, e.g. "1. ")
    const listMatch = line.match(LIST_RE);
    if (listMatch) {
      const items: Array<{ marker: string; text: string }> = [];
      while (i < lines.length) {
        const m = (lines[i] ?? '').match(LIST_RE);
        if (!m) break;
        const rawMarker = (m[1] ?? '').trim();
        items.push({
          marker: rawMarker === '-' || rawMarker === '*' || rawMarker === '+' ? '•' : rawMarker,
          text: m[2] ?? '',
        });
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i] ?? '';
      if (
        !curr.trim() ||
        curr.startsWith('```') ||
        curr.startsWith('>') ||
        HEADING_RE.test(curr) ||
        LIST_RE.test(curr) ||
        HR_RE.test(curr.trim())
      ) {
        break;
      }
      if (curr.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
        break;
      }
      paraLines.push(curr);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }

    // Guaranteed loop progress invariant: never stall on any arbitrary streaming token
    if (i === startIdx) {
      blocks.push({ type: 'paragraph', text: line });
      i += 1;
    }
  }

  return blocks;
}

function renderInline(text: string, colors: ColorPalette): React.ReactNode[] {
  // Split inline code, bold, and italic cleanly
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <Text
          key={key++}
          style={[
            styles.inlineCode,
            {
              backgroundColor: colors.bg.surfaceElevated,
              color: colors.text.primary,
            },
          ]}
        >
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <Text key={key++} style={styles.bold}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <Text key={key++} style={styles.italic}>
          {token.slice(1, -1)}
        </Text>,
      );
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts;
}

export function MarkdownContent({ content }: { content: string }) {
  const { colors } = useTheme();
  const blocks = useMemo(() => parseBlocks(content), [content]);

  return (
    <View style={styles.root}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'code':
            return <CodeBlock key={idx} language={block.language} code={block.code} />;

          case 'heading': {
            const size = block.level === 1 ? 20 : block.level === 2 ? 18 : 16.5;
            return (
              <Text
                key={idx}
                selectable
                style={[styles.heading, { fontSize: size, color: colors.text.primary }]}
              >
                {renderInline(block.text, colors)}
              </Text>
            );
          }

          case 'quote':
            return (
              <View
                key={idx}
                style={[styles.quote, { borderLeftColor: colors.border.strong }]}
              >
                <Text selectable style={[styles.body, { color: colors.text.secondary }]}>
                  {renderInline(block.text, colors)}
                </Text>
              </View>
            );

          case 'list':
            return (
              <View key={idx} style={styles.list}>
                {block.items.map((item, itemIdx) => (
                  <View key={itemIdx} style={styles.listRow}>
                    <Text style={[styles.listMarker, { color: colors.text.secondary }]}>
                      {item.marker}
                    </Text>
                    <Text selectable style={[styles.body, styles.listText, { color: colors.text.primary }]}>
                      {renderInline(item.text, colors)}
                    </Text>
                  </View>
                ))}
              </View>
            );

          case 'table':
            return (
              <ScrollView
                key={idx}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={[styles.tableWrap, { borderColor: colors.border.hairline }]}
              >
                <View>
                  <View
                    style={[
                      styles.tableRow,
                      {
                        backgroundColor: colors.bg.surface,
                        borderBottomColor: colors.border.hairline,
                      },
                    ]}
                  >
                    {block.headers.map((h, hIdx) => (
                      <Text
                        key={hIdx}
                        style={[styles.tableCell, styles.tableHeader, { color: colors.text.primary }]}
                      >
                        {h}
                      </Text>
                    ))}
                  </View>
                  {block.rows.map((row, rIdx) => (
                    <View
                      key={rIdx}
                      style={[
                        styles.tableRow,
                        { borderBottomColor: colors.border.hairline },
                      ]}
                    >
                      {row.map((cell, cIdx) => (
                        <Text
                          key={cIdx}
                          style={[styles.tableCell, { color: colors.text.primary }]}
                        >
                          {cell}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            );

          case 'hr':
            return (
              <View
                key={idx}
                style={[styles.hr, { backgroundColor: colors.border.hairline }]}
              />
            );

          case 'paragraph':
            return (
              <Text key={idx} selectable style={[styles.body, { color: colors.text.primary }]}>
                {renderInline(block.text, colors)}
              </Text>
            );
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  body: {
    fontFamily: FONTS.sans,
    fontSize: 15.5,
    lineHeight: 24,
  },
  heading: {
    fontFamily: FONTS.sans,
    fontWeight: '600',
    lineHeight: 26,
    marginTop: 6,
  },
  bold: {
    fontWeight: '600',
  },
  italic: {
    fontStyle: 'italic',
  },
  inlineCode: {
    fontFamily: FONTS.mono,
    fontSize: 13,
    borderRadius: 4,
  },
  quote: {
    borderLeftWidth: 2,
    paddingLeft: 12,
    marginVertical: 2,
  },
  list: {
    gap: 4,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  listMarker: {
    fontFamily: FONTS.mono,
    fontSize: 14,
    lineHeight: 24,
    minWidth: 16,
  },
  listText: {
    flex: 1,
  },
  tableWrap: {
    borderWidth: 1,
    borderRadius: 8,
    marginVertical: 6,
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableCell: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    lineHeight: 20,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minWidth: 96,
  },
  tableHeader: {
    fontWeight: '600',
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
});
