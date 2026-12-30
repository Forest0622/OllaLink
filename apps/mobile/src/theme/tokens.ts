import { Platform } from 'react-native';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedThemeMode = 'light' | 'dark';

export interface ColorPalette {
  bg: {
    canvas: string;
    sidebar: string;
    surface: string;
    surfaceElevated: string;
    codeBlock: string;
    backdrop: string;
  };
  border: {
    hairline: string;
    strong: string;
  };
  text: {
    primary: string;
    secondary: string;
    muted: string;
  };
  action: {
    primaryBg: string;
    primaryFg: string;
    disabledBg: string;
    disabledFg: string;
  };
  status: {
    onlineDot: string;
    offlineDot: string;
    dangerText: string;
  };
}

export const LIGHT_PALETTE: ColorPalette = {
  bg: {
    canvas: '#FFFFFF',
    sidebar: '#F9F9FA',
    surface: '#F4F4F5',
    surfaceElevated: '#EAEAEF',
    codeBlock: '#F6F6F8',
    backdrop: 'rgba(0, 0, 0, 0.28)',
  },
  border: {
    hairline: 'rgba(0, 0, 0, 0.08)',
    strong: 'rgba(0, 0, 0, 0.22)',
  },
  text: {
    primary: '#0F0F10',
    secondary: '#6B6B70',
    muted: '#98989E',
  },
  action: {
    primaryBg: '#0F0F10',
    primaryFg: '#FFFFFF',
    disabledBg: '#E4E4E7',
    disabledFg: '#A1A1AA',
  },
  status: {
    onlineDot: '#3FA86F',
    offlineDot: '#B0B0B6',
    dangerText: '#C03939',
  },
};

export const DARK_PALETTE: ColorPalette = {
  bg: {
    canvas: '#141414',
    sidebar: '#0F0F10',
    surface: '#1D1D1F',
    surfaceElevated: '#28282B',
    codeBlock: '#18181A',
    backdrop: 'rgba(0, 0, 0, 0.56)',
  },
  border: {
    hairline: 'rgba(255, 255, 255, 0.08)',
    strong: 'rgba(255, 255, 255, 0.22)',
  },
  text: {
    primary: '#F2F2F3',
    secondary: '#94949B',
    muted: '#66666D',
  },
  action: {
    primaryBg: '#F4F4F5',
    primaryFg: '#111112',
    disabledBg: '#27272A',
    disabledFg: '#5A5A60',
  },
  status: {
    onlineDot: '#3DA36C',
    offlineDot: '#56565C',
    dangerText: '#D96060',
  },
};

export const FONTS = {
  sans: Platform.select({
    ios: 'System',
    android: 'Roboto',
    default: 'System',
  }) as string,
  mono: 'JetBrainsMono_400Regular',
  monoMedium: 'JetBrainsMono_500Medium',
  monoSemiBold: 'JetBrainsMono_600SemiBold',
};

export const RADII = {
  composer: 22,
  pill: 999,
  userBubble: 18,
  card: 14,
  codeBlock: 12,
  sheet: 22,
} as const;

export const CONTEXT_LENGTH_STEPS = [4096, 8192, 16384, 32768, 65536, 131072, 262144] as const;
export const TEMPERATURE_STEPS = [0, 0.3, 0.7, 1.0, 1.3, 1.5] as const;
export const TOP_P_STEPS = [0.5, 0.7, 0.85, 0.9, 0.95, 1.0] as const;

export function formatContextLabel(numCtx: number): string {
  return `${Math.round(numCtx / 1024)}k`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / 1_000_000_000;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / 1_000_000;
  return `${mb.toFixed(0)} MB`;
}
