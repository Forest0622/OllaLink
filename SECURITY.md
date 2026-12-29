# 安全说明（SECURITY）

## 安全模型

OllaLink 的默认部署不要求将本机 Ollama 暴露到局域网或公网。

### 1. 仅限本机回环访问 Ollama

`@ollalink/bridge` 通过 `assertLoopbackOllamaUrl()` 校验上游地址，只允许连接 `127.0.0.1`、`localhost` 或 `::1`。无需设置 `OLLAMA_HOST=0.0.0.0`，也无需在路由器配置端口映射。

### 2. 未鉴权隔离

未通过认证的 WebSocket 连接仅能进入带频率限制与短有效期的 `pair.*` / `auth.*` 握手状态机；所有业务指令（`models.list`、`system.status`、`models.ps`、`models.unload`、`models.pull`、`blob.ticket.req`、`chat.send`）在认证前统一返回 `UNAUTHORIZED`。

局域网 HTTP 模型加速接口（`/blobs/<ticket>`）拒绝任何缺少有效 48 位十六进制随机票据的请求（返回 `403`），且上游代理仅放行显式白名单域名（`registry.ollama.ai`、`huggingface.co`、`hf-mirror.com`），防止 SSRF。

### 3. 端到端加密（`e2ee-v1`）

每次会话均结合临时 X25519 密钥交换与已配对的 `deviceSecret` 通过 HKDF-SHA256 派生前向保密会话密钥，并以 AES-256-GCM 加密全部应用层帧：

- 客户端到 Bridge（`c2b`）与 Bridge 到客户端（`b2c`）使用独立密钥与独立 4 字节 Nonce 前缀。
- 96 位 Nonce 由 `prefix || 单调递增 64 位计数器` 构成。
- AAD 绑定协议版本、会话 ID、传输方向与序号。
- 严格校验序号单调递增，丢弃重放或乱序帧。
- 会话建立加密后拒绝一切明文业务帧（`E2EE_REQUIRED`），防止降级攻击。

### 4. 零知识中继边界

使用部署在 Cloudflare Workers 上的 `@ollalink/relay` 时，中继端只能看到 `roomId`、不透明密文以及首次跨网配对用的临时短码。Prompt、模型输出、模型名称与图片附件均在移动端与桌面 Bridge（macOS / Windows / Linux）之间端到端加密。

### 5. 凭证存储与即时吊销

- **移动端**：设备标识与桥接密钥存储在 iOS Keychain / Android Keystore（`expo-secure-store`），不写入 SQLite 或日志。
- **桌面端 Bridge**：
  - **macOS / Linux**：桥接身份与受信任设备表存储在 `~/.ollalink/`（目录 `0700`，文件 `0600`）。
  - **Windows**：存储在 `%USERPROFILE%\.ollalink\`（兼容 `%LOCALAPPDATA%\OllaLink\`），采用临时文件重试机制保障 NTFS 原子写入，避免异常断电导致凭证损坏。
- **吊销**：在移动端「设置」中解除配对会删除本地 Keychain 密钥；在主机端执行 `ollalink-bridge devices revoke <mobileId>`（或 `node packages/bridge/dist/cli.cjs devices revoke <mobileId>`）会立即移除信任记录、断开该设备的活动会话并作废其所有 Blob 下载票据。

## 漏洞反馈

如发现安全相关问题，请通过 GitHub Private Security Advisory 提交，避免直接在公开 Issue 中披露利用细节。
