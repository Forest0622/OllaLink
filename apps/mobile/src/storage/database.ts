import * as SQLite from 'expo-sqlite';
import type { CanonicalRole, HostPlatform, ProviderKind } from '@ollalink/protocol';
import { normalizeHostPlatform } from '../theme/host';

export interface ConversationRecord {
  id: string;
  title: string;
  activeProvider: ProviderKind;
  activeModel: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  role: CanonicalRole;
  content: string;
  thinking: string | null;
  thoughtDurationMs: number | null;
  provider: ProviderKind | null;
  model: string | null;
  tokensPerSecond: number | null;
  status: 'streaming' | 'complete' | 'aborted' | 'error';
  createdAt: number;
}

export interface PairedBridgeRecord {
  bridgeId: string;
  displayName: string;
  hostPlatform?: HostPlatform | null;
  lanHost: string;
  lanPort: number;
  fingerprint: string;
  relayRoomId?: string | null;
  relayUrl?: string | null;
  lastSeenAt: number;
  createdAt: number;
}

export interface LocalModelRecord {
  modelId: string;
  digest: string;
  ggufPath: string;
  systemPrompt: string | null;
  stopWordsJson: string | null;
  sizeBytes: number;
  architecture: string | null;
  downloadedAt: number;
}

let dbInstance: SQLite.SQLiteDatabase | null = null;

function getDb(): SQLite.SQLiteDatabase {
  if (!dbInstance) {
    dbInstance = SQLite.openDatabaseSync('ollalink.db');
  }
  return dbInstance;
}

