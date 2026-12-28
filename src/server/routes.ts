import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { CONFIG, resolveSafeChildPath } from './config.ts';
import {
  authenticateOwner,
  claimInitialOwnerPassword,
  extractBearerToken,
  getAuthStatus,
  requireAuth,
  revokeSessionToken,
} from './auth.ts';
import {
  addLocalAudioMeta,
  addWarning,
  clearActivityLogs,
  deleteLocalAudioMeta,
  getDailyActivity,
  getGlobalSettings,
  getOrCreateGroup,
  listActivityLogs,
  listGroups,
  listLocalAudioMeta,
  listRecentWarnings,
  listReports,
  listWarningSummaries,
  resetWarnings,
  updateGlobalSettings,
  updateGroupSettings,
  updateReportStatus,
} from './database.ts';
import { dispatchCommand, listCommandDefinitions } from './commands.ts';
import { logActivity } from './logger.ts';
import {
  downloadAuthorizedTrackBuffer,
  isValidMp3Buffer,
  musicManager,
  searchLegalMusic,
} from './music.ts';
import { containsUnwantedLink } from './permissions.ts';
import { buildProjectZipBuffer } from './exportZip.ts';
import { whatsappBot } from './whatsapp.ts';
import type { BotTestEvent, DashboardSnapshot, PermissionLevel } from '../shared/types.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 16 * 1024 * 1024, // Hard ceiling 16 MB; global setting checked below
  },
});

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function buildDashboardSnapshot(): DashboardSnapshot {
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
  const openReports = reports.filter((r) => r.status === 'open').length;

  const topCommands = [...commands]
    .sort((a, b) => b.usageCount - a.usageCount)
    .slice(0, 8)
    .map((c) => ({ name: c.name, category: c.category, count: c.usageCount }));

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
      serverStartedAt: whatsappBot.getServerStartedAt(),
    },
  };
}

