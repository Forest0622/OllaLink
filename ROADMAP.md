# OllaLink 下一阶段工程执行任务书（`ROADMAP.md`）

> **当前基线**：`v0.3.0`（Phase 1–4 核心架构全部落地：iOS / iPadOS 客户端、`llama.rn` 端侧推理、OCI v2 与局域网 Blob 代理下载、Cloudflare Workers 零知识中继 + `e2ee-v1` 全链路端到端加密、远程算力控制与多模态附件）。
>
> **执行顺序**：严格按 **Stage 1（路线 B）→ Stage 2（路线 C）→ Stage 3（路线 D）→ Stage 4（路线 A）** 顺序推进，每个 Stage 完成验收并打版本标签后再进入下一阶段。

## 本地实测环境矩阵与联调要点

本机已具备完整的跨平台测试环境，各阶段开发与验证直接依托以下环境闭环推进：

| 目标平台 | 本地环境 | 推荐网络与测试配置 | 说明与边界 |
| :--- | :--- | :--- | :--- |
| **macOS & iOS/iPadOS** | macOS 宿主机 + iPhone / iPad 真机 | 同 Wi-Fi 局域网 + 5G 蜂窝切网测试 | 主开发环境与真机验收基线 |
| **Windows 11** | VMware Fusion 虚拟机 | 网卡切换为 **桥接模式（Bridged · Wi-Fi）**；虚拟机内 Ollama 拉取极轻量模型（如 `qwen2.5:0.5b`）CPU 实测 | 桥接后与 iPhone 同网段，可 100% 实测 mDNS 发现、6 位码配对、防火墙与后台自启；x64 正式安装包由 GitHub Actions `windows-latest` 构建 |
| **Linux (CentOS 9)** | VMware Fusion 虚拟机（CentOS Stream 9） | 网卡切换为 **桥接模式（Bridged · Wi-Fi）**；实测 `systemd` 服务与 `firewalld`（放行 `11435/tcp` 与 `mdns`） | 可 100% 实测 Linux `systemd`、模型目录探测与 iPhone 跨机局域网配对；x64/arm64 正式包由 GitHub Actions 构建 |
| **Android** | Android Studio Emulator（建议 `arm64-v8a` 镜像） | 1）Relay 远程路径与 E2EE 可直接全量实测；<br>2）局域网直连可用宿主机映射地址 `10.0.2.2:11435` 验证 `network_security_config.xml` 与 `/blobs/:ticket`；<br>3）端侧 `llama.rn` 可用 `0.5b–1.5b` 小模型实测 | 模拟器处于虚拟 NAT 子网（`10.0.2.x`），无法接收宿主机局域网 mDNS 组播；`NsdManager` 局域网广播发现需后续有条件时在安卓真机做一次补充回归 |

```mermaid
flowchart LR
    S0["基线 v0.3.0\nPhase 1–4 完成\n(macOS + iOS/iPadOS)"]
    S1["Stage 1 · 路线 B (v0.4.0)\nWindows & Linux Bridge\n全桌面算力支持"]
    S2["Stage 2 · 路线 C (v1.0.0)\n开源发布收口\n全平台安装包上架 Release"]
    S3["Stage 3 · 路线 D (v1.1.0)\n产品体验进阶\n扫码/搜索/参数/端侧视觉"]
    S4["Stage 4 · 路线 A (v1.2.0)\nAndroid 深度适配\nRelease APK 补齐发布"]

    S0 --> S1 --> S2 --> S3 --> S4
```

---

## Stage 1（路线 B · 目标版本 `v0.4.0`）：Windows & Linux 跨平台 Bridge 适配

### 1.1 目标与价值
将 `@ollalink/bridge` 从 macOS 专属伴侣升级为 **macOS / Windows / Linux 全平台桌面伴侣**，让拥有 Windows（NVIDIA RTX / AMD 独显）或 Linux 服务器（headless Ollama）的用户同样可以通过免 VPN 端到端加密将算力接入手机端。

### 1.2 具体工程任务清单

