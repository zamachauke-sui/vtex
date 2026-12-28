// server.ts
import http from "node:http";
import path5 from "node:path";
import fs9 from "node:fs";
import express from "express";
import { Server as SocketIOServer } from "socket.io";

// src/server/config.ts
import path from "node:path";
import fs from "node:fs";
import dotenv from "dotenv";
dotenv.config();
var ROOT_DIR = process.cwd();
function resolveContainedPath(rawPath, fallbackRelative) {
  const candidate = path.resolve(ROOT_DIR, rawPath && rawPath.trim() ? rawPath.trim() : fallbackRelative);
  if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) {
    throw new Error(`Configured path escapes workspace root: ${candidate}`);
  }
  return candidate;
}
var CONFIG = {
  PORT: Number(process.env.PORT) || 3e3,
  SESSION_DIR: resolveContainedPath(process.env.SESSION_DIR, "auth_session"),
  DB_PATH: resolveContainedPath(process.env.DB_PATH, "data/groupguide.sqlite"),
  MUSIC_DIR: resolveContainedPath(process.env.MUSIC_DIR, "music_library"),
  LOGS_DIR: resolveContainedPath(void 0, "logs"),
  ENV_PASSCODE: (process.env.DASHBOARD_ADMIN_PASSCODE || "").trim(),
  AUTO_START_BOT: (process.env.AUTO_START_BOT || "true").toLowerCase() !== "false",
  DEFAULT_BOT_NAME: (process.env.BOT_NAME || "Vtex").trim(),
  DEFAULT_OWNER_NAME: (process.env.OWNER_NAME || "melrose").trim(),
  DEFAULT_OWNER_NUMBER: (process.env.OWNER_NUMBER || "27697727623").replace(/[^\d]/g, ""),
  DEFAULT_PREFIX: (process.env.COMMAND_PREFIX || "!").trim().slice(0, 2) || "!",
  DEFAULT_MAX_WARNINGS: Math.max(1, Math.min(20, Number(process.env.MAX_WARNINGS) || 3)),
  DEFAULT_MAX_AUDIO_SIZE_MB: Math.max(1, Math.min(16, Number(process.env.MAX_AUDIO_SIZE_MB) || 12))
};
function ensureRuntimeDirectories() {
  fs.mkdirSync(CONFIG.SESSION_DIR, { recursive: true, mode: 448 });
  fs.mkdirSync(path.dirname(CONFIG.DB_PATH), { recursive: true });
  fs.mkdirSync(CONFIG.MUSIC_DIR, { recursive: true });
  fs.mkdirSync(CONFIG.LOGS_DIR, { recursive: true });
}
function resolveSafeChildPath(baseDir, filename) {
  const safeBase = path.basename(filename);
  if (!safeBase || safeBase === "." || safeBase === "..") {
    throw new Error("Invalid filename.");
  }
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error("Access outside allowed directory denied.");
  }
  return resolved;
}
function hasSavedWhatsAppSession() {
  const credsPath = path.join(CONFIG.SESSION_DIR, "creds.json");
  return fs.existsSync(credsPath);
}
function isPrivateOrLocalHostname(hostname) {
  const h = hostname.toLowerCase().trim();
  if (h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const match172 = h.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

// src/server/database.ts
import fs2 from "node:fs";
import { DatabaseSync } from "node:sqlite";
var dbInstance = null;
var cachedGlobalSettings = null;
var groupCache = /* @__PURE__ */ new Map();
var pendingGroupMessages = /* @__PURE__ */ new Map();
var pendingDailyMessages = 0;
var pendingDailyDateKey = "";
var statsFlushTimer = null;
function ensureStatsFlushTimer() {
  if (statsFlushTimer) return;
  statsFlushTimer = setInterval(() => {
    flushPendingStats();
  }, 2e3);
  if (typeof statsFlushTimer.unref === "function") {
    statsFlushTimer.unref();
  }
}
function flushPendingStats() {
  if (pendingGroupMessages.size === 0 && pendingDailyMessages === 0) return;
  const db = dbInstance;
  if (!db) return;
  const groupEntries = Array.from(pendingGroupMessages.entries());
  pendingGroupMessages.clear();
  const dailyDelta = pendingDailyMessages;
  const dateKey = pendingDailyDateKey || todayKey();
  pendingDailyMessages = 0;
  try {
    db.exec("BEGIN IMMEDIATE");
    if (groupEntries.length > 0) {
      const updateGroupStmt = db.prepare(
        "UPDATE groups SET messages_count = messages_count + ?, last_active_at = MAX(last_active_at, ?) WHERE group_id = ?"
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
    db.exec("COMMIT");
  } catch {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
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
function closeDb() {
  if (statsFlushTimer) {
    clearInterval(statsFlushTimer);
    statsFlushTimer = null;
  }
  flushPendingStats();
  if (!dbInstance) return;
  try {
    dbInstance.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
  }
  try {
    dbInstance.close();
  } catch {
  } finally {
    dbInstance = null;
  }
}
function todayKey() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
function isCorruptSqliteError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return lower.includes("malformed") || lower.includes("not a database") || lower.includes("corrupt") || lower.includes("quick_check failed") || lower.includes("btreeinitpage");
}
function openAndVerifySqlite() {
  const db = new DatabaseSync(CONFIG.DB_PATH);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = FULL;");
    db.exec("PRAGMA temp_store = MEMORY;");
    db.exec("PRAGMA cache_size = -16000;");
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA foreign_keys = ON;");
    const check = db.prepare("PRAGMA quick_check;").get();
    if (check?.quick_check && check.quick_check !== "ok") {
      throw new Error(`SQLite quick_check failed: ${check.quick_check}`);
    }
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
    }
    throw err;
  }
}
function backupCorruptDatabaseFiles() {
  const stamp = Date.now();
  for (const suffix of ["", "-wal", "-shm"]) {
    const src = `${CONFIG.DB_PATH}${suffix}`;
    if (fs2.existsSync(src)) {
      try {
        fs2.renameSync(src, `${CONFIG.DB_PATH}.corrupt-${stamp}${suffix}`);
      } catch {
      }
    }
  }
}
function getDb() {
  if (dbInstance) return dbInstance;
  ensureRuntimeDirectories();
  let db;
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
var DEFAULT_GLOBAL_SETTINGS = {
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
  defaultWelcomeMessage: "Welcome to {group}, {user}! Type !rules to read the group guidelines and !menu to explore available commands.",
  defaultGoodbyeMessage: "Goodbye {user}. Thanks for being part of {group}.",
  defaultRules: "1. Be respectful to every member.\n2. No spam, scams, or unsolicited promotions.\n3. Stay on topic.\n4. Follow admin guidance."
};
function seedDefaultSettings(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("global_config");
  if (!row) {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "global_config",
      JSON.stringify(DEFAULT_GLOBAL_SETTINGS),
      Date.now()
    );
  }
}
function getRawSetting(key) {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : null;
}
function setRawSetting(key, value) {
  getDb().prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, Date.now());
  if (key === "global_config") {
    cachedGlobalSettings = null;
  }
}
function setRawSettingIfAbsent(key, value) {
  const result = getDb().prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(key, value, Date.now());
  const inserted = Number(result.changes) > 0;
  if (inserted && key === "global_config") {
    cachedGlobalSettings = null;
  }
  return inserted;
}
function getGlobalSettings() {
  if (cachedGlobalSettings) return cachedGlobalSettings;
  const raw = getRawSetting("global_config");
  if (!raw) {
    cachedGlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
    return cachedGlobalSettings;
  }
  try {
    const parsed = JSON.parse(raw);
    cachedGlobalSettings = {
      ...DEFAULT_GLOBAL_SETTINGS,
      ...parsed
    };
    return cachedGlobalSettings;
  } catch {
    cachedGlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
    return cachedGlobalSettings;
  }
}
function updateGlobalSettings(patch) {
  const current = getGlobalSettings();
  const next = {
    ...current,
    ...patch,
    prefix: (patch.prefix ?? current.prefix).trim().slice(0, 2) || "!",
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
      Math.min(15e3, Number(patch.commandCooldownMs ?? current.commandCooldownMs) || 1200)
    ),
    maxAudioSizeMb: Math.max(
      1,
      Math.min(16, Number(patch.maxAudioSizeMb ?? current.maxAudioSizeMb) || 12)
    ),
    ownerNumber: String(patch.ownerNumber ?? current.ownerNumber).replace(/[^\d]/g, "").slice(0, 20),
    botName: String(patch.botName ?? current.botName).trim().slice(0, 48) || CONFIG.DEFAULT_BOT_NAME,
    ownerName: String(patch.ownerName ?? current.ownerName).trim().slice(0, 64) || CONFIG.DEFAULT_OWNER_NAME
  };
  setRawSetting("global_config", JSON.stringify(next));
  cachedGlobalSettings = next;
  return next;
}
function mapGroupRow(row) {
  return {
    groupId: String(row.group_id),
    name: String(row.name),
    description: String(row.description ?? ""),
    memberCount: Number(row.member_count ?? 0),
    adminCount: Number(row.admin_count ?? 0),
    botIsAdmin: Boolean(row.bot_is_admin),
    welcomeEnabled: Boolean(row.welcome_enabled),
    welcomeMessage: String(row.welcome_message ?? ""),
    goodbyeEnabled: Boolean(row.goodbye_enabled),
    goodbyeMessage: String(row.goodbye_message ?? ""),
    antispamEnabled: Boolean(row.antispam_enabled),
    antilinkEnabled: Boolean(row.antilink_enabled),
    muted: Boolean(row.muted),
    rules: String(row.rules ?? ""),
    messagesCount: Number(row.messages_count ?? 0),
    commandsCount: Number(row.commands_count ?? 0),
    lastActiveAt: Number(row.last_active_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0)
  };
}
function getOrCreateGroup(groupId, meta) {
  const cached = groupCache.get(groupId);
  if (cached) {
    if (!meta) return cached;
    const unchanged = (meta.name === void 0 || meta.name === cached.name) && (meta.description === void 0 || meta.description === cached.description) && (meta.memberCount === void 0 || meta.memberCount === cached.memberCount) && (meta.adminCount === void 0 || meta.adminCount === cached.adminCount) && (meta.botIsAdmin === void 0 || meta.botIsAdmin === cached.botIsAdmin) && (meta.muted === void 0 || meta.muted === cached.muted);
    if (unchanged) return cached;
  }
  const db = getDb();
  const existing = db.prepare("SELECT * FROM groups WHERE group_id = ?").get(groupId);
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
      meta?.name || "WhatsApp Group",
      meta?.description || "",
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
    const created = {
      groupId,
      name: meta?.name || "WhatsApp Group",
      description: meta?.description || "",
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
      updatedAt: now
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
    const changed = nextName !== mapped.name || nextDescription !== mapped.description || nextMemberCount !== mapped.memberCount || nextAdminCount !== mapped.adminCount || nextBotIsAdmin !== mapped.botIsAdmin || nextMuted !== mapped.muted;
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
function listGroups() {
  flushPendingStats();
  const rows = getDb().prepare("SELECT * FROM groups ORDER BY last_active_at DESC, name ASC").all();
  const mapped = rows.map(mapGroupRow);
  for (const g of mapped) {
    groupCache.set(g.groupId, g);
  }
  return mapped;
}
function updateGroupSettings(groupId, patch) {
  const existing = getOrCreateGroup(groupId);
  const now = Date.now();
  const next = {
    ...existing,
    welcomeEnabled: patch.welcomeEnabled ?? existing.welcomeEnabled,
    welcomeMessage: patch.welcomeMessage !== void 0 ? patch.welcomeMessage.slice(0, 1e3) : existing.welcomeMessage,
    goodbyeEnabled: patch.goodbyeEnabled ?? existing.goodbyeEnabled,
    goodbyeMessage: patch.goodbyeMessage !== void 0 ? patch.goodbyeMessage.slice(0, 1e3) : existing.goodbyeMessage,
    antispamEnabled: patch.antispamEnabled ?? existing.antispamEnabled,
    antilinkEnabled: patch.antilinkEnabled ?? existing.antilinkEnabled,
    muted: patch.muted ?? existing.muted,
    rules: patch.rules !== void 0 ? patch.rules.slice(0, 2e3) : existing.rules,
    name: patch.name !== void 0 ? patch.name.slice(0, 120) : existing.name,
    updatedAt: now
  };
  getDb().prepare(
    `UPDATE groups SET
        name = ?, welcome_enabled = ?, welcome_message = ?,
        goodbye_enabled = ?, goodbye_message = ?,
        antispam_enabled = ?, antilink_enabled = ?,
        muted = ?, rules = ?, updated_at = ?
      WHERE group_id = ?`
  ).run(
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
function incrementGroupMessage(groupId) {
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
function incrementCommandUsage(groupId, commandName, category) {
  const now = Date.now();
  const db = getDb();
  if (groupId) {
    const cached = getOrCreateGroup(groupId);
    cached.commandsCount += 1;
    cached.lastActiveAt = now;
    db.prepare(
      "UPDATE groups SET commands_count = commands_count + 1, last_active_at = ? WHERE group_id = ?"
    ).run(now, groupId);
  }
  db.prepare(
    `INSERT INTO command_usage (command_name, category, usage_count, last_used_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(command_name) DO UPDATE SET
       usage_count = usage_count + 1,
       last_used_at = excluded.last_used_at`
  ).run(commandName, category, now);
  bumpDailyStat("commands_count");
}
function bumpDailyStat(column) {
  const dateKey = todayKey();
  const db = getDb();
  db.prepare(
    `INSERT INTO daily_stats (date_key, messages_count, commands_count, warnings_count)
     VALUES (?, 0, 0, 0)
     ON CONFLICT(date_key) DO NOTHING`
  ).run(dateKey);
  db.prepare(`UPDATE daily_stats SET ${column} = ${column} + 1 WHERE date_key = ?`).run(dateKey);
}
function getCommandUsageMap() {
  const rows = getDb().prepare("SELECT command_name, usage_count FROM command_usage").all();
  const map = /* @__PURE__ */ new Map();
  for (const r of rows) {
    map.set(r.command_name, Number(r.usage_count));
  }
  return map;
}
function addWarning(input) {
  const now = Date.now();
  const db = getDb();
  const info = db.prepare(
    `INSERT INTO warnings (group_id, group_name, user_id, user_phone, user_name, reason, issued_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.groupId,
    input.groupName,
    input.userId,
    input.userPhone,
    input.userName,
    input.reason.slice(0, 300),
    input.issuedBy.slice(0, 120),
    now
  );
  bumpDailyStat("warnings_count");
  const countRow = db.prepare("SELECT COUNT(*) as cnt FROM warnings WHERE group_id = ? AND user_id = ?").get(input.groupId, input.userId);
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
      createdAt: now
    },
    totalCount: Number(countRow.cnt)
  };
}
function getUserWarnings(groupId, userId) {
  const rows = getDb().prepare(
    "SELECT * FROM warnings WHERE group_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50"
  ).all(groupId, userId);
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    reason: String(r.reason),
    issuedBy: String(r.issued_by),
    createdAt: Number(r.created_at)
  }));
}
function resetWarnings(groupId, userId) {
  const res = getDb().prepare("DELETE FROM warnings WHERE group_id = ? AND user_id = ?").run(groupId, userId);
  return Number(res.changes);
}
function listWarningSummaries() {
  const rows = getDb().prepare(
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
  ).all();
  return rows.map((r) => ({
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    count: Number(r.cnt),
    lastReason: r.last_reason ? String(r.last_reason) : "Rule violation",
    lastAt: Number(r.last_at)
  }));
}
function listRecentWarnings(limit = 100) {
  const rows = getDb().prepare("SELECT * FROM warnings ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    userId: String(r.user_id),
    userPhone: String(r.user_phone),
    userName: String(r.user_name),
    reason: String(r.reason),
    issuedBy: String(r.issued_by),
    createdAt: Number(r.created_at)
  }));
}
function addReport(input) {
  const now = Date.now();
  const info = getDb().prepare(
    `INSERT INTO reports (group_id, group_name, reported_user_id, reported_by, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`
  ).run(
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
    status: "open",
    createdAt: now
  };
}
function listReports(limit = 100) {
  const rows = getDb().prepare("SELECT * FROM reports ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: String(r.group_id),
    groupName: String(r.group_name),
    reportedUserId: String(r.reported_user_id),
    reportedBy: String(r.reported_by),
    reason: String(r.reason),
    status: r.status === "resolved" || r.status === "dismissed" ? r.status : "open",
    createdAt: Number(r.created_at)
  }));
}
function updateReportStatus(id, status) {
  const res = getDb().prepare("UPDATE reports SET status = ? WHERE id = ?").run(status, id);
  return Number(res.changes) > 0;
}
function insertActivityLog(entry) {
  const now = Date.now();
  const info = getDb().prepare(
    `INSERT INTO activity_logs (level, category, group_id, group_name, actor, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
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
    createdAt: now
  };
}
function listActivityLogs(limit = 120) {
  const rows = getDb().prepare("SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(300, limit)));
  return rows.map((r) => ({
    id: Number(r.id),
    level: ["info", "success", "warn", "error", "command"].includes(String(r.level)) ? String(r.level) : "info",
    category: String(r.category),
    groupId: r.group_id ? String(r.group_id) : null,
    groupName: r.group_name ? String(r.group_name) : null,
    actor: r.actor ? String(r.actor) : null,
    message: String(r.message),
    createdAt: Number(r.created_at)
  }));
}
function clearActivityLogs() {
  getDb().prepare("DELETE FROM activity_logs").run();
}
function getDailyActivity(days = 7) {
  flushPendingStats();
  const db = getDb();
  const now = /* @__PURE__ */ new Date();
  const keys = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    keys.push(d.toISOString().slice(0, 10));
  }
  const minKey = keys[0];
  const rows = db.prepare(
    "SELECT date_key, messages_count, commands_count, warnings_count FROM daily_stats WHERE date_key >= ?"
  ).all(minKey);
  const byKey = /* @__PURE__ */ new Map();
  for (const row of rows) {
    byKey.set(row.date_key, row);
  }
  return keys.map((key) => {
    const row = byKey.get(key);
    return {
      date: key.slice(5),
      messages: row ? Number(row.messages_count) : 0,
      commands: row ? Number(row.commands_count) : 0,
      warnings: row ? Number(row.warnings_count) : 0
    };
  });
}
function addLocalAudioMeta(asset) {
  getDb().prepare(
    `INSERT INTO local_audio (filename, title, artist, size_bytes, uploaded_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(filename) DO UPDATE SET
         title = excluded.title,
         artist = excluded.artist,
         size_bytes = excluded.size_bytes,
         uploaded_at = excluded.uploaded_at`
  ).run(asset.filename, asset.title, asset.artist, asset.sizeBytes, asset.uploadedAt);
}
function listLocalAudioMeta() {
  const rows = getDb().prepare("SELECT * FROM local_audio ORDER BY uploaded_at DESC").all();
  return rows.map((r) => ({
    filename: String(r.filename),
    title: String(r.title),
    artist: String(r.artist),
    sizeBytes: Number(r.size_bytes),
    uploadedAt: Number(r.uploaded_at)
  }));
}
function deleteLocalAudioMeta(filename) {
  getDb().prepare("DELETE FROM local_audio WHERE filename = ?").run(filename);
}
function saveMusicQueueState(state) {
  getDb().prepare(
    `INSERT INTO music_queues (group_id, state_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`
  ).run(state.groupId, JSON.stringify(state), Date.now());
}
function loadAllMusicQueueStates() {
  const rows = getDb().prepare("SELECT state_json FROM music_queues").all();
  const restored = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.state_json);
      if (parsed && typeof parsed.groupId === "string") {
        restored.push({
          groupId: parsed.groupId,
          groupName: parsed.groupName || "WhatsApp Group",
          nowPlaying: parsed.nowPlaying ?? null,
          status: parsed.status === "playing" || parsed.status === "paused" ? parsed.status : "idle",
          queue: Array.isArray(parsed.queue) ? parsed.queue : []
        });
      }
    } catch {
    }
  }
  return restored;
}
var CASINO_STARTING_BALANCE = 1e3;
var CASINO_DAILY_BONUS = 500;
var CASINO_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1e3;
function mapWalletRow(row) {
  return {
    userId: String(row.user_id),
    displayName: String(row.display_name || "Player"),
    balance: Number(row.balance ?? 0),
    wins: Number(row.wins ?? 0),
    losses: Number(row.losses ?? 0),
    totalWagered: Number(row.total_wagered ?? 0),
    lastDailyAt: Number(row.last_daily_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0)
  };
}
function getOrCreateCasinoWallet(userId, displayName) {
  const db = getDb();
  const safeName = (displayName || "Player").trim().slice(0, 64) || "Player";
  const existing = db.prepare("SELECT * FROM casino_wallets WHERE user_id = ?").get(userId);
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
      updatedAt: now
    };
  }
  const wallet = mapWalletRow(existing);
  if (displayName && safeName !== wallet.displayName) {
    db.prepare("UPDATE casino_wallets SET display_name = ?, updated_at = ? WHERE user_id = ?").run(
      safeName,
      Date.now(),
      userId
    );
    wallet.displayName = safeName;
  }
  return wallet;
}
function claimCasinoDaily(userId, displayName) {
  const wallet = getOrCreateCasinoWallet(userId, displayName);
  const now = Date.now();
  const elapsed = now - wallet.lastDailyAt;
  if (wallet.lastDailyAt > 0 && elapsed < CASINO_DAILY_COOLDOWN_MS) {
    return { ok: false, remainingMs: CASINO_DAILY_COOLDOWN_MS - elapsed };
  }
  const nextBalance = wallet.balance + CASINO_DAILY_BONUS;
  getDb().prepare(
    "UPDATE casino_wallets SET balance = ?, last_daily_at = ?, updated_at = ? WHERE user_id = ?"
  ).run(nextBalance, now, now, userId);
  return { ok: true, bonus: CASINO_DAILY_BONUS, balance: nextBalance };
}
function recordCasinoRound(userId, displayName, bet, payout) {
  const wallet = getOrCreateCasinoWallet(userId, displayName);
  const netDelta = payout - bet;
  const nextBalance = Math.max(0, wallet.balance + netDelta);
  const won = payout > bet;
  const now = Date.now();
  getDb().prepare(
    `UPDATE casino_wallets
       SET display_name = ?, balance = ?, wins = wins + ?, losses = losses + ?, total_wagered = total_wagered + ?, updated_at = ?
       WHERE user_id = ?`
  ).run(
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
    updatedAt: now
  };
}
function transferCasinoCoins(fromId, fromName, toId, toName, amount) {
  const sender = getOrCreateCasinoWallet(fromId, fromName);
  if (amount <= 0 || !Number.isInteger(amount)) {
    return { ok: false, error: "Transfer amount must be a positive whole number." };
  }
  if (sender.balance < amount) {
    return { ok: false, error: `Insufficient balance. You have ${sender.balance.toLocaleString()} coins.` };
  }
  const recipient = getOrCreateCasinoWallet(toId, toName);
  const now = Date.now();
  const db = getDb();
  try {
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE casino_wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ?").run(
      amount,
      now,
      fromId
    );
    db.prepare("UPDATE casino_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?").run(
      amount,
      now,
      toId
    );
    db.exec("COMMIT");
    return {
      ok: true,
      fromBalance: sender.balance - amount,
      toBalance: recipient.balance + amount
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    return { ok: false, error: err instanceof Error ? err.message : "Transfer failed." };
  }
}
function getCasinoLeaderboard(limit = 10) {
  const rows = getDb().prepare("SELECT * FROM casino_wallets ORDER BY balance DESC, wins DESC LIMIT ?").all(Math.max(1, Math.min(25, limit)));
  return rows.map(mapWalletRow);
}

// src/server/auth.ts
import crypto from "node:crypto";
var HASH_SETTING_KEY = "owner_passcode_hash";
var SESSION_TTL_MS = 1e3 * 60 * 60 * 12;
var sessions = /* @__PURE__ */ new Map();
function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(token);
    }
  }
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPasswordHash(password, stored) {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, "hex");
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}
function safeCompareStrings(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  const maxLen = Math.max(bufA.length, bufB.length, 1);
  const padA = Buffer.alloc(maxLen);
  const padB = Buffer.alloc(maxLen);
  bufA.copy(padA);
  bufB.copy(padB);
  return crypto.timingSafeEqual(padA, padB) && bufA.length === bufB.length;
}
function getAuthStatus(token) {
  cleanupExpiredSessions();
  const envPasscodeConfigured = CONFIG.ENV_PASSCODE.length > 0;
  const savedHash = getRawSetting(HASH_SETTING_KEY);
  const needsSetup = !envPasscodeConfigured && !savedHash;
  const authenticated = Boolean(token && sessions.has(token));
  return {
    authenticated,
    needsSetup,
    envPasscodeConfigured
  };
}
function claimInitialOwnerPassword(password) {
  if (CONFIG.ENV_PASSCODE.length > 0) {
    return { ok: false, error: "Dashboard passcode is managed by environment configuration." };
  }
  const trimmed = password.trim();
  if (trimmed.length < 8) {
    return { ok: false, error: "Password must be at least 8 characters long." };
  }
  const hash = hashPassword(trimmed);
  const inserted = setRawSettingIfAbsent(HASH_SETTING_KEY, hash);
  if (!inserted) {
    return { ok: false, error: "Owner password has already been claimed. Please sign in." };
  }
  return { ok: true, token: createSessionToken() };
}
function authenticateOwner(password) {
  const trimmed = password.trim();
  if (!trimmed) {
    return { ok: false, error: "Password is required." };
  }
  if (CONFIG.ENV_PASSCODE.length > 0) {
    if (!safeCompareStrings(trimmed, CONFIG.ENV_PASSCODE)) {
      return { ok: false, error: "Invalid passcode." };
    }
    return { ok: true, token: createSessionToken() };
  }
  const savedHash = getRawSetting(HASH_SETTING_KEY);
  if (!savedHash) {
    return { ok: false, error: "Setup required. Claim an owner password first." };
  }
  if (!verifyPasswordHash(trimmed, savedHash)) {
    return { ok: false, error: "Invalid password." };
  }
  return { ok: true, token: createSessionToken() };
}
function createSessionToken() {
  cleanupExpiredSessions();
  const token = crypto.randomBytes(32).toString("hex");
  const now = Date.now();
  sessions.set(token, {
    token,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS
  });
  return token;
}
function revokeSessionToken(token) {
  if (token) {
    sessions.delete(token);
  }
}
function isValidSessionToken(token) {
  if (!token) return false;
  cleanupExpiredSessions();
  const session = sessions.get(token);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token || null;
}
function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!isValidSessionToken(token)) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  next();
}

