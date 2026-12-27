# 设计规范（DESIGN SYSTEM）

OllaLink 在 iOS、iPadOS 与 Android 上统一使用单色灰阶与扁平层级。界面中仅保留一个 6 px 连接状态指示点使用功能色，其余层级通过灰阶对比、细边框与字体区分。

## 色彩表

主题默认跟随系统外观，也可在设置中手动切换（`system` / `light` / `dark`）。

| Token | 浅色模式 | 深色模式 | 用途 |
| :--- | :--- | :--- | :--- |
| `bg.canvas` | `#FFFFFF` | `#121212` | 主画布、设置页背景 |
| `bg.sidebar` | `#FAFAFA` | `#0E0E0E` | 侧边栏与历史抽屉 |
| `bg.surface` | `#F7F7F8` | `#1E1E1E` | 输入区、卡片、浮层、用户消息气泡 |
| `bg.surfaceElevated` | `#EFEFF1` | `#262626` | 选中项、胶囊按钮、次级操作底色 |
| `bg.codeBlock` | `#F4F4F6` | `#181818` | Markdown 代码块背景 |
| `border.hairline` | `#E5E5E5` | `#2A2A2A` | 容器描边与分割线 |
| `border.strong` | `#D1D1D6` | `#3A3A3A` | 聚焦态输入框边框、当前验证码输入格 |
| `text.primary` | `#111111` | `#EDEDED` | 正文、标题、主图标 |
| `text.secondary` | `#666666` | `#8E8E93` | 次级说明、元数据 |
| `text.muted` | `#9A9A9A` | `#636366` | 占位提示、思考过程文本 |
| `action.primaryBg` | `#111111` | `#FFFFFF` | 主操作按钮底色（发送、停止、确认） |
| `action.primaryFg` | `#FFFFFF` | `#111111` | 主操作按钮前景 |
| `status.onlineDot` | `#4CAF7A` | `#3D9970` | 在线状态点（6 × 6 px） |
| `status.offlineDot` | `#B0B0B5` | `#525255` | 离线状态点（6 × 6 px） |

## 字体

- **界面与正文**：系统无衬线字体（iOS / iPadOS 为 `SF Pro`，Android 为 `Roboto`）。
- **技术信息与代码**：`JetBrains Mono`（启用 `tabular-nums` 等宽数字），用于模型名称、文件体积、下载速率、`tok/s`、设备指纹、代码块与 6 位确认码。

## 响应式断点

通过 `apps/mobile/src/theme/layout.ts` 中的 `useWindowDimensions()` 动态计算：

| 窗口宽度 | 类别 | 布局行为 |
| :--- | :--- | :--- |
| `< 700 pt` | 紧凑（iPhone / iPad 侧拉窄屏） | 全宽对话流、滑出式历史抽屉、底部浮层 |
| `700 – 959 pt` | 中屏平板（iPad mini / 11" 竖屏） | 阅读区与输入栏居中限宽（`maxWidth: 700 pt`），弹窗居中圆角卡片（`maxWidth: 540 pt`） |
| `>= 960 pt` | 宽屏平板（iPad Pro 13" / 横屏） | 左侧可折叠常驻侧边栏（`268 – 290 pt`），右侧居中阅读区（`maxWidth: 760 pt`），弹窗居中卡片（`maxWidth: 540 – 620 pt`） |

## 组件约定

- 模型回复以无边框全宽 Markdown 文档流渲染，不包裹聊天气泡。
- `<think>` 推理内容在流式阶段以低对比度展示，正文开始输出后自动折叠并支持点击展开。
- 抽屉与弹窗（`SideDrawer`、`ModelPickerSheet`、`DiscoverySheet`、`SettingsModal`）使用组件树内动画层实现，避免原生 `<Modal>` 在 iOS 上带来的手势与键盘冲突。
- 附件入口采用锚定在输入框 `+` 按钮上方的内联悬浮菜单，在手机和平板横竖屏下位置一致。
