import React, { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface KeyboardAvoidContainerProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /**
   * Set true when this container already reserves bottom safe-area inset
   * (e.g. inside SafeAreaView with bottom edge or a sheet with paddingBottom >= insets.bottom).
   */
  deductBottomInset?: boolean;
}

/**
 * Cross-platform keyboard avoidance container:
 * - iOS: uses native KeyboardAvoidingView behavior="padding".
 * - Android: avoids React Native's KeyboardAvoidingView residual-padding bug on dismiss,
 *   and adapts automatically across both Android <= 14 (adjustResize) and Android 15+
 *   (Edge-to-Edge where adjustResize no longer shrinks the window).
 */
export function KeyboardAvoidContainer({
  children,
  style,
  deductBottomInset = true,
}: KeyboardAvoidContainerProps) {
  const insets = useSafeAreaInsets();
  const [androidPadding, setAndroidPadding] = useState(0);
  const maxUnobstructedHeightRef = useRef<number>(0);
  const latestLayoutHeightRef = useRef<number>(0);
  const keyboardVisibleRef = useRef(false);

  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardVisibleRef.current = true;
      const kbHeight = e.endCoordinates?.height ?? 0;
      if (kbHeight <= 0) {
        setAndroidPadding(0);
        return;
      }

      // Compute how much Android's adjustResize already shrunk this container (0 on API 35+ Edge-to-Edge)
      const baseHeight = maxUnobstructedHeightRef.current;
      const currentHeight = latestLayoutHeightRef.current;
      const alreadyShrunk =
        baseHeight > 0 && currentHeight > 0 ? Math.max(0, baseHeight - currentHeight) : 0;

      const bottomDeduction = deductBottomInset ? insets.bottom : 0;
      const needed = Math.max(0, Math.round(kbHeight - alreadyShrunk - bottomDeduction));
      setAndroidPadding(needed);
    });

    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      keyboardVisibleRef.current = false;
      setAndroidPadding(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [deductBottomInset, insets.bottom]);

  if (Platform.OS === 'ios') {
    return (
      <KeyboardAvoidingView style={style} behavior="padding">
        {children}
      </KeyboardAvoidingView>
    );
  }

  const handleLayout = (ev: LayoutChangeEvent) => {
    const h = ev.nativeEvent.layout.height;
    latestLayoutHeightRef.current = h;
    if (!keyboardVisibleRef.current && h > maxUnobstructedHeightRef.current) {
      maxUnobstructedHeightRef.current = h;
    }
  };

  return (
    <View
      onLayout={handleLayout}
      style={[style, androidPadding > 0 ? { paddingBottom: androidPadding } : null]}
    >
      {children}
    </View>
  );
}
