import QRCode from 'qrcode';

export interface RenderTerminalQrOptions {
  /** Quiet zone thickness in QR modules (default: 2) */
  margin?: number;
  /** Leading spaces before each line for visual alignment (default: 2) */
  indent?: number;
  /** Wrap each row with black-on-white ANSI colors so dark & light terminals scan reliably */
  ansi?: boolean;
}

/**
 * Renders a compact half-height Unicode QR code suitable for macOS, Windows, and Linux terminals.
 * Uses pure JS `qrcode` (zero native deps, SEA-compatible) with error correction level L for compactness.
 */
export function renderTerminalQr(payload: string, options: RenderTerminalQrOptions = {}): string {
  const margin = options.margin ?? 2;
  const indent = ' '.repeat(options.indent ?? 2);
  const useAnsi = options.ansi ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

  const qr = QRCode.create(payload, { errorCorrectionLevel: 'L' });
  const size = qr.modules.size;
  const total = size + margin * 2;

  const isDark = (row: number, col: number): boolean => {
    const r = row - margin;
    const c = col - margin;
    if (r < 0 || c < 0 || r >= size || c >= size) {
      return false;
    }
    return Boolean(qr.modules.get(r, c));
  };

  const lines: string[] = [];
  for (let row = 0; row < total; row += 2) {
    let line = '';
    for (let col = 0; col < total; col += 1) {
      const topDark = isDark(row, col);
      const bottomDark = row + 1 < total ? isDark(row + 1, col) : false;

      if (useAnsi) {
        // Black foreground (30) on white background (47): dark module = foreground block
        if (topDark && bottomDark) line += '█';
        else if (topDark && !bottomDark) line += '▀';
        else if (!topDark && bottomDark) line += '▄';
        else line += ' ';
      } else {
        // Plain fallback optimized for dark terminal backgrounds: light module = block
        if (!topDark && !bottomDark) line += '█';
        else if (!topDark && bottomDark) line += '▀';
        else if (topDark && !bottomDark) line += '▄';
        else line += ' ';
      }
    }

    lines.push(useAnsi ? `${indent}\x1b[30;47m${line}\x1b[0m` : `${indent}${line}`);
  }

  return lines.join('\n');
}

/**
 * Generates a crisp monochrome vector SVG QR code for the local loopback GUI pairing page.
 */
export async function renderSvgQr(payload: string): Promise<string> {
  return QRCode.toString(payload, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    color: {
      dark: '#0F0F10',
      light: '#FFFFFF',
    },
  });
}
