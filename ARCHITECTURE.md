# 系统架构（ARCHITECTURE）

本文档说明 OllaLink 的包边界划分、传输协议、端到端加密握手以及本地存储设计。

## 系统拓扑

```mermaid
flowchart LR
  subgraph Mobile["@ollalink/mobile (iOS / iPadOS / Android)"]
    UI["聊天界面与状态 (Zustand + SQLite)"]
    OnDevice["OnDeviceProvider (llama.rn · Metal / CPU / OpenCL)"]
    Remote["RemoteMacProvider (BridgeClient)"]
    Keychain["设备密钥 (expo-secure-store)"]
    UI --> OnDevice
    UI --> Remote
    Remote --> Keychain
  end

  subgraph Relay["@ollalink/relay (Cloudflare Workers)"]
    DO["RelayRoom Durable Object\n(不透明密文转发)"]
  end

  subgraph Host["@ollalink/bridge (macOS / Windows / Linux)"]
    WS["HTTP + WS 服务 (:11435)"]
    Blob["BlobProxyManager (/blobs/:ticket)"]
    RC["BridgeRelayClient (出站 WSS)"]
    Ollama["本机 Ollama (127.0.0.1:11434)"]
    WS --> Ollama
    WS --> Blob
    RC --> WS
  end

  Remote -- "局域网 WS (e2ee-v1)" --> WS
  Remote -- "外网 WSS (e2ee-v1)" --> DO
  RC -- "出站 WSS" --> DO
```

## 模块说明

### `@ollalink/protocol`

同时面向 Node.js 与 React Native（Metro）编译的共享协议与密码学包：

- `inference.ts`：`InferenceProvider`、`CanonicalMessage`（支持可选 `images[]`）、`ModelDescriptor`、`RunningModelInfo` 与 `StreamChunk` 定义。
- `frames.ts`：基于 Zod 校验的 `ClientFrame` / `BridgeFrame` 联合类型，覆盖配对、重连认证、流式对话与中断、远程算力管理（`system.status`、`models.ps`、`models.unload`、`models.pull`）以及局域网 Blob 票据（`blob.ticket.req` / `res`）。
- `pairing.ts`：临时 X25519 密钥对生成、6 位确认码配对材料派生、HMAC-SHA256 重连证明与恒定时间比对。
- `crypto.ts`：`deriveSessionKeys`、`E2eeSession`（AES-256-GCM + 96 位单调 Nonce + AAD）以及远程配对短码解析（`OLK-XXXX-XXXX`、`ollalink://pair?...`）。
- `thinking.ts`：跨分片增量解析 `<think>...</think>` 与 Ollama 原生 `message.thinking` 字段的状态机。
- `oci.ts`：Ollama OCI Distribution Spec v2 Manifest 解析、GGUF 二进制头读取（`general.architecture`）以及端侧内存占用估算。

- `network.ts`：`isPrivateLanHost()` 与 `assertSafeTransportUrl()` 传输安全守卫（公网强制 TLS，明文 `ws://` / `http://` 仅限 RFC1918 / 回环 / Link-Local / `.local`）。

### `@ollalink/bridge`

运行在 macOS / Windows / Linux 上的轻量 Node.js 伴侣守护进程：

- **回环约束**：`assertLoopbackOllamaUrl()` 拒绝除 `127.0.0.1`、`localhost`、`::1` 之外的任何上游 Ollama 地址。
- **局域网发现**：通过 `@homebridge/ciao` 广播 `_ollalink._tcp.local.`，仅绑定活跃局域网 IPv4 网卡（自动过滤 macOS / Linux / Windows 虚拟与 VPN 网卡）。
- **配对与信任存储**：将桥接身份（`bridgeId`、`fingerprint`、`relayRoomId`、`relayToken`）与已配对设备列表持久化至 `~/.ollalink/`（目录权限 `0700`，文件权限 `0600`）。
- **鉴权局域网 Blob 代理**：对已缓存于本机 Ollama 模型目录（macOS/Linux `~/.ollama/models`、Linux 系统服务 `/usr/share/ollama/.ollama/models`、Windows `%USERPROFILE%\.ollama\models`）的权重直接提供 HTTP `206 Partial Content` 分发，未命中时仅代理白名单 HTTPS 源（`registry.ollama.ai`、`huggingface.co`、`hf-mirror.com`）。每次下载均需持有已鉴权 E2EE 会话签发的 192 位随机票据（15 分钟有效期，解绑设备时即时吊销）。
- **出站中继隧道**：配置 `--relay` 或 `OLLALINK_RELAY_URL` 后主动维持到 Cloudflare Worker 的出站 WebSocket，内置心跳与指数退避重连。