// src/server/lifecycle.ts
import fs3 from "node:fs";
import path2 from "node:path";
var LOCK_PATH = path2.join(path2.dirname(CONFIG.DB_PATH), "groupguide.lock");
var lockAcquired = false;
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
function acquireSingleInstanceLock() {
  ensureRuntimeDirectories();
  if (fs3.existsSync(LOCK_PATH)) {
    try {
      const raw = fs3.readFileSync(LOCK_PATH, "utf8").trim();
      const parsed = JSON.parse(raw);
      const existingPid = Number(parsed.pid);
      if (existingPid && existingPid !== process.pid && isProcessAlive(existingPid)) {
        return { ok: false, existingPid };
      }
      fs3.unlinkSync(LOCK_PATH);
    } catch {
      try {
        fs3.unlinkSync(LOCK_PATH);
      } catch {
      }
    }
  }
  try {
    fs3.writeFileSync(
      LOCK_PATH,
      JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
      { encoding: "utf8", flag: "wx" }
    );
    lockAcquired = true;
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
function releaseSingleInstanceLock() {
  if (!lockAcquired) return;
  try {
    if (fs3.existsSync(LOCK_PATH)) {
      const raw = fs3.readFileSync(LOCK_PATH, "utf8").trim();
      const parsed = JSON.parse(raw);
      if (parsed.pid === process.pid) {
        fs3.unlinkSync(LOCK_PATH);
      }
    }
  } catch {
  } finally {
    lockAcquired = false;
  }
}

// src/server/logger.ts
import fs4 from "node:fs";
import path3 from "node:path";
var listeners = /* @__PURE__ */ new Set();
var logStream = null;
var logDirReady = false;
function getLogStream() {
  try {
    if (!logDirReady) {
      ensureRuntimeDirectories();
      logDirReady = true;
    }
    if (!logStream || logStream.destroyed) {
      const logFile = path3.join(CONFIG.LOGS_DIR, "groupguide.log");
      logStream = fs4.createWriteStream(logFile, { flags: "a", encoding: "utf8" });
      logStream.on("error", () => {
        logStream = null;
      });
    }
    return logStream;
  } catch {
    return null;
  }
}
function flushLogs() {
  return new Promise((resolve) => {
    if (!logStream || logStream.destroyed) {
      resolve();
      return;
    }
    const stream = logStream;
    logStream = null;
    stream.end(() => resolve());
  });
}
function onActivityLog(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function logActivity(level, category, message, meta) {
  const entry = insertActivityLog({
    level,
    category,
    message,
    groupId: meta?.groupId ?? null,
    groupName: meta?.groupName ?? null,
    actor: meta?.actor ?? null
  });
  const stream = getLogStream();
  if (stream && !stream.destroyed) {
    const line = `[${new Date(entry.createdAt).toISOString()}] [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}
`;
    stream.write(line);
  }
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
    }
  }
  return entry;
}

// src/server/music.ts
import fs5 from "node:fs";
var ALLOWED_REMOTE_HOSTS = [
  "api.audius.co",
  "discoveryprovider.audius.co",
  "creatornode.audius.co",
  "archive.org"
];
function isAllowedRemoteUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    if (isPrivateOrLocalHostname(u.hostname)) return false;
    const h = u.hostname.toLowerCase();
    return ALLOWED_REMOTE_HOSTS.some((allowed) => h === allowed || h.endsWith(`.${allowed}`)) || h.endsWith(".audius.co") || h.endsWith(".audius.org") || h.endsWith(".archive.org");
  } catch {
    return false;
  }
}
function isValidMp3Buffer(buffer) {
  if (!buffer || buffer.length < 16) return false;
  if (buffer[0] === 73 && buffer[1] === 68 && buffer[2] === 51) {
    return true;
  }
  for (let i = 0; i < Math.min(buffer.length - 1, 2048); i++) {
    if (buffer[i] === 255 && (buffer[i + 1] & 224) === 224) {
      return true;
    }
  }
  return false;
}
function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
var SEARCH_CACHE_TTL_MS = 5 * 6e4;
var SEARCH_CACHE_MAX = 100;
var searchCache = /* @__PURE__ */ new Map();
function readSearchCache(key) {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return entry.tracks;
}
function writeSearchCache(key, tracks) {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== void 0) searchCache.delete(oldestKey);
  }
  searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, tracks });
}
async function searchAudiusTracks(cleanQuery, groupId, requestedBy) {
  try {
    const audiusUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(
      cleanQuery
    )}&app_name=GroupGuideAI`;
    const res = await fetch(audiusUrl, {
      signal: AbortSignal.timeout(4500),
      headers: { Accept: "application/json" }
    });
    if (!res.ok) return [];
    const json = await res.json();
    const items = Array.isArray(json.data) ? json.data : [];
    const now = Date.now();
    const out = [];
    for (const item of items.slice(0, 5)) {
      if (!item.id || !item.title) continue;
      if (item.is_streamable === false) continue;
      out.push({
        id: `audius:${item.id}`,
        title: String(item.title).slice(0, 120),
        artist: String(item.user?.name || "Independent Artist").slice(0, 80),
        durationSec: Number(item.duration) || 0,
        source: "audius",
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(
          item.id
        )}/stream?app_name=GroupGuideAI`,
        artworkUrl: item.artwork?.["480x480"] || item.artwork?.["150x150"],
        licenseNote: "Audius public streaming API (artist-published)",
        requestedBy,
        groupId,
        addedAt: now
      });
    }
    return out;
  } catch {
    return [];
  }
}
async function searchArchiveTracks(cleanQuery, groupId, requestedBy) {
  try {
    const iaQuery = `mediatype:(audio) AND title:(${cleanQuery.replace(/[^\w\s-]/g, "")}) AND format:(VBR MP3)`;
    const iaUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
      iaQuery
    )}&fl[]=identifier,title,creator,licenseurl&rows=3&page=1&output=json`;
    const res = await fetch(iaUrl, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return [];
    const json = await res.json();
    const docs = (json.response?.docs ?? []).filter(
      (doc) => Boolean(doc.identifier && doc.title && doc.licenseurl)
    );
    if (docs.length === 0) return [];
    const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;
    const now = Date.now();
    const settled = await Promise.allSettled(
      docs.map(async (doc) => {
        const metaRes = await fetch(
          `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`,
          { signal: AbortSignal.timeout(3500) }
        );
        if (!metaRes.ok) return null;
        const metaJson = await metaRes.json();
        const mp3File = (metaJson.result ?? []).find((f) => {
          const name = (f.name || "").toLowerCase();
          const size = Number(f.size) || 0;
          return name.endsWith(".mp3") && size > 0 && size <= maxBytes;
        });
        if (!mp3File?.name) return null;
        const creator = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
        return {
          id: `archive:${doc.identifier}:${mp3File.name}`,
          title: String(doc.title).slice(0, 120),
          artist: String(creator || "Archive Contributor").slice(0, 80),
          durationSec: Math.round(Number(mp3File.length) || 0),
          source: "archive",
          streamUrl: `https://archive.org/download/${encodeURIComponent(
            doc.identifier
          )}/${encodeURIComponent(mp3File.name)}`,
          licenseNote: `Open license (${doc.licenseurl})`,
          requestedBy,
          groupId,
          addedAt: now,
          sizeBytes: Number(mp3File.size) || void 0
        };
      })
    );
    const out = [];
    for (const item of settled) {
      if (item.status === "fulfilled" && item.value) {
        out.push(item.value);
      }
    }
    return out;
  } catch {
    return [];
  }
}
async function searchLegalMusic(query, groupId, requestedBy) {
  const cleanQuery = query.trim().slice(0, 120);
  if (!cleanQuery) return [];
  const lower = cleanQuery.toLowerCase();
  const results = [];
  const now = Date.now();
  const localItems = listLocalAudioMeta();
  for (const item of localItems) {
    if (item.title.toLowerCase().includes(lower) || item.artist.toLowerCase().includes(lower) || item.filename.toLowerCase().includes(lower)) {
      results.push({
        id: `local:${item.filename}`,
        title: item.title,
        artist: item.artist,
        durationSec: 0,
        source: "local",
        streamUrl: "",
        localFile: item.filename,
        licenseNote: "Owner-uploaded authorized local MP3",
        requestedBy,
        groupId,
        addedAt: now,
        sizeBytes: item.sizeBytes
      });
    }
  }
  const cachedRemote = readSearchCache(lower);
  if (cachedRemote) {
    for (const track of cachedRemote) {
      results.push({ ...track, groupId, requestedBy, addedAt: now });
    }
    return results;
  }
  const [audiusSettled, archiveSettled] = await Promise.allSettled([
    searchAudiusTracks(cleanQuery, groupId, requestedBy),
    searchArchiveTracks(cleanQuery, groupId, requestedBy)
  ]);
  const remoteResults = [];
  if (audiusSettled.status === "fulfilled") {
    remoteResults.push(...audiusSettled.value);
  }
  if (archiveSettled.status === "fulfilled") {
    remoteResults.push(...archiveSettled.value);
  }
  if (remoteResults.length > 0) {
    writeSearchCache(lower, remoteResults);
    results.push(...remoteResults);
  }
  return results;
}
async function downloadAuthorizedTrackBuffer(track) {
  const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;
  if (track.source === "local" && track.localFile) {
    try {
      const fullPath = resolveSafeChildPath(CONFIG.MUSIC_DIR, track.localFile);
      if (!fs5.existsSync(fullPath)) {
        return { ok: false, error: "Local audio file is no longer available on disk." };
      }
      const stat = fs5.statSync(fullPath);
      if (stat.size > maxBytes) {
        return {
          ok: false,
          error: `Audio file exceeds the ${getGlobalSettings().maxAudioSizeMb} MB upload limit.`
        };
      }
      const buf = fs5.readFileSync(fullPath);
      if (!isValidMp3Buffer(buf)) {
        return { ok: false, error: "File does not pass MP3 format validation." };
      }
      return { ok: true, buffer: buf };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unable to read local MP3." };
    }
  }
  if (!track.streamUrl || !isAllowedRemoteUrl(track.streamUrl)) {
    return {
      ok: false,
      error: "Track source URL is not from an authorized legal audio provider."
    };
  }
  try {
    const res = await fetch(track.streamUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(2e4)
    });
    if (!res.ok) {
      return { ok: false, error: `Audio provider returned status ${res.status}.` };
    }
    if (res.url && isPrivateOrLocalHostname(new URL(res.url).hostname)) {
      return { ok: false, error: "Blocked redirect to disallowed host." };
    }
    const contentLength = Number(res.headers.get("content-length") || 0);
    if (contentLength > maxBytes) {
      return {
        ok: false,
        error: `Track size (${(contentLength / (1024 * 1024)).toFixed(1)} MB) exceeds the ${getGlobalSettings().maxAudioSizeMb} MB limit.`
      };
    }
    const reader = res.body?.getReader();
    if (!reader) {
      return { ok: false, error: "Empty audio stream received." };
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => void 0);
          return {
            ok: false,
            error: `Audio download stopped because it exceeds the ${getGlobalSettings().maxAudioSizeMb} MB limit.`
          };
        }
        chunks.push(value);
      }
    }
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    if (!isValidMp3Buffer(buffer)) {
      return { ok: false, error: "Downloaded audio stream is not a valid MP3 file." };
    }
    return { ok: true, buffer };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to retrieve authorized audio."
    };
  }
}
var MusicQueueManager = class {
  constructor() {
    this.queues = /* @__PURE__ */ new Map();
    this.listeners = /* @__PURE__ */ new Set();
  }
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  restoreFromDb() {
    const saved = loadAllMusicQueueStates();
    this.queues.clear();
    for (const q of saved) {
      this.queues.set(q.groupId, q);
    }
    return saved.length;
  }
  persist(groupId) {
    const q = this.queues.get(groupId);
    if (!q) return;
    try {
      saveMusicQueueState(q);
    } catch {
    }
  }
  emit() {
    const snapshot = this.getAllQueues();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
      }
    }
  }
  ensure(groupId, groupName = "WhatsApp Group") {
    let q = this.queues.get(groupId);
    if (!q) {
      q = {
        groupId,
        groupName,
        nowPlaying: null,
        status: "idle",
        queue: []
      };
      this.queues.set(groupId, q);
    } else if (groupName && groupName !== "WhatsApp Group") {
      q.groupName = groupName;
    }
    return q;
  }
  getQueue(groupId, groupName = "WhatsApp Group") {
    const q = this.ensure(groupId, groupName);
    return { ...q, queue: [...q.queue] };
  }
  getAllQueues() {
    return Array.from(this.queues.values()).map((q) => ({ ...q, queue: [...q.queue] }));
  }
  enqueueOrPlay(groupId, groupName, track) {
    const q = this.ensure(groupId, groupName);
    if (!q.nowPlaying || q.status === "idle") {
      q.nowPlaying = track;
      q.status = "playing";
      this.persist(groupId);
      this.emit();
      return { startedImmediately: true, position: 0, state: this.getQueue(groupId, groupName) };
    }
    q.queue.push(track);
    this.persist(groupId);
    this.emit();
    return {
      startedImmediately: false,
      position: q.queue.length,
      state: this.getQueue(groupId, groupName)
    };
  }
  skip(groupId) {
    const q = this.ensure(groupId);
    const skipped = q.nowPlaying;
    const next = q.queue.shift() ?? null;
    q.nowPlaying = next;
    q.status = next ? "playing" : "idle";
    this.persist(groupId);
    this.emit();
    return { skipped, next };
  }
  stop(groupId) {
    const q = this.ensure(groupId);
    q.nowPlaying = null;
    q.queue = [];
    q.status = "idle";
    this.persist(groupId);
    this.emit();
  }
  pause(groupId) {
    const q = this.ensure(groupId);
    if (!q.nowPlaying || q.status !== "playing") return false;
    q.status = "paused";
    this.persist(groupId);
    this.emit();
    return true;
  }
  resume(groupId) {
    const q = this.ensure(groupId);
    if (!q.nowPlaying || q.status !== "paused") return false;
    q.status = "playing";
    this.persist(groupId);
    this.emit();
    return true;
  }
};
var musicManager = new MusicQueueManager();

// src/server/routes.ts
import crypto3 from "node:crypto";
import fs8 from "node:fs";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";

// src/server/commands.ts
import crypto2 from "node:crypto";

// src/server/permissions.ts
function normalizeDigits(jidOrNumber) {
  if (!jidOrNumber) return "";
  return jidOrNumber.split("@")[0].split(":")[0].replace(/[^\d]/g, "");
}
function isOwnerJid(senderJid, botJid, extra) {
  const settings = getGlobalSettings();
  const ownerDigits = normalizeDigits(settings.ownerNumber);
  const botDigits = normalizeDigits(botJid);
  const botLidDigits = normalizeDigits(extra?.botLid);
  const ownerLidDigits = normalizeDigits(extra?.ownerLid);
  const candidates = /* @__PURE__ */ new Set();
  const primary = normalizeDigits(senderJid);
  if (primary) candidates.add(primary);
  if (extra?.senderCandidates) {
    for (const c of extra.senderCandidates) {
      const d = normalizeDigits(c);
      if (d) candidates.add(d);
    }
  }
  if (candidates.size === 0) return false;
  for (const digits of candidates) {
    if (ownerDigits && digits === ownerDigits) return true;
    if (ownerLidDigits && digits === ownerLidDigits) return true;
    if (botDigits && digits === botDigits) return true;
    if (botLidDigits && digits === botLidDigits) return true;
  }
  return false;
}
function hasRequiredPermission(userLevel, requiredLevel) {
  const rank = {
    member: 1,
    admin: 2,
    owner: 3
  };
  return rank[userLevel] >= rank[requiredLevel];
}
var commandCooldowns = /* @__PURE__ */ new Map();
var messageTimestamps = /* @__PURE__ */ new Map();
function checkCommandCooldown(groupId, userId) {
  const settings = getGlobalSettings();
  const key = `${groupId}:${userId}`;
  const now = Date.now();
  const last = commandCooldowns.get(key) ?? 0;
  const elapsed = now - last;
  if (elapsed < settings.commandCooldownMs) {
    return { allowed: false, retryAfterMs: settings.commandCooldownMs - elapsed };
  }
  commandCooldowns.set(key, now);
  return { allowed: true, retryAfterMs: 0 };
}
function recordMessageAndCheckSpam(groupId, userId) {
  const settings = getGlobalSettings();
  const key = `${groupId}:${userId}`;
  const now = Date.now();
  const windowMs = settings.spamWindowSeconds * 1e3;
  const history = (messageTimestamps.get(key) ?? []).filter((ts) => now - ts < windowMs);
  history.push(now);
  messageTimestamps.set(key, history);
  return history.length > settings.spamLimitPerWindow;
}
var LINK_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+|chat\.whatsapp\.com\/[A-Za-z0-9]+|t\.me\/[^\s]+|discord\.gg\/[^\s]+)/i;
function containsUnwantedLink(text) {
  return LINK_REGEX.test(text);
}

// src/server/commands.ts
function getTargetJid(ctx) {
  if (ctx.mentionedJids.length > 0) return ctx.mentionedJids[0];
  if (ctx.quotedMsg?.participant) return ctx.quotedMsg.participant;
  if (ctx.args[0]) {
    const digits = ctx.args[0].replace(/[^\d]/g, "");
    if (digits.length >= 7 && digits.length <= 16) {
      return `${digits}@s.whatsapp.net`;
    }
  }
  return null;
}
function findParticipant(participants, targetJid) {
  const targetDigits = normalizeDigits(targetJid);
  if (!targetDigits) return void 0;
  return participants.find(
    (p) => normalizeDigits(p.id) === targetDigits || (p.phoneNumber ? normalizeDigits(p.phoneNumber) === targetDigits : false) || (p.lid ? normalizeDigits(p.lid) === targetDigits : false)
  );
}
function isProtectedBotOrOwner(ctx, target) {
  const resolved = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
  const participant = findParticipant(ctx.participants, target);
  const candidates = [target, resolved, participant?.id, participant?.phoneNumber, participant?.lid];
  return isOwnerJid(resolved, ctx.botJid, {
    senderCandidates: candidates,
    botLid: ctx.botLid,
    ownerLid: ctx.ownerLid
  });
}
function displayTag(jid) {
  return `@${normalizeDigits(jid)}`;
}
function displayParticipantTag(ctx, p) {
  const resolved = p.phoneNumber || (ctx.resolveTargetJid ? ctx.resolveTargetJid(p.id) : p.id);
  return displayTag(resolved);
}
async function reply(ctx, text, mentions) {
  await ctx.sock.sendMessage(
    ctx.groupId,
    {
      text,
      ...mentions && mentions.length > 0 ? { mentions } : {}
    },
    { quoted: ctx.msg }
  );
}
function formatUptime(ms) {
  const s = Math.floor(ms / 1e3);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}
function requireGroup(ctx) {
  if (!ctx.isGroup) {
    void reply(ctx, "This command can only be used inside a WhatsApp group.");
    return false;
  }
  return true;
}
function requireBotAdmin(ctx) {
  if (!ctx.botIsAdmin) {
    void reply(
      ctx,
      "I need to be promoted to Group Admin before I can perform this action."
    );
    return false;
  }
  return true;
}
var serverBootMs = Date.now();
var CASINO_MIN_BET = 10;
var CASINO_MAX_BET = 1e5;
var SLOT_SYMBOLS = ["\u{1F352}", "\u{1F34B}", "\u{1F347}", "\u{1F48E}", "7\uFE0F\u20E3"];
var ROULETTE_RED = /* @__PURE__ */ new Set([
  1,
  3,
  5,
  7,
  9,
  12,
  14,
  16,
  18,
  19,
  21,
  23,
  25,
  27,
  30,
  32,
  34,
  36
]);
function formatCoins(n) {
  return `${Math.floor(n).toLocaleString()} coins`;
}
function parseCasinoBet(raw, balance) {
  const token = (raw || "").trim().toLowerCase();
  if (!token) {
    return { ok: false, error: `Please enter a bet amount (min ${CASINO_MIN_BET} or "all").` };
  }
  const bet = token === "all" ? Math.min(balance, CASINO_MAX_BET) : Number(token);
  if (!Number.isInteger(bet) || bet < CASINO_MIN_BET) {
    return { ok: false, error: `Minimum bet is ${CASINO_MIN_BET} virtual coins (whole numbers only).` };
  }
  if (bet > CASINO_MAX_BET) {
    return { ok: false, error: `Maximum bet is ${CASINO_MAX_BET.toLocaleString()} virtual coins.` };
  }
  if (bet > balance) {
    return {
      ok: false,
      error: `Not enough virtual coins. Your balance is ${formatCoins(balance)}.`
    };
  }
  return { ok: true, bet };
}
var COMMAND_SPECS = [
  // ==================== GENERAL COMMANDS (1-10) ====================
  {
    name: "help",
    category: "general",
    usage: "!help",
    description: "Display all available commands grouped by category.",
    permission: "admin",
    execute: async (ctx) => {
      const p = ctx.prefix;
      const lines = [
        `*${getGlobalSettings().botName} \u2014 Command Directory*`,
        "",
        "*General*",
        `${p}help, ${p}menu, ${p}ping, ${p}info, ${p}groupinfo, ${p}rules, ${p}admins, ${p}members, ${p}owner, ${p}about`,
        "",
        "*Moderation (Admin)*",
        `${p}warn @user [reason], ${p}warnings @user, ${p}resetwarn @user, ${p}kick @user, ${p}promote @user, ${p}demote @user, ${p}tagall, ${p}mute, ${p}unmute, ${p}delete`,
        "",
        "*Utility*",
        `${p}poll Question | Opt1 | Opt2, ${p}announce <text>, ${p}welcome on/off, ${p}goodbye on/off, ${p}antispam on/off, ${p}antilink on/off, ${p}setrules <rules>, ${p}report @user [reason], ${p}groupstats, ${p}botstatus`,
        "",
        "*Music (Authorized MP3)*",
        `${p}play <song>, ${p}skip, ${p}stop, ${p}queue, ${p}nowplaying, ${p}pause, ${p}resume`,
        "",
        "*Casino (Virtual Coins Only)*",
        `${p}balance, ${p}daily, ${p}coinflip <heads|tails> <bet>, ${p}dice <1-6> <bet>, ${p}slots <bet>, ${p}roulette <red|black|green|0-36> <bet>, ${p}give @user <amount>, ${p}leaderboard`
      ];
      await reply(ctx, lines.join("\n"));
    }
  },
  {
    name: "menu",
    category: "general",
    usage: "!menu",
    description: "Display the interactive bot menu.",
    permission: "admin",
    execute: async (ctx) => {
      const s = getGlobalSettings();
      const p = ctx.prefix;
      const text = [
        `\u250C\u2500\u2500 *${s.botName}* \u2500\u2500`,
        `\u2502 Prefix: ${p}`,
        `\u2502 Your Role: ${ctx.userLevel.toUpperCase()}`,
        `\u2502 Commands: ${COMMAND_SPECS.length}`,
        `\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500`,
        "",
        `\u2022 *General:* ${p}ping, ${p}info, ${p}groupinfo, ${p}rules, ${p}admins, ${p}members, ${p}owner, ${p}about`,
        `\u2022 *Moderation:* ${p}warn, ${p}warnings, ${p}resetwarn, ${p}kick, ${p}promote, ${p}demote, ${p}tagall, ${p}mute, ${p}unmute, ${p}delete`,
        `\u2022 *Utility:* ${p}poll, ${p}announce, ${p}welcome, ${p}goodbye, ${p}antispam, ${p}antilink, ${p}setrules, ${p}report, ${p}groupstats, ${p}botstatus`,
        `\u2022 *Music:* ${p}play, ${p}skip, ${p}stop, ${p}queue, ${p}nowplaying, ${p}pause, ${p}resume`,
        `\u2022 *Casino:* ${p}balance, ${p}daily, ${p}coinflip, ${p}dice, ${p}slots, ${p}roulette, ${p}give, ${p}leaderboard`,
        "",
        `Type *${p}help* for full syntax details.`
      ].join("\n");
      await reply(ctx, text);
    }
  },
  {
    name: "ping",
    category: "general",
    usage: "!ping",
    description: "Check if the bot is online and measure response time.",
    permission: "admin",
    execute: async (ctx) => {
      const start = Date.now();
      await ctx.sock.sendMessage(
        ctx.groupId,
        { text: `Pong! Bot is online.
