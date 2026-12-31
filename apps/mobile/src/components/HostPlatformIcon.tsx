import React from 'react';
import { Laptop, Monitor, Server } from 'lucide-react-native';
import type { HostPlatform } from '@ollalink/protocol';

interface HostPlatformIconProps {
  platform?: HostPlatform | null;
  color: string;
  size?: number;
}

/**
 * Monochrome desktop host icon reflecting macOS / Windows / Linux platform metadata.
 */
export function HostPlatformIcon({ platform, color, size = 18 }: HostPlatformIconProps) {
  if (platform === 'windows') {
    return <Monitor size={size} strokeWidth={1.75} color={color} />;
  }
  if (platform === 'linux') {
    return <Server size={size} strokeWidth={1.75} color={color} />;
  }
  return <Laptop size={size} strokeWidth={1.75} color={color} />;
}
