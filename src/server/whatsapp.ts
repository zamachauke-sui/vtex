import fs from 'node:fs';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidGroup,
  jidNormalizedUser,
  useMultiFileAuthState,
  type GroupMetadata,
  type GroupParticipant,
  type proto,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import QRCode from 'qrcode';
import { CONFIG, ensureRuntimeDirectories, hasSavedWhatsAppSession } from './config.ts';
import {
  addWarning,
  getGlobalSettings,
  getOrCreateGroup,
  getRawSetting,
  incrementGroupMessage,
  listGroups,
  resetWarnings,
  setRawSetting,
  updateGroupSettings,
} from './database.ts';
import { dispatchCommand } from './commands.ts';
import { logActivity } from './logger.ts';
import {
  containsUnwantedLink,
  isOwnerJid,
  normalizeDigits,
  recordMessageAndCheckSpam,
} from './permissions.ts';
import type { BotConnectionState, ConnectionPhase, PermissionLevel } from '../shared/types.ts';

type StateListener = (state: BotConnectionState) => void;
type DataListener = () => void;

const silentLogger = pino({ level: 'silent' });

function unwrapMessage(message: proto.IMessage | null | undefined): proto.IMessage | null {
  let current = message ?? null;
  for (let i = 0; i < 4 && current; i++) {
    const inner =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.documentWithCaptionMessage?.message ||
      null;
    if (!inner) break;
    current = inner;
  }
  return current;
}

function extractMessageText(message: proto.IMessage | null | undefined): string {
  const m = unwrapMessage(message);
  if (!m) return '';
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  if (m.documentMessage?.caption) return m.documentMessage.caption;
  return '';
}

function extractLinkSearchText(message: proto.IMessage | null | undefined): string {
  const m = unwrapMessage(message);
  if (!m) return '';
  const parts: string[] = [];
  const base = extractMessageText(m);
  if (base) parts.push(base);
  if (m.extendedTextMessage?.matchedText) parts.push(m.extendedTextMessage.matchedText);
  return parts.join(' ').trim();
}

function getContextInfo(message: proto.IMessage | null | undefined): proto.IContextInfo | null {
  const m = unwrapMessage(message);
  if (!m) return null;
  return (
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    null
  );
}

const GROUP_META_CACHE_TTL_MS = 60_000;
const SYNC_MIN_INTERVAL_MS = 120_000;
const SYNC_RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
const ONLINE_BROADCAST_COOLDOWN_MS = 10 * 60_000;
const ONLINE_BROADCAST_DELAY_MS = 1500;

function buildOnlineStatusMessage(): string {
  return [
    '---------------[vtex]---------------------',
    '',
    'bot status: online 🟢',
    'Owner: melrose (27697727623)',
    'Vice commander: _null_',
    '',
    '> vtex',
  ].join('\n');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === 'function') t.unref();
  });
}

interface CachedGroupEntry {
  data: GroupMetadata;
  adminSet: Set<string>;
  adminCount: number;
  botIsAdmin: boolean;
  fetchedAt: number;
}

class WhatsAppBotService {
  private sock: WASocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private delayedSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private manualStop = false;
  private isStarting = false;
  private pendingPairingPhone: string | null = null;
  private pairingRequestedForSocket = false;
  private pairingResolver: ((result: { ok: boolean; code?: string; error?: string }) => void) | null = null;
  private stateListeners = new Set<StateListener>();
  private dataListeners = new Set<DataListener>();
  private serverStartedAt = Date.now();
  private groupMetaCache = new Map<string, CachedGroupEntry>();
  private inflightGroupMeta = new Map<string, Promise<CachedGroupEntry | null>>();
  private lidToPn = new Map<string, string>();
  private pnToLid = new Map<string, string>();
  private botLid: string | null = null;
  private syncInFlight: Promise<number> | null = null;
  private lastGroupSyncAt = 0;
  private groupSyncBackoffUntil = 0;
  private broadcastGeneration = 0;
  private activeBroadcastGen: number | null = null;
  private lastOnlineBroadcastAt = 0;
  private sessionLoggedOut = false;

  private getLastOnlineBroadcastAt(): number {
    if (this.lastOnlineBroadcastAt > 0) return this.lastOnlineBroadcastAt;
    const saved = Number(getRawSetting('last_online_broadcast_at') || 0);
    if (Number.isFinite(saved) && saved > 0) {
      this.lastOnlineBroadcastAt = saved;
    }
    return this.lastOnlineBroadcastAt;
  }

  private markOnlineBroadcastSent(ts: number): void {
    this.lastOnlineBroadcastAt = ts;
    try {
      setRawSetting('last_online_broadcast_at', String(ts));
    } catch {
      // Non-fatal; in-memory cooldown still applies
    }
  }

  private rememberLidPnPair(lidRaw?: string | null, pnRaw?: string | null): void {
    const lid = lidRaw && lidRaw.includes('@lid') ? jidNormalizedUser(lidRaw) : null;
    const pn =
      pnRaw && (pnRaw.includes('@s.whatsapp.net') || pnRaw.includes('@c.us'))
        ? jidNormalizedUser(pnRaw)
        : null;
    if (!lid || !pn) return;
    const lidDigits = normalizeDigits(lid);
    const pnDigits = normalizeDigits(pn);
    if (!lidDigits || !pnDigits) return;
    this.lidToPn.set(lidDigits, pn);
    this.pnToLid.set(pnDigits, lid);
  }

  private resolveTargetJid(jid: string): string {
    if (!jid) return jid;
    if (jid.includes('@lid')) {
      const mapped = this.lidToPn.get(normalizeDigits(jid));
      if (mapped) return mapped;
    }
    return jid;
  }