Response time: ${Date.now() - start} ms
Uptime: ${formatUptime(Date.now() - serverBootMs)}` },
        { quoted: ctx.msg }
      );
    }
  },
  {
    name: "info",
    category: "general",
    usage: "!info",
    description: "Show bot information and configuration summary.",
    permission: "admin",
    execute: async (ctx) => {
      const s = getGlobalSettings();
      await reply(
        ctx,
        [
          `*${s.botName} \u2014 Information*`,
          `Owner: ${s.ownerName}`,
          `Prefix: ${s.prefix}`,
          `Total Commands: ${COMMAND_SPECS.length}`,
          `Max Warnings: ${s.maxWarnings}`,
          `Max Audio Size: ${s.maxAudioSizeMb} MB`,
          `Uptime: ${formatUptime(Date.now() - serverBootMs)}`
        ].join("\n")
      );
    }
  },
  {
    name: "groupinfo",
    category: "general",
    usage: "!groupinfo",
    description: "Display current WhatsApp group details and settings.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      const admins = ctx.participants.filter((p) => p.admin === "admin" || p.admin === "superadmin");
      await reply(
        ctx,
        [
          `*${ctx.groupName}*`,
          ctx.groupDescription ? `Description: ${ctx.groupDescription.slice(0, 300)}` : "Description: None",
          `Members: ${ctx.participants.length}`,
          `Admins: ${admins.length}`,
          `Bot Admin: ${ctx.botIsAdmin ? "Yes" : "No"}`,
          `Welcome: ${g.welcomeEnabled ? "On" : "Off"} | Goodbye: ${g.goodbyeEnabled ? "On" : "Off"}`,
          `Anti-Spam: ${g.antispamEnabled ? "On" : "Off"} | Anti-Link: ${g.antilinkEnabled ? "On" : "Off"}`,
          `Chat Lock: ${g.muted ? "Muted (Admins only)" : "Open"}`
        ].join("\n")
      );
    }
  },
  {
    name: "rules",
    category: "general",
    usage: "!rules",
    description: "Display the custom rules configured for this group.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      await reply(ctx, `*Rules \u2014 ${ctx.groupName}*

${g.rules}`);
    }
  },
  {
    name: "admins",
    category: "general",
    usage: "!admins",
    description: "List all group administrators.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const admins = ctx.participants.filter((p) => p.admin === "admin" || p.admin === "superadmin");
      if (admins.length === 0) {
        await reply(ctx, "No group admins found.");
        return;
      }
      const list = admins.map(
        (a, i) => `${i + 1}. ${displayParticipantTag(ctx, a)}${a.admin === "superadmin" ? " (Creator)" : ""}`
      );
      await reply(
        ctx,
        `*Group Administrators (${admins.length})*

${list.join("\n")}`,
        admins.map((a) => a.id)
      );
    }
  },
  {
    name: "members",
    category: "general",
    usage: "!members",
    description: "Show the total group member count.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const adminCount = ctx.participants.filter((p) => p.admin === "admin" || p.admin === "superadmin").length;
      await reply(
        ctx,
        `*${ctx.groupName} \u2014 Members*
Total Members: ${ctx.participants.length}
Admins: ${adminCount}
Regular Members: ${Math.max(0, ctx.participants.length - adminCount)}`
      );
    }
  },
  {
    name: "owner",
    category: "general",
    usage: "!owner",
    description: "Show bot owner contact information.",
    permission: "admin",
    execute: async (ctx) => {
      const s = getGlobalSettings();
      const lines = [`*Bot Owner*`, `Name: ${s.ownerName}`];
      if (s.ownerNumber) {
        lines.push(`WhatsApp: +${s.ownerNumber}`);
      } else {
        lines.push(`WhatsApp: Linked device account`);
      }
      await reply(ctx, lines.join("\n"));
    }
  },
  {
    name: "about",
    category: "general",
    usage: "!about",
    description: "Explain what GroupGuide AI does.",
    permission: "admin",
    execute: async (ctx) => {
      const s = getGlobalSettings();
      await reply(
        ctx,
        `*About ${s.botName}*

I help WhatsApp group admins manage communities cleanly with automated rules, welcome and goodbye messages, warnings, anti-spam and anti-link moderation, polls, announcements, activity statistics, and authorized MP3 audio playback.

