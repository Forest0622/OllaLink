import React, { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { X } from 'lucide-react-native';
import { parseRemotePairInput } from '@ollalink/protocol';
import { FONTS, RADII } from '../theme/tokens';

interface QrScannerOverlayProps {
  visible: boolean;
  onClose: () => void;
  onScanned: (rawPayload: string) => void;
}

/**
 * Monochrome minimalist in-tree QR viewfinder for remote Bridge pairing.
 * Zero gradients, zero shadows, hairline white brackets on pure black canvas.
 */
export function QrScannerOverlay({ visible, onClose, onScanned }: QrScannerOverlayProps) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [invalidHint, setInvalidHint] = useState<string | null>(null);
  const scanLockRef = useRef(false);
  const invalidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!visible) {
      scanLockRef.current = false;
      setInvalidHint(null);
      if (invalidTimerRef.current) {
        clearTimeout(invalidTimerRef.current);
        invalidTimerRef.current = null;
      }
      return;
    }

    if (permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [visible, permission, requestPermission]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  if (!visible) return null;

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (scanLockRef.current) return;
    const raw = (result.data ?? '').trim();
    if (!raw) return;

    const parsed = parseRemotePairInput(raw);
    if (!parsed) {
      scanLockRef.current = true;
      setInvalidHint('未识别为 OllaLink 配对二维码，请对准主机终端二维码');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      invalidTimerRef.current = setTimeout(() => {
        scanLockRef.current = false;
        setInvalidHint(null);
      }, 1500);
      return;
    }

    scanLockRef.current = true;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onScanned(raw);
  };

  const isGranted = Boolean(permission?.granted);
  const isDeniedPermanently = Boolean(permission && !permission.granted && !permission.canAskAgain);

  return (
    <View style={styles.root}>
      {isGranted ? (
        <CameraView
          style={StyleSheet.absoluteFillObject}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={handleBarcodeScanned}
        />
      ) : (
        <View style={styles.permissionFallback}>
          <Text style={styles.permissionTitle}>需要相机权限</Text>
          <Text style={styles.permissionDesc}>
            请允许 OllaLink 访问相机，以扫描桌面主机终端展示的远程配对二维码。
          </Text>
          <Pressable
            onPress={() => {
              if (isDeniedPermanently) {
                void Linking.openSettings();
              } else {
                void requestPermission();
              }
            }}
            style={({ pressed }) => [styles.permissionBtn, pressed && { opacity: 0.78 }]}
          >
            <Text style={styles.permissionBtnText}>
              {isDeniedPermanently ? '前往系统设置' : '授权相机权限'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* Top minimal chrome */}
      <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 8, 20) }]}>
        <Text style={styles.topTitle}>扫码配对</Text>
        <Pressable
          onPress={onClose}
          hitSlop={12}
          accessibilityLabel="关闭扫码"
          style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.65 }]}
        >
          <X size={18} strokeWidth={1.85} color="#FFFFFF" />
        </Pressable>
      </View>

      {/* Monochrome viewfinder frame */}
      {isGranted && (
        <View pointerEvents="none" style={styles.centerOverlay}>
          <View style={styles.reticle}>
            <View style={[styles.corner, styles.cornerTL]} />
            <View style={[styles.corner, styles.cornerTR]} />
            <View style={[styles.corner, styles.cornerBL]} />
            <View style={[styles.corner, styles.cornerBR]} />
          </View>
        </View>
      )}

      {/* Bottom status caption */}
      <View style={[styles.bottomHintWrap, { paddingBottom: Math.max(insets.bottom + 24, 34) }]}>
        <View style={styles.hintPill}>
          <Text style={styles.hintText}>
            {invalidHint ?? '将主机终端 pair --remote 生成的二维码置于框内'}
          </Text>
        </View>
      </View>
    </View>
  );
}

const CORNER_SIZE = 24;
const CORNER_THICKNESS = 2.5;

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
    zIndex: 60,
    elevation: 60,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  topTitle: {
    fontFamily: FONTS.sans,
    fontSize: 16,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.28)',
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticle: {
    width: 244,
    height: 244,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    borderRadius: 12,
  },
  corner: {
    position: 'absolute',
    width: CORNER_SIZE,
    height: CORNER_SIZE,
    borderColor: '#FFFFFF',
  },
  cornerTL: {
    top: -1,
    left: -1,
    borderTopWidth: CORNER_THICKNESS,
    borderLeftWidth: CORNER_THICKNESS,
    borderTopLeftRadius: 12,
  },
  cornerTR: {
    top: -1,
    right: -1,
    borderTopWidth: CORNER_THICKNESS,
    borderRightWidth: CORNER_THICKNESS,
    borderTopRightRadius: 12,
  },
  cornerBL: {
    bottom: -1,
    left: -1,
    borderBottomWidth: CORNER_THICKNESS,
    borderLeftWidth: CORNER_THICKNESS,
    borderBottomLeftRadius: 12,
  },
  cornerBR: {
    bottom: -1,
    right: -1,
    borderBottomWidth: CORNER_THICKNESS,
    borderRightWidth: CORNER_THICKNESS,
    borderBottomRightRadius: 12,
  },
  bottomHintWrap: {
    position: 'absolute',
    bottom: 0,
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  hintPill: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: RADII.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    backgroundColor: 'rgba(0, 0, 0, 0.68)',
  },
  hintText: {
    fontFamily: FONTS.mono,
    fontSize: 12,
    color: '#F2F2F3',
    textAlign: 'center',
  },
  permissionFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  permissionTitle: {
    fontFamily: FONTS.sans,
    fontSize: 17,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  permissionDesc: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    lineHeight: 20,
    color: '#A1A1AA',
    textAlign: 'center',
  },
  permissionBtn: {
    marginTop: 6,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: RADII.pill,
    backgroundColor: '#FFFFFF',
  },
  permissionBtnText: {
    fontFamily: FONTS.sans,
    fontSize: 14,
    fontWeight: '600',
    color: '#0F0F10',
  },
});
