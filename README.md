# OllaLink

[English](./README.en.md)

面向 [Ollama](https://ollama.com) 的开源移动端客户端（iOS / iPadOS / Android）与 macOS 伴侣桥接服务。支持在手机端通过 `llama.rn`（Apple Metal）离线运行本地模型，也支持在局域网直连或经由自托管 Cloudflare Workers 中继加密访问 Mac 本机 Ollama。

OllaLink 是独立开源项目，与 Ollama 官方团队无隶属关系。

## 主要功能

- **端侧离线推理**：内置 `llama.rn`（iOS Metal GPU 加速），直接从 `registry.ollama.ai`（OCI Distribution Spec v2）或 Hugging Face GGUF 链接拉取权重，支持断点续传、分块 SHA-256 校验与加载前内存估算预警。
- **局域网直连与免 VPN 远程访问**：同 Wi-Fi 下通过 mDNS（`_ollalink._tcp.local.`）自动发现 Mac，经 6 位一次性确认码完成绑定，后续使用系统 Keychain 凭证自动重连；离开局域网时自动切至自托管 Cloudflare Workers 中继，不占用 iOS VPN 通道。
- **端到端加密**：局域网与中继链路统一使用 X25519 + HKDF-SHA256 + AES-256-GCM（`e2ee-v1`）加密，双向独立密钥并强制单调 Nonce 防重放。Mac 端桥接进程仅允许访问本机回环 `127.0.0.1:11434`。
- **局域网模型分发加速**：连接 Mac 时，端侧拉取模型会自动申请短期随机票据（`/blobs/<ticket>`），命中 Mac 本地 `~/.ollama/models/blobs/` 缓存时直接局域网 `Range` 分发，未命中则由 Mac 代理流式转发。
- **远程算力管理与附件**：在移动端查看 Mac 驻留显存模型（`ollama ps`）、一键卸载释放内存（`keep_alive: 0`）、远程触发 `ollama pull`；输入框支持附带图片（视觉模型）与 UTF-8 代码/文本文件。
- **iPad 自适应布局**：宽屏（`>= 960pt`）采用可折叠常驻双栏布局，中屏平板居中限宽排版，手机端保持单栏抽屉交互。

## 目录结构

```text
packages/
  protocol/   共享协议帧（Zod）、E2EE 加密会话、<think> 流式解析、OCI/GGUF 工具
  bridge/     macOS 伴侣守护进程（回环 Ollama 代理、mDNS、局域网 Blob 分发、中继客户端）
  relay/      Cloudflare Workers + SQLite Durable Objects 密文转发服务
apps/
  mobile/     Expo / React Native 移动端应用（iOS / iPadOS / Android）
scripts/
  install-macos-launchagent.sh
  uninstall-macos-launchagent.sh
```

## 快速开始

### 环境要求

- Node.js 22+、`pnpm`
- macOS 本机已运行 Ollama（`http://127.0.0.1:11434`）
- Xcode（用于编译 iOS / iPadOS 客户端）
- 可选：Cloudflare 账号（用于部署免费版远程中继）

### 1. 安装依赖与校验

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

### 2. 部署远程中继（可选，用于 5G / 外网访问）

`packages/relay` 使用 SQLite Durable Objects（`new_sqlite_classes`），可直接运行在 Cloudflare Workers Free Plan 上：

```bash
cd packages/relay
npx wrangler login
npx wrangler deploy
```

记下部署输出的 Worker 地址（例如 `wss://ollalink-relay.<subdomain>.workers.dev`）。

### 3. 启动 Mac Bridge

前台启动：

```bash
node packages/bridge/dist/cli.js --relay wss://ollalink-relay.<subdomain>.workers.dev
```

或安装为 macOS `launchd` 登录自启后台服务：

```bash
chmod +x scripts/install-macos-launchagent.sh
./scripts/install-macos-launchagent.sh wss://ollalink-relay.<subdomain>.workers.dev
```

异地首次配对时生成临时远程配对短码：

```bash
node packages/bridge/dist/cli.js pair --remote --relay wss://ollalink-relay.<subdomain>.workers.dev
```

管理已配对设备：

```bash
node packages/bridge/dist/cli.js devices list
node packages/bridge/dist/cli.js devices revoke <mobileId>
```

### 4. 构建移动端

如需在打包时预置默认中继地址，可参考 `.env.example` 创建本地 `apps/mobile/.env.local` 并设置 `EXPO_PUBLIC_OLLALINK_RELAY_URL`（也可在 App「设置」中随时修改）。

生成原生 iOS 工程并安装 Pods：

```bash
cd apps/mobile
npx expo prebuild --platform ios
cd ios && pod install
```

开发调试（Metro 热更新）：

```bash
cd apps/mobile
npx expo start --dev-client --host lan --port 8081
```

独立正式包（Release，内置 JS Bundle，无需 Metro）：

```bash
cd apps/mobile/ios
xcodebuild -workspace OllaLink.xcworkspace \
  -scheme OllaLink \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -allowProvisioningUpdates build
```

## 相关文档

- [ARCHITECTURE.md](./ARCHITECTURE.md) — 系统架构、传输协议与 E2EE 会话流程
- [SECURITY.md](./SECURITY.md) — 安全边界、密钥存储与威胁模型
- [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) — 色彩、字体与响应式断点规范

## 开源协议

[MIT](./LICENSE)
