const fs = require('fs');
const path = require('path');
const {
  withInfoPlist,
  withAndroidManifest,
  withAndroidStyles,
  withMainActivity,
  withDangerousMod,
  withAppBuildGradle,
  withProjectBuildGradle,
  withGradleProperties,
} = require('@expo/config-plugins');

const BONJOUR_SERVICE = '_ollalink._tcp';

const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<!--
  OllaLink Android Network Security Config:
  - Android XML <domain-config> does not support CIDR blocks (e.g. 192.168.0.0/16),
    so base-config permits LAN RFC1918 IP literals (for e2ee-v1 LAN ws:// and /blobs/:ticket)
    while known public origins are pinned to strict TLS here AND all outbound URLs are
    enforced by assertSafeTransportUrl() in JS (blocking cleartext to any public host/IP).
-->
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>

    <!-- Enforce strict HTTPS/WSS on public registries, relays, and mirrors -->
    <domain-config cleartextTrafficPermitted="false">
        <domain includeSubdomains="true">registry.ollama.ai</domain>
        <domain includeSubdomains="true">ollama.com</domain>
        <domain includeSubdomains="true">huggingface.co</domain>
        <domain includeSubdomains="true">hf-mirror.com</domain>
        <domain includeSubdomains="true">workers.dev</domain>
        <domain includeSubdomains="true">cloudflare.com</domain>
        <domain includeSubdomains="true">github.com</domain>
        <domain includeSubdomains="true">githubusercontent.com</domain>
    </domain-config>
</network-security-config>
`;

const LLAMA_PROGUARD_MARKER = '# OllaLink llama.rn keep rules';
const LLAMA_PROGUARD_RULES = `
${LLAMA_PROGUARD_MARKER}
-keep class com.rnllama.** { *; }
`;

const RELEASE_SIGNING_MARKER = '// OllaLink optional release signing config';

/**
 * Injects optional release keystore signing into android/app/build.gradle.
 * When OLLALINK_ANDROID_KEYSTORE_PATH (and passwords/alias) are provided via env
 * (e.g. in GitHub Actions Release workflow), release APKs are signed with the
 * production keystore; otherwise falls back cleanly to debug signing for local builds.
 */
function injectReleaseSigningConfig(buildGradle) {
  if (buildGradle.includes(RELEASE_SIGNING_MARKER)) {
    return buildGradle;
  }

  let updated = buildGradle;

  const signingSnippet = `        ${RELEASE_SIGNING_MARKER}
        release {
            def ksPath = System.getenv("OLLALINK_ANDROID_KEYSTORE_PATH")
            if (ksPath != null && !ksPath.trim().isEmpty() && file(ksPath).exists()) {
                storeFile file(ksPath)
                storePassword System.getenv("OLLALINK_ANDROID_KEYSTORE_PASSWORD") ?: ""
                keyAlias System.getenv("OLLALINK_ANDROID_KEY_ALIAS") ?: ""
                keyPassword System.getenv("OLLALINK_ANDROID_KEY_PASSWORD") ?: ""
            }
        }
    }`;

  // Insert signingConfigs.release right after the closing brace of signingConfigs.debug
  const signingBlockRegex = /(signingConfigs\s*\{[\s\S]*?debug\s*\{[\s\S]*?\}\s*)(\})/;
  if (signingBlockRegex.test(updated)) {
    updated = updated.replace(signingBlockRegex, `$1\n${signingSnippet}`);
  }

  // Update buildTypes.release (not buildTypes.debug) to use signingConfigs.release when keystore env is present
  const releaseSigningRegex = /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug/;
  if (releaseSigningRegex.test(updated)) {
    updated = updated.replace(
      releaseSigningRegex,
      `$1(System.getenv("OLLALINK_ANDROID_KEYSTORE_PATH") && file(System.getenv("OLLALINK_ANDROID_KEYSTORE_PATH")).exists() ? signingConfigs.release : signingConfigs.debug)`,
    );
  }

  return updated;
}

/**
 * Expo Config Plugin that injects:
 * - iOS NSLocalNetworkUsageDescription / NSBonjourServices / NSAllowsLocalNetworking
 * - Android permissions (INTERNET, ACCESS_NETWORK_STATE, ACCESS_WIFI_STATE, CHANGE_WIFI_MULTICAST_STATE)
 * - Android res/xml/network_security_config.xml + manifest reference
 * - Android optional OpenCL native library declaration for llama.rn GPU acceleration
 * - Android ProGuard keep rule for com.rnllama.** and env-driven Release signing config
 */
function withLocalNetwork(config) {
  config = withInfoPlist(config, (mod) => {
    mod.modResults.NSLocalNetworkUsageDescription =
      mod.modResults.NSLocalNetworkUsageDescription ||
      'OllaLink 需要访问本地网络，以自动发现并连接同一局域网中运行的 Ollama 服务。';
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
      'android.permission.ACCESS_NETWORK_STATE',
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

    const app = manifest.application && manifest.application[0];
    if (app) {
      app.$ = app.$ || {};
      app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
      // Ensure broad usesCleartextTraffic is not forced alongside networkSecurityConfig
      delete app.$['android:usesCleartextTraffic'];

      if (!app['uses-native-library']) {
        app['uses-native-library'] = [];
      }
      const hasOpenCl = app['uses-native-library'].some(
        (entry) => entry.$ && entry.$['android:name'] === 'libOpenCL.so',
      );
      if (!hasOpenCl) {
        app['uses-native-library'].push({
          $: {
            'android:name': 'libOpenCL.so',
            'android:required': 'false',
          },
        });
      }
    }

    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const projectRoot = mod.modRequest.platformProjectRoot;
      const xmlDir = path.join(projectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(xmlDir, 'network_security_config.xml'),
        NETWORK_SECURITY_CONFIG_XML,
        'utf8',
      );

      const proguardPath = path.join(projectRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(proguardPath)) {
        const existing = fs.readFileSync(proguardPath, 'utf8');
        if (!existing.includes(LLAMA_PROGUARD_MARKER)) {
          fs.writeFileSync(proguardPath, `${existing.trimEnd()}\n${LLAMA_PROGUARD_RULES}`, 'utf8');
        }
      }

      return mod;
    },
  ]);

  config = withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language === 'groovy') {
      mod.modResults.contents = injectReleaseSigningConfig(mod.modResults.contents);
    }
    return mod;
  });

  // Pin Kotlin Gradle Plugin to project ext.kotlinVersion (1.9.25) so Compose Compiler 1.5.15
  // in expo-modules-core@2.2.x matches Kotlin 1.9.25 instead of RN 0.76.6's 1.9.24 catalog default.
  config = withProjectBuildGradle(config, (mod) => {
    if (mod.modResults.language === 'groovy') {
      mod.modResults.contents = mod.modResults.contents.replace(
        /classpath\(['"]org\.jetbrains\.kotlin:kotlin-gradle-plugin['"]\)/,
        'classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion")',
      );
    }
    return mod;
  });

  // Seamless Edge-to-Edge on Android 11-16: draw behind status bar and gesture nav bar
  // without a white contrast scrim in dark mode (uses androidx.core.view.WindowCompat,
  // bundled by React Native with zero extra Gradle dependencies).
  config = withMainActivity(config, (mod) => {
    let contents = mod.modResults.contents;
    if (mod.modResults.language === 'kt') {
      if (!contents.includes('import androidx.core.view.WindowCompat')) {
        contents = contents.replace(
          'import android.os.Bundle',
          'import android.graphics.Color\nimport android.os.Bundle\nimport androidx.core.view.WindowCompat',
        );
      }
      if (!contents.includes('WindowCompat.setDecorFitsSystemWindows')) {
        contents = contents.replace(
          'super.onCreate(null)',
          [
            'super.onCreate(null)',
            '    WindowCompat.setDecorFitsSystemWindows(window, false)',
            '    window.statusBarColor = Color.TRANSPARENT',
            '    window.navigationBarColor = Color.TRANSPARENT',
            '    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {',
            '      window.isNavigationBarContrastEnforced = false',
            '    }',
          ].join('\n'),
        );
      }
      mod.modResults.contents = contents;
    }
    return mod;
  });

  config = withAndroidStyles(config, (mod) => {
    const styles = mod.modResults.resources && mod.modResults.resources.style;
    if (Array.isArray(styles)) {
      const appTheme = styles.find((s) => s.$ && s.$.name === 'AppTheme');
      if (appTheme) {
        appTheme.$.parent = 'Theme.AppCompat.DayNight.NoActionBar';
        appTheme.item = Array.isArray(appTheme.item) ? appTheme.item : [];

        const upsertItem = (name, value, extraAttrs = {}) => {
          const existing = appTheme.item.find((i) => i.$ && i.$.name === name);
          if (existing) {
            existing._ = value;
            Object.assign(existing.$, extraAttrs);
          } else {
            appTheme.item.push({ $: { name, ...extraAttrs }, _: value });
          }
        };

        upsertItem('android:statusBarColor', '@android:color/transparent');
        upsertItem('android:navigationBarColor', '@android:color/transparent');
        upsertItem('android:enforceNavigationBarContrast', 'false', {
          'tools:targetApi': 'q',
        });
      }
    }
    return mod;
  });

  // llama.rn@0.13+ extends Codegen's NativeRNLlamaSpec on Android, requiring New Architecture.
  config = withGradleProperties(config, (mod) => {
    const existing = mod.modResults.find(
      (item) => item.type === 'property' && item.key === 'newArchEnabled',
    );
    if (existing) {
      existing.value = 'true';
    } else {
      mod.modResults.push({ type: 'property', key: 'newArchEnabled', value: 'true' });
    }
    return mod;
  });

  return config;
}

module.exports = withLocalNetwork;
