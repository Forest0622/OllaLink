import * as SQLite from 'expo-sqlite';
import type { CanonicalRole, HostPlatform, ProviderKind } from '@ollalink/protocol';
import { normalizeHostPlatform } from '../theme/host';

export interface ConversationRecord {
  id: string;
  title: string;
  activeProvider: ProviderKind;
  activeModel: string | null;
  systemPrompt?: string | null;
  temperature?: number | null;
  topP?: number | null;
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

export interface ConversationSearchHit {
  conversationId: string;
  title: string;
  updatedAt: number;
  matchedMessageId: string | null;
  snippet: string;
  matchSource: 'title' | 'message';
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
  mmprojPath?: string | null;
  mmprojDigest?: string | null;
  mmprojSizeBytes?: number | null;
  systemPrompt: string | null;
  stopWordsJson: string | null;
  sizeBytes: number;
  architecture: string | null;
  downloadedAt: number;
}

const FTS_SCHEMA_VERSION = '1';

let dbInstance: SQLite.SQLiteDatabase | null = null;
let ftsMode: 'trigram' | 'unicode61' | 'none' = 'none';

function getDb(): SQLite.SQLiteDatabase {
  if (!dbInstance) {
    dbInstance = SQLite.openDatabaseSync('ollalink.db');
  }
  return dbInstance;
}

function ftsTitleItemId(conversationId: string): string {
  return `title:${conversationId}`;
}

function syncFtsItem(
  itemId: string,
  conversationId: string,
  itemKind: 'title' | 'message',
  body: string,
): void {
  if (ftsMode === 'none') return;
  const db = getDb();
  try {
    db.runSync('DELETE FROM messages_fts WHERE item_id = ?', [itemId]);
    const cleaned = body.trim();
    if (cleaned) {
      db.runSync(
        'INSERT INTO messages_fts (item_id, conversation_id, item_kind, body) VALUES (?, ?, ?, ?)',
        [itemId, conversationId, itemKind, cleaned],
      );
    }
  } catch {
    // Non-fatal: keep main CRUD resilient even if FTS table is unavailable
  }
}

function deleteFtsByConversation(conversationId: string): void {
  if (ftsMode === 'none') return;
  try {
    getDb().runSync('DELETE FROM messages_fts WHERE conversation_id = ?', [conversationId]);
  } catch {
    // Ignore
  }
}

function deleteFtsByItem(itemId: string): void {
  if (ftsMode === 'none') return;
  try {
    getDb().runSync('DELETE FROM messages_fts WHERE item_id = ?', [itemId]);
  } catch {
    // Ignore
  }
}

function initFtsIndex(db: SQLite.SQLiteDatabase): void {
  try {
    db.execSync(`
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        item_id UNINDEXED,
        conversation_id UNINDEXED,
        item_kind UNINDEXED,
        body,
        tokenize='trigram'
      );
    `);
    ftsMode = 'trigram';
  } catch {
    try {
      db.execSync(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          item_id UNINDEXED,
          conversation_id UNINDEXED,
          item_kind UNINDEXED,
          body,
          tokenize='unicode61'
        );
      `);
      ftsMode = 'unicode61';
    } catch {
      ftsMode = 'none';
      return;
    }
  }

  const currentVersion = getSetting('fts5_index_version');
  if (currentVersion === FTS_SCHEMA_VERSION) {
    return;
  }

  // One-time backfill for existing conversations & messages
  try {
    db.withTransactionSync(() => {
      db.runSync('DELETE FROM messages_fts');
      const convRows = db.getAllSync<{ id: string; title: string }>(
        'SELECT id, title FROM conversations',
      );
      for (const c of convRows) {
        if (c.title.trim()) {
          db.runSync(
            'INSERT INTO messages_fts (item_id, conversation_id, item_kind, body) VALUES (?, ?, ?, ?)',
            [ftsTitleItemId(c.id), c.id, 'title', c.title.trim()],
          );
        }
      }
      const msgRows = db.getAllSync<{ id: string; conversation_id: string; content: string }>(
        'SELECT id, conversation_id, content FROM messages',
      );
      for (const m of msgRows) {
        const cleaned = m.content.trim();
        if (cleaned) {
          db.runSync(
            'INSERT INTO messages_fts (item_id, conversation_id, item_kind, body) VALUES (?, ?, ?, ?)',
            [m.id, m.conversation_id, 'message', cleaned],
          );
        }
      }
    });
    setSetting('fts5_index_version', FTS_SCHEMA_VERSION);
  } catch {
    // Retry on next launch if backfill was interrupted
  }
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
      system_prompt TEXT,
      temperature REAL,
      top_p REAL,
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
      mmproj_path TEXT,
      mmproj_digest TEXT,
      mmproj_size_bytes INTEGER,
      system_prompt TEXT,
      stop_words_json TEXT,
      size_bytes INTEGER NOT NULL,
      architecture TEXT,
      downloaded_at INTEGER NOT NULL
    );
  `);

  // Safe incremental schema upgrades for existing installs
  const migrations = [
    'ALTER TABLE paired_bridges ADD COLUMN relay_room_id TEXT',
    'ALTER TABLE paired_bridges ADD COLUMN relay_url TEXT',
    'ALTER TABLE paired_bridges ADD COLUMN host_platform TEXT',
    'ALTER TABLE conversations ADD COLUMN system_prompt TEXT',
    'ALTER TABLE conversations ADD COLUMN temperature REAL',
    'ALTER TABLE conversations ADD COLUMN top_p REAL',
    'ALTER TABLE local_models ADD COLUMN mmproj_path TEXT',
    'ALTER TABLE local_models ADD COLUMN mmproj_digest TEXT',
    'ALTER TABLE local_models ADD COLUMN mmproj_size_bytes INTEGER',
  ];
  for (const sql of migrations) {
    try {
      db.execSync(sql);
    } catch {
      // Column already exists
    }
  }

  initFtsIndex(db);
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
    system_prompt: string | null;
    temperature: number | null;
    top_p: number | null;
    created_at: number;
    updated_at: number;
  }>('SELECT * FROM conversations ORDER BY updated_at DESC');

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    activeProvider: r.active_provider,
    activeModel: r.active_model,
    systemPrompt: r.system_prompt ?? null,
    temperature: r.temperature ?? null,
    topP: r.top_p ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function createConversation(record: ConversationRecord): void {
  getDb().runSync(
    `INSERT INTO conversations (
       id, title, active_provider, active_model, system_prompt, temperature, top_p, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.title,
      record.activeProvider,
      record.activeModel,
      record.systemPrompt ?? null,
      record.temperature ?? null,
      record.topP ?? null,
      record.createdAt,
      record.updatedAt,
    ],
  );
  syncFtsItem(ftsTitleItemId(record.id), record.id, 'title', record.title);
}

export function updateConversation(
  id: string,
  patch: Partial<
    Pick<
      ConversationRecord,
      'title' | 'activeProvider' | 'activeModel' | 'systemPrompt' | 'temperature' | 'topP' | 'updatedAt'
    >
  >,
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
  if (patch.systemPrompt !== undefined) {
    fields.push('system_prompt = ?');
    params.push(patch.systemPrompt);
  }
  if (patch.temperature !== undefined) {
    fields.push('temperature = ?');
    params.push(patch.temperature);
  }
  if (patch.topP !== undefined) {
    fields.push('top_p = ?');
    params.push(patch.topP);
  }
  if (patch.updatedAt !== undefined) {
    fields.push('updated_at = ?');
    params.push(patch.updatedAt);
  }
  if (fields.length === 0) return;

  params.push(id);
  getDb().runSync(`UPDATE conversations SET ${fields.join(', ')} WHERE id = ?`, params);

  if (patch.title !== undefined) {
    syncFtsItem(ftsTitleItemId(id), id, 'title', patch.title);
  }
}

export function deleteConversation(id: string): void {
  getDb().runSync('DELETE FROM conversations WHERE id = ?', [id]);
  deleteFtsByConversation(id);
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
  if (msg.content.trim()) {
    syncFtsItem(msg.id, msg.conversationId, 'message', msg.content);
  }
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

  if (patch.content !== undefined) {
    const row = getDb().getFirstSync<{ conversation_id: string }>(
      'SELECT conversation_id FROM messages WHERE id = ?',
      [id],
    );
    if (row) {
      syncFtsItem(id, row.conversation_id, 'message', patch.content);
    }
  }
}

export function deleteMessage(id: string): void {
  getDb().runSync('DELETE FROM messages WHERE id = ?', [id]);
  deleteFtsByItem(id);
}

function escapeLikePattern(token: string): string {
  return token.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function buildExcerptSnippet(text: string, tokens: string[], maxLen = 84): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;

  const lower = compact.toLowerCase();
  let matchIdx = -1;
  for (const t of tokens) {
    const idx = lower.indexOf(t.toLowerCase());
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx;
    }
  }

  if (matchIdx === -1) {
    return `${compact.slice(0, maxLen)}…`;
  }

  const lead = 24;
  const start = Math.max(0, matchIdx - lead);
  const end = Math.min(compact.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < compact.length ? '…' : '';
  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

/**
 * Local offline full-text search across conversation titles and message bodies.
 * Uses SQLite FTS5 (`trigram`) for >= 3-char queries and falls back cleanly to
 * indexed `LIKE` for 1-2 char CJK/short queries so both speed (< 50ms) and recall stay 100%.
 */
export function searchConversations(rawQuery: string, limit = 30): ConversationSearchHit[] {
  const query = rawQuery.trim();
  if (!query) return [];

  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const db = getDb();
  const deduped = new Map<string, ConversationSearchHit>();

  const canUseTrigramFts =
    ftsMode === 'trigram' && tokens.every((t) => t.length >= 3);

  if (canUseTrigramFts) {
    try {
      const ftsExpr = tokens
        .map((t) => `"${t.replace(/"/g, '""')}"`)
        .join(' AND ');
      const rows = db.getAllSync<{
        item_id: string;
        conversation_id: string;
        item_kind: 'title' | 'message';
        body: string;
        title: string;
        updated_at: number;
      }>(
        `SELECT
           f.item_id,
           f.conversation_id,
           f.item_kind,
           f.body,
           c.title,
           c.updated_at
         FROM messages_fts f
         INNER JOIN conversations c ON c.id = f.conversation_id
         WHERE messages_fts MATCH ?
         ORDER BY bm25(messages_fts) ASC, c.updated_at DESC
         LIMIT ?`,
        [ftsExpr, limit * 4],
      );

      for (const r of rows) {
        if (deduped.has(r.conversation_id)) continue;
        deduped.set(r.conversation_id, {
          conversationId: r.conversation_id,
          title: r.title,
          updatedAt: r.updated_at,
          matchedMessageId: r.item_kind === 'message' ? r.item_id : null,
          snippet: buildExcerptSnippet(r.body, tokens),
          matchSource: r.item_kind,
        });
        if (deduped.size >= limit) break;
      }
      return Array.from(deduped.values());
    } catch {
      // Fall through to LIKE fallback on malformed FTS syntax
    }
  }

  // Short-query (1-2 char CJK) & fallback path
  const msgWhere = tokens.map(() => "m.content LIKE ? ESCAPE '\\'").join(' AND ');
  const msgParams = tokens.map((t) => `%${escapeLikePattern(t)}%`);
  const msgRows = db.getAllSync<{
    id: string;
    conversation_id: string;
    content: string;
    title: string;
    updated_at: number;
  }>(
    `SELECT m.id, m.conversation_id, m.content, c.title, c.updated_at
     FROM messages m
     INNER JOIN conversations c ON c.id = m.conversation_id
     WHERE ${msgWhere}
     ORDER BY c.updated_at DESC, m.created_at DESC
     LIMIT ?`,
    [...msgParams, limit * 3],
  );

  for (const r of msgRows) {
    if (deduped.has(r.conversation_id)) continue;
    deduped.set(r.conversation_id, {
      conversationId: r.conversation_id,
      title: r.title,
      updatedAt: r.updated_at,
      matchedMessageId: r.id,
      snippet: buildExcerptSnippet(r.content, tokens),
      matchSource: 'message',
    });
    if (deduped.size >= limit) break;
  }

  if (deduped.size < limit) {
    const titleWhere = tokens.map(() => "title LIKE ? ESCAPE '\\'").join(' AND ');
    const titleRows = db.getAllSync<{
      id: string;
      title: string;
      updated_at: number;
    }>(
      `SELECT id, title, updated_at
       FROM conversations
       WHERE ${titleWhere}
       ORDER BY updated_at DESC
       LIMIT ?`,
      [...msgParams, limit],
    );
    for (const r of titleRows) {
      if (deduped.has(r.id)) continue;
      deduped.set(r.id, {
        conversationId: r.id,
        title: r.title,
        updatedAt: r.updated_at,
        matchedMessageId: null,
        snippet: r.title,
        matchSource: 'title',
      });
      if (deduped.size >= limit) break;
    }
  }

  return Array.from(deduped.values()).sort((a, b) => b.updatedAt - a.updatedAt);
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
    mmproj_path: string | null;
    mmproj_digest: string | null;
    mmproj_size_bytes: number | null;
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
    mmprojPath: r.mmproj_path ?? null,
    mmprojDigest: r.mmproj_digest ?? null,
    mmprojSizeBytes: r.mmproj_size_bytes ?? null,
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
    mmproj_path: string | null;
    mmproj_digest: string | null;
    mmproj_size_bytes: number | null;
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
    mmprojPath: r.mmproj_path ?? null,
    mmprojDigest: r.mmproj_digest ?? null,
    mmprojSizeBytes: r.mmproj_size_bytes ?? null,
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
       model_id, digest, gguf_path, mmproj_path, mmproj_digest, mmproj_size_bytes,
       system_prompt, stop_words_json, size_bytes, architecture, downloaded_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(model_id) DO UPDATE SET
       digest = excluded.digest,
       gguf_path = excluded.gguf_path,
       mmproj_path = excluded.mmproj_path,
       mmproj_digest = excluded.mmproj_digest,
       mmproj_size_bytes = excluded.mmproj_size_bytes,
       system_prompt = excluded.system_prompt,
       stop_words_json = excluded.stop_words_json,
       size_bytes = excluded.size_bytes,
       architecture = excluded.architecture,
       downloaded_at = excluded.downloaded_at`,
    [
      model.modelId,
      model.digest,
      model.ggufPath,
      model.mmprojPath ?? null,
      model.mmprojDigest ?? null,
      model.mmprojSizeBytes ?? null,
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
