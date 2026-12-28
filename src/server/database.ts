import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG, ensureRuntimeDirectories } from './config.ts';
import type {
  ActivityLog,
  CommandCategory,
  DailyActivityPoint,
  GlobalBotSettings,
  GroupSettings,
  LocalAudioAsset,
  LogLevel,
  MusicQueueState,
  ReportRecord,
  WarningRecord,
  WarningSummary,
} from '../shared/types.ts';

let dbInstance: DatabaseSync | null = null;
let cachedGlobalSettings: GlobalBotSettings | null = null;
const groupCache = new Map<string, GroupSettings>();

const pendingGroupMessages = new Map<string, { count: number; lastActiveAt: number }>();
let pendingDailyMessages = 0;
let pendingDailyDateKey = '';
let statsFlushTimer: ReturnType<typeof setInterval> | null = null;

function ensureStatsFlushTimer(): void {
  if (statsFlushTimer) return;
  statsFlushTimer = setInterval(() => {
    flushPendingStats();
  }, 2000);
  if (typeof statsFlushTimer.unref === 'function') {
    statsFlushTimer.unref();
  }
}

export function flushPendingStats(): void {
  if (pendingGroupMessages.size === 0 && pendingDailyMessages === 0) return;
  const db = dbInstance;
  if (!db) return;

  const groupEntries = Array.from(pendingGroupMessages.entries());
  pendingGroupMessages.clear();
  const dailyDelta = pendingDailyMessages;
  const dateKey = pendingDailyDateKey || todayKey();
  pendingDailyMessages = 0;

  try {
    db.exec('BEGIN IMMEDIATE');
    if (groupEntries.length > 0) {
      const updateGroupStmt = db.prepare(
        'UPDATE groups SET messages_count = messages_count + ?, last_active_at = MAX(last_active_at, ?) WHERE group_id = ?'
      );
      for (const [groupId, entry] of groupEntries) {
        updateGroupStmt.run(entry.count, entry.lastActiveAt, groupId);
      }
    }
    if (dailyDelta > 0) {
      db.prepare(
        `INSERT INTO daily_stats (date_key, messages_count, commands_count, warnings_count)
         VALUES (?, ?, 0, 0)
         ON CONFLICT(date_key) DO UPDATE SET messages_count = messages_count + excluded.messages_count`
      ).run(dateKey, dailyDelta);
    }
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    // Restore unflushed counters so transient SQLite errors never drop stats
    for (const [groupId, entry] of groupEntries) {
      const existing = pendingGroupMessages.get(groupId);
      if (existing) {
        existing.count += entry.count;
        existing.lastActiveAt = Math.max(existing.lastActiveAt, entry.lastActiveAt);
      } else {
        pendingGroupMessages.set(groupId, entry);
      }
    }
    if (dailyDelta > 0) {
      pendingDailyDateKey = pendingDailyDateKey || dateKey;
      pendingDailyMessages += dailyDelta;
    }
  }
}

export function closeDb(): void {
  if (statsFlushTimer) {
    clearInterval(statsFlushTimer);
    statsFlushTimer = null;
  }
  flushPendingStats();
  if (!dbInstance) return;
  try {
    dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore checkpoint error during shutdown
  }
  try {
    dbInstance.close();
  } catch {
    // Ignore close error during shutdown
  } finally {
    dbInstance = null;
  }
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function isCorruptSqliteError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('malformed') ||
    lower.includes('not a database') ||
    lower.includes('corrupt') ||
    lower.includes('quick_check failed') ||
    lower.includes('btreeinitpage')
  );
}

function openAndVerifySqlite(): DatabaseSync {
  const db = new DatabaseSync(CONFIG.DB_PATH);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -16000;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    const check = db.prepare('PRAGMA quick_check;').get() as { quick_check?: string } | undefined;
    if (check?.quick_check && check.quick_check !== 'ok') {
      throw new Error(`SQLite quick_check failed: ${check.quick_check}`);
    }
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
    throw err;
  }
}

