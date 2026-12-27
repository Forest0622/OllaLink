import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';

interface OllaLinkLogoProps {
  size?: number;
  color: string;
}

/**
 * Original minimalist monochrome line emblem for OllaLink
 * (two interlocking geometric link rings + central core node).
 * Explicitly avoids any Ollama trademarked imagery.
 */
export function OllaLinkLogo({ size = 40, color }: OllaLinkLogoProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" fill="none">
      <Circle cx="16.5" cy="20" r="9.5" stroke={color} strokeWidth="1.75" />
      <Circle cx="23.5" cy="20" r="9.5" stroke={color} strokeWidth="1.75" />
      <Circle cx="20" cy="20" r="2.25" fill={color} />
      <Path
        d="M20 7.5V10.5M20 29.5V32.5"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </Svg>
  );
}
