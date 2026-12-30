const { withInfoPlist, withAndroidManifest } = require('@expo/config-plugins');

const BONJOUR_SERVICE = '_ollalink._tcp';

/**
 * Expo Config Plugin that injects:
 * - iOS NSLocalNetworkUsageDescription
 * - iOS NSBonjourServices containing `_ollalink._tcp`
 * - iOS NSAppTransportSecurity.NSAllowsLocalNetworking = true (LAN only)
 * - Android CHANGE_WIFI_MULTICAST_STATE permission for NSD/mDNS discovery
 */
function withLocalNetwork(config) {
  config = withInfoPlist(config, (mod) => {
    mod.modResults.NSLocalNetworkUsageDescription =
      mod.modResults.NSLocalNetworkUsageDescription ||
      'OllaLink 需要访问本地网络，以自动发现并连接同一局域网中 Mac 上运行的 Ollama 服务。';
    mod.modResults.NSPhotoLibraryUsageDescription =
      mod.modResults.NSPhotoLibraryUsageDescription ||
      'OllaLink 需要访问相册，以便将图片发送给多模态视觉大模型进行分析。';
    mod.modResults.NSCameraUsageDescription =
      mod.modResults.NSCameraUsageDescription ||
      'OllaLink 需要使用相机扫描远程配对二维码，或拍照发送给多模态视觉大模型进行分析。';

    const existingServices = Array.isArray(mod.modResults.NSBonjourServices)
      ? mod.modResults.NSBonjourServices
      : [];
    if (!existingServices.includes(BONJOUR_SERVICE)) {
      mod.modResults.NSBonjourServices = [...existingServices, BONJOUR_SERVICE];
    }

    const existingAts =
      mod.modResults.NSAppTransportSecurity &&
      typeof mod.modResults.NSAppTransportSecurity === 'object'
        ? mod.modResults.NSAppTransportSecurity
        : {};

    mod.modResults.NSAppTransportSecurity = {
      ...existingAts,
      NSAllowsLocalNetworking: true,
    };

    if (!mod.modResults.UIApplicationSceneManifest) {
      mod.modResults.UIApplicationSceneManifest = {
        UIApplicationSupportsMultipleScenes: false,
        UISceneConfigurations: {
          UIWindowSceneSessionRoleApplication: [
            {
              UISceneConfigurationName: 'Default Configuration',
              UISceneDelegateClassName: 'OllaLinkSceneDelegate',
            },
          ],
        },
      };
    }

    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }

    const requiredPermissions = [
      'android.permission.INTERNET',
      'android.permission.ACCESS_WIFI_STATE',
      'android.permission.CHANGE_WIFI_MULTICAST_STATE',
    ];

    for (const perm of requiredPermissions) {
      const exists = manifest['uses-permission'].some(
        (entry) => entry.$ && entry.$['android:name'] === perm,
      );
      if (!exists) {
        manifest['uses-permission'].push({
          $: { 'android:name': perm },
        });
      }
    }

    return mod;
  });

  return config;
}

module.exports = withLocalNetwork;
