import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'OllaLink',
  slug: 'ollalink',
  version: '1.2.0',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  splash: {
    image: './assets/splash-icon.png',
    resizeMode: 'contain',
    backgroundColor: '#FFFFFF',
  },
  scheme: 'ollalink',
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'dev.ollalink.mobile',
    icon: {
      light: './assets/icon.png',
      dark: './assets/icon-dark.png',
    },
    config: {
      usesNonExemptEncryption: false,
    },
  },
  android: {
    package: 'dev.ollalink.mobile',
    versionCode: 10200,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon-foreground.png',
      monochromeImage: './assets/adaptive-icon-monochrome.png',
      backgroundColor: '#FFFFFF',
    },
  },
  androidStatusBar: {
    translucent: true,
  },
  plugins: [
    'expo-sqlite',
    'expo-secure-store',
    [
      'expo-camera',
      {
        cameraPermission:
          'OllaLink 需要使用相机扫描远程配对二维码，或拍摄照片发送给多模态视觉大模型。',
      },
    ],
    './plugins/withLocalNetwork.js',
  ],
});