| 编号 | 模块 / 文件 | 改造与交付内容 |
| :--- | :--- | :--- |
| **B-1** | `packages/bridge/src/mdns/advertiser.ts` | 扩展跨平台虚拟网卡过滤规则：兼容 **Linux**（过滤 `docker*`、`br-*`、`veth*`、`virbr*`、`tailscale*`、`wg*`）与 **Windows**（忽略大小写过滤 `vEthernet`、`WSL`、`VMware`、`VirtualBox`、`Hyper-V`、`Loopback`、`Tailscale`），确保 mDNS 仅绑定真实物理局域网 IPv4 网卡。 |
| **B-2** | `packages/bridge/src/config.ts` | 1）默认设备名按平台兜底（避免在 Windows/Linux 上回退为 `'Mac'`，改为 `os.hostname() \|\| 'OllaLink Host'`）；<br>2）Linux 模型缓存目录自动探测顺序：`OLLAMA_MODELS` → `~/.ollama/models` → `/usr/share/ollama/.ollama/models`（适配官方 Linux `systemd` Ollama 服务）；<br>3）Windows 数据目录兼容 `%USERPROFILE%\.ollalink`（或 `%LOCALAPPDATA%\OllaLink`）。 |
| **B-3** | `packages/bridge/src/pairing/manager.ts` | 补齐跨平台配对通知与终端展示：macOS 保留 `osascript`；Linux 支持可选 `notify-send`（不存在时静默降级）；Windows 支持 PowerShell 轻量通知或高亮终端框；CLI 启动提示语去除 macOS 硬编码描述。 |
| **B-4** | `packages/bridge/src/pairing/store.ts` | 验证 Windows NTFS 原子写（`renameSync` 覆盖已存在文件行为）及路径分隔符兼容性，补充跨平台单测。 |
| **B-5** | `scripts/` 后台自启与防火墙脚本 | 新增：<br>• `scripts/install-windows-task.ps1` / `uninstall-windows-task.ps1`（注册 Windows Scheduled Task 开机后台启动 + 可选放行局域网入站 TCP `11435` & UDP `5353` 防火墙规则）<br>• `scripts/install-linux-systemd.sh` / `uninstall-linux-systemd.sh`（注册 `systemd --user` 或系统服务，`Restart=always`，兼容 CentOS/RHEL `firewalld` 与 Debian/Ubuntu `ufw` 放行提示） |
| **B-6** | `apps/mobile/src/` 远程主机文案泛化 | 保持 `DESIGN_SYSTEM.md` 极简风格不变，在协议/UI 中允许展示远程主机真实名称与平台类型（如 `Mac` / `PC` / `Linux`），当连接 Windows 或 Linux 主机时不再硬编码显示“Mac”。 |

### 1.3 验收标准（Exit Criteria）
- [x] `pnpm build && pnpm typecheck && pnpm test` 在 macOS、Linux、Windows（实机 + 后续 Stage 2 CI Runner）全绿（35/35 通过）。
- [x] Linux 环境下 `systemd` 脚本可一键安装、开机自启并稳定连接本机 `127.0.0.1:11434` 与 Cloudflare Relay（Ubuntu 26.04 `systemd --user` + `qwen2.5:0.5b` 实测通过）。
- [x] Windows 环境下 PowerShell 脚本可完成后台自启与防火墙放行，同一局域网下可自动发现（mDNS `os=windows`）并完成 6 位码 E2EE 配对与流式推理（Windows 11 实测通过）。
- [x] 局域网 Blob 代理在 Linux（单测覆验 `/usr/share/ollama/.ollama/models` + 实机 `~/.ollama/models`）与 Windows `%USERPROFILE%\.ollama\models` 下均可正常命中缓存（HTTP `206` + GGUF 魔数校验通过）。

---

## Stage 2（路线 C · 目标版本 `v1.0.0`）：开源发布收口与全平台安装包上架

### 2.1 目标与价值
将 OllaLink 从“源码可编译状态”打磨为**开箱即用的正式开源发行版（`v1.0.0`）**，通过自动化 CI 与 GitHub Releases **挂载所有已开发平台的安装包**，大幅降低普通用户的上手门槛。

### 2.2 全平台安装包交付矩阵（挂载至 GitHub Releases）

