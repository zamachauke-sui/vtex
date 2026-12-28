import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { CONFIG, ensureRuntimeDirectories, hasSavedWhatsAppSession } from './src/server/config.ts';
import { closeDb, flushPendingStats, getDb, getGlobalSettings } from './src/server/database.ts';
import { isValidSessionToken } from './src/server/auth.ts';
import { acquireSingleInstanceLock, releaseSingleInstanceLock } from './src/server/lifecycle.ts';
import { flushLogs, onActivityLog, logActivity } from './src/server/logger.ts';
import { musicManager } from './src/server/music.ts';
import { buildDashboardSnapshot, createApiRouter } from './src/server/routes.ts';
import { whatsappBot } from './src/server/whatsapp.ts';

process.on('unhandledRejection', (reason) => {
  logActivity(
    'error',
    'runtime',
    `Unhandled promise rejection: ${reason instanceof Error ? reason.message : String(reason)}`
  );
});

process.on('uncaughtException', (err) => {
  logActivity('error', 'runtime', `Uncaught exception: ${err.message}`);
});

async function bootstrap(): Promise<void> {
  ensureRuntimeDirectories();
  getDb(); // Initialize SQLite schema & restore persisted settings/groups/commands

  const lock = acquireSingleInstanceLock();
  if (!lock.ok) {
    logActivity(
      'warn',
      'startup',
      `Blocked duplicate startup: another GroupGuide AI instance is already running${
        lock.existingPid ? ` (PID ${lock.existingPid})` : ''
      }.`
    );
    console.error(
      `GroupGuide AI is already running${lock.existingPid ? ` (PID ${lock.existingPid})` : ''}. Exiting to protect WhatsApp session.`
    );
    process.exit(1);
  }

  const restoredQueues = musicManager.restoreFromDb();
  logActivity(
    'info',
    'startup',
    `Database initialized and restored ${restoredQueues} saved music queue(s).`
  );

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    path: '/socket.io',
    cors: {
      origin: false, // Same-origin only
    },
  });

  io.use((socket, next) => {
    const token =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : null;
    if (!isValidSessionToken(token)) {
      next(new Error('Authentication required'));
      return;
    }
    next();
  });

  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  const broadcastSnapshot = (): void => {
    if (io.engine.clientsCount <= 0) return;
    if (snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      if (io.engine.clientsCount > 0) {
        io.emit('dashboard:snapshot', buildDashboardSnapshot());
      }
    }, 150);
  };

  io.on('connection', (socket) => {
    socket.emit('dashboard:snapshot', buildDashboardSnapshot());
    socket.on('dashboard:requestSync', () => {
      socket.emit('dashboard:snapshot', buildDashboardSnapshot());
    });
  });

  whatsappBot.onStateChange((state) => {
    io.emit('bot:state', state);
  });

  whatsappBot.onDataChange(() => {
    broadcastSnapshot();
  });

  onActivityLog((entry) => {
    io.emit('activity:new', entry);
  });

  musicManager.onChange((queues) => {
    io.emit('music:queues', queues);
  });

  // Mount API routes
  app.use('/api', createApiRouter(broadcastSnapshot));

  // Global Express error handler so async route failures never hang responses
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error.';
    logActivity('error', 'api', `API error: ${message}`);
    res.status(500).json({ error: message });
  });

  // Vite middleware in dev, static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const shutdown = async (signal: string): Promise<void> => {
    logActivity('info', 'shutdown', `Received ${signal}. Shutting down gracefully...`);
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
    }, 3000).unref();
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('exit', () => {
    closeDb();
    releaseSingleInstanceLock();
  });

  server.listen(CONFIG.PORT, '0.0.0.0', () => {
    const settings = getGlobalSettings();
    const hasSession = hasSavedWhatsAppSession();
    logActivity(
      'info',
      'startup',
      `GroupGuide AI dashboard listening on port ${CONFIG.PORT} (auto-start: ${
        settings.autoStart ? 'ON' : 'OFF'
      }, saved session: ${hasSession ? 'YES' : 'NO'})`
    );

    if (settings.autoStart && hasSession) {
      logActivity(
        'info',
        'startup',
        'Auto-start is enabled and saved session found — connecting to WhatsApp automatically.'
      );
      void whatsappBot.start({ requestQr: false });
    } else if (settings.autoStart && !hasSession) {
      logActivity(
        'info',
        'startup',
        'Auto-start is enabled. No saved WhatsApp session yet — open the QR Connection page to link once.'
      );
    } else {
      logActivity('info', 'startup', 'Auto-start is disabled. Waiting for manual Start Bot action.');
    }
  });
}

void bootstrap();
