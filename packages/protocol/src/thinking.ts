export interface ParsedThinkingEvent {
  type: 'thinking' | 'content';
  text: string;
}

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

/**
 * Finds the length of the longest suffix of `text` that is a strict prefix of `tag`.
 * Used to hold back partial tags split across arbitrary streaming chunk boundaries.
 */
function findPartialTagSuffixLength(text: string, tag: string): number {
  const maxCheck = Math.min(text.length, tag.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Incremental streaming parser for reasoning models.
 * Supports both:
 * 1) Native Ollama `message.thinking` deltas
 * 2) Inline `<think>...</think>` blocks inside `message.content`
 */
export class ThinkingStreamParser {
  private insideThinkTag = false;
  private buffer = '';
  private stripLeadingNewlinesAfterClose = false;
  private hasEmittedThinking = false;
  private hasEmittedContent = false;
  private thinkingStartedAtMs: number | null = null;
  private thoughtDurationMs: number | null = null;

  constructor(private readonly nowFn: () => number = () => Date.now()) {}

  get isThinking(): boolean {
    return this.insideThinkTag || (this.hasEmittedThinking && !this.hasEmittedContent);
  }

  get durationMs(): number | null {
    if (this.thoughtDurationMs !== null) {
      return this.thoughtDurationMs;
    }
    if (this.thinkingStartedAtMs !== null) {
      return Math.max(0, this.nowFn() - this.thinkingStartedAtMs);
    }
    return null;
  }

  private markThinkingStart(): void {
    if (this.thinkingStartedAtMs === null) {
      this.thinkingStartedAtMs = this.nowFn();
    }
    this.hasEmittedThinking = true;
  }

  private markThinkingEndIfNeeded(): void {
    if (this.thinkingStartedAtMs !== null && this.thoughtDurationMs === null) {
      this.thoughtDurationMs = Math.max(0, this.nowFn() - this.thinkingStartedAtMs);
    }
  }

  /**
   * Push native `message.thinking` delta when upstream already separates thinking.
   */
  pushNativeThinking(text: string): ParsedThinkingEvent[] {
    if (!text) return [];
    this.markThinkingStart();
    return [{ type: 'thinking', text }];
  }

  /**
   * Push incremental `message.content` delta and split any inline `<think>...</think>` blocks.
   */
  pushContent(delta: string): ParsedThinkingEvent[] {
    if (!delta) return [];

    const events: ParsedThinkingEvent[] = [];
    this.buffer += delta;

    while (this.buffer.length > 0) {
      if (this.insideThinkTag) {
        const closeIdx = this.buffer.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          const thinkingPart = this.buffer.slice(0, closeIdx);
          if (thinkingPart) {
            this.markThinkingStart();
            events.push({ type: 'thinking', text: thinkingPart });
          }
          this.insideThinkTag = false;
          this.markThinkingEndIfNeeded();
          this.stripLeadingNewlinesAfterClose = true;
          this.buffer = this.buffer.slice(closeIdx + CLOSE_TAG.length);
          continue;
        }

        const holdLen = findPartialTagSuffixLength(this.buffer, CLOSE_TAG);
        const safeLen = this.buffer.length - holdLen;
        if (safeLen > 0) {
          const thinkingPart = this.buffer.slice(0, safeLen);
          this.markThinkingStart();
          events.push({ type: 'thinking', text: thinkingPart });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      } else {
        if (this.stripLeadingNewlinesAfterClose) {
          const stripped = this.buffer.replace(/^\r?\n+/, '');
          if (stripped.length === 0) {
            // Buffer contained only newlines; keep stripping on next chunk
            this.buffer = '';
            break;
          }
          if (stripped.length !== this.buffer.length) {
            this.buffer = stripped;
          }
          this.stripLeadingNewlinesAfterClose = false;
        }

        const openIdx = this.buffer.indexOf(OPEN_TAG);
        if (openIdx !== -1) {
          const contentBefore = this.buffer.slice(0, openIdx);
          if (contentBefore) {
            this.hasEmittedContent = true;
            this.markThinkingEndIfNeeded();
            events.push({ type: 'content', text: contentBefore });
          }
          this.insideThinkTag = true;
          this.markThinkingStart();
          this.buffer = this.buffer.slice(openIdx + OPEN_TAG.length);
          continue;
        }

        const holdLen = findPartialTagSuffixLength(this.buffer, OPEN_TAG);
        const safeLen = this.buffer.length - holdLen;
        if (safeLen > 0) {
          const contentPart = this.buffer.slice(0, safeLen);
          this.hasEmittedContent = true;
          this.markThinkingEndIfNeeded();
          events.push({ type: 'content', text: contentPart });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      }
    }

    return events;
  }

  /**
   * Flushes any held-back partial tag characters once the stream finishes.
   */
  flush(): ParsedThinkingEvent[] {
    if (!this.buffer) {
      this.markThinkingEndIfNeeded();
      return [];
    }
    const remaining = this.buffer;
    this.buffer = '';
    if (this.insideThinkTag) {
      this.markThinkingStart();
      this.markThinkingEndIfNeeded();
      return [{ type: 'thinking', text: remaining }];
    }
    this.hasEmittedContent = true;
    this.markThinkingEndIfNeeded();
    return [{ type: 'content', text: remaining }];
  }
}
