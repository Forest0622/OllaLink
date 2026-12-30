# OllaLink

[English](./README.en.md)

面向 [Ollama](https://ollama.com) 的开源移动端客户端（iOS / iPadOS / Android）与全桌面平台伴侣桥接服务（macOS / Windows / Linux）。支持在手机端通过 `llama.rn`（Apple Metal）离线运行本地模型，也支持在局域网直连或经由自托管 Cloudflare Workers 中继，免 VPN 端到端加密访问电脑上的本机 Ollama。

> **免责声明**：OllaLink 是独立、非官方的开源项目，与 Ollama 官方团队无任何隶属或授权关系。

## 主要功能

- **端侧离线推理**：内置 `llama.rn`（iOS Metal GPU 加速），直接从 `registry.ollama.ai`（OCI Distribution Spec v2）或 Hugging Face GGUF 链接拉取权重，支持断点续传、分块 SHA-256 校验与加载前内存估算预警。
- **全桌面平台局域网直连与免 VPN 远程访问**：`@ollalink/bridge` 原生支持 **macOS / Windows / Linux**（含无桌面 `systemd` GPU 服务器）。同 Wi-Fi 下通过 mDNS（`_ollalink._tcp.local.`）自动发现并展示真实主机名与平台类型（`Mac` / `PC` / `Linux`），经 6 位一次性确认码绑定后自动重连；切至 5G / 外网时自动无缝回落至自托管 Cloudflare Workers 零知识中继，不占用 iOS VPN 通道。
- **全链路端到端加密（`e2ee-v1`）**：局域网与中继链路统一使用 X25519 + HKDF-SHA256 + AES-256-GCM 加密，双向独立密钥并强制单调 Nonce 防重放。Bridge 硬编码只允许连接本机回环地址 `127.0.0.1:11434`。
- **局域网模型分发加速**：连接局域网主机时，端侧拉取模型会自动申请短期随机票据（`/blobs/<ticket>`），命中主机本地 Ollama 模型缓存（macOS `~/.ollama/models`、Windows `%USERPROFILE%\.ollama\models`、Linux `~/.ollama/models` 或 `/usr/share/ollama/.ollama/models`）时直接局域网 HTTP `206` 分块秒传，未命中则由主机代理流式转发。
- **远程算力管理与多模态附件**：在移动端查看远程主机驻留显存模型（`ollama ps`）、一键卸载释放显存（`keep_alive: 0`）、远程触发 `ollama pull`；输入框支持附带图片（视觉模型）与 UTF-8 代码/文本文件。
- **极简黑白美学与 iPad 自适应布局**：严格遵循 [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) 极简克制风格，宽屏 iPad（`>= 960pt`）采用可折叠常驻双栏布局，手机端保持单栏抽屉交互。

## 从 GitHub Releases 直接下载安装

无需克隆源码或安装 Node.js，直接前往 [GitHub Releases](https://github.com/Forest0622/OllaLink/releases) 下载对应平台安装包：

| 目标平台 | Release 产物 | 安装与启动方式 |
| :--- | :--- | :--- |
| **iOS / iPadOS** | `OllaLink-<ver>-ios-unsigned.ipa` | 内置完整 JS Bundle（无需 Metro），使用 AltStore / SideStore / Sideloadly 或 Xcode 签名侧载安装。 |
| **Android** | `OllaLink-<ver>-android-arm64-v8a.apk` | 已签名独立 Release APK（支持端侧 `llama.rn` CPU / 可选 OpenCL GPU 与全链路 E2EE），直接下载安装。 |
| **macOS Bridge** | `ollalink-bridge-<ver>-macos-arm64.tar.gz`<br>`ollalink-bridge-<ver>-macos-x64.tar.gz` | 解压后先清除浏览器隔离属性 `xattr -d com.apple.quarantine ./ollalink-bridge`，直接运行 `./ollalink-bridge` 或执行 `./install-macos-launchagent.sh` 注册登录自启。 |
| **Windows Bridge** | `ollalink-bridge-<ver>-windows-x64.zip` | 解压后运行 `.\ollalink-bridge.exe`，或在管理员 PowerShell 执行 `powershell -ExecutionPolicy Bypass -File .\install-windows-task.ps1 -ConfigureFirewall` 注册开机自启并放行 Private 局域网端口（TCP `11435` & UDP `5353`）。 |
| **Linux Bridge** | `ollalink-bridge-<ver>-linux-x64.tar.gz`<br>`ollalink-bridge-<ver>-linux-arm64.tar.gz` | 解压后运行 `./ollalink-bridge`，或执行 `./install-linux-systemd.sh --user`（服务器推荐 `sudo ./install-linux-systemd.sh --system --configure-firewall`）注册 `systemd` 守护服务。 |
| **Cloudflare Relay** | 仓库内置 `packages/relay` | 2 条命令免费部署至 Cloudflare Workers Free Plan（见下方步骤 2）。 |
| **完整性校验** | `SHA256SUMS.txt` | 下载后执行 `shasum -a 256 -c SHA256SUMS.txt`（macOS）/ `sha256sum -c SHA256SUMS.txt`（Linux）/ `Get-FileHash`（Windows）校验。 |

## 目录结构

```text
packages/
  protocol/   共享协议帧（Zod）、E2EE 加密会话、<think> 流式解析、OCI/GGUF 工具
  bridge/     跨平台桌面伴侣守护进程（回环 Ollama 代理、mDNS、局域网 Blob 分发、中继客户端）
  relay/      Cloudflare Workers + SQLite Durable Objects 密文转发服务
apps/
  mobile/     Expo / React Native 移动端应用（iOS / iPadOS / Android）
scripts/
  build-bridge-release.mjs         Node.js 22+ SEA 单二进制发布打包脚本
  install-macos-launchagent.sh     macOS launchd 登录自启安装 / 卸载脚本
  install-windows-task.ps1         Windows 计划任务自启 + 防火墙放行安装 / 卸载脚本
  install-linux-systemd.sh         Linux systemd（user/system）+ ufw/firewalld 脚本
```

## 从源码构建与开发

### 环境要求

- Node.js 22+、`pnpm`（推荐 v10+）
- 本机已运行 Ollama（`http://127.0.0.1:11434`）
- Xcode（用于编译 iOS / iPadOS 客户端）
- 可选：Cloudflare 账号（用于部署免费版远程中继）

### 1. 安装依赖与校验

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

### 2. 部署远程中继（可选，用于 5G / 外网免 VPN 访问）

`packages/relay` 使用 SQLite Durable Objects（`new_sqlite_classes`），可直接运行在 Cloudflare Workers Free Plan 上：

```bash
cd packages/relay
npx wrangler login
npx wrangler deploy
```

记下部署输出的 Worker 地址（例如 `wss://ollalink-relay.<subdomain>.workers.dev`）。

### 3. 启动桌面 Bridge（macOS / Windows / Linux）

前台启动：

```bash
node packages/bridge/dist/cli.cjs --relay wss://ollalink-relay.<subdomain>.workers.dev
```

后台开机自启：

```bash
# macOS
./scripts/install-macos-launchagent.sh wss://ollalink-relay.<subdomain>.workers.dev

# Linux（用户级或系统级 + 防火墙）
./scripts/install-linux-systemd.sh --user --relay wss://ollalink-relay.<subdomain>.workers.dev
# 或：sudo ./scripts/install-linux-systemd.sh --system --configure-firewall --relay wss://...

# Windows（管理员 PowerShell）
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-task.ps1 -RelayUrl "wss://ollalink-relay.<subdomain>.workers.dev" -ConfigureFirewall
```

异地首次配对生成临时远程配对短码：

```bash
node packages/bridge/dist/cli.cjs pair --remote --relay wss://ollalink-relay.<subdomain>.workers.dev
```

管理已配对设备：

```bash
node packages/bridge/dist/cli.cjs devices list
node packages/bridge/dist/cli.cjs devices revoke <mobileId>
```

本地构建当前平台的单文件独立 Release 包（Node.js 22+ SEA）：

```bash
pnpm build:bridge:release
```

### 4. 构建移动端

如需在打包时预置默认中继地址，可参考 `.env.example` 创建本地 `apps/mobile/.env.local` 并设置 `EXPO_PUBLIC_OLLALINK_RELAY_URL`（也可在 App「设置」中随时修改）。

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
# iOS
cd apps/mobile/ios
xcodebuild -workspace OllaLink.xcworkspace \
  -scheme OllaLink \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -allowProvisioningUpdates build

# Android（需 JDK 17 与 Android SDK）
cd apps/mobile
CI=1 npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -PrnllamaBuildFromSource=false
```

## 相关文档

- [ARCHITECTURE.md](./ARCHITECTURE.md) — 传输协议、端到端加密生命周期与 Provider 架构
- [SECURITY.md](./SECURITY.md) — 安全边界、密钥存储与威胁模型
- [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) — 色彩、字体、排版与响应式布局规范
- [ROADMAP.md](./ROADMAP.md) — 阶段规划与验收里程碑
- [CHANGELOG.md](./CHANGELOG.md) — 版本发布变更日志
- [CONTRIBUTING.md](./CONTRIBUTING.md) — 参与贡献与开发规范

## 许可证

[MIT](./LICENSE)