Use *${ctx.prefix}menu* to explore commands.`
      );
    }
  },
  // ==================== MODERATION COMMANDS (11-20) ====================
  {
    name: "warn",
    category: "moderation",
    usage: "!warn @user [reason]",
    description: "Issue a warning to a group member and auto-kick if max warnings is reached.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}warn @user [reason]`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, "Cannot warn the bot or the bot owner.");
        return;
      }
      const reason = ctx.rawArgs.replace(/@\d+/g, "").trim() || "Rule violation";
      const settings = getGlobalSettings();
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      const { totalCount } = addWarning({
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        userId: canonicalTarget,
        userPhone: normalizeDigits(canonicalTarget),
        userName: displayTag(canonicalTarget),
        reason,
        issuedBy: ctx.senderName || displayTag(ctx.senderJid)
      });
      ctx.onDataChanged();
      if (totalCount >= settings.maxWarnings && ctx.botIsAdmin) {
        try {
          await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], "remove");
          resetWarnings(ctx.groupId, target);
          await reply(
            ctx,
            `${displayTag(target)} received warning ${totalCount}/${settings.maxWarnings} (${reason}) and has been removed from the group.`,
            [target]
          );
          logActivity("warn", "moderation", `Auto-kicked ${normalizeDigits(target)} after ${totalCount} warnings`, {
            groupId: ctx.groupId,
            groupName: ctx.groupName,
            actor: ctx.senderName
          });
          ctx.onDataChanged();
          return;
        } catch {
        }
      }
      await reply(
        ctx,
        `Warning issued to ${displayTag(target)} (${totalCount}/${settings.maxWarnings}).
Reason: ${reason}`,
        [target]
      );
      logActivity("warn", "moderation", `Warned ${normalizeDigits(target)} (${totalCount}/${settings.maxWarnings}): ${reason}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "warnings",
    category: "moderation",
    usage: "!warnings @user",
    description: "Check warning history for a group member.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}warnings @user`);
        return;
      }
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      const list = getUserWarnings(ctx.groupId, canonicalTarget);
      if (list.length === 0) {
        await reply(ctx, `${displayTag(canonicalTarget)} has 0 warnings.`, [target]);
        return;
      }
      const max = getGlobalSettings().maxWarnings;
      const lines = list.slice(0, 5).map(
        (w, i) => `${i + 1}. ${w.reason} (${new Date(w.createdAt).toLocaleDateString()})`
      );
      await reply(
        ctx,
        `*Warnings for ${displayTag(canonicalTarget)} (${list.length}/${max})*

${lines.join("\n")}`,
        [target]
      );
    }
  },
  {
    name: "resetwarn",
    category: "moderation",
    usage: "!resetwarn @user",
    description: "Reset all warnings for a group member.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}resetwarn @user`);
        return;
      }
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      const removed = resetWarnings(ctx.groupId, canonicalTarget);
      ctx.onDataChanged();
      await reply(ctx, `Cleared ${removed} warning(s) for ${displayTag(canonicalTarget)}.`, [target]);
      logActivity("info", "moderation", `Reset ${removed} warning(s) for ${normalizeDigits(canonicalTarget)}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "kick",
    category: "moderation",
    usage: "!kick @user",
    description: "Remove a member from the group.",
    permission: "admin",
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}kick @user`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, "Cannot remove the bot or bot owner.");
        return;
      }
      const targetMeta = findParticipant(ctx.participants, target);
      if (targetMeta?.admin === "superadmin") {
        await reply(ctx, "Cannot remove the group creator.");
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], "remove");
        await reply(ctx, `Removed ${displayTag(target)} from the group.`, [target]);
        logActivity("warn", "moderation", `Removed ${normalizeDigits(target)}`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Failed to remove member: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  {
    name: "promote",
    category: "moderation",
    usage: "!promote @user",
    description: "Promote a member to group administrator.",
    permission: "admin",
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}promote @user`);
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], "promote");
        await reply(ctx, `${displayTag(target)} has been promoted to Group Admin.`, [target]);
        logActivity("success", "moderation", `Promoted ${normalizeDigits(target)} to admin`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Failed to promote member: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  {
    name: "demote",
    category: "moderation",
    usage: "!demote @user",
    description: "Remove admin privileges from a group administrator.",
    permission: "admin",
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}demote @user`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, "Cannot demote the bot or bot owner.");
        return;
      }
      const targetMeta = findParticipant(ctx.participants, target);
      if (targetMeta?.admin === "superadmin") {
        await reply(ctx, "Cannot demote the group creator.");
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], "demote");
        await reply(ctx, `${displayTag(target)} has been demoted to regular member.`, [target]);
        logActivity("info", "moderation", `Demoted ${normalizeDigits(target)}`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Failed to demote member: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  {
    name: "tagall",
    category: "moderation",
    usage: "!tagall [message]",
    description: "Mention all members in the group.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const mentions = ctx.participants.map((p) => p.id);
      if (mentions.length === 0) {
        await reply(ctx, "Could not load group member list right now. Please try again in a moment.");
        return;
      }
      const header = ctx.rawArgs.trim() ? `*${ctx.rawArgs.trim()}*

` : `*Attention Everyone*

`;
      const body = ctx.participants.map((p) => displayParticipantTag(ctx, p)).join(" ");
      await ctx.sock.sendMessage(ctx.groupId, { text: `${header}${body}`, mentions });
      logActivity("info", "moderation", `Tagged ${mentions.length} members`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "mute",
    category: "moderation",
    usage: "!mute",
    description: "Restrict group messaging to administrators only.",
    permission: "admin",
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      try {
        await ctx.sock.groupSettingUpdate(ctx.groupId, "announcement");
        updateGroupSettings(ctx.groupId, { muted: true });
        ctx.onDataChanged();
        await reply(ctx, "Group muted. Only administrators can send messages now.");
        logActivity("info", "moderation", "Muted group messaging (admins only)", {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Could not mute group: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  {
    name: "unmute",
    category: "moderation",
    usage: "!unmute",
    description: "Restore normal messaging permissions for all members.",
    permission: "admin",
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      try {
        await ctx.sock.groupSettingUpdate(ctx.groupId, "not_announcement");
        updateGroupSettings(ctx.groupId, { muted: false });
        ctx.onDataChanged();
        await reply(ctx, "Group unmuted. All members can send messages again.");
        logActivity("info", "moderation", "Unmuted group messaging", {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Could not unmute group: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  {
    name: "delete",
    category: "moderation",
    usage: "!delete (reply to a message)",
    description: "Delete a quoted message sent by the bot or another member where allowed.",
    permission: "admin",
    execute: async (ctx) => {
      const stanzaId = ctx.quotedMsg?.stanzaId;
      const participant = ctx.quotedMsg?.participant;
      if (!stanzaId) {
        await reply(ctx, "Reply directly to the message you want to delete and type !delete.");
        return;
      }
      const partDigits = normalizeDigits(participant);
      const isBotMsg = Boolean(partDigits) && (partDigits === normalizeDigits(ctx.botJid) || (ctx.botLid ? partDigits === normalizeDigits(ctx.botLid) : false));
      if (!isBotMsg && ctx.isGroup && !ctx.botIsAdmin) {
        await reply(ctx, "I need Group Admin rights to delete messages from other members.");
        return;
      }
      try {
        await ctx.sock.sendMessage(ctx.groupId, {
          delete: {
            remoteJid: ctx.groupId,
            fromMe: Boolean(isBotMsg),
            id: stanzaId,
            participant: participant || void 0
          }
        });
        logActivity("info", "moderation", "Deleted quoted message", {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName
        });
      } catch (err) {
        await reply(ctx, `Failed to delete message: ${err instanceof Error ? err.message : "Permission denied"}`);
      }
    }
  },
  // ==================== UTILITY COMMANDS (21-30) ====================
  {
    name: "poll",
    category: "utility",
    usage: "!poll Question | Option 1 | Option 2",
    description: "Create a native WhatsApp group poll.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const parts = ctx.rawArgs.split("|").map((s) => s.trim()).filter(Boolean);
      if (parts.length < 3 || parts.length > 13) {
        await reply(
          ctx,
          `Usage: ${ctx.prefix}poll Question | Option 1 | Option 2 (2 to 12 options)`
        );
        return;
      }
      const [name, ...values] = parts;
      await ctx.sock.sendMessage(ctx.groupId, {
        poll: {
          name: name.slice(0, 200),
          values: values.map((v) => v.slice(0, 100)),
          selectableCount: 1
        }
      });
      logActivity("info", "utility", `Created poll: ${name}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "announce",
    category: "utility",
    usage: "!announce <message>",
    description: "Broadcast a formatted announcement to the group.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      if (!ctx.rawArgs.trim()) {
        await reply(ctx, `Usage: ${ctx.prefix}announce <message>`);
        return;
      }
      const mentions = ctx.participants.map((p) => p.id);
      await ctx.sock.sendMessage(ctx.groupId, {
        text: `*GROUP ANNOUNCEMENT*

${ctx.rawArgs.trim()}

\u2014 ${ctx.senderName || "Group Admin"}`,
        mentions
      });
      logActivity("info", "utility", `Sent announcement: ${ctx.rawArgs.trim().slice(0, 80)}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "welcome",
    category: "utility",
    usage: "!welcome on/off",
    description: "Enable or disable automatic welcome messages.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || "").toLowerCase();
      if (val !== "on" && val !== "off") {
        await reply(ctx, `Usage: ${ctx.prefix}welcome on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { welcomeEnabled: val === "on" });
      ctx.onDataChanged();
      await reply(ctx, `Welcome messages turned *${val.toUpperCase()}*.`);
    }
  },
  {
    name: "goodbye",
    category: "utility",
    usage: "!goodbye on/off",
    description: "Enable or disable automatic goodbye messages.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || "").toLowerCase();
      if (val !== "on" && val !== "off") {
        await reply(ctx, `Usage: ${ctx.prefix}goodbye on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { goodbyeEnabled: val === "on" });
      ctx.onDataChanged();
      await reply(ctx, `Goodbye messages turned *${val.toUpperCase()}*.`);
    }
  },
  {
    name: "antispam",
    category: "utility",
    usage: "!antispam on/off",
    description: "Enable or disable anti-spam flood protection.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || "").toLowerCase();
      if (val !== "on" && val !== "off") {
        await reply(ctx, `Usage: ${ctx.prefix}antispam on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { antispamEnabled: val === "on" });
      ctx.onDataChanged();
      await reply(ctx, `Anti-spam protection turned *${val.toUpperCase()}*.`);
    }
  },
  {
    name: "antilink",
    category: "utility",
    usage: "!antilink on/off",
    description: "Enable or disable unwanted link detection and moderation.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || "").toLowerCase();
      if (val !== "on" && val !== "off") {
        await reply(ctx, `Usage: ${ctx.prefix}antilink on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { antilinkEnabled: val === "on" });
      ctx.onDataChanged();
      await reply(ctx, `Anti-link protection turned *${val.toUpperCase()}*.`);
    }
  },
  {
    name: "setrules",
    category: "utility",
    usage: "!setrules <custom rules>",
    description: "Save custom rules for the current group.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const rules = ctx.rawArgs.trim();
      if (!rules) {
        await reply(ctx, `Usage: ${ctx.prefix}setrules <custom rules text>`);
        return;
      }
      updateGroupSettings(ctx.groupId, { rules });
      ctx.onDataChanged();
      await reply(ctx, `Group rules updated. Members can view them with *${ctx.prefix}rules*.`);
    }
  },
  {
    name: "report",
    category: "utility",
    usage: "!report @user [reason]",
    description: "Report a member to group administrators.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}report @user [reason]`);
        return;
      }
      const reason = ctx.rawArgs.replace(/@\d+/g, "").trim() || "No reason specified";
      addReport({
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        reportedUserId: normalizeDigits(target),
        reportedBy: ctx.senderName || normalizeDigits(ctx.senderJid),
        reason
      });
      ctx.onDataChanged();
      const admins = ctx.participants.filter((p) => p.admin === "admin" || p.admin === "superadmin");
      await reply(
        ctx,
        `Report submitted against ${displayTag(target)}.
Reason: ${reason}
Notifying admins: ${admins.slice(0, 8).map((a) => displayParticipantTag(ctx, a)).join(" ")}`,
        [target, ...admins.slice(0, 8).map((a) => a.id)]
      );
      logActivity("warn", "report", `Member ${normalizeDigits(target)} reported: ${reason}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
    }
  },
  {
    name: "groupstats",
    category: "utility",
    usage: "!groupstats",
    description: "Show message, command, and moderation stats for this group.",
    permission: "admin",
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      await reply(
        ctx,
        [
          `*Statistics \u2014 ${ctx.groupName}*`,
          `Members: ${ctx.participants.length}`,
          `Tracked Messages: ${g.messagesCount}`,
          `Commands Executed: ${g.commandsCount}`,
          `Welcome: ${g.welcomeEnabled ? "On" : "Off"} | Goodbye: ${g.goodbyeEnabled ? "On" : "Off"}`,
          `Anti-Spam: ${g.antispamEnabled ? "On" : "Off"} | Anti-Link: ${g.antilinkEnabled ? "On" : "Off"}`
        ].join("\n")
      );
    }
  },
  {
    name: "botstatus",
    category: "utility",
    usage: "!botstatus",
    description: "Show WhatsApp connection and system runtime status.",
    permission: "admin",
    execute: async (ctx) => {
      const memMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
      await reply(
        ctx,
        [
          `*${getGlobalSettings().botName} \u2014 Status*`,
          `Connection: ${ctx.getConnectionStatusText()}`,
          `Uptime: ${formatUptime(Date.now() - serverBootMs)}`,
          `Memory (RSS): ${memMb} MB`,
          `Node.js: ${process.version}`,
          `Platform: ${process.platform}`
        ].join("\n")
      );
    }
  },
  // ==================== MUSIC COMMANDS (31-37) ====================
  {
    name: "play",
    category: "music",
    usage: "!play <song name>",
    description: "Search authorized MP3 sources and send the song audio directly into the group.",
    permission: "admin",
    execute: async (ctx) => {
      const query = ctx.rawArgs.trim();
      if (!query) {
        await reply(ctx, `Usage: ${ctx.prefix}play <song name>`);
        return;
      }
      await reply(ctx, `Searching authorized MP3 sources for "${query}"...`);
      const hits = await searchLegalMusic(query, ctx.groupId, ctx.senderName || displayTag(ctx.senderJid));
      if (hits.length === 0) {
        await reply(
          ctx,
          `Sorry, "${query}" could not be found as a legally downloadable MP3 on our authorized providers (Audius, licensed Internet Archive audio, or the owner's local MP3 library).

GroupGuide AI does not pull copyrighted tracks from unauthorized sources. You can ask the bot owner to upload an authorized MP3 file via the dashboard Music Library.`
        );
        return;
      }
      const track = hits[0];
      const { startedImmediately, position } = musicManager.enqueueOrPlay(
        ctx.groupId,
        ctx.groupName,
        track
      );
      if (!startedImmediately) {
        await reply(
          ctx,
          `Added to queue (#${position}): *${track.title}* by ${track.artist} (${formatDuration(track.durationSec)})
Source: ${track.licenseNote}`
        );
        return;
      }
      await reply(
        ctx,
        `Downloading & validating authorized MP3...
*${track.title}*
Artist: ${track.artist}
Duration: ${formatDuration(track.durationSec) || "Unknown"}
Source: ${track.licenseNote}`
      );
      const result = await downloadAuthorizedTrackBuffer(track);
      if (!result.ok || !result.buffer) {
        musicManager.skip(ctx.groupId);
        await reply(
          ctx,
          `Unable to deliver "${track.title}" as a legal MP3 right now: ${result.error || "Unavailable"}`
        );
        return;
      }
      try {
        await ctx.sock.sendMessage(
          ctx.groupId,
          {
            audio: result.buffer,
            mimetype: "audio/mpeg",
            ptt: false,
            fileName: `${track.title.replace(/[^\w\s-]/g, "").slice(0, 60) || "track"}.mp3`
          },
          { quoted: ctx.msg }
        );
      } catch (err) {
        musicManager.skip(ctx.groupId);
        await reply(
          ctx,
          `Failed to send MP3 for "${track.title}": ${err instanceof Error ? err.message : "Upload error"}`
        );
        return;
      }
      logActivity("success", "music", `Sent MP3: ${track.title} \u2014 ${track.artist} (${track.source})`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName
      });
      ctx.onDataChanged();
    }
  },
  {
    name: "skip",
    category: "music",
    usage: "!skip",
    description: "Skip the current song and move to the next queued request.",
    permission: "admin",
    execute: async (ctx) => {
      const { skipped, next } = musicManager.skip(ctx.groupId);
      if (!skipped) {
        await reply(ctx, "No track is currently active in this group.");
        return;
      }
      if (!next) {
        await reply(ctx, `Skipped *${skipped.title}*. The queue is now empty.`);
        return;
      }
      await reply(
        ctx,
        `Skipped *${skipped.title}*. Next up: *${next.title}* by ${next.artist}. Downloading...`
      );
      const res = await downloadAuthorizedTrackBuffer(next);
      if (res.ok && res.buffer) {
        try {
          await ctx.sock.sendMessage(ctx.groupId, {
            audio: res.buffer,
            mimetype: "audio/mpeg",
            fileName: `${next.title.replace(/[^\w\s-]/g, "").slice(0, 60) || "track"}.mp3`
          });
        } catch (err) {
          musicManager.skip(ctx.groupId);
          await reply(
            ctx,
            `Failed to send next track: ${err instanceof Error ? err.message : "Upload error"}`
          );
          return;
        }
      } else {
        musicManager.skip(ctx.groupId);
        await reply(ctx, `Could not send next track: ${res.error || "Unavailable"}`);
      }
      ctx.onDataChanged();
    }
  },
  {
    name: "stop",
    category: "music",
    usage: "!stop",
    description: "Clear the music queue and stop current tracking.",
    permission: "admin",
    execute: async (ctx) => {
      musicManager.stop(ctx.groupId);
      await reply(ctx, "Music queue stopped and cleared.");
      ctx.onDataChanged();
    }
  },
  {
    name: "queue",
    category: "music",
    usage: "!queue",
    description: "Display requested songs waiting in the queue.",
    permission: "admin",
    execute: async (ctx) => {
      const q = musicManager.getQueue(ctx.groupId, ctx.groupName);
      if (!q.nowPlaying && q.queue.length === 0) {
        await reply(ctx, "The music queue is currently empty.");
        return;
      }
      const lines = ["*Music Queue*"];
      if (q.nowPlaying) {
        lines.push(
          `Now (${q.status}): *${q.nowPlaying.title}* \u2014 ${q.nowPlaying.artist} (${formatDuration(
            q.nowPlaying.durationSec
          )})`
        );
      }
      if (q.queue.length > 0) {
        lines.push("", "*Up Next:*");
        q.queue.slice(0, 10).forEach((t, i) => {
          lines.push(`${i + 1}. ${t.title} \u2014 ${t.artist} (${formatDuration(t.durationSec)})`);
        });
      }
      await reply(ctx, lines.join("\n"));
    }
  },
  {
    name: "nowplaying",
    category: "music",
    usage: "!nowplaying",
    description: "Show the song currently playing in the group queue.",
    permission: "admin",
    execute: async (ctx) => {
      const q = musicManager.getQueue(ctx.groupId, ctx.groupName);
      if (!q.nowPlaying) {
        await reply(ctx, "Nothing is currently playing in this group.");
        return;
      }
      await reply(
        ctx,
        `*Now Playing (${q.status.toUpperCase()})*
Title: ${q.nowPlaying.title}
Artist: ${q.nowPlaying.artist}
Duration: ${formatDuration(
          q.nowPlaying.durationSec
        )}
Source: ${q.nowPlaying.licenseNote}`
      );
    }
  },
  {
    name: "pause",
    category: "music",
    usage: "!pause",
    description: "Mark the active queue state as paused.",
    permission: "admin",
    execute: async (ctx) => {
      const ok = musicManager.pause(ctx.groupId);
      await reply(
        ctx,
        ok ? "Queue paused. Note: WhatsApp delivers audio as static MP3 attachments, so members control local playback inside WhatsApp." : "No active track to pause."
      );
      ctx.onDataChanged();
    }
  },
  {
    name: "resume",
    category: "music",
    usage: "!resume",
    description: "Resume the paused music queue state.",
    permission: "admin",
    execute: async (ctx) => {
      const ok = musicManager.resume(ctx.groupId);
      await reply(ctx, ok ? "Queue resumed." : "The queue is not paused.");
      ctx.onDataChanged();
    }
  },
  // ==================== CASINO COMMANDS (38-45, VIRTUAL COINS ONLY) ====================
  {
    name: "balance",
    category: "casino",
    usage: "!balance",
    description: "Check your virtual casino coin balance and win/loss record.",
    permission: "admin",
    execute: async (ctx) => {
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      await reply(
        ctx,
        [
          `*\u{1F3B0} Virtual Casino Wallet \u2014 ${wallet.displayName}*`,
          `Balance: *${formatCoins(wallet.balance)}*`,
          `Wins: ${wallet.wins} | Losses: ${wallet.losses}`,
          `Total Wagered: ${formatCoins(wallet.totalWagered)}`,
          "",
          "_Virtual coins only \u2014 for group fun, no real money._"
        ].join("\n")
      );
    }
  },
  {
    name: "daily",
    category: "casino",
    usage: "!daily",
    description: "Claim 500 free virtual coins every 24 hours.",
    permission: "admin",
    execute: async (ctx) => {
      const res = claimCasinoDaily(ctx.senderJid, ctx.senderName);
      if (!res.ok) {
        const hrs = Math.floor(res.remainingMs / 36e5);
        const mins = Math.ceil(res.remainingMs % 36e5 / 6e4);
        await reply(
          ctx,
          `You already claimed your daily bonus. Come back in *${hrs}h ${mins}m*.`
        );
        return;
      }
      await reply(
        ctx,
        `\u{1F381} Claimed *+${formatCoins(res.bonus)}* daily bonus!
New balance: *${formatCoins(res.balance)}*`
      );
    }
  },
  {
    name: "coinflip",
    category: "casino",
    usage: "!coinflip <heads|tails> <bet>",
    description: "Flip a virtual coin for a 2x payout.",
    permission: "admin",
    execute: async (ctx) => {
      const choice = (ctx.args[0] || "").toLowerCase();
      if (choice !== "heads" && choice !== "tails" && choice !== "h" && choice !== "t") {
        await reply(ctx, `Usage: ${ctx.prefix}coinflip <heads|tails> <bet|all>`);
        return;
      }
      const picked = choice === "h" || choice === "heads" ? "heads" : "tails";
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[1], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, parsedBet.error);
        return;
      }
      const result = crypto2.randomInt(0, 2) === 0 ? "heads" : "tails";
      const won = result === picked;
      const payout = won ? parsedBet.bet * 2 : 0;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `\u{1FA99} *Coinflip* \u2014 Result: *${result.toUpperCase()}*`,
          `Your pick: ${picked.toUpperCase()} | Bet: ${formatCoins(parsedBet.bet)}`,
          won ? `\u2705 You won *+${formatCoins(parsedBet.bet)}*!` : `\u274C You lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`
        ].join("\n")
      );
    }
  },
  {
    name: "dice",
    category: "casino",
    usage: "!dice <1-6> <bet>",
    description: "Roll a 6-sided virtual die for a 5x payout on an exact match.",
    permission: "admin",
    execute: async (ctx) => {
      const pick = Number(ctx.args[0]);
      if (!Number.isInteger(pick) || pick < 1 || pick > 6) {
        await reply(ctx, `Usage: ${ctx.prefix}dice <1-6> <bet|all>`);
        return;
      }
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[1], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, parsedBet.error);
        return;
      }
      const rolled = crypto2.randomInt(1, 7);
      const won = rolled === pick;
      const payout = won ? parsedBet.bet * 5 : 0;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `\u{1F3B2} *Dice Roll* \u2014 Rolled: *${rolled}*`,
          `Your guess: ${pick} | Bet: ${formatCoins(parsedBet.bet)}`,
          won ? `\u2705 Exact match! You won *+${formatCoins(payout - parsedBet.bet)}* (5x)!` : `\u274C Missed. You lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`
        ].join("\n")
      );
    }
  },
  {
    name: "slots",
    category: "casino",
    usage: "!slots <bet>",
    description: "Spin the 3-reel virtual slot machine (up to 10x payout).",
    permission: "admin",
    execute: async (ctx) => {
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[0], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, `Usage: ${ctx.prefix}slots <bet|all>
${parsedBet.error}`);
        return;
      }
      const r1 = SLOT_SYMBOLS[crypto2.randomInt(0, SLOT_SYMBOLS.length)];
      const r2 = SLOT_SYMBOLS[crypto2.randomInt(0, SLOT_SYMBOLS.length)];
      const r3 = SLOT_SYMBOLS[crypto2.randomInt(0, SLOT_SYMBOLS.length)];
      let multiplier = 0;
      let outcome = "No match";
      if (r1 === r2 && r2 === r3) {
        if (r1 === "7\uFE0F\u20E3") {
          multiplier = 10;
          outcome = "JACKPOT! Triple 7s (10x)";
        } else if (r1 === "\u{1F48E}") {
          multiplier = 8;
          outcome = "Triple Diamonds (8x)";
        } else {
          multiplier = 5;
          outcome = "Triple Match (5x)";
        }
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        multiplier = 2;
        outcome = "Double Match (2x)";
      }
      const payout = parsedBet.bet * multiplier;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          "\u250C\u2500\u2500\u2500 *SLOTS* \u2500\u2500\u2500\u2510",
          `\u2502  ${r1} | ${r2} | ${r3}  \u2502`,
          "\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518",
          multiplier > 0 ? `\u2705 ${outcome} \u2014 Won *+${formatCoins(payout - parsedBet.bet)}*!` : `\u274C ${outcome} \u2014 Lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`
        ].join("\n")
      );
    }
  },
  {
    name: "roulette",
    category: "casino",
    usage: "!roulette <red|black|green|0-36> <bet>",
    description: "Spin the virtual roulette wheel (red/black 2x, exact 10x, green 14x).",
    permission: "admin",
    execute: async (ctx) => {
      const pickRaw = (ctx.args[0] || "").toLowerCase();
      const isColor = pickRaw === "red" || pickRaw === "black" || pickRaw === "green";
      const pickNum = Number(pickRaw);
      const isNumber = !isColor && pickRaw !== "" && Number.isInteger(pickNum) && pickNum >= 0 && pickNum <= 36;
      if (!isColor && !isNumber) {
        await reply(ctx, `Usage: ${ctx.prefix}roulette <red|black|green|0-36> <bet|all>`);
        return;
      }
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[1], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, parsedBet.error);
        return;
      }
      const landed = crypto2.randomInt(0, 37);
      const landedColor = landed === 0 ? "green" : ROULETTE_RED.has(landed) ? "red" : "black";
      const colorEmoji = landedColor === "red" ? "\u{1F534}" : landedColor === "black" ? "\u26AB" : "\u{1F7E2}";
      let multiplier = 0;
      if (isColor && pickRaw === landedColor) {
        multiplier = landedColor === "green" ? 14 : 2;
      } else if (isNumber && pickNum === landed) {
        multiplier = landed === 0 ? 14 : 10;
      }
      const payout = parsedBet.bet * multiplier;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `\u{1F3A1} *Roulette* \u2014 ${colorEmoji} *${landed} (${landedColor.toUpperCase()})*`,
          `Your bet: ${pickRaw.toUpperCase()} (${formatCoins(parsedBet.bet)})`,
          multiplier > 0 ? `\u2705 Won *+${formatCoins(payout - parsedBet.bet)}* (${multiplier}x)!` : `\u274C Lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`
        ].join("\n")
      );
    }
  },
  {
    name: "give",
    category: "casino",
    usage: "!give @user <amount>",
    description: "Transfer virtual casino coins to another member.",
    permission: "admin",
    execute: async (ctx) => {
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}give @user <amount>`);
        return;
      }
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      if (normalizeDigits(canonicalTarget) === normalizeDigits(ctx.senderJid)) {
        await reply(ctx, "You cannot transfer virtual coins to yourself.");
        return;
      }
      const usedFirstArgAsTarget = ctx.mentionedJids.length === 0 && !ctx.quotedMsg?.participant;
      const amountCandidates = usedFirstArgAsTarget ? ctx.args.slice(1) : ctx.args;
      const amountArg = amountCandidates.find((a) => /^\d+$/.test(a));
      const amount = Number(amountArg);
      if (!Number.isInteger(amount) || amount <= 0) {
        await reply(ctx, `Usage: ${ctx.prefix}give @user <amount>`);
        return;
      }
      const res = transferCasinoCoins(
        ctx.senderJid,
        ctx.senderName,
        canonicalTarget,
        displayTag(canonicalTarget),
        amount
      );
      if (!res.ok) {
        await reply(ctx, res.error);
        return;
      }
      await reply(
        ctx,
        `\u{1F4B8} Sent *${formatCoins(amount)}* to ${displayTag(canonicalTarget)}.
Your balance: *${formatCoins(res.fromBalance)}*`,
        [target]
      );
    }
  },
  {
    name: "leaderboard",
    category: "casino",
    usage: "!leaderboard",
    description: "Show the top 10 richest virtual casino players.",
    permission: "admin",
    execute: async (ctx) => {
      const top = getCasinoLeaderboard(10);
      if (top.length === 0) {
        await reply(
          ctx,
          `No players yet! Try *${ctx.prefix}daily* or *${ctx.prefix}slots 50* to start playing.`
        );
        return;
      }
      const medals = ["\u{1F947}", "\u{1F948}", "\u{1F949}"];
      const lines = top.map(
        (w, i) => `${medals[i] ?? `${i + 1}.`} *${w.displayName}* \u2014 ${formatCoins(w.balance)} (${w.wins}W/${w.losses}L)`
      );
      await reply(ctx, `*\u{1F3C6} Casino Leaderboard (Virtual Coins)*

${lines.join("\n")}`);
    }
  }
];
var COMMAND_MAP = /* @__PURE__ */ new Map();
for (const spec of COMMAND_SPECS) {
  COMMAND_MAP.set(spec.name, spec);
}
function listCommandDefinitions() {
  const usageMap = getCommandUsageMap();
  return COMMAND_SPECS.map((c) => ({
    name: c.name,
    category: c.category,
    usage: c.usage,
    description: c.description,
    permission: c.permission,
    requiresBotAdmin: c.requiresBotAdmin,
    usageCount: usageMap.get(c.name) ?? 0
  }));
}
async function dispatchCommand(ctx) {
  const spec = COMMAND_MAP.get(ctx.commandName);
  if (!spec) return false;
  if (ctx.userLevel !== "owner") {
    const cd = checkCommandCooldown(ctx.groupId, ctx.senderJid);
    if (!cd.allowed) {
      return true;
    }
  }
  if (!hasRequiredPermission(ctx.userLevel, spec.permission)) {
    await reply(
      ctx,
      `Access denied. *${ctx.prefix}${spec.name}* can only be used by the *Bot Owner* or a *Group Admin*.`
    );
    logActivity("warn", "permission", `Blocked ${ctx.prefix}${spec.name} for ${normalizeDigits(ctx.senderJid)} (${ctx.userLevel})`, {
      groupId: ctx.groupId,
      groupName: ctx.groupName,
      actor: ctx.senderName
    });
    return true;
  }
  try {
    await spec.execute(ctx);
    queueMicrotask(() => {
      try {
        incrementCommandUsage(ctx.isGroup ? ctx.groupId : null, spec.name, spec.category);
        logActivity("command", spec.category, `${ctx.prefix}${spec.name}${ctx.rawArgs ? ` ${ctx.rawArgs.slice(0, 60)}` : ""}`, {
          groupId: ctx.isGroup ? ctx.groupId : null,
          groupName: ctx.isGroup ? ctx.groupName : "Direct Message",
          actor: ctx.senderName || normalizeDigits(ctx.senderJid)
        });
        ctx.onDataChanged();
      } catch {
      }
    });
  } catch (err) {
    logActivity("error", "command", `Error in ${ctx.prefix}${spec.name}: ${err instanceof Error ? err.message : String(err)}`, {
      groupId: ctx.isGroup ? ctx.groupId : null,
      groupName: ctx.groupName,
      actor: ctx.senderName
    });
    await reply(ctx, "An unexpected error occurred while executing that command. Please try again.").catch(() => void 0);
  }
  return true;
}

// src/server/exportZip.ts
import fs6 from "node:fs";
import path4 from "node:path";
import zlib from "node:zlib";
var EXCLUDED_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "dist-server",
  "auth_session",
  "session",
  "data",
  "database",
  "logs",
  "music",
  "music_library",
  "coverage",
  "GroupGuide-AI"
]);
var EXCLUDED_FILES = /* @__PURE__ */ new Set([".DS_Store", "bun.lock", "bun.lockb"]);
function shouldExcludeFile(name) {
  if (EXCLUDED_FILES.has(name)) return true;
  if (name.endsWith(".log") || name.endsWith(".sqlite") || name.endsWith(".sqlite-wal") || name.endsWith(".sqlite-shm") || name.endsWith(".db") || name.endsWith(".db-wal") || name.endsWith(".db-shm") || name.endsWith(".lock") || name.includes(".corrupt-")) {
    return true;
  }
  if (name.startsWith(".env") && name !== ".env.example") {
    return true;
  }
  return false;
}
var CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 4294967295;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  }
  return (c ^ 4294967295) >>> 0;
}
function collectFiles(rootDir, currentDir, out) {
  const entries = fs6.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path4.join(currentDir, entry.name);
    if (!fullPath.startsWith(rootDir + path4.sep)) continue;
    let stat;
    try {
      stat = fs6.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      collectFiles(rootDir, fullPath, out);
    } else if (stat.isFile()) {
      if (shouldExcludeFile(entry.name)) continue;
      const relPath = path4.relative(rootDir, fullPath).split(path4.sep).join("/");
      out.push({ relPath, fullPath });
    }
  }
}
function buildProjectZipBuffer(rootDir = process.cwd()) {
  const resolvedRoot = path4.resolve(rootDir);
  const files = [];
  collectFiles(resolvedRoot, resolvedRoot, files);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const data = fs6.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const nameBuf = Buffer.from(`groupguide-ai/${file.relPath}`, "utf8");
    const crc = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(67324752, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(2048, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, compressed);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(33639248, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(2048, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }
  const centralDirBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(101010256, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(files.length, 8);
  endRecord.writeUInt16LE(files.length, 10);
  endRecord.writeUInt32LE(centralDirBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);
  return {
    buffer: Buffer.concat([...localParts, centralDirBuf, endRecord]),
    fileCount: files.length
  };
}

// src/server/whatsapp.ts
import fs7 from "node:fs";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidGroup,
  jidNormalizedUser,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
var silentLogger = pino({ level: "silent" });
function unwrapMessage(message) {
  let current = message ?? null;
  for (let i = 0; i < 4 && current; i++) {
    const inner = current.ephemeralMessage?.message || current.viewOnceMessage?.message || current.viewOnceMessageV2?.message || current.viewOnceMessageV2Extension?.message || current.documentWithCaptionMessage?.message || null;
    if (!inner) break;
    current = inner;
  }
  return current;
}
function extractMessageText(message) {
  const m = unwrapMessage(message);
  if (!m) return "";
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  if (m.documentMessage?.caption) return m.documentMessage.caption;
  return "";
}
function getContextInfo(message) {
  const m = unwrapMessage(message);
  if (!m) return null;
  return m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo || m.videoMessage?.contextInfo || m.documentMessage?.contextInfo || null;
}
var GROUP_META_CACHE_TTL_MS = 6e4;
var SYNC_MIN_INTERVAL_MS = 12e4;
var SYNC_RATE_LIMIT_BACKOFF_MS = 5 * 6e4;
var ONLINE_BROADCAST_COOLDOWN_MS = 10 * 6e4;
var ONLINE_BROADCAST_DELAY_MS = 1500;
function buildOnlineStatusMessage() {
  return [
    "---------------[vtex]---------------------",
    "",
    "bot status: online \u{1F7E2}",
    "Owner: melrose (27697727623)",
    "Vice commander: jay17 (27655690357)",
    "",
    "> vtex"
  ].join("\n");
}
function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}
var WhatsAppBotService = class {
  constructor() {
    this.sock = null;
    this.reconnectTimer = null;
    this.delayedSyncTimer = null;
    this.manualStop = false;
    this.isStarting = false;
    this.pendingPairingPhone = null;
    this.pairingRequestedForSocket = false;
    this.pairingResolver = null;
    this.stateListeners = /* @__PURE__ */ new Set();
    this.dataListeners = /* @__PURE__ */ new Set();
    this.serverStartedAt = Date.now();
    this.groupMetaCache = /* @__PURE__ */ new Map();
    this.inflightGroupMeta = /* @__PURE__ */ new Map();
    this.lidToPn = /* @__PURE__ */ new Map();
    this.pnToLid = /* @__PURE__ */ new Map();
    this.botLid = null;
    this.syncInFlight = null;
    this.lastGroupSyncAt = 0;
    this.groupSyncBackoffUntil = 0;
    this.broadcastGeneration = 0;
    this.activeBroadcastGen = null;
    this.lastOnlineBroadcastAt = 0;
    this.state = {
      status: "disconnected",
      qrCodeDataUrl: null,
      qrUpdatedAt: null,
      pairingCode: null,
      pairingPhone: null,
      pairingUpdatedAt: null,
      account: null,
      lastError: null,
      reconnectAttempts: 0,
      nextRetryAt: null,
      retryDelaySeconds: 10,
      botEnabled: true,
      hasSavedSession: hasSavedWhatsAppSession(),
      uptimeStartedAt: Date.now(),
      connectedAt: null,
      lastRestartAt: null
    };
  }
  getLastOnlineBroadcastAt() {
    if (this.lastOnlineBroadcastAt > 0) return this.lastOnlineBroadcastAt;
    const saved = Number(getRawSetting("last_online_broadcast_at") || 0);
    if (Number.isFinite(saved) && saved > 0) {
      this.lastOnlineBroadcastAt = saved;
    }
    return this.lastOnlineBroadcastAt;
  }
  markOnlineBroadcastSent(ts) {
    this.lastOnlineBroadcastAt = ts;
    try {
      setRawSetting("last_online_broadcast_at", String(ts));
    } catch {
    }
  }
  rememberLidPnPair(lidRaw, pnRaw) {
    const lid = lidRaw && lidRaw.includes("@lid") ? jidNormalizedUser(lidRaw) : null;
    const pn = pnRaw && (pnRaw.includes("@s.whatsapp.net") || pnRaw.includes("@c.us")) ? jidNormalizedUser(pnRaw) : null;
    if (!lid || !pn) return;
    const lidDigits = normalizeDigits(lid);
    const pnDigits = normalizeDigits(pn);
    if (!lidDigits || !pnDigits) return;
    this.lidToPn.set(lidDigits, pn);
    this.pnToLid.set(pnDigits, lid);
  }
  resolveTargetJid(jid) {
    if (!jid) return jid;
    if (jid.includes("@lid")) {
      const mapped = this.lidToPn.get(normalizeDigits(jid));
      if (mapped) return mapped;
    }
    return jid;
  }
  async resolveSenderCandidates(sock, senderJid, altJid) {
    const candidates = /* @__PURE__ */ new Set();
    if (senderJid) candidates.add(senderJid);
    if (altJid) {
      candidates.add(altJid);
      if (senderJid.includes("@lid") && !altJid.includes("@lid")) {
        this.rememberLidPnPair(senderJid, altJid);
      } else if (!senderJid.includes("@lid") && altJid.includes("@lid")) {
        this.rememberLidPnPair(altJid, senderJid);
      }
    }
    const senderDigits = normalizeDigits(senderJid);
    if (senderJid.includes("@lid")) {
      const cachedPn = this.lidToPn.get(senderDigits);
      if (cachedPn) {
        candidates.add(cachedPn);
      } else {
        const pn = await sock.signalRepository?.lidMapping?.getPNForLID(senderJid).catch(() => null);
        if (pn) {
          this.rememberLidPnPair(senderJid, pn);
          candidates.add(pn);
        }
      }
    } else {
      const cachedLid = this.pnToLid.get(senderDigits);
      if (cachedLid) {
        candidates.add(cachedLid);
      }
    }
    return Array.from(candidates);
  }
  async prefetchOwnerLid(sock) {
    const ownerDigits = normalizeDigits(getGlobalSettings().ownerNumber);
    if (!ownerDigits) return;
    if (this.pnToLid.has(ownerDigits)) return;
    try {
      const pnJid = `${ownerDigits}@s.whatsapp.net`;
      const lid = await sock.signalRepository?.lidMapping?.getLIDForPN(pnJid, { useUSync: true });
      if (lid) {
        this.rememberLidPnPair(lid, pnJid);
      }
    } catch {
    }
  }
  getKnownOwnerLid() {
    const ownerDigits = normalizeDigits(getGlobalSettings().ownerNumber);
    return ownerDigits ? this.pnToLid.get(ownerDigits) ?? null : null;
  }
  buildCachedGroupEntry(meta, botJid) {
    const botDigits = normalizeDigits(botJid);
    const botLidDigits = normalizeDigits(this.botLid);
    const adminSet = /* @__PURE__ */ new Set();
    let botIsAdmin = false;
    for (const p of meta.participants) {
      if (p.lid && p.phoneNumber) {
        this.rememberLidPnPair(p.lid, p.phoneNumber);
      } else if (p.id.includes("@lid") && p.phoneNumber) {
        this.rememberLidPnPair(p.id, p.phoneNumber);
      } else if (p.lid && p.id.includes("@s.whatsapp.net")) {
        this.rememberLidPnPair(p.lid, p.id);
      }
      if (p.admin === "admin" || p.admin === "superadmin") {
        const idDigits = normalizeDigits(p.id);
        const pnDigits = normalizeDigits(p.phoneNumber);
        const lidDigits = normalizeDigits(p.lid);
        if (idDigits) adminSet.add(idDigits);
        if (pnDigits) adminSet.add(pnDigits);
        if (lidDigits) adminSet.add(lidDigits);
        if (botDigits && (idDigits === botDigits || pnDigits === botDigits) || botLidDigits && (idDigits === botLidDigits || lidDigits === botLidDigits)) {
          botIsAdmin = true;
        }
      }
    }
    return {
      data: meta,
      adminSet,
      adminCount: meta.participants.filter((p) => p.admin === "admin" || p.admin === "superadmin").length,
      botIsAdmin,
      fetchedAt: Date.now()
    };
  }
  storeGroupMeta(meta, botJid) {
    const entry = this.buildCachedGroupEntry(meta, botJid);
    this.groupMetaCache.set(meta.id, entry);
    return entry;
  }
  invalidateGroupCache(groupId) {
    if (groupId) {
      this.groupMetaCache.delete(groupId);
    } else {
      this.groupMetaCache.clear();
    }
  }
  async getCachedGroupEntry(sock, groupId) {
    const cached = this.groupMetaCache.get(groupId);
    if (cached && Date.now() - cached.fetchedAt < GROUP_META_CACHE_TTL_MS) {
      return cached;
    }
    const existing = this.inflightGroupMeta.get(groupId);
    if (existing) return existing;
    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : "";
    const fetchPromise = sock.groupMetadata(groupId).then((meta) => {
      const entry = this.storeGroupMeta(meta, botJid);
      getOrCreateGroup(groupId, {
        name: meta.subject || "WhatsApp Group",
        description: meta.desc || "",
        memberCount: meta.participants.length,
        adminCount: entry.adminCount,
        botIsAdmin: entry.botIsAdmin,
        muted: Boolean(meta.announce)
      });
      return entry;
    }).catch(() => cached ?? null).finally(() => {
      this.inflightGroupMeta.delete(groupId);
    });
    this.inflightGroupMeta.set(groupId, fetchPromise);
    return fetchPromise;
  }
  async getCachedRawGroupMetadata(groupId) {
    const cached = this.groupMetaCache.get(groupId);
    if (cached && Date.now() - cached.fetchedAt < GROUP_META_CACHE_TTL_MS) {
      return cached.data;
    }
    if (!this.sock) return cached?.data;
    const entry = await this.getCachedGroupEntry(this.sock, groupId);
    return entry?.data;
  }
  computeRetryDelayMs(attempt) {
    if (attempt <= 10) {
      return 1e4;
    }
    const extra = attempt - 10;
    const schedule = [3e4, 6e4, 12e4, 3e5];
    return schedule[Math.min(extra - 1, schedule.length - 1)];
  }
  onStateChange(listener) {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }
  onDataChange(listener) {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }
  getState() {
    return {
      ...this.state,
      hasSavedSession: hasSavedWhatsAppSession()
    };
  }
  getServerStartedAt() {
    return this.serverStartedAt;
  }
  emitState(patch) {
    if (patch) {
      this.state = {
        ...this.state,
        ...patch,
        hasSavedSession: hasSavedWhatsAppSession()
      };
    } else {
      this.state.hasSavedSession = hasSavedWhatsAppSession();
    }
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch {
      }
    }
  }
  emitDataChanged() {
    for (const listener of this.dataListeners) {
      try {
        listener();
      } catch {
      }
    }
  }
  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  resolvePairing(result) {
    if (this.pairingResolver) {
      const fn = this.pairingResolver;
      this.pairingResolver = null;
      fn(result);
    }
  }
  getStatusLabel(status) {
    const map = {
      disconnected: "Disconnected",
      waiting_for_qr: "Waiting for QR scan",
      qr_generated: "QR code generated",
      waiting_for_pairing_code: "Waiting for pairing code",
      pairing_code_generated: "Pairing code ready",
      connecting: "Connecting",
      connected: "Connected",
      reconnecting: "Reconnecting"
    };
    return map[status];
  }
  async start(options) {
    if (this.isStarting) return;
    if (this.state.status === "connected" && this.sock) return;
    this.manualStop = false;
    this.isStarting = true;
    this.clearReconnectTimer();
    this.pairingRequestedForSocket = false;
    if (options?.pairingPhone !== void 0) {
      this.pendingPairingPhone = options.pairingPhone;
    }
    try {
      ensureRuntimeDirectories();
      const usingPairingCode = Boolean(this.pendingPairingPhone);
      this.emitState({
        status: usingPairingCode ? "waiting_for_pairing_code" : options?.requestQr ? "waiting_for_qr" : "connecting",
        botEnabled: true,
        nextRetryAt: null,
        lastError: null
      });
      logActivity(
        "info",
        "startup",
        usingPairingCode ? `Starting WhatsApp bot and requesting pairing code for +${this.pendingPairingPhone}.` : hasSavedWhatsAppSession() && !options?.requestQr ? "Starting WhatsApp bot using saved session credentials." : "Starting WhatsApp bot and preparing QR pairing."
      );
      const { state: authState, saveCreds } = await useMultiFileAuthState(CONFIG.SESSION_DIR);
      let version = [2, 3e3, 1015901307];
      try {
        const fetched = await fetchLatestBaileysVersion();
        if (fetched?.version) {
          version = fetched.version;
        }
      } catch {
      }
      const sock = makeWASocket({
        version,
        auth: authState,
        logger: silentLogger,
        printQRInTerminal: false,
        browser: Browsers.ubuntu("GroupGuide AI"),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        defaultQueryTimeoutMs: 25e3,
        cachedGroupMetadata: (jid) => this.getCachedRawGroupMetadata(jid)
      });
      this.sock = sock;
      sock.ev.on("creds.update", async () => {
        try {
          await saveCreds();
          this.emitState();
        } catch (err) {
          logActivity("error", "session", `Failed to save session credentials: ${err instanceof Error ? err.message : String(err)}`);
        }
      });
      sock.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
          if (this.pendingPairingPhone && !this.pairingRequestedForSocket) {
            this.pairingRequestedForSocket = true;
            if (authState.creds.registered) {
              const errMsg = 'An existing WhatsApp account is already registered. Click "Logout & Clear Session" first before pairing a different number.';
              this.pendingPairingPhone = null;
              this.emitState({ status: "disconnected", lastError: errMsg });
              logActivity("warn", "connection", errMsg);
              this.resolvePairing({ ok: false, error: errMsg });
              return;
            }
            try {
              const rawCode = await sock.requestPairingCode(this.pendingPairingPhone);
              const formatted = rawCode.match(/.{1,4}/g)?.join("-") || rawCode;
              this.emitState({
                status: "pairing_code_generated",
                qrCodeDataUrl: null,
                qrUpdatedAt: null,
                pairingCode: formatted,
                pairingPhone: this.pendingPairingPhone,
                pairingUpdatedAt: Date.now(),
                lastError: null
              });
              logActivity(
                "info",
                "connection",
                `WhatsApp pairing code generated for +${this.pendingPairingPhone}. Enter it in Linked Devices > Link with phone number.`
              );
              this.resolvePairing({ ok: true, code: formatted });
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : "Failed to request pairing code from WhatsApp.";
              this.emitState({ lastError: errMsg });
              logActivity("error", "connection", `Pairing code request failed: ${errMsg}`);
              this.resolvePairing({ ok: false, error: errMsg });
            }
            return;
          }
          try {
            const dataUrl = await QRCode.toDataURL(qr, {
              errorCorrectionLevel: "M",
              width: 320,
              margin: 2,
              color: {
                dark: "#05110B",
                light: "#FFFFFF"
              }
            });
            this.emitState({
              status: "qr_generated",
              qrCodeDataUrl: dataUrl,
              qrUpdatedAt: Date.now(),
              pairingCode: null,
              pairingUpdatedAt: null,
              lastError: null
            });
            logActivity("info", "connection", "New WhatsApp QR code generated. Scan from Linked Devices.");
          } catch (err) {
            logActivity("error", "connection", `QR code rendering failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (connection === "connecting" && !this.pendingPairingPhone) {
          this.emitState({ status: "connecting", lastError: null });
        }
        if (connection === "open") {
          this.pendingPairingPhone = null;
          this.pairingRequestedForSocket = false;
          const user = sock.user;
          const normalizedId = user?.id ? jidNormalizedUser(user.id) : "";
          this.botLid = user?.lid ? jidNormalizedUser(user.lid) : null;
          if (this.botLid && normalizedId) {
            this.rememberLidPnPair(this.botLid, normalizedId);
          }
          this.emitState({
            status: "connected",
            qrCodeDataUrl: null,
            qrUpdatedAt: null,
            pairingCode: null,
            pairingPhone: null,
            pairingUpdatedAt: null,
            reconnectAttempts: 0,
            nextRetryAt: null,
            retryDelaySeconds: 10,
            lastError: null,
            connectedAt: Date.now(),
            account: {
              id: normalizedId,
              phone: normalizeDigits(normalizedId),
              name: user?.name || "WhatsApp Linked Account"
            }
          });
          logActivity(
            "success",
            "connection",
            `Connected to WhatsApp as ${user?.name || normalizeDigits(normalizedId)}`
          );
          void this.prefetchOwnerLid(sock);
          if (this.delayedSyncTimer) clearTimeout(this.delayedSyncTimer);
          this.delayedSyncTimer = setTimeout(() => {
            this.delayedSyncTimer = null;
            void this.syncAllGroups(false);
          }, 1e4);
          if (typeof this.delayedSyncTimer.unref === "function") {
            this.delayedSyncTimer.unref();
          }
          void this.sendOnlineNotifications(sock, normalizedId);
        }
        if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const reasonMsg = lastDisconnect?.error?.message || "Connection closed";
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          this.broadcastGeneration += 1;
          if (this.delayedSyncTimer) {
            clearTimeout(this.delayedSyncTimer);
            this.delayedSyncTimer = null;
          }
          this.sock = null;
          if (authState.creds.registered || hasSavedWhatsAppSession()) {
            this.pendingPairingPhone = null;
            this.pairingRequestedForSocket = false;
          }
          if (isLoggedOut) {
            this.emitState({
              status: "disconnected",
              qrCodeDataUrl: null,
              account: null,
              connectedAt: null,
              nextRetryAt: null,
              reconnectAttempts: 0,
              lastError: 'WhatsApp reported this linked device as logged out. Saved session files were kept untouched. Click "Logout & Clear Session" when ready to pair a fresh QR code.'
            });
            logActivity(
              "warn",
              "connection",
              "Linked device reported logged out. Session credentials were NOT deleted automatically."
            );
            return;
          }
          if (this.manualStop || !getGlobalSettings().autoReconnect) {
            this.emitState({
              status: "disconnected",
              qrCodeDataUrl: null,
              connectedAt: null,
              nextRetryAt: null,
              lastError: this.manualStop ? null : reasonMsg
            });
            logActivity("info", "shutdown", `Disconnected without retry: ${reasonMsg}`);
            return;
          }
          if (isRestartRequired) {
            this.emitState({
              status: "connecting",
              nextRetryAt: Date.now() + 1e3,
              lastError: null
            });
            logActivity("info", "connection", "Pairing accepted \u2014 restarting WhatsApp socket to finish login.");
            this.clearReconnectTimer();
            this.reconnectTimer = setTimeout(() => {
              void this.start({ requestQr: false, pairingPhone: null });
            }, 1e3);
            return;
          }
          const attempts = this.state.reconnectAttempts + 1;
          const delayMs = this.computeRetryDelayMs(attempts);
          const delaySec = Math.round(delayMs / 1e3);
          const nextRetryAt = Date.now() + delayMs;
          const phaseNote = attempts <= 10 ? `retry ${attempts}/10 (every 10s)` : `extended retry #${attempts} (every ${delaySec}s)`;
          this.emitState({
            status: "reconnecting",
            reconnectAttempts: attempts,
            nextRetryAt,
            retryDelaySeconds: delaySec,
            connectedAt: null,
            lastError: `${reasonMsg} \u2014 ${phaseNote}, next attempt in ${delaySec}s`
          });
          logActivity(
            "warn",
            "reconnection",
            `Connection lost (${reasonMsg}). Scheduling ${phaseNote}.`
          );
          this.clearReconnectTimer();
          this.reconnectTimer = setTimeout(() => {
            void this.start();
          }, delayMs);
        }
      });
      sock.ev.on("messages.upsert", async ({ messages, type }) => {
        if (type !== "notify" && type !== "append") return;
        const nowSec = Math.floor(Date.now() / 1e3);
        const eligible = type === "notify" ? messages : messages.filter((m) => {
          const ts = Number(m.messageTimestamp || 0);
          return ts > 0 && nowSec - ts <= 60;
        });
        if (eligible.length === 0) return;
        const dispatchOne = async (msg) => {
          try {
            await this.handleIncomingMessage(sock, msg);
          } catch (err) {
            logActivity(
              "error",
              "message",
              `Message handling error: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        };
        if (eligible.length === 1) {
          await dispatchOne(eligible[0]);
          return;
        }
        const byChat = /* @__PURE__ */ new Map();
        for (const msg of eligible) {
          const jid = msg.key?.remoteJid || "__unknown__";
          const bucket = byChat.get(jid);
          if (bucket) bucket.push(msg);
          else byChat.set(jid, [msg]);
        }
        await Promise.allSettled(
          Array.from(byChat.values()).map(async (bucket) => {
            for (const msg of bucket) {
              await dispatchOne(msg);
            }
          })
        );
      });
      sock.ev.on("group-participants.update", async (event) => {
        try {
          this.invalidateGroupCache(event.id);
          await this.handleGroupParticipants(sock, event);
        } catch (err) {
          logActivity(
            "error",
            "group",
            `Participant update error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });
      sock.ev.on("groups.update", (updates) => {
        for (const u of updates) {
          if (!u.id) continue;
          const cached = this.groupMetaCache.get(u.id);
          if (cached) {
            if (u.subject !== void 0) cached.data.subject = u.subject;
            if (u.desc !== void 0) cached.data.desc = u.desc;
            if (u.announce !== void 0) cached.data.announce = u.announce;
            getOrCreateGroup(u.id, {
              name: u.subject,
              description: u.desc,
              muted: u.announce
            });
          } else {
            this.invalidateGroupCache(u.id);
          }
        }
        this.emitDataChanged();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to start WhatsApp socket";
      this.emitState({
        status: "disconnected",
        lastError: msg
      });
      this.resolvePairing({ ok: false, error: msg });
      logActivity("error", "connection", `Start failed: ${msg}`);
    } finally {
      this.isStarting = false;
    }
  }
  async stop(reason = "Bot stopped by dashboard owner.") {
    this.manualStop = true;
    this.broadcastGeneration += 1;
    this.clearReconnectTimer();
    if (this.delayedSyncTimer) {
      clearTimeout(this.delayedSyncTimer);
      this.delayedSyncTimer = null;
    }
    this.resolvePairing({ ok: false, error: "Pairing cancelled because bot stopped." });
    if (this.sock) {
      try {
        this.sock.end(void 0);
      } catch {
      }
      this.sock = null;
    }
    this.emitState({
      status: "disconnected",
      qrCodeDataUrl: null,
      pairingCode: null,
      pairingUpdatedAt: null,
      connectedAt: null,
      nextRetryAt: null,
      botEnabled: false,
      lastError: null
    });
    logActivity("info", "shutdown", reason);
  }
  async restart() {
    this.pendingPairingPhone = null;
    logActivity("info", "startup", "Restarting WhatsApp bot using saved session.");
    this.emitState({ lastRestartAt: Date.now(), reconnectAttempts: 0, nextRetryAt: null });
    await this.stop("Bot stopping for scheduled restart.");
    this.manualStop = false;
    await this.start({ requestQr: !hasSavedWhatsAppSession(), pairingPhone: null });
  }
  async requestPairingCode(rawPhone) {
    const digits = rawPhone.replace(/[^\d]/g, "");
    if (digits.length < 7 || digits.length > 15) {
      return {
        ok: false,
        error: "Enter a valid WhatsApp number with country code (7 to 15 digits, e.g. 27821234567)."
      };
    }
    if (this.state.status === "connected") {
      return {
        ok: false,
        error: 'Already connected. Click "Logout & Clear Session" first to link a different phone.'
      };
    }
    await this.stop("Switching connection method to Pairing Code.");
    this.manualStop = false;
    this.pendingPairingPhone = digits;
    this.pairingRequestedForSocket = false;
    const pairingPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pairingResolver) {
          this.pairingResolver = null;
          resolve({
            ok: false,
            error: "Timed out waiting for WhatsApp to issue a pairing code. Please try again."
          });
        }
      }, 2e4);
      this.pairingResolver = (res) => {
        clearTimeout(timer);
        resolve(res);
      };
    });
    await this.start({ requestQr: false, pairingPhone: digits });
    return pairingPromise;
  }
  async reconnect() {
    this.pendingPairingPhone = null;
    logActivity("info", "reconnection", "Manual reconnect requested from dashboard.");
    await this.stop("Stopping active socket before manual reconnect.");
    this.manualStop = false;
    await this.start({ requestQr: !hasSavedWhatsAppSession(), pairingPhone: null });
  }
  async generateFreshQr() {
    this.pendingPairingPhone = null;
    await this.stop("Switching connection method to QR Code.");
    this.manualStop = false;
    await this.start({ requestQr: true, pairingPhone: null });
  }
  clearSessionFiles() {
    try {
      if (fs7.existsSync(CONFIG.SESSION_DIR)) {
        fs7.rmSync(CONFIG.SESSION_DIR, { recursive: true, force: true });
      }
      fs7.mkdirSync(CONFIG.SESSION_DIR, { recursive: true, mode: 448 });
    } catch (err) {
      logActivity("error", "session", `Could not clear session dir: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  async logout() {
    this.manualStop = true;
    this.broadcastGeneration += 1;
    this.pendingPairingPhone = null;
    this.clearReconnectTimer();
    if (this.delayedSyncTimer) {
      clearTimeout(this.delayedSyncTimer);
      this.delayedSyncTimer = null;
    }
    this.resolvePairing({ ok: false, error: "Pairing cancelled during logout." });
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        try {
          this.sock.end(void 0);
        } catch {
        }
      }
      this.sock = null;
    }
    this.botLid = null;
    this.lidToPn.clear();
    this.pnToLid.clear();
    this.groupMetaCache.clear();
    this.clearSessionFiles();
    this.emitState({
      status: "disconnected",
      qrCodeDataUrl: null,
      qrUpdatedAt: null,
      pairingCode: null,
      pairingPhone: null,
      pairingUpdatedAt: null,
      account: null,
      connectedAt: null,
      nextRetryAt: null,
      reconnectAttempts: 0,
      lastError: null
    });
    logActivity("info", "connection", "Logged out of WhatsApp and removed saved session.");
  }
  async syncAllGroups(force = true) {
    if (!this.sock || this.state.status !== "connected") return 0;
    const now = Date.now();
    if (!force && now < this.groupSyncBackoffUntil) {
      return 0;
    }
    if (!force && now - this.lastGroupSyncAt < SYNC_MIN_INTERVAL_MS) {
      return 0;
    }
    if (this.syncInFlight) {
      return this.syncInFlight;
    }
    const sock = this.sock;
    const run = (async () => {
      try {
        const all = await sock.groupFetchAllParticipating();
        const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : "";
        const entries = Object.values(all);
        for (const meta of entries) {
          const entry = this.storeGroupMeta(meta, botJid);
          getOrCreateGroup(meta.id, {
            name: meta.subject || "WhatsApp Group",
            description: meta.desc || "",
            memberCount: meta.participants.length,
            adminCount: entry.adminCount,
            botIsAdmin: entry.botIsAdmin,
            muted: Boolean(meta.announce)
          });
        }
        this.lastGroupSyncAt = Date.now();
        this.groupSyncBackoffUntil = 0;
        this.emitDataChanged();
        return entries.length;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("rate-overlimit")) {
          this.groupSyncBackoffUntil = Date.now() + SYNC_RATE_LIMIT_BACKOFF_MS;
          if (force) {
            logActivity(
              "warn",
              "group",
              "WhatsApp temporarily rate-limited full group sync. Groups will still sync automatically as messages arrive."
            );
          }
        } else {
          logActivity("warn", "group", `Group sync skipped: ${msg}`);
        }
        return 0;
      } finally {
        this.syncInFlight = null;
      }
    })();
    this.syncInFlight = run;
    return run;
  }
  collectWritableGroupTargets() {
    const groups = listGroups();
    const targetsMap = /* @__PURE__ */ new Map();
    for (const g of groups) {
      if (!isJidGroup(g.groupId)) continue;
      targetsMap.set(g.groupId, {
        id: g.groupId,
        skip: Boolean(g.muted && !g.botIsAdmin)
      });
    }
    for (const [gid, cached] of this.groupMetaCache.entries()) {
      if (!isJidGroup(gid)) continue;
      if (!targetsMap.has(gid)) {
        targetsMap.set(gid, {
          id: gid,
          skip: Boolean(cached.data.announce && !cached.botIsAdmin)
        });
      }
    }
    return Array.from(targetsMap.values()).filter((t) => !t.skip);
  }
  broadcastOnlineStatus() {
    if (!this.sock || this.state.status !== "connected") {
      return { ok: false, targetCount: 0, error: "WhatsApp bot is not connected." };
    }
    if (this.activeBroadcastGen !== null && this.activeBroadcastGen === this.broadcastGeneration) {
      return { ok: false, targetCount: 0, error: "An online broadcast is already in progress." };
    }
    const targetCount = this.collectWritableGroupTargets().length;
    const pairedJid = this.state.account?.id || "";
    void this.sendOnlineNotifications(this.sock, pairedJid, { force: true });
    return { ok: true, targetCount };
  }
  async sendOnlineNotifications(sock, pairedJid, options) {
    const gen = ++this.broadcastGeneration;
    this.activeBroadcastGen = gen;
    const text = buildOnlineStatusMessage();
    const force = Boolean(options?.force);
    try {
      if (pairedJid) {
        try {
          await sock.sendMessage(pairedJid, { text });
          logActivity(
            "success",
            "connection",
            `Sent online status notification to paired account (+${normalizeDigits(pairedJid)}).`
          );
        } catch (err) {
          logActivity(
            "warn",
            "connection",
            `Could not notify paired account: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== "connected") {
        return;
      }
      const now = Date.now();
      const lastSentAt = this.getLastOnlineBroadcastAt();
      if (!force && lastSentAt > 0 && now - lastSentAt < ONLINE_BROADCAST_COOLDOWN_MS) {
        logActivity(
          "info",
          "connection",
          "Skipped repeat group online broadcast (cooldown active after recent connect)."
        );
        return;
      }
      let targets = this.collectWritableGroupTargets();
      if (listGroups().length === 0) {
        await sleep(force ? 500 : 3e3);
        if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== "connected") {
          return;
        }
        await this.syncAllGroups(false);
        targets = this.collectWritableGroupTargets();
      }
      if (targets.length === 0) {
        logActivity("info", "connection", "No writable groups available for online broadcast.");
        return;
      }
      this.markOnlineBroadcastSent(Date.now());
      logActivity(
        "info",
        "connection",
        `Starting ${force ? "manual " : ""}online status broadcast to ${targets.length} group(s) (paced safely).`
      );
      let sent = 0;
      let failed = 0;
      let consecutiveRateLimits = 0;
      for (let i = 0; i < targets.length; i++) {
        if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== "connected") {
          logActivity(
            "info",
            "connection",
            `Online broadcast stopped after ${sent}/${targets.length} group(s) (connection changed).`
          );
          return;
        }
        const target = targets[i];
        try {
          await sock.sendMessage(target.id, { text });
          sent += 1;
          consecutiveRateLimits = 0;
        } catch (err) {
          failed += 1;
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.toLowerCase().includes("rate-overlimit")) {
            consecutiveRateLimits += 1;
            if (consecutiveRateLimits >= 2) {
              logActivity(
                "warn",
                "connection",
                `Online broadcast paused early at ${sent}/${targets.length} group(s) due to WhatsApp rate-overlimit.`
              );
              return;
            }
            await sleep(15e3);
          }
        }
        if (i < targets.length - 1) {
          await sleep(ONLINE_BROADCAST_DELAY_MS);
        }
      }
      logActivity(
        "success",
        "connection",
        `Online status broadcast complete: sent to ${sent}/${targets.length} group(s)${failed > 0 ? ` (${failed} skipped/failed)` : ""}.`
      );
    } finally {
      if (this.activeBroadcastGen === gen) {
        this.activeBroadcastGen = null;
      }
    }
  }
  async sendGroupAnnouncement(groupId, text) {
    if (!this.sock || this.state.status !== "connected") {
      return { ok: false, error: "WhatsApp bot is not connected." };
    }
    try {
      const cached = await this.getCachedGroupEntry(this.sock, groupId);
      const meta = cached?.data ?? await this.sock.groupMetadata(groupId);
      const mentions = meta.participants.map((p) => p.id);
      await this.sock.sendMessage(groupId, {
        text: `*GROUP ANNOUNCEMENT*

${text.trim()}

\u2014 ${getGlobalSettings().botName}`,
        mentions
      });
      logActivity("info", "utility", `Dashboard announcement sent to ${meta.subject}`, {
        groupId,
        groupName: meta.subject,
        actor: "Dashboard Owner"
      });
      this.emitDataChanged();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Failed to send announcement." };
    }
  }
  async setGroupMuted(groupId, muted) {
    if (!this.sock || this.state.status !== "connected") {
      updateGroupSettings(groupId, { muted });
      this.emitDataChanged();
      return { ok: true };
    }
    try {
      await this.sock.groupSettingUpdate(groupId, muted ? "announcement" : "not_announcement");
      this.invalidateGroupCache(groupId);
      updateGroupSettings(groupId, { muted });
      logActivity("info", "moderation", `Dashboard ${muted ? "muted" : "unmuted"} group`, {
        groupId,
        actor: "Dashboard Owner"
      });
      this.emitDataChanged();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Bot needs admin rights to change group mute state."
      };
    }
  }
  async sendTrackToGroup(groupId, buffer, title) {
    if (!this.sock || this.state.status !== "connected") {
      return { ok: false, error: "WhatsApp bot is not connected." };
    }
    try {
      await this.sock.sendMessage(groupId, {
        audio: buffer,
        mimetype: "audio/mpeg",
        ptt: false,
        fileName: `${title.replace(/[^\w\s-]/g, "").slice(0, 60) || "track"}.mp3`
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Failed to send MP3 to group." };
    }
  }
  async handleGroupParticipants(sock, event) {
    if (!isJidGroup(event.id)) return;
    const participantIds = event.participants.map((p) => typeof p === "string" ? p : p.id).filter(Boolean);
    if (participantIds.length === 0) return;
    const tagFor = (p) => {
      if (typeof p !== "string" && p.phoneNumber) {
        return `@${normalizeDigits(p.phoneNumber)}`;
      }
      const id = typeof p === "string" ? p : p.id;
      return `@${normalizeDigits(this.resolveTargetJid(id))}`;
    };
    const entry = await this.getCachedGroupEntry(sock, event.id);
    const meta = entry?.data ?? null;
    const groupSettings = getOrCreateGroup(event.id, meta ? {
      name: meta.subject,
      description: meta.desc || "",
      memberCount: meta.participants.length,
      adminCount: entry?.adminCount ?? 0,
      muted: Boolean(meta.announce)
    } : void 0);
    const botDigits = normalizeDigits(sock.user?.id);
    const botLidDigits = normalizeDigits(this.botLid);
    const botWasRemoved = event.action === "remove" && event.participants.some((p) => {
      const id = typeof p === "string" ? p : p.id;
      const pn = typeof p === "string" ? "" : p.phoneNumber || "";
      const d1 = normalizeDigits(id);
      const d2 = normalizeDigits(pn);
      return botDigits && (d1 === botDigits || d2 === botDigits) || botLidDigits && (d1 === botLidDigits || d2 === botLidDigits);
    });
    const cannotPost = botWasRemoved || (meta ? Boolean(meta.announce && !entry?.botIsAdmin) : Boolean(groupSettings.muted && !groupSettings.botIsAdmin));
    if (cannotPost) {
      this.emitDataChanged();
      return;
    }
    const sendSafely = async (text, logMsg) => {
      try {
        await sock.sendMessage(event.id, { text, mentions: participantIds });
        logActivity("info", "group", logMsg, {
          groupId: event.id,
          groupName: groupSettings.name
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const lower = msg.toLowerCase();
        if (lower.includes("forbidden") || lower.includes("not-authorized") || lower.includes("item-not-found")) {
          this.invalidateGroupCache(event.id);
          logActivity("warn", "group", `Skipped participant notice in ${groupSettings.name}: ${msg}`, {
            groupId: event.id,
            groupName: groupSettings.name
          });
          return;
        }
        throw err;
      }
    };
    if (event.action === "add" && groupSettings.welcomeEnabled) {
      const tags = event.participants.map(tagFor).join(", ");
      const text = groupSettings.welcomeMessage.replace(/\{group\}/gi, groupSettings.name).replace(/\{user\}/gi, tags);
      await sendSafely(text, `Welcomed ${participantIds.length} new member(s)`);
    }
    if (event.action === "remove" && groupSettings.goodbyeEnabled) {
      const tags = event.participants.map(tagFor).join(", ");
      const text = groupSettings.goodbyeMessage.replace(/\{group\}/gi, groupSettings.name).replace(/\{user\}/gi, tags);
      await sendSafely(text, `Sent goodbye for ${participantIds.length} member(s)`);
    }
    this.emitDataChanged();
  }
  async handleIncomingMessage(sock, msg) {
    if (!msg.message || !msg.key?.remoteJid) return;
    const remoteJid = msg.key.remoteJid;
    if (remoteJid === "status@broadcast") return;
    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : "";
    const isGroup = Boolean(isJidGroup(remoteJid));
    const senderJid = isGroup ? msg.key.participant || "" : msg.key.fromMe ? botJid : remoteJid;
    if (!senderJid) return;
    const altJid = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;
    const text = extractMessageText(msg.message).trim();
    const settings = getGlobalSettings();
    const isCommand = text.startsWith(settings.prefix);
    if (msg.key.fromMe && !isCommand) return;
    let senderCandidates = [senderJid];
    if (altJid) {
      senderCandidates.push(altJid);
      if (senderJid.includes("@lid") && !altJid.includes("@lid")) {
        this.rememberLidPnPair(senderJid, altJid);
      } else if (!senderJid.includes("@lid") && altJid.includes("@lid")) {
        this.rememberLidPnPair(altJid, senderJid);
      }
    }
    let groupName = "Direct Message";
    let groupDescription = "";
    let participants = [];
    let botIsAdmin = false;
    let senderIsAdmin = false;
    if (isGroup) {
      incrementGroupMessage(remoteJid);
      const cached = await this.getCachedGroupEntry(sock, remoteJid);
      if (cached) {
        groupName = cached.data.subject || "WhatsApp Group";
        groupDescription = cached.data.desc || "";
        participants = cached.data.participants;
        botIsAdmin = cached.botIsAdmin;
        senderIsAdmin = senderCandidates.some((c) => cached.adminSet.has(normalizeDigits(c)));
      }
    }
    if (isCommand || isGroup && !senderIsAdmin && text) {
      senderCandidates = await this.resolveSenderCandidates(sock, senderJid, altJid);
      if (isCommand && !this.getKnownOwnerLid()) {
        await this.prefetchOwnerLid(sock);
      }
    }
    const ownerLid = this.getKnownOwnerLid();
    const userLevel = isOwnerJid(senderJid, botJid, {
      senderCandidates,
      botLid: this.botLid,
      ownerLid
    }) || msg.key.fromMe ? "owner" : senderIsAdmin ? "admin" : "member";
    const resolvedSenderJid = this.resolveTargetJid(senderJid);
    const senderDigitsDisplay = normalizeDigits(resolvedSenderJid) || normalizeDigits(senderJid);
    if (isGroup && userLevel === "member" && text && !isCommand) {
      const groupCfg = getOrCreateGroup(remoteJid);
      if (groupCfg.antilinkEnabled && containsUnwantedLink(text)) {
        if (botIsAdmin && msg.key.id) {
          await sock.sendMessage(remoteJid, { delete: msg.key }).catch(() => void 0);
        }
        const { totalCount } = addWarning({
          groupId: remoteJid,
          groupName,
          userId: resolvedSenderJid,
          userPhone: senderDigitsDisplay,
          userName: msg.pushName || `@${senderDigitsDisplay}`,
          reason: "Unwanted link (anti-link)",
          issuedBy: settings.botName
        });
        await sock.sendMessage(remoteJid, {
          text: `@${senderDigitsDisplay}, links are not allowed in this group. Warning ${totalCount}/${settings.maxWarnings}.`,
          mentions: [senderJid]
        }).catch(() => void 0);
        if (totalCount >= settings.maxWarnings && botIsAdmin) {
          await sock.groupParticipantsUpdate(remoteJid, [senderJid], "remove").catch(() => void 0);
          resetWarnings(remoteJid, resolvedSenderJid);
        }
        this.emitDataChanged();
        return;
      }
      if (groupCfg.antispamEnabled && recordMessageAndCheckSpam(remoteJid, resolvedSenderJid)) {
        if (botIsAdmin && msg.key.id) {
          await sock.sendMessage(remoteJid, { delete: msg.key }).catch(() => void 0);
        }
        const { totalCount } = addWarning({
          groupId: remoteJid,
          groupName,
          userId: resolvedSenderJid,
          userPhone: senderDigitsDisplay,
          userName: msg.pushName || `@${senderDigitsDisplay}`,
          reason: "Message spam detected (anti-spam)",
          issuedBy: settings.botName
        });
        await sock.sendMessage(remoteJid, {
          text: `@${senderDigitsDisplay}, please slow down. Anti-spam warning ${totalCount}/${settings.maxWarnings}.`,
          mentions: [senderJid]
        }).catch(() => void 0);
        if (totalCount >= settings.maxWarnings && botIsAdmin) {
          await sock.groupParticipantsUpdate(remoteJid, [senderJid], "remove").catch(() => void 0);
          resetWarnings(remoteJid, resolvedSenderJid);
        }
        this.emitDataChanged();
        return;
      }
    }
    if (!isCommand) return;
    const withoutPrefix = text.slice(settings.prefix.length).trim();
    if (!withoutPrefix) return;
    const [rawCmd, ...args] = withoutPrefix.split(/\s+/);
    const commandName = rawCmd.toLowerCase();
    const rawArgs = withoutPrefix.slice(rawCmd.length).trim();
    const contextInfo = getContextInfo(msg.message);
    const mentionedJids = contextInfo?.mentionedJid ?? [];
    await dispatchCommand({
      sock,
      msg,
      groupId: remoteJid,
      isGroup,
      senderJid: resolvedSenderJid,
      senderName: msg.pushName || senderDigitsDisplay,
      botJid,
      botLid: this.botLid,
      ownerLid,
      resolveTargetJid: (jid) => this.resolveTargetJid(jid),
      text,
      prefix: settings.prefix,
      commandName,
      args,
      rawArgs,
      mentionedJids,
      quotedMsg: contextInfo,
      groupName,
      groupDescription,
      participants,
      userLevel,
      botIsAdmin,
      getConnectionStatusText: () => this.getStatusLabel(this.state.status),
      onDataChanged: () => this.emitDataChanged()
    });
    if (isGroup && (commandName === "kick" || commandName === "promote" || commandName === "demote" || commandName === "mute" || commandName === "unmute")) {
      this.invalidateGroupCache(remoteJid);
    }
  }
};
var whatsappBot = new WhatsAppBotService();

// src/server/routes.ts
var upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 16 * 1024 * 1024
    // Hard ceiling 16 MB; global setting checked below
  }
});
var asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};
function buildDashboardSnapshot() {
  const groups = listGroups();
  const warnings = listWarningSummaries();
  const warningLogs = listRecentWarnings(100);
  const reports = listReports(100);
  const logs = listActivityLogs(120);
  const commands = listCommandDefinitions();
  const dailyActivity = getDailyActivity(7);
  const localTracks = listLocalAudioMeta();
  const musicQueues = musicManager.getAllQueues();
  const totalMembers = groups.reduce((acc, g) => acc + g.memberCount, 0);
  const totalMessages = groups.reduce((acc, g) => acc + g.messagesCount, 0);
  const totalCommands = commands.reduce((acc, c) => acc + c.usageCount, 0);
  const activeWarnings = warnings.reduce((acc, w) => acc + w.count, 0);
  const openReports = reports.filter((r) => r.status === "open").length;
  const topCommands = [...commands].sort((a, b) => b.usageCount - a.usageCount).slice(0, 8).map((c) => ({ name: c.name, category: c.category, count: c.usageCount }));
  return {
    connection: whatsappBot.getState(),
    settings: getGlobalSettings(),
    groups,
    warnings,
    warningLogs,
    reports,
    logs,
    commands,
    musicQueues,
    localTracks,
    stats: {
      totalGroups: groups.length,
      totalMembers,
      totalMessages,
      totalCommands,
      activeWarnings,
      openReports,
      dailyActivity,
      topCommands,
      memoryRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
      nodeVersion: process.version,
      platform: process.platform,
      serverStartedAt: whatsappBot.getServerStartedAt()
    }
  };
}
function createApiRouter(broadcastSnapshot) {
  const router = Router();
  router.get("/health", (_req, res) => {
    res.json({ ok: true, status: whatsappBot.getState().status });
  });
  router.get("/auth/status", (req, res) => {
    res.json(getAuthStatus(extractBearerToken(req)));
  });
  const passwordSchema = z.object({
    password: z.string().min(1).max(200)
  });
  router.post("/auth/setup", (req, res) => {
    const parsed = passwordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Please provide a valid password (min 8 characters)." });
      return;
    }
    const result = claimInitialOwnerPassword(parsed.data.password);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    logActivity("success", "auth", "Owner password claimed on first-run setup.");
    res.json({ token: result.token });
  });
  router.post("/auth/login", (req, res) => {
    const parsed = passwordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Password is required." });
      return;
    }
    const result = authenticateOwner(parsed.data.password);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    res.json({ token: result.token });
  });
  router.post("/auth/logout", (req, res) => {
    revokeSessionToken(extractBearerToken(req));
    res.json({ ok: true });
  });
  router.use(requireAuth);
  router.get("/dashboard", (_req, res) => {
    res.json(buildDashboardSnapshot());
  });
  router.post(
    "/bot/start",
    asyncHandler(async (_req, res) => {
      await whatsappBot.start({ requestQr: !whatsappBot.getState().hasSavedSession });
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/stop",
    asyncHandler(async (_req, res) => {
      await whatsappBot.stop();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/restart",
    asyncHandler(async (_req, res) => {
      await whatsappBot.restart();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/qr",
    asyncHandler(async (_req, res) => {
      await whatsappBot.generateFreshQr();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  const pairingCodeSchema = z.object({
    phoneNumber: z.string().min(7).max(24)
  });
  router.post(
    "/bot/pairing-code",
    asyncHandler(async (req, res) => {
      const parsed = pairingCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Enter a valid WhatsApp phone number including country code (e.g. 27821234567)."
        });
        return;
      }
      const result = await whatsappBot.requestPairingCode(parsed.data.phoneNumber);
      if (!result.ok) {
        res.status(400).json({ error: result.error, state: whatsappBot.getState() });
        return;
      }
      res.json({ ok: true, code: result.code, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/reconnect",
    asyncHandler(async (_req, res) => {
      await whatsappBot.reconnect();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/logout",
    asyncHandler(async (_req, res) => {
      await whatsappBot.logout();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );
  router.post(
    "/bot/sync-groups",
    asyncHandler(async (_req, res) => {
      const count = await whatsappBot.syncAllGroups();
      broadcastSnapshot();
      res.json({ ok: true, count });
    })
  );
  router.post("/bot/broadcast-online", (_req, res) => {
    const result = whatsappBot.broadcastOnlineStatus();
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true, targetCount: result.targetCount });
  });
  const settingsPatchSchema = z.object({
    botName: z.string().min(1).max(48).optional(),
    ownerName: z.string().min(1).max(64).optional(),
    ownerNumber: z.string().max(24).optional(),
    prefix: z.string().min(1).max(2).optional(),
    maxWarnings: z.number().int().min(1).max(20).optional(),
    spamLimitPerWindow: z.number().int().min(3).max(30).optional(),
    spamWindowSeconds: z.number().int().min(3).max(60).optional(),
    commandCooldownMs: z.number().int().min(250).max(15e3).optional(),
    maxAudioSizeMb: z.number().int().min(1).max(16).optional(),
    autoStart: z.boolean().optional(),
    autoReconnect: z.boolean().optional(),
    allowMembersMusic: z.boolean().optional(),
    defaultWelcomeMessage: z.string().max(1e3).optional(),
    defaultGoodbyeMessage: z.string().max(1e3).optional(),
    defaultRules: z.string().max(2e3).optional()
  });
  router.put("/settings", (req, res) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid settings payload." });
      return;
    }
    const updated = updateGlobalSettings(parsed.data);
    logActivity("info", "settings", "Updated global bot settings.", { actor: "Dashboard Owner" });
    broadcastSnapshot();
    res.json({ ok: true, settings: updated });
  });
  const groupPatchSchema = z.object({
    welcomeEnabled: z.boolean().optional(),
    welcomeMessage: z.string().max(1e3).optional(),
    goodbyeEnabled: z.boolean().optional(),
    goodbyeMessage: z.string().max(1e3).optional(),
    antispamEnabled: z.boolean().optional(),
    antilinkEnabled: z.boolean().optional(),
    rules: z.string().max(2e3).optional(),
    name: z.string().min(1).max(120).optional()
  });
  router.put("/groups/:groupId", (req, res) => {
    const groupId = String(req.params.groupId || "").trim();
    if (!groupId || groupId.length > 100) {
      res.status(400).json({ error: "Invalid group ID." });
      return;
    }
    const parsed = groupPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid group settings payload." });
      return;
    }
    const updated = updateGroupSettings(groupId, parsed.data);
    logActivity("info", "group", `Updated settings for ${updated.name}`, {
      groupId,
      groupName: updated.name,
      actor: "Dashboard Owner"
    });
    broadcastSnapshot();
    res.json({ ok: true, group: updated });
  });
  router.post("/groups/:groupId/mute", async (req, res) => {
    const groupId = String(req.params.groupId || "").trim();
    const muted = Boolean(req.body?.muted);
    const result = await whatsappBot.setGroupMuted(groupId, muted);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true });
  });
  router.post("/groups/:groupId/announce", async (req, res) => {
    const groupId = String(req.params.groupId || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!message || message.length > 1500) {
      res.status(400).json({ error: "Announcement message must be between 1 and 1500 characters." });
      return;
    }
    const result = await whatsappBot.sendGroupAnnouncement(groupId, message);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true });
  });
  const addWarningSchema = z.object({
    groupId: z.string().min(1).max(100),
    userPhone: z.string().min(5).max(24),
    userName: z.string().max(80).optional(),
    reason: z.string().min(1).max(300)
  });
  router.post("/warnings", (req, res) => {
    const parsed = addWarningSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid warning details." });
      return;
    }
    const digits = parsed.data.userPhone.replace(/[^\d]/g, "");
    if (digits.length < 5) {
      res.status(400).json({ error: "Enter a valid phone number." });
      return;
    }
    const group = getOrCreateGroup(parsed.data.groupId);
    const userId = `${digits}@s.whatsapp.net`;
    const created = addWarning({
      groupId: parsed.data.groupId,
      groupName: group.name,
      userId,
      userPhone: digits,
      userName: parsed.data.userName?.trim() || `@${digits}`,
      reason: parsed.data.reason.trim(),
      issuedBy: "Dashboard Owner"
    });
    logActivity("warn", "moderation", `Added warning for ${digits}: ${parsed.data.reason.trim()}`, {
      groupId: group.groupId,
      groupName: group.name,
      actor: "Dashboard Owner"
    });
    broadcastSnapshot();
    res.json({ ok: true, ...created });
  });
  router.post("/warnings/reset", (req, res) => {
    const groupId = String(req.body?.groupId || "").trim();
    const userId = String(req.body?.userId || "").trim();
    if (!groupId || !userId) {
      res.status(400).json({ error: "groupId and userId are required." });
      return;
    }
    const removed = resetWarnings(groupId, userId);
    logActivity("info", "moderation", `Reset ${removed} warning(s) from dashboard.`, {
      groupId,
      actor: "Dashboard Owner"
    });
    broadcastSnapshot();
    res.json({ ok: true, removed });
  });
  router.put("/reports/:id", (req, res) => {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isInteger(id) || !["open", "resolved", "dismissed"].includes(status)) {
      res.status(400).json({ error: "Invalid report update." });
      return;
    }
    const updated = updateReportStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: "Report not found." });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true });
  });
  router.delete("/logs", (_req, res) => {
    clearActivityLogs();
    logActivity("info", "system", "Activity logs cleared by owner.", { actor: "Dashboard Owner" });
    broadcastSnapshot();
    res.json({ ok: true });
  });
  router.get("/music/search", async (req, res) => {
    const query = String(req.query.q || "").trim();
    const groupId = String(req.query.groupId || "dashboard").trim();
    if (!query) {
      res.json({ tracks: [] });
      return;
    }
    const tracks = await searchLegalMusic(query, groupId, "Dashboard Owner");
    res.json({ tracks });
  });
  router.post("/music/upload", upload.single("audio"), (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "No MP3 file uploaded." });
      return;
    }
    const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      res.status(400).json({
        error: `File exceeds the configured ${getGlobalSettings().maxAudioSizeMb} MB limit.`
      });
      return;
    }
    if (!file.originalname.toLowerCase().endsWith(".mp3") || !isValidMp3Buffer(file.buffer)) {
      res.status(400).json({ error: "Only valid MP3 audio files are accepted." });
      return;
    }
    const safeFilename = `${crypto3.randomUUID()}.mp3`;
    const dest = resolveSafeChildPath(CONFIG.MUSIC_DIR, safeFilename);
    fs8.writeFileSync(dest, file.buffer);
    const title = String(req.body?.title || "").trim().slice(0, 120) || file.originalname.replace(/\.mp3$/i, "").slice(0, 120);
    const artist = String(req.body?.artist || "").trim().slice(0, 80) || "Authorized Upload";
    addLocalAudioMeta({
      filename: safeFilename,
      title,
      artist,
      sizeBytes: file.size,
      uploadedAt: Date.now()
    });
    logActivity("success", "music", `Uploaded authorized MP3: ${title} \u2014 ${artist}`, {
      actor: "Dashboard Owner"
    });
    broadcastSnapshot();
    res.json({ ok: true, filename: safeFilename });
  });
  router.delete("/music/local/:filename", (req, res) => {
    const filename = String(req.params.filename || "").trim();
    try {
      const fullPath = resolveSafeChildPath(CONFIG.MUSIC_DIR, filename);
      if (fs8.existsSync(fullPath)) {
        fs8.unlinkSync(fullPath);
      }
      deleteLocalAudioMeta(filename);
      logActivity("info", "music", `Deleted local MP3 track: ${filename}`, {
        actor: "Dashboard Owner"
      });
      broadcastSnapshot();
      res.json({ ok: true });
    } catch {
      res.status(400).json({ error: "Invalid filename." });
    }
  });
  router.post(
    "/music/send",
    asyncHandler(async (req, res) => {
      const { groupId, track } = req.body ?? {};
      if (!groupId || !track?.title) {
        res.status(400).json({ error: "groupId and track details are required." });
        return;
      }
      const group = getOrCreateGroup(String(groupId));
      const dl = await downloadAuthorizedTrackBuffer(track);
      if (!dl.ok || !dl.buffer) {
        res.status(400).json({ error: dl.error || "Unable to retrieve track." });
        return;
      }
      musicManager.enqueueOrPlay(group.groupId, group.name, {
        ...track,
        groupId: group.groupId,
        addedAt: Date.now()
      });
      const sendRes = await whatsappBot.sendTrackToGroup(group.groupId, dl.buffer, track.title);
      if (!sendRes.ok) {
        musicManager.skip(group.groupId);
        broadcastSnapshot();
        res.status(400).json({ error: sendRes.error });
        return;
      }
      logActivity("success", "music", `Dispatched MP3 "${track.title}" to ${group.name}`, {
        groupId: group.groupId,
        groupName: group.name,
        actor: "Dashboard Owner"
      });
      broadcastSnapshot();
      res.json({ ok: true });
    })
  );
  router.post("/music/control", (req, res) => {
    const { groupId, action } = req.body ?? {};
    if (!groupId || !["skip", "stop", "pause", "resume"].includes(action)) {
      res.status(400).json({ error: "Valid groupId and action are required." });
      return;
    }
    const gid = String(groupId);
    if (action === "skip") musicManager.skip(gid);
    if (action === "stop") musicManager.stop(gid);
    if (action === "pause") musicManager.pause(gid);
    if (action === "resume") musicManager.resume(gid);
    broadcastSnapshot();
    res.json({ ok: true });
  });
  router.get("/export/project", (_req, res) => {
    try {
      const { buffer, fileCount } = buildProjectZipBuffer(process.cwd());
      logActivity(
        "info",
        "export",
        `Exported clean project ZIP archive (${fileCount} files; session & secrets excluded).`,
        { actor: "Dashboard Owner" }
      );
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="groupguide-ai-project.zip"');
      res.setHeader("Content-Length", String(buffer.length));
      res.setHeader("Cache-Control", "no-store");
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Unable to generate project archive."
      });
    }
  });
  return router;
}