| 目标平台 | 安装包产物（Release Assets） | 安装方式与说明 |
| :--- | :--- | :--- |
| **iOS / iPadOS** | `OllaLink-v1.0.0-ios-unsigned.ipa`（或自签名说明） | 无 Metro 依赖的 Release 打包产物，支持 AltStore / SideStore / Sideloadly / Xcode 侧载（若后续申请 Apple Developer 账号，可补充 TestFlight 公开链接）。 |
| **macOS Bridge** | `ollalink-bridge-v1.0.0-macos-arm64.tar.gz`<br>`ollalink-bridge-v1.0.0-macos-x64.tar.gz` | 独立单文件可执行包（Node.js SEA 或 `esbuild` 全量打包 + 安装脚本），附带 `install-macos-launchagent.sh`；同步支持 `npx ollalink-bridge`（可选提供 Homebrew Tap Formula）。 |
| **Windows Bridge** | `ollalink-bridge-v1.0.0-windows-x64.zip` | 内含独立可执行文件 / 打包运行脚本 + `install-windows-task.ps1` 一键配置后台自启与防火墙。 |
| **Linux Bridge** | `ollalink-bridge-v1.0.0-linux-x64.tar.gz`<br>`ollalink-bridge-v1.0.0-linux-arm64.tar.gz` | 内含独立产物 + `install-linux-systemd.sh`（覆盖 x86_64 GPU 主机与树莓派/ARM 服务器）。 |
| **Cloudflare Relay** | 仓库内置 `packages/relay` + 一键部署指引 | 提供 `Deploy to Cloudflare Workers` 按钮或 2 条命令完成 Free Plan 部署。 |
| **完整性校验** | `SHA256SUMS.txt` | 所有 Release 压缩包与 `.ipa` 的 SHA-256 哈希清单，供用户校验下载完整性。 |

> **说明**：Android Release `.apk` 将在 Stage 4（路线 A）完成后以 `v1.2.0` 正式补挂至同一套 Release 资产矩阵中。

### 2.3 具体工程任务清单

| 编号 | 模块 / 文件 | 交付内容 |
| :--- | :--- | :--- |
| **C-1** | `packages/bridge` 打包改造 | 引入 `tsup` 或 `esbuild` 将 `@ollalink/protocol` 与运行时依赖打包为单文件 CLI（`dist/cli.mjs` / `cjs`），支持独立分发与 `npx ollalink-bridge`（如发布至 npm，移除 `"private": true` 并规范 `files` 字段）；探索并落地 Node.js 22+ SEA 单二进制打包脚本 `scripts/build-bridge-release.mjs`。 |
| **C-2** | `.github/workflows/ci.yml` | 每次 Push / PR 自动在 `ubuntu-latest`、`macos-latest`、`windows-latest` 矩阵运行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm test`。 |
| **C-3** | `.github/workflows/release.yml` | 推送 `v*` Tag 时自动触发：构建三端 Bridge 安装包、打包 iOS Release `.ipa`（unsigned archive，含代码签名隔离）、生成 `SHA256SUMS.txt`，自动创建 GitHub Release Draft 并挂载全部产物。 |
| **C-4** | `README.md` & `README.zh-CN.md` | 补充真机实拍截图 / 极简暗色+亮色对比图与 15 秒核心交互 GIF（局域网发现配对、思考链自动折叠、端侧离线推理、iPad 宽屏布局）；增加「从 Release 直接下载安装」速览表。 |
| **C-5** | 开源治理文档 | 补充 `CHANGELOG.md`、`CONTRIBUTING.md`、`.github/ISSUE_TEMPLATE/`（Bug 反馈 / 功能建议）、核查 `SECURITY.md` 与 `LICENSE`（MIT）及无官方商标合规声明。 |

### 2.4 验收标准（Exit Criteria）
- [x] GitHub Actions CI 在 macOS / Linux / Windows 三平台全绿通过（Run `52456073740`）。
- [x] 推送测试 Tag（`v1.0.0-rc.1`）自动生成 Release 并完整挂载 macOS / Windows / Linux Bridge 包（5 端）、iOS `.ipa` 及 `SHA256SUMS.txt`（Run `52458206693` 7/7 通过）。
- [x] 独立 SEA Release 包在脱离源码、`node_modules` 与 `node` 的干净沙箱目录下验证零告警启动、版本输出与设备管理命令正常。
- [x] 正式推送 `v1.0.0` Tag 触发全平台正式 Release Draft（并附中英文变更说明）。

---

## Stage 3（路线 D · 目标版本 `v1.1.0`）：移动端产品体验进阶迭代

### 3.1 目标与价值
在保持 `DESIGN_SYSTEM.md` 极简克制红线的前提下，补齐高频实用能力，把日常使用体验打磨到“主力 AI 客户端”水准。

### 3.2 具体工程任务清单

| 编号 | 功能模块 | 设计与实现要点（严守极简美学红线） |
| :--- | :--- | :--- |
| **D-1** | **远程配对二维码扫描** | 1）Bridge 端 `ollalink-bridge pair --remote` 在终端同时打印配对短码（`OLK-XXXX-XXXX`）与紧凑 ASCII 二维码（内容为 `ollalink://pair?...`）；<br>2）Mobile 端集成 `expo-camera`，在 `DiscoverySheet` 底部兜底入口支持一键唤起极简黑白取景框扫码，自动解析并直达 6 位确认码校验。 |
| **D-2** | **历史对话本地全文检索** | 1）在 `apps/mobile/src/storage/database.ts` 引入 SQLite `FTS5` 虚表（`messages_fts`），对历史对话标题与消息正文建立本地索引；<br>2）在 `SideDrawer` 顶部新增克制的单行搜索框（聚焦才展开结果），支持毫秒级离线搜索与关键词定位跳转。 |
| **D-3** | **System Prompt 与推理参数面板** | 1）支持在设置页配置默认 System Prompt 与温度（`temperature`）、`top_p`；<br>2）支持按单次对话轻量覆盖（收敛在顶栏或设置分组卡片内，不破坏主聊天页留白）。 |
| **D-4** | **端侧多模态（Vision `mmproj`）评估与接入** | 1）调研当前 `llama.rn` 版本对 `mmproj`（如 Gemma 3 / Qwen2.5-VL / MiniCPM-V）的原生支持状态；<br>2）在 OCI v2 客户端支持识别多模态投影层权重并同目录缓存，实现纯离线图片问答；若某模型缺少 `mmproj` 则自动提示切换至 Remote Host。 |
| **D-5** | **单机内存与模型量化智能推荐** | 在模型拉取输入框根据本机 RAM（如 6GB / 8GB / 16GB iPad）自动标注 `Recommended` / `Tight RAM` / `Use Remote` 极简等宽微标签。 |

