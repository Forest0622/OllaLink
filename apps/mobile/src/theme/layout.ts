import { useWindowDimensions } from 'react-native';

export interface ResponsiveLayout {
  width: number;
  height: number;
  isLandscape: boolean;
  /** iPhone or narrow iPad Slide Over (< 700pt) */
  isCompact: boolean;
  /** Any tablet width >= 700pt (iPad mini Portrait and above) */
  isTablet: boolean;
  /** Wide desktop-class iPad layout >= 960pt (iPad Pro 13" Portrait/Landscape, iPad 11"/mini Landscape) */
  isWideSplit: boolean;
  /** Centered chat reading & composer max width */
  contentMaxWidth: number;
  /** Centered floating dialog width on tablet */
  sheetMaxWidth: number;
  /** Centered settings modal width on tablet */
  settingsMaxWidth: number;
  /** Persistent sidebar width on wide iPad */
  sidebarWidth: number;
}

/**
 * Dynamic responsive breakpoints driven by `useWindowDimensions()` so OllaLink
 * smoothly adapts to iPhone, iPad mini, iPad Air/Pro 11", iPad Pro 13",
 * Portrait/Landscape rotations, Split View, and Stage Manager.
 */
export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const isCompact = width < 700;
  const isTablet = width >= 700;
  const isWideSplit = width >= 960;

  return {
    width,
    height,
    isLandscape,
    isCompact,
    isTablet,
    isWideSplit,
    contentMaxWidth: isWideSplit ? 760 : isTablet ? 700 : width,
    sheetMaxWidth: isTablet ? Math.min(540, width - 48) : width,
    settingsMaxWidth: isTablet ? Math.min(620, width - 48) : width,
    sidebarWidth: width >= 1200 ? 290 : 268,
  };
}