function backupCorruptDatabaseFiles(): void {
  const stamp = Date.now();
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${CONFIG.DB_PATH}${suffix}`;
    if (fs.existsSync(src)) {
      try {
        fs.renameSync(src, `${CONFIG.DB_PATH}.corrupt-${stamp}${suffix}`);
      } catch {
        // Ignore rename errors
      }
    }
  }
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  ensureRuntimeDirectories();
  let db: DatabaseSync;
  try {
    db = openAndVerifySqlite();
  } catch (err) {
    if (!isCorruptSqliteError(err)) throw err;
    console.warn(`[GroupGuide AI] Detected corrupt SQLite database at ${CONFIG.DB_PATH}. Backing up and recreating cleanly.`);
    backupCorruptDatabaseFiles();
    db = openAndVerifySqlite();
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      group_id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'WhatsApp Group',
      description TEXT NOT NULL DEFAULT '',
      member_count INTEGER NOT NULL DEFAULT 0,
      admin_count INTEGER NOT NULL DEFAULT 0,
      bot_is_admin INTEGER NOT NULL DEFAULT 0,
      welcome_enabled INTEGER NOT NULL DEFAULT 1,
      welcome_message TEXT NOT NULL DEFAULT '',
      goodbye_enabled INTEGER NOT NULL DEFAULT 1,
      goodbye_message TEXT NOT NULL DEFAULT '',
      antispam_enabled INTEGER NOT NULL DEFAULT 0,
      antilink_enabled INTEGER NOT NULL DEFAULT 0,
      muted INTEGER NOT NULL DEFAULT 0,
      rules TEXT NOT NULL DEFAULT '',
      messages_count INTEGER NOT NULL DEFAULT 0,
      commands_count INTEGER NOT NULL DEFAULT 0,
      last_active_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT 'WhatsApp Group',
      user_id TEXT NOT NULL,
      user_phone TEXT NOT NULL DEFAULT '',
      user_name TEXT NOT NULL DEFAULT 'Member',
      reason TEXT NOT NULL DEFAULT 'Rule violation',
      issued_by TEXT NOT NULL DEFAULT 'Admin',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_warnings_group_user ON warnings(group_id, user_id);

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT 'WhatsApp Group',
      reported_user_id TEXT NOT NULL,
      reported_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      category TEXT NOT NULL,
      group_id TEXT,
      group_name TEXT,
      actor TEXT,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_created_at ON activity_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS command_usage (
      command_name TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS daily_stats (
      date_key TEXT PRIMARY KEY,
      messages_count INTEGER NOT NULL DEFAULT 0,
      commands_count INTEGER NOT NULL DEFAULT 0,
      warnings_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS local_audio (
      filename TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT 'Authorized Upload',
      size_bytes INTEGER NOT NULL,
      uploaded_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS music_queues (
      group_id TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS casino_wallets (
      user_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT 'Player',
      balance INTEGER NOT NULL DEFAULT 1000,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      total_wagered INTEGER NOT NULL DEFAULT 0,
      last_daily_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  dbInstance = db;
  seedDefaultSettings(db);
  return db;
}

const DEFAULT_GLOBAL_SETTINGS: GlobalBotSettings = {
  botName: CONFIG.DEFAULT_BOT_NAME,
  ownerName: CONFIG.DEFAULT_OWNER_NAME,
  ownerNumber: CONFIG.DEFAULT_OWNER_NUMBER,
  prefix: CONFIG.DEFAULT_PREFIX,
  maxWarnings: CONFIG.DEFAULT_MAX_WARNINGS,
  spamLimitPerWindow: 6,
  spamWindowSeconds: 8,
  commandCooldownMs: 1200,
  maxAudioSizeMb: CONFIG.DEFAULT_MAX_AUDIO_SIZE_MB,
  autoStart: true,
  autoReconnect: true,
  allowMembersMusic: false,
  defaultWelcomeMessage:
    'Welcome to {group}, {user}! Type !rules to read the group guidelines and !menu to explore available commands.',
  defaultGoodbyeMessage: 'Goodbye {user}. Thanks for being part of {group}.',
  defaultRules:
    '1. Be respectful to every member.\n2. No spam, scams, or unsolicited promotions.\n3. Stay on topic.\n4. Follow admin guidance.',
};

function seedDefaultSettings(db: DatabaseSync): void {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('global_config') as
    | { value: string }
    | undefined;
  if (!row) {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'global_config',
      JSON.stringify(DEFAULT_GLOBAL_SETTINGS),
      Date.now()
    );
  }
}

export function getRawSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setRawSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value, Date.now());
  if (key === 'global_config') {
    cachedGlobalSettings = null;
  }
}

export function setRawSettingIfAbsent(key: string, value: string): boolean {
  const result = getDb()
    .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(key, value, Date.now());
  const inserted = Number(result.changes) > 0;
  if (inserted && key === 'global_config') {
    cachedGlobalSettings = null;
  }
  return inserted;
}

export function getGlobalSettings(): GlobalBotSettings {
  if (cachedGlobalSettings) return cachedGlobalSettings;
  const raw = getRawSetting('global_config');
  if (!raw) {
    cachedGlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
    return cachedGlobalSettings;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<GlobalBotSettings>;
    cachedGlobalSettings = {
      ...DEFAULT_GLOBAL_SETTINGS,
      ...parsed,
    };
    return cachedGlobalSettings;
  } catch {
    cachedGlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
    return cachedGlobalSettings;
  }
}

export function updateGlobalSettings(patch: Partial<GlobalBotSettings>): GlobalBotSettings {
  const current = getGlobalSettings();
  const next: GlobalBotSettings = {
    ...current,
    ...patch,
    prefix: ((patch.prefix ?? current.prefix).trim().slice(0, 2)) || '!',
    maxWarnings: Math.max(1, Math.min(20, Number(patch.maxWarnings ?? current.maxWarnings) || 3)),
    spamLimitPerWindow: Math.max(
      3,
      Math.min(30, Number(patch.spamLimitPerWindow ?? current.spamLimitPerWindow) || 6)
    ),
    spamWindowSeconds: Math.max(
      3,
      Math.min(60, Number(patch.spamWindowSeconds ?? current.spamWindowSeconds) || 8)
    ),
    commandCooldownMs: Math.max(
      250,
      Math.min(15000, Number(patch.commandCooldownMs ?? current.commandCooldownMs) || 1200)
    ),
    maxAudioSizeMb: Math.max(
      1,
      Math.min(16, Number(patch.maxAudioSizeMb ?? current.maxAudioSizeMb) || 12)
    ),
    ownerNumber: String(patch.ownerNumber ?? current.ownerNumber).replace(/[^\d]/g, '').slice(0, 20),
    botName: String(patch.botName ?? current.botName).trim().slice(0, 48) || CONFIG.DEFAULT_BOT_NAME,
    ownerName: String(patch.ownerName ?? current.ownerName).trim().slice(0, 64) || CONFIG.DEFAULT_OWNER_NAME,
  };
  setRawSetting('global_config', JSON.stringify(next));
  cachedGlobalSettings = next;
  return next;
}

function mapGroupRow(row: Record<string, unknown>): GroupSettings {
  return {
    groupId: String(row.group_id),
    name: String(row.name),
    description: String(row.description ?? ''),
    memberCount: Number(row.member_count ?? 0),
    adminCount: Number(row.admin_count ?? 0),
    botIsAdmin: Boolean(row.bot_is_admin),
    welcomeEnabled: Boolean(row.welcome_enabled),
    welcomeMessage: String(row.welcome_message ?? ''),
    goodbyeEnabled: Boolean(row.goodbye_enabled),
    goodbyeMessage: String(row.goodbye_message ?? ''),
    antispamEnabled: Boolean(row.antispam_enabled),
    antilinkEnabled: Boolean(row.antilink_enabled),
    muted: Boolean(row.muted),
    rules: String(row.rules ?? ''),
    messagesCount: Number(row.messages_count ?? 0),
    commandsCount: Number(row.commands_count ?? 0),
    lastActiveAt: Number(row.last_active_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function getOrCreateGroup(
  groupId: string,
  meta?: {
    name?: string;
    description?: string;
    memberCount?: number;
    adminCount?: number;
    botIsAdmin?: boolean;
    muted?: boolean;
  }
): GroupSettings {
  const cached = groupCache.get(groupId);
  if (cached) {
    if (!meta) return cached;
    const unchanged =
      (meta.name === undefined || meta.name === cached.name) &&
      (meta.description === undefined || meta.description === cached.description) &&
      (meta.memberCount === undefined || meta.memberCount === cached.memberCount) &&
      (meta.adminCount === undefined || meta.adminCount === cached.adminCount) &&
      (meta.botIsAdmin === undefined || meta.botIsAdmin === cached.botIsAdmin) &&
      (meta.muted === undefined || meta.muted === cached.muted);
    if (unchanged) return cached;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM groups WHERE group_id = ?').get(groupId) as
    | Record<string, unknown>
    | undefined;
  const now = Date.now();
  if (!existing) {
    const defaults = getGlobalSettings();
    db.prepare(
      `INSERT INTO groups (
        group_id, name, description, member_count, admin_count, bot_is_admin,
        welcome_enabled, welcome_message, goodbye_enabled, goodbye_message,
        antispam_enabled, antilink_enabled, muted, rules,
        messages_count, commands_count, last_active_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, 0, 0, ?, ?, 0, 0, ?, ?)`
    ).run(
      groupId,
      meta?.name || 'WhatsApp Group',
      meta?.description || '',
      meta?.memberCount ?? 0,
      meta?.adminCount ?? 0,
      meta?.botIsAdmin ? 1 : 0,
      defaults.defaultWelcomeMessage,
      defaults.defaultGoodbyeMessage,
      meta?.muted ? 1 : 0,
      defaults.defaultRules,
      now,
      now
    );
    const created: GroupSettings = {
      groupId,
      name: meta?.name || 'WhatsApp Group',
      description: meta?.description || '',
      memberCount: meta?.memberCount ?? 0,
      adminCount: meta?.adminCount ?? 0,
      botIsAdmin: Boolean(meta?.botIsAdmin),
      welcomeEnabled: true,
      welcomeMessage: defaults.defaultWelcomeMessage,
      goodbyeEnabled: true,
      goodbyeMessage: defaults.defaultGoodbyeMessage,
      antispamEnabled: false,
      antilinkEnabled: false,
      muted: Boolean(meta?.muted),
      rules: defaults.defaultRules,
      messagesCount: 0,
      commandsCount: 0,
      lastActiveAt: now,
      updatedAt: now,
    };
    groupCache.set(groupId, created);
    return created;
  }

  const mapped = mapGroupRow(existing);
  if (meta) {
    const nextName = meta.name ?? mapped.name;
    const nextDescription = meta.description ?? mapped.description;
    const nextMemberCount = meta.memberCount ?? mapped.memberCount;
    const nextAdminCount = meta.adminCount ?? mapped.adminCount;
    const nextBotIsAdmin = meta.botIsAdmin ?? mapped.botIsAdmin;
    const nextMuted = meta.muted ?? mapped.muted;
    const changed =
      nextName !== mapped.name ||
      nextDescription !== mapped.description ||
      nextMemberCount !== mapped.memberCount ||
      nextAdminCount !== mapped.adminCount ||
      nextBotIsAdmin !== mapped.botIsAdmin ||
      nextMuted !== mapped.muted;

    if (changed) {
      db.prepare(
        `UPDATE groups SET
          name = ?, description = ?, member_count = ?, admin_count = ?,
          bot_is_admin = ?, muted = ?, updated_at = ?
        WHERE group_id = ?`
      ).run(
        nextName,
        nextDescription,
        nextMemberCount,
        nextAdminCount,
        nextBotIsAdmin ? 1 : 0,
        nextMuted ? 1 : 0,
        now,
        groupId
      );
      mapped.name = nextName;
      mapped.description = nextDescription;
      mapped.memberCount = nextMemberCount;
      mapped.adminCount = nextAdminCount;
      mapped.botIsAdmin = nextBotIsAdmin;
      mapped.muted = nextMuted;
      mapped.updatedAt = now;
    }
  }
  groupCache.set(groupId, mapped);
  return mapped;
}

export function listGroups(): GroupSettings[] {
  flushPendingStats();
  const rows = getDb()
    .prepare('SELECT * FROM groups ORDER BY last_active_at DESC, name ASC')
    .all() as Array<Record<string, unknown>>;
  const mapped = rows.map(mapGroupRow);
  for (const g of mapped) {
    groupCache.set(g.groupId, g);
  }
  return mapped;
}

export function updateGroupSettings(
  groupId: string,
  patch: Partial<{
    welcomeEnabled: boolean;
    welcomeMessage: string;
    goodbyeEnabled: boolean;
    goodbyeMessage: string;
    antispamEnabled: boolean;
    antilinkEnabled: boolean;
    muted: boolean;
    rules: string;
    name: string;
  }>
): GroupSettings {
  const existing = getOrCreateGroup(groupId);
  const now = Date.now();
  const next: GroupSettings = {
    ...existing,
    welcomeEnabled: patch.welcomeEnabled ?? existing.welcomeEnabled,
    welcomeMessage:
      patch.welcomeMessage !== undefined
        ? patch.welcomeMessage.slice(0, 1000)
        : existing.welcomeMessage,
    goodbyeEnabled: patch.goodbyeEnabled ?? existing.goodbyeEnabled,
    goodbyeMessage:
      patch.goodbyeMessage !== undefined
        ? patch.goodbyeMessage.slice(0, 1000)
        : existing.goodbyeMessage,
    antispamEnabled: patch.antispamEnabled ?? existing.antispamEnabled,
    antilinkEnabled: patch.antilinkEnabled ?? existing.antilinkEnabled,
    muted: patch.muted ?? existing.muted,
    rules: patch.rules !== undefined ? patch.rules.slice(0, 2000) : existing.rules,
    name: patch.name !== undefined ? patch.name.slice(0, 120) : existing.name,
    updatedAt: now,
  };

  getDb()
    .prepare(
      `UPDATE groups SET
        name = ?, welcome_enabled = ?, welcome_message = ?,
        goodbye_enabled = ?, goodbye_message = ?,
        antispam_enabled = ?, antilink_enabled = ?,
        muted = ?, rules = ?, updated_at = ?
      WHERE group_id = ?`
    )
    .run(
      next.name,
      next.welcomeEnabled ? 1 : 0,
      next.welcomeMessage,
      next.goodbyeEnabled ? 1 : 0,
      next.goodbyeMessage,
      next.antispamEnabled ? 1 : 0,
      next.antilinkEnabled ? 1 : 0,
      next.muted ? 1 : 0,
      next.rules,
      now,
      groupId
    );
  groupCache.set(groupId, next);
  return next;
}

export function incrementGroupMessage(groupId: string): void {
  const now = Date.now();
  const cached = getOrCreateGroup(groupId);
  cached.messagesCount += 1;
  cached.lastActiveAt = now;

  const prev = pendingGroupMessages.get(groupId);
  if (prev) {
    prev.count += 1;
    prev.lastActiveAt = now;
  } else {
    pendingGroupMessages.set(groupId, { count: 1, lastActiveAt: now });
  }

  const key = todayKey();
  if (pendingDailyDateKey && pendingDailyDateKey !== key && pendingDailyMessages > 0) {
    flushPendingStats();
  }
  pendingDailyDateKey = key;
  pendingDailyMessages += 1;
  ensureStatsFlushTimer();
}

export function incrementCommandUsage(groupId: string | null, commandName: string, category: CommandCategory): void {
  const now = Date.now();
  const db = getDb();
  if (groupId) {
    const cached = getOrCreateGroup(groupId);
    cached.commandsCount += 1;
    cached.lastActiveAt = now;
    db.prepare(
      'UPDATE groups SET commands_count = commands_count + 1, last_active_at = ? WHERE group_id = ?'
    ).run(now, groupId);
  }
  db.prepare(
    `INSERT INTO command_usage (command_name, category, usage_count, last_used_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(command_name) DO UPDATE SET
       usage_count = usage_count + 1,
       last_used_at = excluded.last_used_at`
  ).run(commandName, category, now);
  bumpDailyStat('commands_count');
}

function bumpDailyStat(column: 'messages_count' | 'commands_count' | 'warnings_count'): void {
  const dateKey = todayKey();
  const db = getDb();
  db.prepare(
    `INSERT INTO daily_stats (date_key, messages_count, commands_count, warnings_count)
     VALUES (?, 0, 0, 0)
     ON CONFLICT(date_key) DO NOTHING`
  ).run(dateKey);
  // Column name is strictly union-typed literal, never user input.
  db.prepare(`UPDATE daily_stats SET ${column} = ${column} + 1 WHERE date_key = ?`).run(dateKey);
}

export function getCommandUsageMap(): Map<string, number> {
  const rows = getDb()
    .prepare('SELECT command_name, usage_count FROM command_usage')
    .all() as Array<{ command_name: string; usage_count: number }>;
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(r.command_name, Number(r.usage_count));
  }
  return map;
}

export function addWarning(input: {
  groupId: string;
  groupName: string;
  userId: string;
  userPhone: string;
  userName: string;
  reason: string;
  issuedBy: string;
}): { record: WarningRecord; totalCount: number } {
  const now = Date.now();
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO warnings (group_id, group_name, user_id, user_phone, user_name, reason, issued_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.groupId,
      input.groupName,
      input.userId,
      input.userPhone,
      input.userName,
      input.reason.slice(0, 300),
      input.issuedBy.slice(0, 120),
      now
    );
  bumpDailyStat('warnings_count');
  const countRow = db
    .prepare('SELECT COUNT(*) as cnt FROM warnings WHERE group_id = ? AND user_id = ?')
    .get(input.groupId, input.userId) as { cnt: number };

  return {
    record: {
      id: Number(info.lastInsertRowid),
      groupId: input.groupId,
      groupName: input.groupName,
      userId: input.userId,
      userPhone: input.userPhone,
      userName: input.userName,
      reason: input.reason.slice(0, 300),
      issuedBy: input.issuedBy.slice(0, 120),
      createdAt: now,
    },
    totalCount: Number(countRow.cnt),
  };
}

export function getUserWarnings(groupId: string, userId: string): WarningRecord[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM warnings WHERE group_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50'
    )
    .all(groupId, userId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    reason: String(r.reason),
    issuedBy: String(r.issued_by),
    createdAt: Number(r.created_at),
  }));
}

export function resetWarnings(groupId: string, userId: string): number {
  const res = getDb()
    .prepare('DELETE FROM warnings WHERE group_id = ? AND user_id = ?')
    .run(groupId, userId);
  return Number(res.changes);
}

export function listWarningSummaries(): WarningSummary[] {
  const rows = getDb()
    .prepare(
      `SELECT
        w.group_id,
        MAX(w.group_name) AS group_name,
        w.user_id,
        MAX(w.user_phone) AS user_phone,
        MAX(w.user_name) AS user_name,
        COUNT(*) AS cnt,
        MAX(w.created_at) AS last_at,
        (
          SELECT w2.reason
          FROM warnings w2
          WHERE w2.group_id = w.group_id AND w2.user_id = w.user_id
          ORDER BY w2.created_at DESC
          LIMIT 1
        ) AS last_reason
      FROM warnings w
      GROUP BY w.group_id, w.user_id
      ORDER BY last_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    count: Number(r.cnt),
    lastReason: r.last_reason ? String(r.last_reason) : 'Rule violation',
    lastAt: Number(r.last_at),
  }));
}