### 3.3 验收标准（Exit Criteria）
- [x] 关闭 Wi-Fi（纯 5G 网络），在手机端扫描 Mac/PC 终端或本机图形化配对页（`http://127.0.0.1:11435/pair`）二维码，30 秒内完成异地首次 E2EE 配对（真机实测通过，同时支持 `ollalink-bridge pair --web` 免停后台服务唤起 SVG 二维码页与实时 6 位确认码）。
- [x] 本地存在 50+ 条历史对话时，侧边栏搜索响应时间 `< 50ms`（实测 60 对话 / 360 消息 FTS5 `0.11–0.23 ms`），点击搜索结果精准打开对应会话并定位消息。
- [x] System Prompt 与温度、`top_p` 参数同时在 `OnDeviceProvider` 与 `RemoteMacProvider` 生效（全局默认 + 顶栏单次对话轻量覆盖）。
- [x] 全新 UI 元素 100% 通过 `DESIGN_SYSTEM.md` 红线走查（零渐变、零阴影、黑白灰双主题、iPad 宽屏、点击空白收起键盘及切后台断点续传/残余 `.part` 自动清理正常）。

---

## Stage 4（路线 A · 目标版本 `v1.2.0`）：Android 深度适配与 Release APK 发布

### 4.1 目标与价值
将已趋成熟的 `apps/mobile` 代码库完整落地到 Android 生态，补齐网络、mDNS、端侧推理性能与系统交互适配，并将签名后的 Release `.apk` 接入 GitHub Releases 自动化发布流水线。

### 4.2 具体工程任务清单