// server.ts
process.on("unhandledRejection", (reason) => {
  logActivity(
    "error",
    "runtime",
    `Unhandled promise rejection: ${reason instanceof Error ? reason.message : String(reason)}`
  );
});
process.on("uncaughtException", (err) => {
  logActivity("error", "runtime", `Uncaught exception: ${err.message}`);
});
async function bootstrap() {
  ensureRuntimeDirectories();
  getDb();
  const lock = acquireSingleInstanceLock();
  if (!lock.ok) {
    logActivity(
      "warn",
      "startup",
      `Blocked duplicate startup: another GroupGuide AI instance is already running${lock.existingPid ? ` (PID ${lock.existingPid})` : ""}.`
    );
    console.error(
      `GroupGuide AI is already running${lock.existingPid ? ` (PID ${lock.existingPid})` : ""}. Exiting to protect WhatsApp session.`
    );
    process.exit(1);
  }
  const restoredQueues = musicManager.restoreFromDb();
  logActivity(
    "info",
    "startup",
    `Database initialized and restored ${restoredQueues} saved music queue(s).`
  );
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    path: "/socket.io",
    cors: {
      origin: false
      // Same-origin only
    }
  });
  io.use((socket, next) => {
    const token = typeof socket.handshake.auth?.token === "string" ? socket.handshake.auth.token : null;
    if (!isValidSessionToken(token)) {
      next(new Error("Authentication required"));
      return;
    }
    next();
  });
  let snapshotTimer = null;
  const broadcastSnapshot = () => {
    if (io.engine.clientsCount <= 0) return;
    if (snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      if (io.engine.clientsCount > 0) {
        io.emit("dashboard:snapshot", buildDashboardSnapshot());
      }
    }, 150);
  };
  io.on("connection", (socket) => {
    socket.emit("dashboard:snapshot", buildDashboardSnapshot());
    socket.on("dashboard:requestSync", () => {
      socket.emit("dashboard:snapshot", buildDashboardSnapshot());
    });
  });
  whatsappBot.onStateChange((state) => {
    io.emit("bot:state", state);
  });
  whatsappBot.onDataChange(() => {
    broadcastSnapshot();
  });
  onActivityLog((entry) => {
    io.emit("activity:new", entry);
  });
  musicManager.onChange((queues) => {
    io.emit("music:queues", queues);
  });
  app.use("/api", createApiRouter(broadcastSnapshot));
  app.use((err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : "Internal server error.";
    logActivity("error", "api", `API error: ${message}`);
    res.status(500).json({ error: message });
  });
  const isProd = process.env.NODE_ENV === "production";
  const distPath = path5.resolve(process.cwd(), "dist");
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else if (fs9.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path5.join(distPath, "index.html"));
    });
  }
  const shutdown = async (signal) => {
    logActivity("info", "shutdown", `Received ${signal}. Shutting down gracefully...`);
    if (snapshotTimer) {
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
    }
    await whatsappBot.stop(`Graceful shutdown (${signal}).`);
    flushPendingStats();
    await flushLogs();
    closeDb();
    releaseSingleInstanceLock();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(0);
    }, 3e3).unref();
  };
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("exit", () => {
    closeDb();
    releaseSingleInstanceLock();
  });
  server.listen(CONFIG.PORT, "0.0.0.0", () => {
    const settings = getGlobalSettings();
    const hasSession = hasSavedWhatsAppSession();
    logActivity(
      "info",
      "startup",
      `GroupGuide AI dashboard listening on port ${CONFIG.PORT} (auto-start: ${settings.autoStart ? "ON" : "OFF"}, saved session: ${hasSession ? "YES" : "NO"})`
    );
    if (settings.autoStart && hasSession) {
      logActivity(
        "info",
        "startup",
        "Auto-start is enabled and saved session found \u2014 connecting to WhatsApp automatically."
      );
      void whatsappBot.start({ requestQr: false });
    } else if (settings.autoStart && !hasSession) {
      logActivity(
        "info",
        "startup",
        "Auto-start is enabled. No saved WhatsApp session yet \u2014 open the QR Connection page to link once."
      );
    } else {
      logActivity("info", "startup", "Auto-start is disabled. Waiting for manual Start Bot action.");
    }
  });
}
void bootstrap();
