import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, ensureRuntimeDirectories } from './config.ts';

const LOCK_PATH = path.join(path.dirname(CONFIG.DB_PATH), 'groupguide.lock');

let lockAcquired = false;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists under a different user
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Ensures only a single GroupGuide AI server/bot instance runs at a time,
 * protecting the WhatsApp Baileys session directory from concurrent writes.
 */
export function acquireSingleInstanceLock(): { ok: boolean; existingPid?: number } {
  ensureRuntimeDirectories();

  if (fs.existsSync(LOCK_PATH)) {
    try {
      const raw = fs.readFileSync(LOCK_PATH, 'utf8').trim();
      const parsed = JSON.parse(raw) as { pid?: number; startedAt?: number };
      const existingPid = Number(parsed.pid);
      if (existingPid && existingPid !== process.pid && isProcessAlive(existingPid)) {
        return { ok: false, existingPid };
      }
      // Stale lockfile from crashed process — safe to replace
      fs.unlinkSync(LOCK_PATH);
    } catch {
      try {
        fs.unlinkSync(LOCK_PATH);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  try {
    fs.writeFileSync(
      LOCK_PATH,
      JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
      { encoding: 'utf8', flag: 'wx' }
    );
    lockAcquired = true;
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function releaseSingleInstanceLock(): void {
  if (!lockAcquired) return;
  try {
    if (fs.existsSync(LOCK_PATH)) {
      const raw = fs.readFileSync(LOCK_PATH, 'utf8').trim();
      const parsed = JSON.parse(raw) as { pid?: number };
      if (parsed.pid === process.pid) {
        fs.unlinkSync(LOCK_PATH);
      }
    }
  } catch {
    // Ignore cleanup errors on shutdown
  } finally {
    lockAcquired = false;
  }
}