  private async resolveSenderCandidates(
    sock: WASocket,
    senderJid: string,
    altJid?: string | null
  ): Promise<string[]> {
    const candidates = new Set<string>();
    if (senderJid) candidates.add(senderJid);
    if (altJid) {
      candidates.add(altJid);
      if (senderJid.includes('@lid') && !altJid.includes('@lid')) {
        this.rememberLidPnPair(senderJid, altJid);
      } else if (!senderJid.includes('@lid') && altJid.includes('@lid')) {
        this.rememberLidPnPair(altJid, senderJid);
      }
    }

    const senderDigits = normalizeDigits(senderJid);
    if (senderJid.includes('@lid')) {
      const cachedPn = this.lidToPn.get(senderDigits);
      if (cachedPn) {
        candidates.add(cachedPn);
      } else {
        const pn = await sock.signalRepository?.lidMapping
          ?.getPNForLID(senderJid)
          .catch(() => null);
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

  private async prefetchOwnerLid(sock: WASocket): Promise<void> {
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
      // Non-fatal; will retry on incoming LID messages
    }
  }

  private getKnownOwnerLid(): string | null {
    const ownerDigits = normalizeDigits(getGlobalSettings().ownerNumber);
    return ownerDigits ? this.pnToLid.get(ownerDigits) ?? null : null;
  }

  private buildCachedGroupEntry(meta: GroupMetadata, botJid: string): CachedGroupEntry {
    const botDigits = normalizeDigits(botJid);
    const botLidDigits = normalizeDigits(this.botLid);
    const adminSet = new Set<string>();
    let botIsAdmin = false;
    for (const p of meta.participants) {
      if (p.lid && p.phoneNumber) {
        this.rememberLidPnPair(p.lid, p.phoneNumber);
      } else if (p.id.includes('@lid') && p.phoneNumber) {
        this.rememberLidPnPair(p.id, p.phoneNumber);
      } else if (p.lid && p.id.includes('@s.whatsapp.net')) {
        this.rememberLidPnPair(p.lid, p.id);
      }

      if (p.admin === 'admin' || p.admin === 'superadmin') {
        const idDigits = normalizeDigits(p.id);
        const pnDigits = normalizeDigits(p.phoneNumber);
        const lidDigits = normalizeDigits(p.lid);
        const mappedPn = idDigits ? normalizeDigits(this.lidToPn.get(idDigits)) : '';
        const mappedLid = pnDigits ? normalizeDigits(this.pnToLid.get(pnDigits)) : '';
        if (idDigits) adminSet.add(idDigits);
        if (pnDigits) adminSet.add(pnDigits);
        if (lidDigits) adminSet.add(lidDigits);
        if (mappedPn) adminSet.add(mappedPn);
        if (mappedLid) adminSet.add(mappedLid);
        const botMappedLid = botDigits ? normalizeDigits(this.pnToLid.get(botDigits)) : '';
        if (
          (botDigits && (idDigits === botDigits || pnDigits === botDigits || mappedPn === botDigits)) ||
          (botLidDigits && (idDigits === botLidDigits || lidDigits === botLidDigits || mappedLid === botLidDigits)) ||
          (botMappedLid && (idDigits === botMappedLid || lidDigits === botMappedLid))
        ) {
          botIsAdmin = true;
        }
      }
    }
    return {
      data: meta,
      adminSet,
      adminCount: meta.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin').length,
      botIsAdmin,
      fetchedAt: Date.now(),
    };
  }

  private storeGroupMeta(meta: GroupMetadata, botJid: string): CachedGroupEntry {
    const entry = this.buildCachedGroupEntry(meta, botJid);
    this.groupMetaCache.set(meta.id, entry);
    return entry;
  }

  private invalidateGroupCache(groupId?: string): void {
    if (groupId) {
      this.groupMetaCache.delete(groupId);
    } else {
      this.groupMetaCache.clear();
    }
  }

  private async getCachedGroupEntry(sock: WASocket, groupId: string): Promise<CachedGroupEntry | null> {
    const cached = this.groupMetaCache.get(groupId);
    if (cached && Date.now() - cached.fetchedAt < GROUP_META_CACHE_TTL_MS) {
      return cached;
    }
    const existing = this.inflightGroupMeta.get(groupId);
    if (existing) return existing;

    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
    const fetchPromise = sock
      .groupMetadata(groupId)
      .then((meta) => {
        const entry = this.storeGroupMeta(meta, botJid);
        getOrCreateGroup(groupId, {
          name: meta.subject || 'WhatsApp Group',
          description: meta.desc || '',
          memberCount: meta.participants.length,
          adminCount: entry.adminCount,
          botIsAdmin: entry.botIsAdmin,
          muted: Boolean(meta.announce),
        });
        return entry;
      })
      .catch(() => cached ?? null)
      .finally(() => {
        this.inflightGroupMeta.delete(groupId);
      });

    this.inflightGroupMeta.set(groupId, fetchPromise);
    return fetchPromise;
  }

  private async forceRefreshGroupEntry(sock: WASocket, groupId: string): Promise<CachedGroupEntry | null> {
    this.invalidateGroupCache(groupId);
    this.inflightGroupMeta.delete(groupId);
    return this.getCachedGroupEntry(sock, groupId);
  }

  private async getCachedRawGroupMetadata(groupId: string): Promise<GroupMetadata | undefined> {
    const cached = this.groupMetaCache.get(groupId);
    if (cached && Date.now() - cached.fetchedAt < GROUP_META_CACHE_TTL_MS) {
      return cached.data;
    }
    if (!this.sock) return cached?.data;
    const entry = await this.getCachedGroupEntry(this.sock, groupId);
    return entry?.data;
  }

  private state: BotConnectionState = {
    status: 'disconnected',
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
    lastRestartAt: null,
  };

  private computeRetryDelayMs(attempt: number): number {
    // First 10 consecutive retries happen strictly every 10 seconds.
    if (attempt <= 10) {
      return 10_000;
    }
    // After 10 consecutive retries, continue retrying with longer progressive delays.
    const extra = attempt - 10;
    const schedule = [30_000, 60_000, 120_000, 300_000];
    return schedule[Math.min(extra - 1, schedule.length - 1)];
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onDataChange(listener: DataListener): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  getState(): BotConnectionState {
    return {
      ...this.state,
      hasSavedSession: hasSavedWhatsAppSession(),
    };
  }

  getServerStartedAt(): number {
    return this.serverStartedAt;
  }

  private emitState(patch?: Partial<BotConnectionState>): void {
    if (patch) {
      this.state = {
        ...this.state,
        ...patch,
        hasSavedSession: hasSavedWhatsAppSession(),
      };
    } else {
      this.state.hasSavedSession = hasSavedWhatsAppSession();
    }
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private emitDataChanged(): void {
    for (const listener of this.dataListeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resolvePairing(result: { ok: boolean; code?: string; error?: string }): void {
    if (this.pairingResolver) {
      const fn = this.pairingResolver;
      this.pairingResolver = null;
      fn(result);
    }
  }

  private getStatusLabel(status: ConnectionPhase): string {
    const map: Record<ConnectionPhase, string> = {
      disconnected: 'Disconnected',
      waiting_for_qr: 'Waiting for QR scan',
      qr_generated: 'QR code generated',
      waiting_for_pairing_code: 'Waiting for pairing code',
      pairing_code_generated: 'Pairing code ready',
      connecting: 'Connecting',
      connected: 'Connected',
      reconnecting: 'Reconnecting',
    };
    return map[status];
  }

  async start(options?: { requestQr?: boolean; pairingPhone?: string | null }): Promise<void> {
    if (this.isStarting) return;
    if (this.state.status === 'connected' && this.sock) return;
    this.manualStop = false;
    this.isStarting = true;
    this.clearReconnectTimer();
    this.pairingRequestedForSocket = false;
    if (options?.pairingPhone !== undefined) {
      this.pendingPairingPhone = options.pairingPhone;
    }

    try {
      ensureRuntimeDirectories();
      const usingPairingCode = Boolean(this.pendingPairingPhone);
      this.emitState({
        status: usingPairingCode
          ? 'waiting_for_pairing_code'
          : options?.requestQr
            ? 'waiting_for_qr'
            : 'connecting',
        botEnabled: true,
        nextRetryAt: null,
        lastError: null,
      });
      logActivity(
        'info',
        'startup',
        usingPairingCode
          ? `Starting WhatsApp bot and requesting pairing code for +${this.pendingPairingPhone}.`
          : hasSavedWhatsAppSession() && !options?.requestQr
            ? 'Starting WhatsApp bot using saved session credentials.'
            : 'Starting WhatsApp bot and preparing QR pairing.'
      );

      const { state: authState, saveCreds } = await useMultiFileAuthState(CONFIG.SESSION_DIR);
      let version: [number, number, number] = [2, 3000, 1015901307];
      try {
        const fetched = await fetchLatestBaileysVersion();
        if (fetched?.version) {
          version = fetched.version;
        }
      } catch {
        // Fallback version when version lookup fails
      }

      const sock = makeWASocket({
        version,
        auth: authState,
        logger: silentLogger,
        printQRInTerminal: false,
        browser: Browsers.ubuntu('GroupGuide AI'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        defaultQueryTimeoutMs: 25000,
        cachedGroupMetadata: (jid) => this.getCachedRawGroupMetadata(jid),
      });

      this.sock = sock;

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
          this.emitState();
        } catch (err) {
          logActivity('error', 'session', `Failed to save session credentials: ${err instanceof Error ? err.message : String(err)}`);
        }
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          if (this.pendingPairingPhone && !this.pairingRequestedForSocket) {
            this.pairingRequestedForSocket = true;
            if (authState.creds.registered) {
              const errMsg =
                'An existing WhatsApp account is already registered. Click "Logout & Clear Session" first before pairing a different number.';
              this.pendingPairingPhone = null;
              this.emitState({ status: 'disconnected', lastError: errMsg });
              logActivity('warn', 'connection', errMsg);
              this.resolvePairing({ ok: false, error: errMsg });
              return;
            }
            try {
              const rawCode = await sock.requestPairingCode(this.pendingPairingPhone);
              const formatted = rawCode.match(/.{1,4}/g)?.join('-') || rawCode;
              this.emitState({
                status: 'pairing_code_generated',
                qrCodeDataUrl: null,
                qrUpdatedAt: null,
                pairingCode: formatted,
                pairingPhone: this.pendingPairingPhone,
                pairingUpdatedAt: Date.now(),
                lastError: null,
              });
              logActivity(
                'info',
                'connection',
                `WhatsApp pairing code generated for +${this.pendingPairingPhone}. Enter it in Linked Devices > Link with phone number.`
              );
              this.resolvePairing({ ok: true, code: formatted });
            } catch (err) {
              const errMsg =
                err instanceof Error ? err.message : 'Failed to request pairing code from WhatsApp.';
              this.emitState({ lastError: errMsg });
              logActivity('error', 'connection', `Pairing code request failed: ${errMsg}`);
              this.resolvePairing({ ok: false, error: errMsg });
            }
            return;
          }

          try {
            const dataUrl = await QRCode.toDataURL(qr, {
              errorCorrectionLevel: 'M',
              width: 320,
              margin: 2,
              color: {
                dark: '#05110B',
                light: '#FFFFFF',
              },
            });
            this.emitState({
              status: 'qr_generated',
              qrCodeDataUrl: dataUrl,
              qrUpdatedAt: Date.now(),
              pairingCode: null,
              pairingUpdatedAt: null,
              lastError: null,
            });
            logActivity('info', 'connection', 'New WhatsApp QR code generated. Scan from Linked Devices.');
          } catch (err) {
            logActivity('error', 'connection', `QR code rendering failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }

        if (connection === 'connecting' && !this.pendingPairingPhone) {
          this.emitState({ status: 'connecting', lastError: null });
        }

        if (connection === 'open') {
          this.sessionLoggedOut = false;
          this.pendingPairingPhone = null;
          this.pairingRequestedForSocket = false;
          const user = sock.user;
          const normalizedId = user?.id ? jidNormalizedUser(user.id) : '';
          this.botLid = user?.lid ? jidNormalizedUser(user.lid) : null;
          if (this.botLid && normalizedId) {
            this.rememberLidPnPair(this.botLid, normalizedId);
          }
          this.emitState({
            status: 'connected',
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
              name: user?.name || 'WhatsApp Linked Account',
            },
          });
          logActivity(
            'success',
            'connection',
            `Connected to WhatsApp as ${user?.name || normalizeDigits(normalizedId)}`
          );
          void this.prefetchOwnerLid(sock);
          if (this.delayedSyncTimer) clearTimeout(this.delayedSyncTimer);
          this.delayedSyncTimer = setTimeout(() => {
            this.delayedSyncTimer = null;
            void this.syncAllGroups(false);
          }, 10_000);
          if (typeof this.delayedSyncTimer.unref === 'function') {
            this.delayedSyncTimer.unref();
          }
          void this.sendOnlineNotifications(sock, normalizedId);
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
          const reasonMsg =
            (lastDisconnect?.error as Error | undefined)?.message || 'Connection closed';
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;

          this.broadcastGeneration += 1;
          if (this.delayedSyncTimer) {
            clearTimeout(this.delayedSyncTimer);
            this.delayedSyncTimer = null;
          }
          this.sock = null;

          // Clear stale pairing phone once credentials are actually registered (not just created on disk).
          if (authState.creds.registered) {
            this.pendingPairingPhone = null;
            this.pairingRequestedForSocket = false;
          }

          // Never automatically delete WhatsApp session credentials.
          if (isLoggedOut) {
            this.sessionLoggedOut = true;
            this.emitState({
              status: 'disconnected',
              qrCodeDataUrl: null,
              account: null,
              connectedAt: null,
              nextRetryAt: null,
              reconnectAttempts: 0,
              lastError:
                'WhatsApp reported this linked device as logged out. Saved session files were kept untouched. Click "Generate QR Code", "Get Pairing Code", or "Logout & Clear Session" to re-link cleanly.',
            });
            logActivity(
              'warn',
              'connection',
              'Linked device reported logged out. Session credentials were NOT deleted automatically.'
            );
            return;
          }

          if (this.manualStop || !getGlobalSettings().autoReconnect) {
            this.emitState({
              status: 'disconnected',
              qrCodeDataUrl: null,
              connectedAt: null,
              nextRetryAt: null,
              lastError: this.manualStop ? null : reasonMsg,
            });
            logActivity('info', 'shutdown', `Disconnected without retry: ${reasonMsg}`);
            return;
          }

          // WhatsApp sends code 515 (restartRequired) immediately after QR/pairing handshake.
          if (isRestartRequired) {
            this.emitState({
              status: 'connecting',
              nextRetryAt: Date.now() + 1000,
              lastError: null,
            });
            logActivity('info', 'connection', 'Pairing accepted — restarting WhatsApp socket to finish login.');
            this.clearReconnectTimer();
            this.reconnectTimer = setTimeout(() => {
              void this.start({ requestQr: false, pairingPhone: null });
            }, 1000);
            return;
          }

          const attempts = this.state.reconnectAttempts + 1;
          const delayMs = this.computeRetryDelayMs(attempts);
          const delaySec = Math.round(delayMs / 1000);
          const nextRetryAt = Date.now() + delayMs;
          const phaseNote =
            attempts <= 10
              ? `retry ${attempts}/10 (every 10s)`
              : `extended retry #${attempts} (every ${delaySec}s)`;

          this.emitState({
            status: 'reconnecting',
            reconnectAttempts: attempts,
            nextRetryAt,
            retryDelaySeconds: delaySec,
            connectedAt: null,
            lastError: `${reasonMsg} — ${phaseNote}, next attempt in ${delaySec}s`,
          });
          logActivity(
            'warn',
            'reconnection',
            `Connection lost (${reasonMsg}). Scheduling ${phaseNote}.`
          );

          this.clearReconnectTimer();
          this.reconnectTimer = setTimeout(() => {
            void this.start();
          }, delayMs);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' && type !== 'append') return;
        const nowSec = Math.floor(Date.now() / 1000);
        const eligible =
          type === 'notify'
            ? messages
            : messages.filter((m) => {
                const ts = Number(m.messageTimestamp || 0);
                // Only allow very recent append messages (e.g. linked-device self-commands),
                // never replay stale offline history on reconnect.
                return ts > 0 && nowSec - ts <= 60;
              });
        if (eligible.length === 0) return;

        const dispatchOne = async (msg: WAMessage): Promise<void> => {
          try {
            await this.handleIncomingMessage(sock, msg);
          } catch (err) {
            logActivity(
              'error',
              'message',
              `Message handling error: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        };

        if (eligible.length === 1) {
          await dispatchOne(eligible[0]);
          return;
        }

        // Group messages by chat JID so different groups run in parallel without blocking each other,
        // while preserving message order within the same group.
        const byChat = new Map<string, WAMessage[]>();
        for (const msg of eligible) {
          const jid = msg.key?.remoteJid || '__unknown__';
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

      sock.ev.on('group-participants.update', async (event) => {
        try {
          this.invalidateGroupCache(event.id);
          await this.handleGroupParticipants(sock, event);
        } catch (err) {
          logActivity(
            'error',
            'group',
            `Participant update error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });

      sock.ev.on('groups.update', (updates) => {
        for (const u of updates) {
          if (!u.id) continue;
          const cached = this.groupMetaCache.get(u.id);
          if (cached) {
            if (u.subject !== undefined) cached.data.subject = u.subject;
            if (u.desc !== undefined) cached.data.desc = u.desc;
            if (u.announce !== undefined) cached.data.announce = u.announce;
            getOrCreateGroup(u.id, {
              name: u.subject,
              description: u.desc,
              muted: u.announce,
            });
          } else {
            this.invalidateGroupCache(u.id);
          }
        }
        this.emitDataChanged();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start WhatsApp socket';
      this.emitState({
        status: 'disconnected',
        lastError: msg,
      });
      this.resolvePairing({ ok: false, error: msg });
      logActivity('error', 'connection', `Start failed: ${msg}`);
    } finally {
      this.isStarting = false;
    }
  }

  async stop(reason = 'Bot stopped by dashboard owner.'): Promise<void> {
    this.manualStop = true;
    this.broadcastGeneration += 1;
    this.clearReconnectTimer();
    if (this.delayedSyncTimer) {
      clearTimeout(this.delayedSyncTimer);
      this.delayedSyncTimer = null;
    }
    this.resolvePairing({ ok: false, error: 'Pairing cancelled because bot stopped.' });
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // Ignore close errors
      }
      this.sock = null;
    }
    this.emitState({
      status: 'disconnected',
      qrCodeDataUrl: null,
      pairingCode: null,
      pairingUpdatedAt: null,
      connectedAt: null,
      nextRetryAt: null,
      botEnabled: false,
      lastError: null,
    });
    logActivity('info', 'shutdown', reason);
  }

  async restart(): Promise<void> {
    this.pendingPairingPhone = null;
    logActivity('info', 'startup', 'Restarting WhatsApp bot using saved session.');
    this.emitState({ lastRestartAt: Date.now(), reconnectAttempts: 0, nextRetryAt: null });
    await this.stop('Bot stopping for scheduled restart.');
    this.manualStop = false;
    await this.start({ requestQr: !hasSavedWhatsAppSession(), pairingPhone: null });
  }

  async requestPairingCode(rawPhone: string): Promise<{ ok: boolean; code?: string; error?: string }> {
    const digits = rawPhone.replace(/[^\d]/g, '');
    if (digits.length < 7 || digits.length > 15) {
      return {
        ok: false,
        error: 'Enter a valid WhatsApp number with country code (7 to 15 digits, e.g. 27821234567).',
      };
    }

    if (this.state.status === 'connected') {
      return {
        ok: false,
        error: 'Already connected. Click "Logout & Clear Session" first to link a different phone.',
      };
    }

    await this.stop('Switching connection method to Pairing Code.');
    if (this.sessionLoggedOut && hasSavedWhatsAppSession()) {
      this.archiveSessionFiles('logged-out');
    }
    this.manualStop = false;
    this.pendingPairingPhone = digits;
    this.pairingRequestedForSocket = false;

    const pairingPromise = new Promise<{ ok: boolean; code?: string; error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pairingResolver) {
          this.pairingResolver = null;
          resolve({
            ok: false,
            error: 'Timed out waiting for WhatsApp to issue a pairing code. Please try again.',
          });
        }
      }, 20_000);
      this.pairingResolver = (res) => {
        clearTimeout(timer);
        resolve(res);
      };
    });

    await this.start({ requestQr: false, pairingPhone: digits });
    return pairingPromise;
  }

  async reconnect(): Promise<void> {
    this.pendingPairingPhone = null;
    logActivity('info', 'reconnection', 'Manual reconnect requested from dashboard.');
    await this.stop('Stopping active socket before manual reconnect.');
    this.manualStop = false;
    await this.start({ requestQr: !hasSavedWhatsAppSession(), pairingPhone: null });
  }

  async generateFreshQr(): Promise<void> {
    this.pendingPairingPhone = null;
    await this.stop('Switching connection method to QR Code.');
    if (this.sessionLoggedOut && hasSavedWhatsAppSession()) {
      this.archiveSessionFiles('logged-out');
    }
    this.manualStop = false;
    await this.start({ requestQr: true, pairingPhone: null });
  }

  private archiveSessionFiles(reason: string): void {
    try {
      if (fs.existsSync(CONFIG.SESSION_DIR)) {
        const backupDir = `${CONFIG.SESSION_DIR}.${reason}-${Date.now()}`;
        fs.renameSync(CONFIG.SESSION_DIR, backupDir);
        logActivity('info', 'session', `Backed up old ${reason} session before starting fresh pairing.`);
      }
      fs.mkdirSync(CONFIG.SESSION_DIR, { recursive: true, mode: 0o700 });
      this.sessionLoggedOut = false;
    } catch (err) {
      logActivity('error', 'session', `Could not archive session dir: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private clearSessionFiles(): void {
    try {
      if (fs.existsSync(CONFIG.SESSION_DIR)) {
        fs.rmSync(CONFIG.SESSION_DIR, { recursive: true, force: true });
      }
      fs.mkdirSync(CONFIG.SESSION_DIR, { recursive: true, mode: 0o700 });
      this.sessionLoggedOut = false;
    } catch (err) {
      logActivity('error', 'session', `Could not clear session dir: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async logout(): Promise<void> {
    this.manualStop = true;
    this.broadcastGeneration += 1;
    this.pendingPairingPhone = null;
    this.clearReconnectTimer();
    if (this.delayedSyncTimer) {
      clearTimeout(this.delayedSyncTimer);
      this.delayedSyncTimer = null;
    }
    this.resolvePairing({ ok: false, error: 'Pairing cancelled during logout.' });
    if (this.sock) {
      const sock = this.sock;
      this.sock = null;
      try {
        await Promise.race([sock.logout(), sleep(4000)]);
      } catch {
        // Fallback to closing socket below
      }
      try {
        sock.end(undefined);
      } catch {
        // Ignore close errors
      }
    }
    this.botLid = null;
    this.lidToPn.clear();
    this.pnToLid.clear();
    this.groupMetaCache.clear();
    this.clearSessionFiles();
    this.emitState({
      status: 'disconnected',
      qrCodeDataUrl: null,
      qrUpdatedAt: null,
      pairingCode: null,
      pairingPhone: null,
      pairingUpdatedAt: null,
      account: null,
      connectedAt: null,
      nextRetryAt: null,
      reconnectAttempts: 0,
      lastError: null,
    });
    logActivity('info', 'connection', 'Logged out of WhatsApp and removed saved session.');
  }

  async syncAllGroups(force = true): Promise<number> {
    if (!this.sock || this.state.status !== 'connected') return 0;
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
        const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
        const entries = Object.values(all);
        for (const meta of entries) {
          const entry = this.storeGroupMeta(meta, botJid);
          getOrCreateGroup(meta.id, {
            name: meta.subject || 'WhatsApp Group',
            description: meta.desc || '',
            memberCount: meta.participants.length,
            adminCount: entry.adminCount,
            botIsAdmin: entry.botIsAdmin,
            muted: Boolean(meta.announce),
          });
        }
        this.lastGroupSyncAt = Date.now();
        this.groupSyncBackoffUntil = 0;
        this.emitDataChanged();
        return entries.length;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('rate-overlimit')) {
          this.groupSyncBackoffUntil = Date.now() + SYNC_RATE_LIMIT_BACKOFF_MS;
          if (force) {
            logActivity(
              'warn',
              'group',
              'WhatsApp temporarily rate-limited full group sync. Groups will still sync automatically as messages arrive.'
            );
          }
        } else {
          logActivity('warn', 'group', `Group sync skipped: ${msg}`);
        }
        return 0;
      } finally {
        this.syncInFlight = null;
      }
    })();

    this.syncInFlight = run;
    return run;
  }

  private collectWritableGroupTargets(): Array<{ id: string; skip: boolean }> {
    const groups = listGroups();
    const targetsMap = new Map<string, { id: string; skip: boolean }>();
    for (const g of groups) {
      if (!isJidGroup(g.groupId)) continue;
      targetsMap.set(g.groupId, {
        id: g.groupId,
        skip: Boolean(g.muted && !g.botIsAdmin),
      });
    }
    for (const [gid, cached] of this.groupMetaCache.entries()) {
      if (!isJidGroup(gid)) continue;
      if (!targetsMap.has(gid)) {
        targetsMap.set(gid, {
          id: gid,
          skip: Boolean(cached.data.announce && !cached.botIsAdmin),
        });
      }
    }
    return Array.from(targetsMap.values()).filter((t) => !t.skip);
  }

  broadcastOnlineStatus(): { ok: boolean; targetCount: number; error?: string } {
    if (!this.sock || this.state.status !== 'connected') {
      return { ok: false, targetCount: 0, error: 'WhatsApp bot is not connected.' };
    }
    if (this.activeBroadcastGen !== null && this.activeBroadcastGen === this.broadcastGeneration) {
      return { ok: false, targetCount: 0, error: 'An online broadcast is already in progress.' };
    }
    const targetCount = this.collectWritableGroupTargets().length;
    const pairedJid = this.state.account?.id || '';
    void this.sendOnlineNotifications(this.sock, pairedJid, { force: true });
    return { ok: true, targetCount };
  }

  private async sendOnlineNotifications(
    sock: WASocket,
    pairedJid: string,
    options?: { force?: boolean }
  ): Promise<void> {
    const gen = ++this.broadcastGeneration;
    this.activeBroadcastGen = gen;
    const text = buildOnlineStatusMessage();
    const force = Boolean(options?.force);

    try {
      // 1. Immediately notify the paired WhatsApp account via DM.
      if (pairedJid) {
        try {
          await sock.sendMessage(pairedJid, { text });
          logActivity(
            'success',
            'connection',
            `Sent online status notification to paired account (+${normalizeDigits(pairedJid)}).`
          );
        } catch (err) {
          logActivity(
            'warn',
            'connection',
            `Could not notify paired account: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== 'connected') {
        return;
      }

      // 2. Broadcast to all groups with cooldown & gentle pacing to respect WhatsApp rate limits.
      const now = Date.now();
      const lastSentAt = this.getLastOnlineBroadcastAt();
      if (!force && lastSentAt > 0 && now - lastSentAt < ONLINE_BROADCAST_COOLDOWN_MS) {
        logActivity(
          'info',
          'connection',
          'Skipped repeat group online broadcast (cooldown active after recent connect).'
        );
        return;
      }

      let targets = this.collectWritableGroupTargets();
      if (listGroups().length === 0) {
        // On a brand-new database, give WhatsApp a moment and sync participating groups once.
        await sleep(force ? 500 : 3000);
        if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== 'connected') {
          return;
        }
        await this.syncAllGroups(false);
        targets = this.collectWritableGroupTargets();
      }

      if (targets.length === 0) {
        logActivity('info', 'connection', 'No writable groups available for online broadcast.');
        return;
      }

      this.markOnlineBroadcastSent(Date.now());
      logActivity(
        'info',
        'connection',
        `Starting ${force ? 'manual ' : ''}online status broadcast to ${targets.length} group(s) (paced safely).`
      );

      let sent = 0;
      let failed = 0;
      let consecutiveRateLimits = 0;

      for (let i = 0; i < targets.length; i++) {
        if (this.broadcastGeneration !== gen || this.sock !== sock || this.state.status !== 'connected') {
          logActivity(
            'info',
            'connection',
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
          if (msg.toLowerCase().includes('rate-overlimit')) {
            consecutiveRateLimits += 1;
            if (consecutiveRateLimits >= 2) {
              logActivity(
                'warn',
                'connection',
                `Online broadcast paused early at ${sent}/${targets.length} group(s) due to WhatsApp rate-overlimit.`
              );
              return;
            }
            await sleep(15_000);
          }
        }

        if (i < targets.length - 1) {
          await sleep(ONLINE_BROADCAST_DELAY_MS);
        }
      }

      logActivity(
        'success',
        'connection',
        `Online status broadcast complete: sent to ${sent}/${targets.length} group(s)${
          failed > 0 ? ` (${failed} skipped/failed)` : ''
        }.`
      );
    } finally {
      if (this.activeBroadcastGen === gen) {
        this.activeBroadcastGen = null;
      }
    }
  }

  async sendGroupAnnouncement(groupId: string, text: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.sock || this.state.status !== 'connected') {
      return { ok: false, error: 'WhatsApp bot is not connected.' };
    }
    try {
      const cached = await this.getCachedGroupEntry(this.sock, groupId);
      const meta = cached?.data ?? (await this.sock.groupMetadata(groupId));
      const mentions = meta.participants.map((p) => p.id);
      await this.sock.sendMessage(groupId, {
        text: `*GROUP ANNOUNCEMENT*\n\n${text.trim()}\n\n— ${getGlobalSettings().botName}`,
        mentions,
      });
      logActivity('info', 'utility', `Dashboard announcement sent to ${meta.subject}`, {
        groupId,
        groupName: meta.subject,
        actor: 'Dashboard Owner',
      });
      this.emitDataChanged();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to send announcement.' };
    }
  }

  async setGroupMuted(groupId: string, muted: boolean): Promise<{ ok: boolean; error?: string }> {
    if (!this.sock || this.state.status !== 'connected') {
      updateGroupSettings(groupId, { muted });
      this.emitDataChanged();
      return { ok: true };
    }
    try {
      await this.sock.groupSettingUpdate(groupId, muted ? 'announcement' : 'not_announcement');
      this.invalidateGroupCache(groupId);
      updateGroupSettings(groupId, { muted });
      logActivity('info', 'moderation', `Dashboard ${muted ? 'muted' : 'unmuted'} group`, {
        groupId,
        actor: 'Dashboard Owner',
      });
      this.emitDataChanged();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Bot needs admin rights to change group mute state.',
      };
    }
  }

  async sendTrackToGroup(groupId: string, buffer: Buffer, title: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.sock || this.state.status !== 'connected') {
      return { ok: false, error: 'WhatsApp bot is not connected.' };
    }
    try {
      await this.sock.sendMessage(groupId, {
        audio: buffer,
        mimetype: 'audio/mpeg',
        ptt: false,
        fileName: `${title.replace(/[^\w\s-]/g, '').slice(0, 60) || 'track'}.mp3`,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to send MP3 to group.' };
    }
  }

  private async handleGroupParticipants(
    sock: WASocket,
    event: { id: string; participants: Array<string | GroupParticipant>; action: string }
  ): Promise<void> {
    if (!isJidGroup(event.id)) return;
    const participantIds = event.participants
      .map((p) => (typeof p === 'string' ? p : p.id))
      .filter(Boolean);
    if (participantIds.length === 0) return;

    const tagFor = (p: string | GroupParticipant): string => {
      if (typeof p !== 'string' && p.phoneNumber) {
        return `@${normalizeDigits(p.phoneNumber)}`;
      }
      const id = typeof p === 'string' ? p : p.id;
      return `@${normalizeDigits(this.resolveTargetJid(id))}`;
    };

    const entry = await this.getCachedGroupEntry(sock, event.id);
    const meta = entry?.data ?? null;
    const groupSettings = getOrCreateGroup(event.id, meta ? {
      name: meta.subject,
      description: meta.desc || '',
      memberCount: meta.participants.length,
      adminCount: entry?.adminCount ?? 0,
      muted: Boolean(meta.announce),
    } : undefined);

    const botDigits = normalizeDigits(sock.user?.id);
    const botLidDigits = normalizeDigits(this.botLid);
    const botWasRemoved =
      event.action === 'remove' &&
      event.participants.some((p) => {
        const id = typeof p === 'string' ? p : p.id;
        const pn = typeof p === 'string' ? '' : p.phoneNumber || '';
        const d1 = normalizeDigits(id);
        const d2 = normalizeDigits(pn);
        return (
          (botDigits && (d1 === botDigits || d2 === botDigits)) ||
          (botLidDigits && (d1 === botLidDigits || d2 === botLidDigits))
        );
      });
    const cannotPost =
      botWasRemoved ||
      (meta ? Boolean(meta.announce && !entry?.botIsAdmin) : Boolean(groupSettings.muted && !groupSettings.botIsAdmin));

    if (cannotPost) {
      this.emitDataChanged();
      return;
    }

    const sendSafely = async (text: string, logMsg: string): Promise<void> => {
      try {
        await sock.sendMessage(event.id, { text, mentions: participantIds });
        logActivity('info', 'group', logMsg, {
          groupId: event.id,
          groupName: groupSettings.name,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const lower = msg.toLowerCase();
        if (lower.includes('forbidden') || lower.includes('not-authorized') || lower.includes('item-not-found')) {
          this.invalidateGroupCache(event.id);
          logActivity('warn', 'group', `Skipped participant notice in ${groupSettings.name}: ${msg}`, {
            groupId: event.id,
            groupName: groupSettings.name,
          });
          return;
        }
        throw err;
      }
    };

    if (event.action === 'add' && groupSettings.welcomeEnabled) {
      const tags = event.participants.map(tagFor).join(', ');
      const text = groupSettings.welcomeMessage
        .replace(/\{group\}/gi, groupSettings.name)
        .replace(/\{user\}/gi, tags);
      await sendSafely(text, `Welcomed ${participantIds.length} new member(s)`);
    }

    if (event.action === 'remove' && groupSettings.goodbyeEnabled) {
      const tags = event.participants.map(tagFor).join(', ');
      const text = groupSettings.goodbyeMessage
        .replace(/\{group\}/gi, groupSettings.name)
        .replace(/\{user\}/gi, tags);
      await sendSafely(text, `Sent goodbye for ${participantIds.length} member(s)`);
    }
    this.emitDataChanged();
  }

  private async handleIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    if (!msg.message || !msg.key?.remoteJid) return;
    const remoteJid = msg.key.remoteJid;
    if (remoteJid === 'status@broadcast') return;

    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
    const isGroup = Boolean(isJidGroup(remoteJid));
    const senderJid = isGroup
      ? msg.key.participant || ''
      : msg.key.fromMe
        ? botJid
        : remoteJid;
    if (!senderJid) return;

    const altJid = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;

    // Ignore bot's own non-command messages to prevent loops
    const text = extractMessageText(msg.message).trim();
    const settings = getGlobalSettings();
    const isCommand = text.startsWith(settings.prefix);
    if (msg.key.fromMe && !isCommand) return;

    // Fast path: skip LID lookup for regular non-command DM messages
    let senderCandidates = [senderJid];
    if (altJid) {
      senderCandidates.push(altJid);
      if (senderJid.includes('@lid') && !altJid.includes('@lid')) {
        this.rememberLidPnPair(senderJid, altJid);
      } else if (!senderJid.includes('@lid') && altJid.includes('@lid')) {
        this.rememberLidPnPair(altJid, senderJid);
      }
    }

    let groupName = 'Direct Message';
    let groupDescription = '';
    let participants: GroupParticipant[] = [];
    let botIsAdmin = false;
    let senderIsAdmin = false;
    let cachedGroupEntry: CachedGroupEntry | null = null;

    if (isGroup) {
      incrementGroupMessage(remoteJid);
      cachedGroupEntry = await this.getCachedGroupEntry(sock, remoteJid);
      if (cachedGroupEntry) {
        groupName = cachedGroupEntry.data.subject || 'WhatsApp Group';
        groupDescription = cachedGroupEntry.data.desc || '';
        participants = cachedGroupEntry.data.participants;
        botIsAdmin = cachedGroupEntry.botIsAdmin;
        senderIsAdmin = senderCandidates.some((c) => cachedGroupEntry!.adminSet.has(normalizeDigits(c)));
      }
    }

    const linkSearchText = isGroup ? extractLinkSearchText(msg.message) : '';

    // Resolve full LID <-> PN mapping when checking commands or moderation permissions
    if (isCommand || (isGroup && !senderIsAdmin && linkSearchText)) {
      senderCandidates = await this.resolveSenderCandidates(sock, senderJid, altJid);
      if (cachedGroupEntry && !senderIsAdmin) {
        senderIsAdmin = senderCandidates.some((c) => cachedGroupEntry!.adminSet.has(normalizeDigits(c)));
      }
      if (isCommand && !this.getKnownOwnerLid()) {
        await this.prefetchOwnerLid(sock);
      }
    }

    const ownerLid = this.getKnownOwnerLid();
    const userLevel: PermissionLevel =
      isOwnerJid(senderJid, botJid, {
        senderCandidates,
        botLid: this.botLid,
        ownerLid,
      }) || msg.key.fromMe
        ? 'owner'
        : senderIsAdmin
          ? 'admin'
          : 'member';

    const resolvedSenderJid = this.resolveTargetJid(senderJid);
    const senderDigitsDisplay = normalizeDigits(resolvedSenderJid) || normalizeDigits(senderJid);

    // Passive anti-link / anti-spam moderation in groups for non-admin members
    if (isGroup && userLevel === 'member' && linkSearchText) {
      const groupCfg = getOrCreateGroup(remoteJid);
      if (groupCfg.antilinkEnabled && containsUnwantedLink(linkSearchText)) {
        if (!botIsAdmin) {
          const refreshed = await this.forceRefreshGroupEntry(sock, remoteJid);
          if (refreshed) {
            cachedGroupEntry = refreshed;
            botIsAdmin = refreshed.botIsAdmin;
            participants = refreshed.data.participants;
            senderIsAdmin = senderCandidates.some((c) => refreshed.adminSet.has(normalizeDigits(c)));
            if (senderIsAdmin) {
              // Sender is actually a group admin; exempt from anti-link
              return;
            }
          }
        }
        let deleted = false;
        if (botIsAdmin && msg.key.id) {
          try {
            await sock.sendMessage(remoteJid, {
              delete: {
                remoteJid,
                fromMe: false,
                id: msg.key.id,
                participant: msg.key.participant || senderJid,
              },
            });
            deleted = true;
          } catch (err) {
            logActivity(
              'warn',
              'moderation',
              `Anti-link failed to delete message in ${groupName}: ${err instanceof Error ? err.message : String(err)}`,
              { groupId: remoteJid, groupName, actor: settings.botName }
            );
          }
        } else if (!botIsAdmin) {
          logActivity(
            'warn',
            'moderation',
            `Anti-link detected link from ${senderDigitsDisplay} in ${groupName}, but bot is not Group Admin so message could not be deleted.`,
            { groupId: remoteJid, groupName, actor: settings.botName }
          );
        }
        const { totalCount } = addWarning({
          groupId: remoteJid,
          groupName,
          userId: resolvedSenderJid,
          userPhone: senderDigitsDisplay,
          userName: msg.pushName || `@${senderDigitsDisplay}`,
          reason: 'Unwanted link (anti-link)',
          issuedBy: settings.botName,
        });
        logActivity(
          'warn',
          'moderation',
          `Anti-link ${deleted ? 'deleted link and ' : ''}warned ${senderDigitsDisplay} (${totalCount}/${settings.maxWarnings})`,
          { groupId: remoteJid, groupName, actor: settings.botName }
        );
        await sock
          .sendMessage(remoteJid, {
            text: `@${senderDigitsDisplay}, links are not allowed in this group. Warning ${totalCount}/${settings.maxWarnings}.`,
            mentions: [senderJid],
          })
          .catch(() => undefined);
        if (totalCount >= settings.maxWarnings && botIsAdmin) {
          await sock.groupParticipantsUpdate(remoteJid, [senderJid], 'remove').catch(() => undefined);
          resetWarnings(remoteJid, resolvedSenderJid);
        }
        this.emitDataChanged();
        return;
      }

      if (groupCfg.antispamEnabled && recordMessageAndCheckSpam(remoteJid, resolvedSenderJid)) {
        if (botIsAdmin && msg.key.id) {
          await sock.sendMessage(remoteJid, { delete: msg.key }).catch(() => undefined);
        }
        const { totalCount } = addWarning({
          groupId: remoteJid,
          groupName,
          userId: resolvedSenderJid,
          userPhone: senderDigitsDisplay,
          userName: msg.pushName || `@${senderDigitsDisplay}`,
          reason: 'Message spam detected (anti-spam)',
          issuedBy: settings.botName,
        });
        await sock
          .sendMessage(remoteJid, {
            text: `@${senderDigitsDisplay}, please slow down. Anti-spam warning ${totalCount}/${settings.maxWarnings}.`,
            mentions: [senderJid],
          })
          .catch(() => undefined);
        if (totalCount >= settings.maxWarnings && botIsAdmin) {
          await sock.groupParticipantsUpdate(remoteJid, [senderJid], 'remove').catch(() => undefined);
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
      resolveTargetJid: (jid: string) => this.resolveTargetJid(jid),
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
      refreshGroupMeta: isGroup
        ? async () => {
            const refreshed = await this.forceRefreshGroupEntry(sock, remoteJid);
            return {
              botIsAdmin: refreshed?.botIsAdmin ?? false,
              participants: refreshed?.data.participants ?? participants,
            };
          }
        : undefined,
      getConnectionStatusText: () => this.getStatusLabel(this.state.status),
      onDataChanged: () => this.emitDataChanged(),
    });

    if (
      isGroup &&
      (commandName === 'kick' ||
        commandName === 'promote' ||
        commandName === 'demote' ||
        commandName === 'mute' ||
        commandName === 'unmute')
    ) {
      this.invalidateGroupCache(remoteJid);
    }
  }
}

export const whatsappBot = new WhatsAppBotService();