export function initDatabase(): void {
  const db = getDb();
  db.execSync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      active_provider TEXT NOT NULL,
      active_model TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY NOT NULL,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      thinking TEXT,
      thought_duration_ms INTEGER,
      provider TEXT,
      model TEXT,
      tokens_per_second REAL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
      ON messages(conversation_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS paired_bridges (
      bridge_id TEXT PRIMARY KEY NOT NULL,
      display_name TEXT NOT NULL,
      host_platform TEXT,
      lan_host TEXT NOT NULL,
      lan_port INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      relay_room_id TEXT,
      relay_url TEXT,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_models (
      model_id TEXT PRIMARY KEY NOT NULL,
      digest TEXT NOT NULL,
      gguf_path TEXT NOT NULL,
      system_prompt TEXT,
      stop_words_json TEXT,
      size_bytes INTEGER NOT NULL,
      architecture TEXT,
      downloaded_at INTEGER NOT NULL
    );
  `);

  // Safe incremental schema upgrades for existing installs (Phase 1/2 -> Phase 3)
  try {
    db.execSync('ALTER TABLE paired_bridges ADD COLUMN relay_room_id TEXT');
  } catch {
    // Column already exists
  }
  try {
    db.execSync('ALTER TABLE paired_bridges ADD COLUMN relay_url TEXT');
  } catch {
    // Column already exists
  }
  try {
    db.execSync('ALTER TABLE paired_bridges ADD COLUMN host_platform TEXT');
  } catch {
    // Column already exists
  }
}

export function getSetting(key: string): string | null {
  const row = getDb().getFirstSync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    [key],
  );
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  getDb().runSync(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

export function listConversations(): ConversationRecord[] {
  const rows = getDb().getAllSync<{
    id: string;
    title: string;
    active_provider: ProviderKind;
    active_model: string | null;
    created_at: number;
    updated_at: number;
  }>('SELECT * FROM conversations ORDER BY updated_at DESC');

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    activeProvider: r.active_provider,
    activeModel: r.active_model,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function createConversation(record: ConversationRecord): void {
  getDb().runSync(
    `INSERT INTO conversations (id, title, active_provider, active_model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.title,
      record.activeProvider,
      record.activeModel,
      record.createdAt,
      record.updatedAt,
    ],
  );
}

export function updateConversation(
  id: string,
  patch: Partial<Pick<ConversationRecord, 'title' | 'activeProvider' | 'activeModel' | 'updatedAt'>>,
): void {
  const fields: string[] = [];
  const params: (string | number | null)[] = [];

  if (patch.title !== undefined) {
    fields.push('title = ?');
    params.push(patch.title);
  }
  if (patch.activeProvider !== undefined) {
    fields.push('active_provider = ?');
    params.push(patch.activeProvider);
  }
  if (patch.activeModel !== undefined) {
    fields.push('active_model = ?');
    params.push(patch.activeModel);
  }
  if (patch.updatedAt !== undefined) {
    fields.push('updated_at = ?');
    params.push(patch.updatedAt);
  }
  if (fields.length === 0) return;

  params.push(id);
  getDb().runSync(`UPDATE conversations SET ${fields.join(', ')} WHERE id = ?`, params);
}

export function deleteConversation(id: string): void {
  getDb().runSync('DELETE FROM conversations WHERE id = ?', [id]);
}

export function listMessages(conversationId: string): MessageRecord[] {
  const rows = getDb().getAllSync<{
    id: string;
    conversation_id: string;
    role: CanonicalRole;
    content: string;
    thinking: string | null;
    thought_duration_ms: number | null;
    provider: ProviderKind | null;
    model: string | null;
    tokens_per_second: number | null;
    status: MessageRecord['status'];
    created_at: number;
  }>(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC',
    [conversationId],
  );

  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    thinking: r.thinking,
    thoughtDurationMs: r.thought_duration_ms,
    provider: r.provider,
    model: r.model,
    tokensPerSecond: r.tokens_per_second,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export function insertMessage(msg: MessageRecord): void {
  getDb().runSync(
    `INSERT INTO messages (
       id, conversation_id, role, content, thinking, thought_duration_ms,
       provider, model, tokens_per_second, status, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      msg.id,
      msg.conversationId,
      msg.role,
      msg.content,
      msg.thinking,
      msg.thoughtDurationMs,
      msg.provider,
      msg.model,
      msg.tokensPerSecond,
      msg.status,
      msg.createdAt,
    ],
  );
}

export function updateMessage(
  id: string,
  patch: Partial<
    Pick<
      MessageRecord,
      'content' | 'thinking' | 'thoughtDurationMs' | 'tokensPerSecond' | 'status'
    >
  >,
): void {
  const fields: string[] = [];
  const params: (string | number | null)[] = [];

  if (patch.content !== undefined) {
    fields.push('content = ?');
    params.push(patch.content);
  }
  if (patch.thinking !== undefined) {
    fields.push('thinking = ?');
    params.push(patch.thinking);
  }
  if (patch.thoughtDurationMs !== undefined) {
    fields.push('thought_duration_ms = ?');
    params.push(patch.thoughtDurationMs);
  }
  if (patch.tokensPerSecond !== undefined) {
    fields.push('tokens_per_second = ?');
    params.push(patch.tokensPerSecond);
  }
  if (patch.status !== undefined) {
    fields.push('status = ?');
    params.push(patch.status);
  }

  if (fields.length === 0) return;
  params.push(id);
  getDb().runSync(`UPDATE messages SET ${fields.join(', ')} WHERE id = ?`, params);
}

export function deleteMessage(id: string): void {
  getDb().runSync('DELETE FROM messages WHERE id = ?', [id]);
}

export function listPairedBridges(): PairedBridgeRecord[] {
  const rows = getDb().getAllSync<{
    bridge_id: string;
    display_name: string;
    host_platform: string | null;
    lan_host: string;
    lan_port: number;
    fingerprint: string;
    relay_room_id: string | null;
    relay_url: string | null;
    last_seen_at: number;
    created_at: number;
  }>('SELECT * FROM paired_bridges ORDER BY last_seen_at DESC');

  return rows.map((r) => ({
    bridgeId: r.bridge_id,
    displayName: r.display_name,
    hostPlatform: normalizeHostPlatform(r.host_platform) ?? null,
    lanHost: r.lan_host,
    lanPort: r.lan_port,
    fingerprint: r.fingerprint,
    relayRoomId: r.relay_room_id ?? null,
    relayUrl: r.relay_url ?? null,
    lastSeenAt: r.last_seen_at,
    createdAt: r.created_at,
  }));
}

export function upsertPairedBridge(bridge: PairedBridgeRecord): void {
  getDb().runSync(
    `INSERT INTO paired_bridges (
       bridge_id, display_name, host_platform, lan_host, lan_port, fingerprint, relay_room_id, relay_url, last_seen_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bridge_id) DO UPDATE SET
       display_name = excluded.display_name,
       host_platform = COALESCE(excluded.host_platform, paired_bridges.host_platform),
       lan_host = CASE WHEN excluded.lan_host != '' THEN excluded.lan_host ELSE paired_bridges.lan_host END,
       lan_port = CASE WHEN excluded.lan_port > 0 THEN excluded.lan_port ELSE paired_bridges.lan_port END,
       fingerprint = excluded.fingerprint,
       relay_room_id = COALESCE(excluded.relay_room_id, paired_bridges.relay_room_id),
       relay_url = COALESCE(excluded.relay_url, paired_bridges.relay_url),
       last_seen_at = excluded.last_seen_at`,
    [
      bridge.bridgeId,
      bridge.displayName,
      bridge.hostPlatform ?? null,
      bridge.lanHost,
      bridge.lanPort,
      bridge.fingerprint,
      bridge.relayRoomId ?? null,
      bridge.relayUrl ?? null,
      bridge.lastSeenAt,
      bridge.createdAt,
    ],
  );
}

export function deletePairedBridge(bridgeId: string): void {
  getDb().runSync('DELETE FROM paired_bridges WHERE bridge_id = ?', [bridgeId]);
}

export function listLocalModels(): LocalModelRecord[] {
  const rows = getDb().getAllSync<{
    model_id: string;
    digest: string;
    gguf_path: string;
    system_prompt: string | null;
    stop_words_json: string | null;
    size_bytes: number;
    architecture: string | null;
    downloaded_at: number;
  }>('SELECT * FROM local_models ORDER BY downloaded_at DESC');

  return rows.map((r) => ({
    modelId: r.model_id,
    digest: r.digest,
    ggufPath: r.gguf_path,
    systemPrompt: r.system_prompt,
    stopWordsJson: r.stop_words_json,
    sizeBytes: r.size_bytes,
    architecture: r.architecture,
    downloadedAt: r.downloaded_at,
  }));
}

export function getLocalModel(modelId: string): LocalModelRecord | null {
  const r = getDb().getFirstSync<{
    model_id: string;
    digest: string;
    gguf_path: string;
    system_prompt: string | null;
    stop_words_json: string | null;
    size_bytes: number;
    architecture: string | null;
    downloaded_at: number;
  }>('SELECT * FROM local_models WHERE model_id = ?', [modelId]);

  if (!r) return null;
  return {
    modelId: r.model_id,
    digest: r.digest,
    ggufPath: r.gguf_path,
    systemPrompt: r.system_prompt,
    stopWordsJson: r.stop_words_json,
    sizeBytes: r.size_bytes,
    architecture: r.architecture,
    downloadedAt: r.downloaded_at,
  };
}

export function upsertLocalModel(model: LocalModelRecord): void {
  getDb().runSync(
    `INSERT INTO local_models (
       model_id, digest, gguf_path, system_prompt, stop_words_json,
       size_bytes, architecture, downloaded_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(model_id) DO UPDATE SET
       digest = excluded.digest,
       gguf_path = excluded.gguf_path,
       system_prompt = excluded.system_prompt,
       stop_words_json = excluded.stop_words_json,
       size_bytes = excluded.size_bytes,
       architecture = excluded.architecture,
       downloaded_at = excluded.downloaded_at`,
    [
      model.modelId,
      model.digest,
      model.ggufPath,
      model.systemPrompt,
      model.stopWordsJson,
      model.sizeBytes,
      model.architecture,
      model.downloadedAt,
    ],
  );
}

export function deleteLocalModel(modelId: string): void {
  getDb().runSync('DELETE FROM local_models WHERE model_id = ?', [modelId]);
}