| 编号 | 模块 / 文件 | 改造与交付内容 |
| :--- | :--- | :--- |
| **A-1** | `apps/mobile/plugins/withLocalNetwork.js` | 生成并注入 `res/xml/network_security_config.xml` 与 `AndroidManifest.xml` 引用：仅对 RFC1918 私有局域网段放行明文 `ws://` / `http://`（用于局域网 `e2ee-v1` 会话与 `/blobs/:ticket` 模型传输），对公网域名保持严格 `cleartextTrafficPermitted="false"`。 |
| **A-2** | `apps/mobile/src/providers/on-device.ts` | 针对 Android 优化 `llama.rn` 初始化参数：根据 CPU 核心数自动设定合理 `n_threads`（避免小核争抢降低 `tok/s`）；评估当前 `llama.rn` 版本在主流骁龙 / 天玑机型上的 OpenCL / Vulkan GPU 加速稳定性（提供设置项开关，默认安全回退 CPU）。 |
| **A-3** | `apps/mobile/src/discovery/mdns.ts` | 针对 Android `NsdManager` 实测并修复与 iOS Bonjour 的差异（包括服务名后缀、TXT 记录字节编码、`CHANGE_WIFI_MULTICAST_STATE` 组播锁及 Android 13+ Wi-Fi 局域网扫描稳定性）。 |
| **A-4** | `apps/mobile/app.config.ts` & UI 交互 | 1）配置 Android `adaptiveIcon`（前景+背景 monochrome 极简适配）与 Edge-to-Edge 状态栏/手势导航栏安全区；<br>2）接入 `BackHandler`：按系统返回键优先依次关闭 `Settings` / `ModelPicker` / `DiscoverySheet` / `SideDrawer` 而非直接退出 App；<br>3）调优 Android 软键盘弹起与 `ChatComposer` 贴合度。 |
| **A-5** | `.github/workflows/release.yml` & 签名配置 | 跑通 `npx expo prebuild --platform android` 与 Gradle Release 构建，配置签名密钥（GitHub Secrets 管理 Keystore），产出 `OllaLink-v1.2.0-android-arm64-v8a.apk`（及可选 universal APK）自动挂载至 GitHub Release 并更新 `SHA256SUMS.txt`。 |

### 4.3 验收标准（Exit Criteria）
- [x] Android Studio 模拟器（`Pixel10_API36` / `arm64-v8a`）安装签名 Release APK 后：通过 Cloudflare Relay（`OLK-...` → `wss://`）远程配对/E2EE 正常；局域网 `ws://` 与 `/blobs/:ticket` 模型传输正常（`network_security_config.xml` + `assertSafeTransportUrl` 生效，公网域名与公网 IP 保持严格 TLS）。
- [x] 模拟器飞行模式下端侧 `llama.rn` 离线推理稳定运行（`qwen2.5:0.5b` 经 `/blobs/:ticket` 拉取 + 4 MB 分块 SHA-256 校验通过，飞行模式离线流畅输出 `26.7 tok/s`、无闪退，顶栏动态显示 `本地 · CPU`）。
- [x] 全面屏 Edge-to-Edge 透明导航栏、软键盘避让（`KeyboardAvoidContainer`，收起零残留间距）、系统返回键（`BackHandler` 分层关闭）、自适应图标（含单色主题图标）与浅/深色跟随系统均无视觉错位。
- [x] 同一 Wi-Fi 下通过 Android `NsdManager` mDNS 2 秒内自动发现桌面 Bridge（`MacBook-Pro · 192.168.151.186`）并完成 6 位码 E2EE 配对与流式推理（`qwen2.5:14b · 20.0 tok/s`）。
- [x] `v1.2.0` GitHub Release 完整包含 **iOS/iPadOS `.ipa` + Android `.apk` + macOS / Windows / Linux Bridge 安装包 + `SHA256SUMS.txt`**（Release dry-run `52778189329` 8/8 全绿并通过 `v1.2.0` Tag 触发正式发布）。

---

## 执行工作流约定（供后续新对话直接复用）

1. **开启任意 Stage 前**：在新对话（工作区设为 `/Users/xiaoyi/Personal/GitHub-Project/Personal-Repositories/Public/OllaLink`）直接说明「按 `ROADMAP.md` 启动 Stage X（路线 Y）」，先输出该 Stage 的具体改动方案与风险点，确认后再编码。
2. **每个 Stage 收口必做**：
   - 运行 `pnpm build && pnpm typecheck && pnpm test`；
   - 按该 Stage 的 Exit Criteria 逐项实测验收；
   - 更新 `ROADMAP.md` 中对应任务的勾选状态与 `CHANGELOG.md`，再进入下一 Stage。