export function listRecentWarnings(limit = 100): WarningRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM warnings ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    reason: String(r.reason),
    issuedBy: String(r.issued_by),
    createdAt: Number(r.created_at),
  }));
}

export function addReport(input: {
  groupId: string;
  groupName: string;
  reportedUserId: string;
  reportedBy: string;
  reason: string;
}): ReportRecord {
  const now = Date.now();
  const info = getDb()
    .prepare(
      `INSERT INTO reports (group_id, group_name, reported_user_id, reported_by, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`
    )
    .run(
      input.groupId,
      input.groupName,
      input.reportedUserId,
      input.reportedBy,
      input.reason.slice(0, 400),
      now
    );
  return {
    id: Number(info.lastInsertRowid),
    groupId: input.groupId,
    groupName: input.groupName,
    reportedUserId: input.reportedUserId,
    reportedBy: input.reportedBy,
    reason: input.reason.slice(0, 400),
    status: 'open',
    createdAt: now,
  };
}

export function listReports(limit = 100): ReportRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    reportedUserId: String(r.reported_user_id),
    reportedBy: String(r.reported_by),
    reason: String(r.reason),
    status: (r.status === 'resolved' || r.status === 'dismissed' ? r.status : 'open') as ReportRecord['status'],
    createdAt: Number(r.created_at),
  }));
}