export function createApiRouter(broadcastSnapshot: () => void): Router {
  const router = Router();

  // ---- Health & Auth ----
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, status: whatsappBot.getState().status });
  });

  router.get('/auth/status', (req: Request, res: Response) => {
    res.json(getAuthStatus(extractBearerToken(req)));
  });

  const passwordSchema = z.object({
    password: z.string().min(1).max(200),
  });

  router.post('/auth/setup', (req: Request, res: Response) => {
    const parsed = passwordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid password (min 8 characters).' });
      return;
    }
    const result = claimInitialOwnerPassword(parsed.data.password);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    logActivity('success', 'auth', 'Owner password claimed on first-run setup.');
    res.json({ token: result.token });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const parsed = passwordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }
    const result = authenticateOwner(parsed.data.password);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    res.json({ token: result.token });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    revokeSessionToken(extractBearerToken(req));
    res.json({ ok: true });
  });

  // ---- Protected Dashboard API ----
  router.use(requireAuth);

  router.get('/dashboard', (_req: Request, res: Response) => {
    res.json(buildDashboardSnapshot());
  });

  // ---- Bot Connection Controls ----
  router.post(
    '/bot/start',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.start({ requestQr: !whatsappBot.getState().hasSavedSession });
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  router.post(
    '/bot/stop',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.stop();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  router.post(
    '/bot/restart',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.restart();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  router.post(
    '/bot/qr',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.generateFreshQr();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  const pairingCodeSchema = z.object({
    phoneNumber: z.string().min(7).max(24),
  });

  router.post(
    '/bot/pairing-code',
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = pairingCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Enter a valid WhatsApp phone number including country code (e.g. 27821234567).',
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
    '/bot/reconnect',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.reconnect();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  router.post(
    '/bot/logout',
    asyncHandler(async (_req: Request, res: Response) => {
      await whatsappBot.logout();
      res.json({ ok: true, state: whatsappBot.getState() });
    })
  );

  router.post(
    '/bot/sync-groups',
    asyncHandler(async (_req: Request, res: Response) => {
      const count = await whatsappBot.syncAllGroups();
      broadcastSnapshot();
      res.json({ ok: true, count });
    })
  );

  router.post('/bot/broadcast-online', (_req: Request, res: Response) => {
    const result = whatsappBot.broadcastOnlineStatus();
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true, targetCount: result.targetCount });
  });

  const testCommandSchema = z.object({
    message: z.string().min(1).max(1000),
    role: z.enum(['owner', 'admin', 'member']).default('owner'),
    botIsAdmin: z.boolean().default(true),
    antilinkEnabled: z.boolean().default(true),
    simulateQuoted: z.boolean().default(false),
  });

  router.post(
    '/bot/test-command',
    asyncHandler(async (req: Request, res: Response) => {
      const parsed = testCommandSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid test message (1–1000 characters).' });
        return;
      }

      const start = Date.now();
      const settings = getGlobalSettings();
      const text = parsed.data.message.trim();
      const role: PermissionLevel = parsed.data.role;
      const botIsAdmin = parsed.data.botIsAdmin;
      const virtualGroupId = 'virtual-test-group@g.us';
      const ownerDigits = settings.ownerNumber || '27697727623';
      const senderDigits =
        role === 'owner' ? ownerDigits : role === 'admin' ? '27820001111' : '27820002222';
      const senderJid = `${senderDigits}@s.whatsapp.net`;
      const senderName =
        role === 'owner'
          ? settings.ownerName || 'melrose'
          : role === 'admin'
            ? 'Virtual Admin'
            : 'Virtual Member';
      const botJid = '27655690357@s.whatsapp.net';

      const events: BotTestEvent[] = [];
      const mockSock = {
        sendMessage: async (_jid: string, content: Record<string, unknown>) => {
          if (content.delete && typeof content.delete === 'object') {
            const del = content.delete as { id?: string; participant?: string; fromMe?: boolean };
            events.push({
              kind: 'delete',
              text: `Deleted message ${del.id || ''}`,
              meta: del.fromMe
                ? 'Bot own message (fromMe: true)'
                : `Member message (${del.participant || 'unknown'})`,
            });
            return;
          }
          if (content.poll && typeof content.poll === 'object') {
            const poll = content.poll as { name?: string; values?: string[] };
            events.push({
              kind: 'poll',
              text: `Poll: ${poll.name || ''}`,
              meta: (poll.values || []).join(' | '),
            });
            return;
          }
          if (content.audio) {
            events.push({
              kind: 'audio',
              text: `Sent MP3 audio: ${String(content.fileName || 'track.mp3')}`,
              meta: String(content.mimetype || 'audio/mpeg'),
            });
            return;
          }
          if (typeof content.text === 'string') {
            events.push({ kind: 'text', text: content.text });
          }
        },
        groupParticipantsUpdate: async (
          _jid: string,
          participants: string[],
          action: string
        ) => {
          events.push({
            kind: 'moderation',
            text: `Group action: ${action.toUpperCase()}`,
            meta: participants.join(', '),
          });
        },
        groupSettingUpdate: async (_jid: string, setting: string) => {
          events.push({
            kind: 'moderation',
            text: `Group setting updated: ${setting}`,
          });
        },
      };

      const isCommand = text.startsWith(settings.prefix);
      let handled = false;

      if (role === 'member' && parsed.data.antilinkEnabled && containsUnwantedLink(text)) {
        handled = true;
        if (botIsAdmin) {
          events.push({
            kind: 'delete',
            text: 'Anti-link deleted message',
            meta: `Sender: ${senderName} (@${senderDigits})`,
          });
        } else {
          events.push({
            kind: 'system',
            text: 'Anti-link detected link, but Bot is not Admin so message could not be deleted.',
          });
        }
        events.push({
          kind: 'text',
          text: `@${senderDigits}, links are not allowed in this group. Warning 1/${settings.maxWarnings}.`,
        });
      } else if (isCommand) {
        const withoutPrefix = text.slice(settings.prefix.length).trim();
        if (withoutPrefix) {
          const [rawCmd, ...args] = withoutPrefix.split(/\s+/);
          const commandName = rawCmd.toLowerCase();
          const rawArgs = withoutPrefix.slice(rawCmd.length).trim();
          const mentionMatches = rawArgs.match(/@(\d{5,16})/g) ?? [];
          const mentionedJids = mentionMatches.map((m) => `${m.slice(1)}@s.whatsapp.net`);

          const virtualParticipants = [
            { id: botJid, admin: botIsAdmin ? 'admin' : null },
            { id: `${ownerDigits}@s.whatsapp.net`, admin: 'superadmin' },
            { id: '27820001111@s.whatsapp.net', admin: 'admin' },
            { id: '27820002222@s.whatsapp.net', admin: null },
          ];

          const quotedMsg = parsed.data.simulateQuoted
            ? {
                stanzaId: 'SIM_MSG_101',
                participant: '27820002222@s.whatsapp.net',
              }
            : null;

          handled = await dispatchCommand({
            sock: mockSock as never,
            msg: { key: { remoteJid: virtualGroupId, id: 'SIM_CMD_1' } } as never,
            groupId: virtualGroupId,
            isGroup: true,
            senderJid,
            senderName,
            botJid,
            botLid: null,
            ownerLid: null,
            resolveTargetJid: (j) => j,
            text,
            prefix: settings.prefix,
            commandName,
            args,
            rawArgs,
            mentionedJids,
            quotedMsg,
            groupName: 'Virtual Test Group',
            groupDescription: 'Safe sandbox group inside the dashboard tester.',
            participants: virtualParticipants,
            userLevel: role,
            botIsAdmin,
            refreshGroupMeta: async () => ({
              botIsAdmin,
              participants: virtualParticipants,
            }),
            getConnectionStatusText: () =>
              whatsappBot.getState().status === 'connected'
                ? 'Connected'
                : 'Virtual Sandbox (Simulated Online)',
            onDataChanged: () => undefined,
          });

          if (!handled) {
            events.push({
              kind: 'system',
              text: `Unknown command "${settings.prefix}${commandName}". Try ${settings.prefix}menu or ${settings.prefix}help.`,
            });
          }
        }
      } else {
        events.push({
          kind: 'system',
          text:
            role !== 'member' && parsed.data.antilinkEnabled && containsUnwantedLink(text)
              ? 'Link detected, but Owner/Admins are exempt from anti-link. Switch role to Member to test deletion.'
              : `No command triggered. Messages must start with "${settings.prefix}" (or switch role to Member and send a link to test anti-link).`,
        });
      }

      res.json({
        ok: true,
        handled,
        role,
        events,
        latencyMs: Date.now() - start,
      });
    })
  );

  // ---- Global Settings ----
  const settingsPatchSchema = z.object({
    botName: z.string().min(1).max(48).optional(),
    ownerName: z.string().min(1).max(64).optional(),
    ownerNumber: z.string().max(24).optional(),
    prefix: z.string().min(1).max(2).optional(),
    maxWarnings: z.number().int().min(1).max(20).optional(),
    spamLimitPerWindow: z.number().int().min(3).max(30).optional(),
    spamWindowSeconds: z.number().int().min(3).max(60).optional(),
    commandCooldownMs: z.number().int().min(250).max(15000).optional(),
    maxAudioSizeMb: z.number().int().min(1).max(16).optional(),
    autoStart: z.boolean().optional(),
    autoReconnect: z.boolean().optional(),
    allowMembersMusic: z.boolean().optional(),
    defaultWelcomeMessage: z.string().max(1000).optional(),
    defaultGoodbyeMessage: z.string().max(1000).optional(),
    defaultRules: z.string().max(2000).optional(),
  });

  router.put('/settings', (req: Request, res: Response) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload.' });
      return;
    }
    const updated = updateGlobalSettings(parsed.data);
    logActivity('info', 'settings', 'Updated global bot settings.', { actor: 'Dashboard Owner' });
    broadcastSnapshot();
    res.json({ ok: true, settings: updated });
  });

  // ---- Group Management ----
  const groupPatchSchema = z.object({
    welcomeEnabled: z.boolean().optional(),
    welcomeMessage: z.string().max(1000).optional(),
    goodbyeEnabled: z.boolean().optional(),
    goodbyeMessage: z.string().max(1000).optional(),
    antispamEnabled: z.boolean().optional(),
    antilinkEnabled: z.boolean().optional(),
    rules: z.string().max(2000).optional(),
    name: z.string().min(1).max(120).optional(),
  });

  router.put('/groups/:groupId', (req: Request, res: Response) => {
    const groupId = String(req.params.groupId || '').trim();
    if (!groupId || groupId.length > 100) {
      res.status(400).json({ error: 'Invalid group ID.' });
      return;
    }
    const parsed = groupPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid group settings payload.' });
      return;
    }
    const updated = updateGroupSettings(groupId, parsed.data);
    logActivity('info', 'group', `Updated settings for ${updated.name}`, {
      groupId,
      groupName: updated.name,
      actor: 'Dashboard Owner',
    });
    broadcastSnapshot();
    res.json({ ok: true, group: updated });
  });

  router.post(
    '/groups/:groupId/mute',
    asyncHandler(async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId || '').trim();
      const muted = Boolean(req.body?.muted);
      const result = await whatsappBot.setGroupMuted(groupId, muted);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      broadcastSnapshot();
      res.json({ ok: true });
    })
  );

  router.post(
    '/groups/:groupId/announce',
    asyncHandler(async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId || '').trim();
      const message = String(req.body?.message || '').trim();
      if (!message || message.length > 1500) {
        res.status(400).json({ error: 'Announcement message must be between 1 and 1500 characters.' });
        return;
      }
      const result = await whatsappBot.sendGroupAnnouncement(groupId, message);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      broadcastSnapshot();
      res.json({ ok: true });
    })
  );

  // ---- Warnings & Reports ----
  const addWarningSchema = z.object({
    groupId: z.string().min(1).max(100),
    userPhone: z.string().min(5).max(24),
    userName: z.string().max(80).optional(),
    reason: z.string().min(1).max(300),
  });

  router.post('/warnings', (req: Request, res: Response) => {
    const parsed = addWarningSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid warning details.' });
      return;
    }
    const digits = parsed.data.userPhone.replace(/[^\d]/g, '');
    if (digits.length < 5) {
      res.status(400).json({ error: 'Enter a valid phone number.' });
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
      issuedBy: 'Dashboard Owner',
    });
    logActivity('warn', 'moderation', `Added warning for ${digits}: ${parsed.data.reason.trim()}`, {
      groupId: group.groupId,
      groupName: group.name,
      actor: 'Dashboard Owner',
    });
    broadcastSnapshot();
    res.json({ ok: true, ...created });
  });

  router.post('/warnings/reset', (req: Request, res: Response) => {
    const groupId = String(req.body?.groupId || '').trim();
    const userId = String(req.body?.userId || '').trim();
    if (!groupId || !userId) {
      res.status(400).json({ error: 'groupId and userId are required.' });
      return;
    }
    const removed = resetWarnings(groupId, userId);
    logActivity('info', 'moderation', `Reset ${removed} warning(s) from dashboard.`, {
      groupId,
      actor: 'Dashboard Owner',
    });
    broadcastSnapshot();
    res.json({ ok: true, removed });
  });

  router.put('/reports/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isInteger(id) || !['open', 'resolved', 'dismissed'].includes(status)) {
      res.status(400).json({ error: 'Invalid report update.' });
      return;
    }
    const updated = updateReportStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    broadcastSnapshot();
    res.json({ ok: true });
  });

  // ---- Activity Logs ----
  router.delete('/logs', (_req: Request, res: Response) => {
    clearActivityLogs();
    logActivity('info', 'system', 'Activity logs cleared by owner.', { actor: 'Dashboard Owner' });
    broadcastSnapshot();
    res.json({ ok: true });
  });

  // ---- Legal Music Library & Queue ----
  router.get(
    '/music/search',
    asyncHandler(async (req: Request, res: Response) => {
      const query = String(req.query.q || '').trim();
      const groupId = String(req.query.groupId || 'dashboard').trim();
      if (!query) {
        res.json({ tracks: [] });
        return;
      }
      const tracks = await searchLegalMusic(query, groupId, 'Dashboard Owner');
      res.json({ tracks });
    })
  );

  router.post('/music/upload', upload.single('audio'), (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No MP3 file uploaded.' });
      return;
    }
    const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      res.status(400).json({
        error: `File exceeds the configured ${getGlobalSettings().maxAudioSizeMb} MB limit.`,
      });
      return;
    }
    if (!file.originalname.toLowerCase().endsWith('.mp3') || !isValidMp3Buffer(file.buffer)) {
      res.status(400).json({ error: 'Only valid MP3 audio files are accepted.' });
      return;
    }
    const safeFilename = `${crypto.randomUUID()}.mp3`;
    const dest = resolveSafeChildPath(CONFIG.MUSIC_DIR, safeFilename);
    fs.writeFileSync(dest, file.buffer);

    const title =
      String(req.body?.title || '').trim().slice(0, 120) ||
      file.originalname.replace(/\.mp3$/i, '').slice(0, 120);
    const artist = String(req.body?.artist || '').trim().slice(0, 80) || 'Authorized Upload';

    addLocalAudioMeta({
      filename: safeFilename,
      title,
      artist,
      sizeBytes: file.size,
      uploadedAt: Date.now(),
    });
    logActivity('success', 'music', `Uploaded authorized MP3: ${title} — ${artist}`, {
      actor: 'Dashboard Owner',
    });
    broadcastSnapshot();
    res.json({ ok: true, filename: safeFilename });
  });

  router.delete('/music/local/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '').trim();
    try {
      const fullPath = resolveSafeChildPath(CONFIG.MUSIC_DIR, filename);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
      deleteLocalAudioMeta(filename);
      logActivity('info', 'music', `Deleted local MP3 track: ${filename}`, {
        actor: 'Dashboard Owner',
      });
      broadcastSnapshot();
      res.json({ ok: true });
    } catch {
      res.status(400).json({ error: 'Invalid filename.' });
    }
  });

  router.post(
    '/music/send',
    asyncHandler(async (req: Request, res: Response) => {
      const { groupId, track } = req.body ?? {};
      if (!groupId || !track?.title) {
        res.status(400).json({ error: 'groupId and track details are required.' });
        return;
      }
      const group = getOrCreateGroup(String(groupId));
      const dl = await downloadAuthorizedTrackBuffer(track);
      if (!dl.ok || !dl.buffer) {
        res.status(400).json({ error: dl.error || 'Unable to retrieve track.' });
        return;
      }
      musicManager.enqueueOrPlay(group.groupId, group.name, {
        ...track,
        groupId: group.groupId,
        addedAt: Date.now(),
      });
      const sendRes = await whatsappBot.sendTrackToGroup(group.groupId, dl.buffer, track.title);
      if (!sendRes.ok) {
        musicManager.skip(group.groupId);
        broadcastSnapshot();
        res.status(400).json({ error: sendRes.error });
        return;
      }
      logActivity('success', 'music', `Dispatched MP3 "${track.title}" to ${group.name}`, {
        groupId: group.groupId,
        groupName: group.name,
        actor: 'Dashboard Owner',
      });
      broadcastSnapshot();
      res.json({ ok: true });
    })
  );

  router.post('/music/control', (req: Request, res: Response) => {
    const { groupId, action } = req.body ?? {};
    if (!groupId || !['skip', 'stop', 'pause', 'resume'].includes(action)) {
      res.status(400).json({ error: 'Valid groupId and action are required.' });
      return;
    }
    const gid = String(groupId);
    if (action === 'skip') musicManager.skip(gid);
    if (action === 'stop') musicManager.stop(gid);
    if (action === 'pause') musicManager.pause(gid);
    if (action === 'resume') musicManager.resume(gid);
    broadcastSnapshot();
    res.json({ ok: true });
  });

  // ---- Clean Project Folder Download (Owner Auth Required) ----
  router.get('/export/project', (_req: Request, res: Response) => {
    try {
      const { buffer, fileCount } = buildProjectZipBuffer(process.cwd());
      logActivity(
        'info',
        'export',
        `Exported clean project ZIP archive (${fileCount} files; session & secrets excluded).`,
        { actor: 'Dashboard Owner' }
      );
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="groupguide-ai-project.zip"');
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate project archive.',
      });
    }
  });

  return router;
}
