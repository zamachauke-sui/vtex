import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { CONFIG } from './config.ts';
import { getRawSetting, setRawSettingIfAbsent } from './database.ts';
import type { AuthStatusResponse } from '../shared/types.ts';

const HASH_SETTING_KEY = 'owner_passcode_hash';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

interface SessionRecord {
  token: string;
  createdAt: number;
  expiresAt: number;
}

const sessions = new Map<string, SessionRecord>();

function cleanupExpiredSessions(): void {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(token);
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const maxLen = Math.max(bufA.length, bufB.length, 1);
  const padA = Buffer.alloc(maxLen);
  const padB = Buffer.alloc(maxLen);
  bufA.copy(padA);
  bufB.copy(padB);
  return crypto.timingSafeEqual(padA, padB) && bufA.length === bufB.length;
}

export function getAuthStatus(token: string | null): AuthStatusResponse {
  cleanupExpiredSessions();
  const envPasscodeConfigured = CONFIG.ENV_PASSCODE.length > 0;
  const savedHash = getRawSetting(HASH_SETTING_KEY);
  const needsSetup = !envPasscodeConfigured && !savedHash;
  const authenticated = Boolean(token && sessions.has(token));
  return {
    authenticated,
    needsSetup,
    envPasscodeConfigured,
  };
}

export function claimInitialOwnerPassword(password: string): { ok: boolean; token?: string; error?: string } {
  if (CONFIG.ENV_PASSCODE.length > 0) {
    return { ok: false, error: 'Dashboard passcode is managed by environment configuration.' };
  }
  const trimmed = password.trim();
  if (trimmed.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters long.' };
  }
  const hash = hashPassword(trimmed);
  const inserted = setRawSettingIfAbsent(HASH_SETTING_KEY, hash);
  if (!inserted) {
    return { ok: false, error: 'Owner password has already been claimed. Please sign in.' };
  }
  return { ok: true, token: createSessionToken() };
}

export function authenticateOwner(password: string): { ok: boolean; token?: string; error?: string } {
  const trimmed = password.trim();
  if (!trimmed) {
    return { ok: false, error: 'Password is required.' };
  }
  if (CONFIG.ENV_PASSCODE.length > 0) {
    if (!safeCompareStrings(trimmed, CONFIG.ENV_PASSCODE)) {
      return { ok: false, error: 'Invalid passcode.' };
    }
    return { ok: true, token: createSessionToken() };
  }
  const savedHash = getRawSetting(HASH_SETTING_KEY);
  if (!savedHash) {
    return { ok: false, error: 'Setup required. Claim an owner password first.' };
  }
  if (!verifyPasswordHash(trimmed, savedHash)) {
    return { ok: false, error: 'Invalid password.' };
  }
  return { ok: true, token: createSessionToken() };
}

export function createSessionToken(): string {
  cleanupExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  sessions.set(token, {
    token,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return token;
}

export function revokeSessionToken(token: string | null): void {
  if (token) {
    sessions.delete(token);
  }
}

export function isValidSessionToken(token: string | null | undefined): boolean {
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

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!isValidSessionToken(token)) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  next();
}