### `@ollalink/relay`

无状态 Cloudflare Worker + SQLite Durable Object（`RelayRoom`）：

- 按 `roomId` 将多个移动端连接复用至对应的单个 Mac Bridge 隧道。
- 提供短有效期远程配对短码注册（`POST /pair/register`）与解析（`GET /pair/resolve/:code`）接口，用于跨网首次配对。
- 不持久化聊天内容，不记录业务报文日志。

### `@ollalink/mobile`

基于 Expo / React Native 的移动端应用，`OnDeviceProvider` 与 `RemoteMacProvider` 复用同一套 `InferenceProvider` 接口：

- **本地存储**：会话、消息、已配对桥接元数据、设置项和已下载本地模型信息存储在 `expo-sqlite`（WAL 模式）；`mobileId` 与各 Mac 的 `deviceSecret` 仅保存在 `expo-secure-store`（iOS Keychain / Android Keystore）。
- **双路传输**：配置中继后，`BridgeClient.connectAuthenticated()` 会以 1500 ms 超时优先探测局域网，不可达时自动切换至中继。中继连接期间若处于空闲态且 mDNS 发现目标 Mac 回到同一局域网，会自动切回局域网直连。
- **端侧模型下载**：`OciModelDownloader` 基于 `expo-file-system` 实现断点续传；局域网连着 Mac 时优先向 Bridge 申请加速票据，实时计算平滑速率与预计剩余时间，下载完成后校验 GGUF 头并以 4 MB 分块流式校验 SHA-256，校验通过后原子重命名 `.part` 为 `.gguf`。
- **端侧推理**：`OnDeviceProvider` 封装 `llama.rn`，对上下文长度做移动端内存保护上限控制，同时最多仅在内存中常驻一个 `LlamaContext`。

## 会话加密流程（`e2ee-v1`）

1. **首次配对**：客户端与 Bridge 交换临时 X25519 公钥与随机数（`pair.init` / `pair.challenge`）。用户输入 Mac 显示的 6 位确认码后，双方各自基于 `X25519(priv, peerPub)` 与握手转录计算 `clientProof`、`bridgeProof` 与长期 256 位 `deviceSecret`；6 位确认码本身不经网络传输。
2. **免密重连**：客户端在 `auth.hello` 中携带 `mobileId`、`clientNonce` 和新生成的 `mobileEphPub`；Bridge 返回 `auth.challenge`（含 `serverNonce`、`bridgeEphPub`）；客户端通过 `auth.verify` 证明持有 `deviceSecret`。
3. **双向会话密钥**：`pair.complete` 或 `auth.ok` 完成后，双方通过 `HKDF-SHA256(X25519 || deviceSecret, salt=clientNonce||serverNonce, info="ollalink-e2ee-v1:...")` 派生相互独立的收发密钥（`K_c2b`、`K_b2c`）与 4 字节 Nonce 前缀。
4. **加密帧与防重放**：握手后的所有业务帧均采用 AES-256-GCM 加密，96 位 Nonce 为 `prefix4 || uint64_be(seq)`，AAD 绑定协议版本、会话 ID、方向与序号。接收方强制校验 `seq` 严格递增，并在 E2EE 激活后拒绝明文业务帧（`E2EE_REQUIRED`）。
