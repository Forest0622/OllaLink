import React, { useState } from 'react';
import {
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import {
  ArrowUp,
  Camera,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Plus,
  Square,
  X,
} from 'lucide-react-native';
import { useAppStore, type ComposerAttachment } from '../state/useAppStore';
import { useResponsiveLayout } from '../theme/layout';
import { useTheme } from '../theme/ThemeProvider';
import { FONTS, RADII } from '../theme/tokens';

const MAX_ATTACHMENTS = 4;
const MAX_TEXT_FILE_BYTES = 256 * 1024; // 256 KB raw read ceiling for text/code files

export function ChatComposer() {
  const { colors } = useTheme();
  const layout = useResponsiveLayout();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [focused, setFocused] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);

  const isStreaming = useAppStore((s) => s.isStreaming);
  const activeModel = useAppStore((s) => s.activeModel);
  const activeProvider = useAppStore((s) => s.activeProvider);
  const localModels = useAppStore((s) => s.localModels);
  const connectionStatus = useAppStore((s) => s.connectionStatus);
  const setModelPickerOpen = useAppStore((s) => s.setModelPickerOpen);
  const sendMessage = useAppStore((s) => s.sendMessage);
  const abortStreaming = useAppStore((s) => s.abortStreaming);

  const activeLocalHasVision =
    activeProvider === 'on-device' &&
    Boolean(localModels.find((m) => m.modelId === activeModel)?.mmprojPath);

  const warnIfOnDeviceLacksVision = () => {
    if (activeProvider === 'on-device' && !activeLocalHasVision) {
      Alert.alert(
        '当前本地模型不支持识图',
        '该本地模型未包含多模态视觉投影层（mmproj）。可切换至「远程主机」视觉模型，或拉取带 mmproj 的端侧视觉模型（如 moondream）。',
        [
          { text: '稍后再说', style: 'cancel' },
          {
            text: '切换模型',
            onPress: () => setModelPickerOpen(true),
          },
        ],
      );
    }
  };

  const canSend = (text.trim().length > 0 || attachments.length > 0) && !isStreaming;

  const handlePrimaryAction = () => {
    if (isStreaming) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      abortStreaming();
      return;
    }
    if (!canSend) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const payloadText = text;
    const payloadAttachments = attachments;
    setText('');
    setAttachments([]);
    void sendMessage(payloadText, payloadAttachments);
  };

  const appendAttachment = (item: ComposerAttachment) => {
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        Alert.alert('附件已达上限', `单条消息最多附加 ${MAX_ATTACHMENTS} 个图片或文件。`);
        return prev;
      }
      return [...prev, item];
    });
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  const pickImageFromLibrary = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('需要相册权限', '请在系统设置中允许 OllaLink 访问相册。');
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.72,
      base64: true,
      allowsMultipleSelection: false,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    if (!asset.base64) {
      Alert.alert('读取图片失败', '无法编码所选图片，请重试。');
      return;
    }
    warnIfOnDeviceLacksVision();
    appendAttachment({
      id: `img-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      kind: 'image',
      name: asset.fileName ?? '照片.jpg',
      uri: asset.uri,
      base64: asset.base64,
      sizeBytes: asset.fileSize ?? undefined,
    });
  };

  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('需要相机权限', '请在系统设置中允许 OllaLink 使用相机。');
      return;
    }
    const res = await ImagePicker.launchCameraAsync({
      quality: 0.72,
      base64: true,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    if (!asset.base64) return;
    warnIfOnDeviceLacksVision();
    appendAttachment({
      id: `cam-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      kind: 'image',
      name: asset.fileName ?? '拍摄照片.jpg',
      uri: asset.uri,
      base64: asset.base64,
      sizeBytes: asset.fileSize ?? undefined,
    });
  };

  const pickCodeOrTextFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type:
        Platform.OS === 'android'
          ? ['text/*', 'application/json', 'application/xml', '*/*']
          : [
              'text/*',
              'application/json',
              'application/xml',
              'application/javascript',
              'application/x-yaml',
              'public.source-code',
              'public.plain-text',
            ],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const file = res.assets[0];
    if (file.size && file.size > MAX_TEXT_FILE_BYTES) {
      Alert.alert('文件过大', '文本或代码附件请控制在 256 KB 以内，以免超出上下文长度。');
      return;
    }
    try {
      const content = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.UTF8,
      });
      appendAttachment({
        id: `file-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        kind: 'file',
        name: file.name,
        uri: file.uri,
        textContent: content,
        sizeBytes: file.size ?? content.length,
      });
    } catch {
      Alert.alert('无法读取文件', '仅支持 UTF-8 编码的文本、Markdown、JSON 或源代码文件。');
    }
  };

  const handleAttach = () => {
    if (isStreaming) return;
    setAttachMenuOpen((prev) => !prev);
  };

  const modelLabel = activeModel ?? (connectionStatus === 'connected' ? '选择模型' : '未选模型');

  return (
    <View
      style={[
        styles.outer,
        {
          backgroundColor: colors.bg.canvas,
          paddingHorizontal: layout.isTablet ? 24 : 14,
          paddingBottom: layout.isTablet ? 14 : 6,
        },
      ]}
    >
      <View
        style={[
          styles.composerRail,
          layout.isTablet && {
            maxWidth: layout.contentMaxWidth,
            alignSelf: 'center',
          },
        ]}
      >
        {attachMenuOpen ? (
          <View
            style={[
              styles.attachPopover,
              {
                backgroundColor: colors.bg.surface,
                borderColor: colors.border.strong,
              },
            ]}
          >
            <Pressable
              onPress={() => {
                setAttachMenuOpen(false);
                void pickImageFromLibrary();
              }}
              style={({ pressed }) => [styles.attachMenuItem, pressed && { opacity: 0.65 }]}
            >
              <ImageIcon size={15} strokeWidth={1.75} color={colors.text.primary} />
              <Text style={[styles.attachMenuText, { color: colors.text.primary }]}>
                从相册选择图片
              </Text>
            </Pressable>
            <View style={[styles.attachDivider, { backgroundColor: colors.border.hairline }]} />
            <Pressable
              onPress={() => {
                setAttachMenuOpen(false);
                void takePhoto();
              }}
              style={({ pressed }) => [styles.attachMenuItem, pressed && { opacity: 0.65 }]}
            >
              <Camera size={15} strokeWidth={1.75} color={colors.text.primary} />
              <Text style={[styles.attachMenuText, { color: colors.text.primary }]}>
                拍照识图
              </Text>
            </Pressable>
            <View style={[styles.attachDivider, { backgroundColor: colors.border.hairline }]} />
            <Pressable
              onPress={() => {
                setAttachMenuOpen(false);
                void pickCodeOrTextFile();
              }}
              style={({ pressed }) => [styles.attachMenuItem, pressed && { opacity: 0.65 }]}
            >
              <FileText size={15} strokeWidth={1.75} color={colors.text.primary} />
              <Text style={[styles.attachMenuText, { color: colors.text.primary }]}>
                选择代码 / 文本文件
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View
          style={[
            styles.composer,
            {
              backgroundColor: colors.bg.surface,
              borderColor: focused ? colors.border.strong : colors.border.hairline,
            },
          ]}
        >
        {attachments.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachmentsRow}
          >
            {attachments.map((item) =>
              item.kind === 'image' ? (
                <View
                  key={item.id}
                  style={[styles.imageChip, { borderColor: colors.border.hairline }]}
                >
                  <Image source={{ uri: item.uri }} style={styles.imageThumb} />
                  <Pressable
                    onPress={() => removeAttachment(item.id)}
                    hitSlop={6}
                    style={[
                      styles.removeChipBtn,
                      { backgroundColor: colors.action.primaryBg },
                    ]}
                  >
                    <X size={10} strokeWidth={2.4} color={colors.action.primaryFg} />
                  </Pressable>
                </View>
              ) : (
                <View
                  key={item.id}
                  style={[
                    styles.fileChip,
                    {
                      backgroundColor: colors.bg.surfaceElevated,
                      borderColor: colors.border.hairline,
                    },
                  ]}
                >
                  <FileText size={13} strokeWidth={1.75} color={colors.text.secondary} />
                  <Text
                    numberOfLines={1}
                    style={[styles.fileChipText, { color: colors.text.primary }]}
                  >
                    {item.name}
                  </Text>
                  <Pressable onPress={() => removeAttachment(item.id)} hitSlop={6}>
                    <X size={12} strokeWidth={2} color={colors.text.muted} />
                  </Pressable>
                </View>
              ),
            )}
          </ScrollView>
        )}

        <TextInput
          value={text}
          onChangeText={setText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="发送消息"
          placeholderTextColor={colors.text.muted}
          selectionColor={colors.text.primary}
          cursorColor={colors.text.primary}
          multiline
          maxLength={32000}
          style={[styles.input, { color: colors.text.primary }]}
          returnKeyType="default"
        />

        <View style={styles.actionsRow}>
          <Pressable
            onPress={handleAttach}
            hitSlop={10}
            accessibilityLabel="添加附件"
            style={({ pressed }) => [
              styles.attachBtn,
              { backgroundColor: colors.bg.surfaceElevated },
              pressed && { opacity: 0.65 },
            ]}
          >
            <Plus size={16} strokeWidth={1.85} color={colors.text.secondary} />
          </Pressable>

          <View style={styles.rightGroup}>
            <Pressable
              onPress={() => setModelPickerOpen(true)}
              disabled={isStreaming}
              hitSlop={6}
              style={({ pressed }) => [
                styles.modelPill,
                { backgroundColor: colors.bg.surfaceElevated },
                isStreaming && { opacity: 0.45 },
                pressed && { opacity: 0.7 },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  activeModel ? styles.modelPillTextMono : styles.modelPillTextSans,
                  { color: colors.text.primary },
                ]}
              >
                {modelLabel}
              </Text>
              <ChevronDown size={13} strokeWidth={1.75} color={colors.text.secondary} />
            </Pressable>

            <Pressable
              onPress={handlePrimaryAction}
              disabled={!isStreaming && !canSend}
              hitSlop={8}
              accessibilityLabel={isStreaming ? '停止生成' : '发送消息'}
              style={({ pressed }) => [
                styles.sendBtn,
                {
                  backgroundColor:
                    isStreaming || canSend
                      ? colors.action.primaryBg
                      : colors.action.disabledBg,
                },
                pressed && { opacity: 0.78 },
              ]}
            >
              {isStreaming ? (
                <Square
                  size={11}
                  fill={colors.action.primaryFg}
                  color={colors.action.primaryFg}
                />
              ) : (
                <ArrowUp
                  size={16}
                  strokeWidth={2.2}
                  color={canSend ? colors.action.primaryFg : colors.action.disabledFg}
                />
              )}
            </Pressable>
          </View>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 6,
  },
  composerRail: {
    width: '100%',
  },
  attachPopover: {
    alignSelf: 'flex-start',
    marginBottom: 8,
    minWidth: 196,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  attachMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  attachMenuText: {
    fontFamily: FONTS.sans,
    fontSize: 13.5,
    fontWeight: '500',
  },
  attachDivider: {
    height: StyleSheet.hairlineWidth,
  },
  composer: {
    borderRadius: RADII.composer,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 9,
    paddingBottom: 9,
  },
  attachmentsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 8,
  },
  imageChip: {
    width: 48,
    height: 48,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'visible',
  },
  imageThumb: {
    width: 48,
    height: 48,
    borderRadius: 10,
  },
  removeChipBtn: {
    position: 'absolute',
    top: -5,
    right: -5,
    width: 17,
    height: 17,
    borderRadius: 8.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    height: 30,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 180,
  },
  fileChipText: {
    fontFamily: FONTS.mono,
    fontSize: 11.5,
    flexShrink: 1,
  },
  input: {
    fontFamily: FONTS.sans,
    fontSize: 15.5,
    lineHeight: 21,
    minHeight: 28,
    maxHeight: 128,
    paddingTop: 2,
    paddingBottom: 6,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  attachBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
    marginLeft: 10,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    height: 28,
    borderRadius: RADII.pill,
    gap: 4,
    maxWidth: 196,
  },
  modelPillTextMono: {
    fontFamily: FONTS.monoMedium,
    fontSize: 12,
    letterSpacing: -0.2,
  },
  modelPillTextSans: {
    fontFamily: FONTS.sans,
    fontSize: 12.5,
    fontWeight: '500',
  },
  sendBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
