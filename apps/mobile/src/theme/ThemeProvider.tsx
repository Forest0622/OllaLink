import React, { createContext, useContext, useMemo } from 'react';
import { useColorScheme } from 'react-native';
import {
  DARK_PALETTE,
  LIGHT_PALETTE,
  type ColorPalette,
  type ResolvedThemeMode,
  type ThemePreference,
} from './tokens';

interface ThemeContextValue {
  mode: ResolvedThemeMode;
  preference: ThemePreference;
  colors: ColorPalette;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'dark',
  preference: 'system',
  colors: DARK_PALETTE,
});

export function ThemeProvider({
  preference,
  children,
}: {
  preference: ThemePreference;
  children: React.ReactNode;
}) {
  const systemScheme = useColorScheme();
  const value = useMemo<ThemeContextValue>(() => {
    const mode: ResolvedThemeMode =
      preference === 'system' ? (systemScheme === 'light' ? 'light' : 'dark') : preference;
    return {
      mode,
      preference,
      colors: mode === 'dark' ? DARK_PALETTE : LIGHT_PALETTE,
    };
  }, [preference, systemScheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
