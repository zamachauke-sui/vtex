import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, ensureRuntimeDirectories } from './config.ts';
import { insertActivityLog } from './database.ts';
import type { ActivityLog, LogLevel } from '../shared/types.ts';

type LogListener = (entry: ActivityLog) => void;
const listeners = new Set<LogListener>();

let logStream: fs.WriteStream | null = null;
let logDirReady = false;

function getLogStream(): fs.WriteStream | null {
  try {
    if (!logDirReady) {
      ensureRuntimeDirectories();
      logDirReady = true;
    }
    if (!logStream || logStream.destroyed) {
      const logFile = path.join(CONFIG.LOGS_DIR, 'groupguide.log');
      logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });
      logStream.on('error', () => {
        logStream = null;
      });
    }
    return logStream;
  } catch {
    return null;
  }
}

export function flushLogs(): Promise<void> {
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

export function onActivityLog(listener: LogListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function logActivity(
  level: LogLevel,
  category: string,
  message: string,
  meta?: { groupId?: string | null; groupName?: string | null; actor?: string | null }
): ActivityLog {
  const entry = insertActivityLog({
    level,
    category,
    message,
    groupId: meta?.groupId ?? null,
    groupName: meta?.groupName ?? null,
    actor: meta?.actor ?? null,
  });

  const stream = getLogStream();
  if (stream && !stream.destroyed) {
    const line = `[${new Date(entry.createdAt).toISOString()}] [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}\n`;
    stream.write(line);
  }

  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      // Ignore subscriber errors
    }
  }

  return entry;
}