export function updateReportStatus(id: number, status: 'open' | 'resolved' | 'dismissed'): boolean {
  const res = getDb().prepare('UPDATE reports SET status = ? WHERE id = ?').run(status, id);
  return Number(res.changes) > 0;
}

export function insertActivityLog(entry: {
  level: LogLevel;
  category: string;
  groupId?: string | null;
  groupName?: string | null;
  actor?: string | null;
  message: string;
}): ActivityLog {
  const now = Date.now();
  const info = getDb()
    .prepare(
      `INSERT INTO activity_logs (level, category, group_id, group_name, actor, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.level,
      entry.category.slice(0, 40),
      entry.groupId ?? null,
      entry.groupName ?? null,
      entry.actor ?? null,
      entry.message.slice(0, 800),
      now
    );
  return {
    id: Number(info.lastInsertRowid),
    level: entry.level,
    category: entry.category.slice(0, 40),
    groupId: entry.groupId ?? null,
    groupName: entry.groupName ?? null,
    actor: entry.actor ?? null,
    message: entry.message.slice(0, 800),
    createdAt: now,
  };
}

export function listActivityLogs(limit = 120): ActivityLog[] {
  const rows = getDb()
    .prepare('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(300, limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    level: (['info', 'success', 'warn', 'error', 'command'].includes(String(r.level))
      ? String(r.level)
      : 'info') as LogLevel,
    category: String(r.category),
    groupId: r.group_id ? String(r.group_id) : null,
    groupName: r.group_name ? String(r.group_name) : null,
    actor: r.actor ? String(r.actor) : null,
    message: String(r.message),
    createdAt: Number(r.created_at),
  }));
}

export function clearActivityLogs(): void {
  getDb().prepare('DELETE FROM activity_logs').run();
}

export function getDailyActivity(days = 7): DailyActivityPoint[] {
  flushPendingStats();
  const db = getDb();
  const now = new Date();
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    keys.push(d.toISOString().slice(0, 10));
  }
  const minKey = keys[0];
  const rows = db
    .prepare(
      'SELECT date_key, messages_count, commands_count, warnings_count FROM daily_stats WHERE date_key >= ?'
    )
    .all(minKey) as Array<{
      date_key: string;
      messages_count: number;
      commands_count: number;
      warnings_count: number;
    }>;
  const byKey = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    byKey.set(row.date_key, row);
  }
  return keys.map((key) => {
    const row = byKey.get(key);
    return {
      date: key.slice(5),
      messages: row ? Number(row.messages_count) : 0,
      commands: row ? Number(row.commands_count) : 0,
      warnings: row ? Number(row.warnings_count) : 0,
    };
  });
}

export function addLocalAudioMeta(asset: LocalAudioAsset): void {
  getDb()
    .prepare(
      `INSERT INTO local_audio (filename, title, artist, size_bytes, uploaded_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(filename) DO UPDATE SET
         title = excluded.title,
         artist = excluded.artist,
         size_bytes = excluded.size_bytes,
         uploaded_at = excluded.uploaded_at`
    )
    .run(asset.filename, asset.title, asset.artist, asset.sizeBytes, asset.uploadedAt);
}

export function listLocalAudioMeta(): LocalAudioAsset[] {
  const rows = getDb()
    .prepare('SELECT * FROM local_audio ORDER BY uploaded_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    filename: String(r.filename),
    title: String(r.title),
    artist: String(r.artist),
    sizeBytes: Number(r.size_bytes),
    uploadedAt: Number(r.uploaded_at),
  }));
}

export function deleteLocalAudioMeta(filename: string): void {
  getDb().prepare('DELETE FROM local_audio WHERE filename = ?').run(filename);
}

export function saveMusicQueueState(state: MusicQueueState): void {
  getDb()
    .prepare(
      `INSERT INTO music_queues (group_id, state_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`
    )
    .run(state.groupId, JSON.stringify(state), Date.now());
}

export function loadAllMusicQueueStates(): MusicQueueState[] {
  const rows = getDb()
    .prepare('SELECT state_json FROM music_queues')
    .all() as Array<{ state_json: string }>;
  const restored: MusicQueueState[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.state_json) as MusicQueueState;
      if (parsed && typeof parsed.groupId === 'string') {
        restored.push({
          groupId: parsed.groupId,
          groupName: parsed.groupName || 'WhatsApp Group',
          nowPlaying: parsed.nowPlaying ?? null,
          status:
            parsed.status === 'playing' || parsed.status === 'paused' ? parsed.status : 'idle',
          queue: Array.isArray(parsed.queue) ? parsed.queue : [],
        });
      }
    } catch {
      // Skip malformed row safely
    }
  }
  return restored;
}

export interface CasinoWallet {
  userId: string;
  displayName: string;
  balance: number;
  wins: number;
  losses: number;
  totalWagered: number;
  lastDailyAt: number;
  updatedAt: number;
}

const CASINO_STARTING_BALANCE = 1000;
const CASINO_DAILY_BONUS = 500;
const CASINO_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function mapWalletRow(row: Record<string, unknown>): CasinoWallet {
  return {
    userId: String(row.user_id),
    displayName: String(row.display_name || 'Player'),
    balance: Number(row.balance ?? 0),
    wins: Number(row.wins ?? 0),
    losses: Number(row.losses ?? 0),
    totalWagered: Number(row.total_wagered ?? 0),
    lastDailyAt: Number(row.last_daily_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function getOrCreateCasinoWallet(userId: string, displayName?: string): CasinoWallet {
  const db = getDb();
  const safeName = (displayName || 'Player').trim().slice(0, 64) || 'Player';
  const existing = db.prepare('SELECT * FROM casino_wallets WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    const now = Date.now();
    db.prepare(
      `INSERT INTO casino_wallets (user_id, display_name, balance, wins, losses, total_wagered, last_daily_at, updated_at)
       VALUES (?, ?, ?, 0, 0, 0, 0, ?)`
    ).run(userId, safeName, CASINO_STARTING_BALANCE, now);
    return {
      userId,
      displayName: safeName,
      balance: CASINO_STARTING_BALANCE,
      wins: 0,
      losses: 0,
      totalWagered: 0,
      lastDailyAt: 0,
      updatedAt: now,
    };
  }
  const wallet = mapWalletRow(existing);
  if (displayName && safeName !== wallet.displayName) {
    db.prepare('UPDATE casino_wallets SET display_name = ?, updated_at = ? WHERE user_id = ?').run(
      safeName,
      Date.now(),
      userId
    );
    wallet.displayName = safeName;
  }
  return wallet;
}

export function claimCasinoDaily(
  userId: string,
  displayName?: string
): { ok: true; bonus: number; balance: number } | { ok: false; remainingMs: number } {
  const wallet = getOrCreateCasinoWallet(userId, displayName);
  const now = Date.now();
  const elapsed = now - wallet.lastDailyAt;
  if (wallet.lastDailyAt > 0 && elapsed < CASINO_DAILY_COOLDOWN_MS) {
    return { ok: false, remainingMs: CASINO_DAILY_COOLDOWN_MS - elapsed };
  }
  const nextBalance = wallet.balance + CASINO_DAILY_BONUS;
  getDb()
    .prepare(
      'UPDATE casino_wallets SET balance = ?, last_daily_at = ?, updated_at = ? WHERE user_id = ?'
    )
    .run(nextBalance, now, now, userId);
  return { ok: true, bonus: CASINO_DAILY_BONUS, balance: nextBalance };
}

export function recordCasinoRound(
  userId: string,
  displayName: string,
  bet: number,
  payout: number
): CasinoWallet {
  const wallet = getOrCreateCasinoWallet(userId, displayName);
  const netDelta = payout - bet;
  const nextBalance = Math.max(0, wallet.balance + netDelta);
  const won = payout > bet;
  const now = Date.now();
  getDb()
    .prepare(
      `UPDATE casino_wallets
       SET display_name = ?, balance = ?, wins = wins + ?, losses = losses + ?, total_wagered = total_wagered + ?, updated_at = ?
       WHERE user_id = ?`
    )
    .run(
      (displayName || wallet.displayName).slice(0, 64),
      nextBalance,
      won ? 1 : 0,
      payout === bet ? 0 : won ? 0 : 1,
      bet,
      now,
      userId
    );
  return {
    ...wallet,
    displayName: (displayName || wallet.displayName).slice(0, 64),
    balance: nextBalance,
    wins: wallet.wins + (won ? 1 : 0),
    losses: wallet.losses + (payout === bet ? 0 : won ? 0 : 1),
    totalWagered: wallet.totalWagered + bet,
    updatedAt: now,
  };
}

export function transferCasinoCoins(
  fromId: string,
  fromName: string,
  toId: string,
  toName: string,
  amount: number
): { ok: true; fromBalance: number; toBalance: number } | { ok: false; error: string } {
  const sender = getOrCreateCasinoWallet(fromId, fromName);
  if (amount <= 0 || !Number.isInteger(amount)) {
    return { ok: false, error: 'Transfer amount must be a positive whole number.' };
  }
  if (sender.balance < amount) {
    return { ok: false, error: `Insufficient balance. You have ${sender.balance.toLocaleString()} coins.` };
  }
  const recipient = getOrCreateCasinoWallet(toId, toName);
  const now = Date.now();
  const db = getDb();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('UPDATE casino_wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ?').run(
      amount,
      now,
      fromId
    );
    db.prepare('UPDATE casino_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?').run(
      amount,
      now,
      toId
    );
    db.exec('COMMIT');
    return {
      ok: true,
      fromBalance: sender.balance - amount,
      toBalance: recipient.balance + amount,
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    return { ok: false, error: err instanceof Error ? err.message : 'Transfer failed.' };
  }
}

export function getCasinoLeaderboard(limit = 10): CasinoWallet[] {
  const rows = getDb()
    .prepare('SELECT * FROM casino_wallets ORDER BY balance DESC, wins DESC LIMIT ?')
    .all(Math.max(1, Math.min(25, limit))) as Array<Record<string, unknown>>;
  return rows.map(mapWalletRow);
}
