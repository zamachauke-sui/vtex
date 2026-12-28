import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';

dotenv.config();

const ROOT_DIR = process.cwd();

function resolveContainedPath(rawPath: string | undefined, fallbackRelative: string): string {
  const candidate = path.resolve(ROOT_DIR, rawPath && rawPath.trim() ? rawPath.trim() : fallbackRelative);
  if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) {
    throw new Error(`Configured path escapes workspace root: ${candidate}`);
  }
  return candidate;
}

export const CONFIG = {
  PORT: Number(process.env.PORT) || 3000,
  SESSION_DIR: resolveContainedPath(process.env.SESSION_DIR, 'auth_session'),
  DB_PATH: resolveContainedPath(process.env.DB_PATH, 'data/groupguide.sqlite'),
  MUSIC_DIR: resolveContainedPath(process.env.MUSIC_DIR, 'music_library'),
  LOGS_DIR: resolveContainedPath(undefined, 'logs'),
  ENV_PASSCODE: (process.env.DASHBOARD_ADMIN_PASSCODE || '').trim(),
  AUTO_START_BOT: (process.env.AUTO_START_BOT || 'true').toLowerCase() !== 'false',
  DEFAULT_BOT_NAME: (process.env.BOT_NAME || 'Vtex').trim(),
  DEFAULT_OWNER_NAME: (process.env.OWNER_NAME || 'melrose').trim(),
  DEFAULT_OWNER_NUMBER: (process.env.OWNER_NUMBER || '27697727623').replace(/[^\d]/g, ''),
  DEFAULT_PREFIX: ((process.env.COMMAND_PREFIX || '!').trim().slice(0, 2)) || '!',
  DEFAULT_MAX_WARNINGS: Math.max(1, Math.min(20, Number(process.env.MAX_WARNINGS) || 3)),
  DEFAULT_MAX_AUDIO_SIZE_MB: Math.max(1, Math.min(16, Number(process.env.MAX_AUDIO_SIZE_MB) || 12)),
};

export function ensureRuntimeDirectories(): void {
  fs.mkdirSync(CONFIG.SESSION_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(CONFIG.DB_PATH), { recursive: true });
  fs.mkdirSync(CONFIG.MUSIC_DIR, { recursive: true });
  fs.mkdirSync(CONFIG.LOGS_DIR, { recursive: true });
}

export function resolveSafeChildPath(baseDir: string, filename: string): string {
  const safeBase = path.basename(filename);
  if (!safeBase || safeBase === '.' || safeBase === '..') {
    throw new Error('Invalid filename.');
  }
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Access outside allowed directory denied.');
  }
  return resolved;
}

export function hasSavedWhatsAppSession(): boolean {
  const credsPath = path.join(CONFIG.SESSION_DIR, 'creds.json');
  return fs.existsSync(credsPath);
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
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
