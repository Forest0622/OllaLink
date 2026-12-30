import React, { useEffect } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_600SemiBold,
  useFonts,
} from '@expo-google-fonts/jetbrains-mono';
import { StatusBar } from 'expo-status-bar';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ChatComposer } from './components/ChatComposer';
import { ConversationParamsSheet } from './components/ConversationParamsSheet';
import { DiscoverySheet } from './components/DiscoverySheet';
import { MessageList } from './components/MessageList';
import { ModelPickerSheet } from './components/ModelPickerSheet';
import { SettingsModal } from './components/SettingsModal';
import { SideDrawer, SidebarPanel } from './components/SideDrawer';
import { TopBar } from './components/TopBar';
import { useAppStore } from './state/useAppStore';
import { useResponsiveLayout } from './theme/layout';
import { ThemeProvider, useTheme } from './theme/ThemeProvider';

function ChatShell() {
  const { mode, colors } = useTheme();
  const layout = useResponsiveLayout();
  const bootstrap = useAppStore((s) => s.bootstrap);
  const setDrawerOpen = useAppStore((s) => s.setDrawerOpen);
  const isSidebarCollapsed = useAppStore((s) => s.isSidebarCollapsed);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Dedicated left-edge swipe strip on compact/medium layouts to open the history drawer
  const openDrawerGesture = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX(20)
    .failOffsetY([-20, 20])
    .onEnd((e) => {
      if (e.translationX > 44 || e.velocityX > 200) {
        setDrawerOpen(true);
      }
    });

  const showPersistentSidebar = layout.isWideSplit && !isSidebarCollapsed;

  return (
    <View style={[styles.flex, { backgroundColor: colors.bg.canvas }]}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />

      <View style={styles.shellRow}>
        {showPersistentSidebar ? (
          <View
            style={[
              styles.persistentSidebarWrap,
              {
                width: layout.sidebarWidth,
                backgroundColor: colors.bg.sidebar,
                borderRightColor: colors.border.hairline,
              },
            ]}
          >
            <SidebarPanel embedded />
          </View>
        ) : null}

        <SafeAreaView
          style={[styles.safe, { backgroundColor: colors.bg.canvas }]}
          edges={showPersistentSidebar ? ['top', 'bottom', 'right'] : ['top', 'bottom', 'left', 'right']}
        >
          <KeyboardAvoidingView
            style={styles.flex}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <TopBar />
            <View style={styles.flex}>
              <MessageList />
            </View>
            <ChatComposer />
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>

      {!layout.isWideSplit && (
        <GestureDetector gesture={openDrawerGesture}>
          <View style={styles.edgeSwipeStrip} />
        </GestureDetector>
      )}

      {!layout.isWideSplit && <SideDrawer />}
      <ModelPickerSheet />
      <DiscoverySheet />
      <ConversationParamsSheet />
      <SettingsModal />
    </View>
  );
}

export default function App() {
  const themePreference = useAppStore((s) => s.themePreference);
  useFonts({
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
    JetBrainsMono_600SemiBold,
  });

  return (
    <GestureHandlerRootView style={styles.flex}>
      <SafeAreaProvider>
        <ThemeProvider preference={themePreference}>
          <ChatShell />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  shellRow: {
    flex: 1,
    flexDirection: 'row',
  },
  persistentSidebarWrap: {
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  safe: {
    flex: 1,
  },
  edgeSwipeStrip: {
    position: 'absolute',
    left: 0,
    top: 96,
    bottom: 110,
    width: 20,
    zIndex: 5,
  },
});
