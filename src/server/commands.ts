import crypto from 'node:crypto';
import type { proto, WAMessage, WASocket } from '@whiskeysockets/baileys';
import {
  addReport,
  addWarning,
  claimCasinoDaily,
  getCasinoLeaderboard,
  getCommandUsageMap,
  getGlobalSettings,
  getOrCreateCasinoWallet,
  getOrCreateGroup,
  getUserWarnings,
  incrementCommandUsage,
  recordCasinoRound,
  resetWarnings,
  transferCasinoCoins,
  updateGroupSettings,
} from './database.ts';
import { logActivity } from './logger.ts';
import {
  downloadAuthorizedTrackBuffer,
  formatDuration,
  musicManager,
  searchLegalMusic,
} from './music.ts';
import {
  checkCommandCooldown,
  hasRequiredPermission,
  isOwnerJid,
  normalizeDigits,
} from './permissions.ts';
import type {
  CommandCategory,
  CommandDefinition,
  PermissionLevel,
} from '../shared/types.ts';

interface GroupParticipantLike {
  id: string;
  lid?: string;
  phoneNumber?: string;
  admin?: string | null;
}

export interface CommandContext {
  sock: WASocket;
  msg: WAMessage;
  groupId: string;
  isGroup: boolean;
  senderJid: string;
  senderName: string;
  botJid: string;
  botLid?: string | null;
  ownerLid?: string | null;
  resolveTargetJid?: (jid: string) => string;
  text: string;
  prefix: string;
  commandName: string;
  args: string[];
  rawArgs: string;
  mentionedJids: string[];
  quotedMsg: proto.IContextInfo | null;
  groupName: string;
  groupDescription: string;
  participants: GroupParticipantLike[];
  userLevel: PermissionLevel;
  botIsAdmin: boolean;
  refreshGroupMeta?: () => Promise<{ botIsAdmin: boolean; participants: GroupParticipantLike[] }>;
  getConnectionStatusText: () => string;
  onDataChanged: () => void;
}

interface InternalCommandSpec {
  name: string;
  aliases?: string[];
  category: CommandCategory;
  usage: string;
  description: string;
  permission: PermissionLevel;
  requiresBotAdmin?: boolean;
  execute: (ctx: CommandContext) => Promise<void>;
}

function getTargetJid(ctx: CommandContext): string | null {
  if (ctx.mentionedJids.length > 0) return ctx.mentionedJids[0];
  if (ctx.quotedMsg?.participant) return ctx.quotedMsg.participant;
  if (ctx.args[0]) {
    const digits = ctx.args[0].replace(/[^\d]/g, '');
    if (digits.length >= 7 && digits.length <= 16) {
      return `${digits}@s.whatsapp.net`;
    }
  }
  return null;
}

function findParticipant(participants: GroupParticipantLike[], targetJid: string): GroupParticipantLike | undefined {
  const targetDigits = normalizeDigits(targetJid);
  if (!targetDigits) return undefined;
  return participants.find(
    (p) =>
      normalizeDigits(p.id) === targetDigits ||
      (p.phoneNumber ? normalizeDigits(p.phoneNumber) === targetDigits : false) ||
      (p.lid ? normalizeDigits(p.lid) === targetDigits : false)
  );
}

function isProtectedBotOrOwner(ctx: CommandContext, target: string): boolean {
  const resolved = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
  const participant = findParticipant(ctx.participants, target);
  const candidates = [target, resolved, participant?.id, participant?.phoneNumber, participant?.lid];
  return isOwnerJid(resolved, ctx.botJid, {
    senderCandidates: candidates,
    botLid: ctx.botLid,
    ownerLid: ctx.ownerLid,
  });
}

function displayTag(jid: string): string {
  return `@${normalizeDigits(jid)}`;
}

function displayParticipantTag(ctx: CommandContext, p: GroupParticipantLike): string {
  const resolved = p.phoneNumber || (ctx.resolveTargetJid ? ctx.resolveTargetJid(p.id) : p.id);
  return displayTag(resolved);
}

async function reply(ctx: CommandContext, text: string, mentions?: string[]): Promise<void> {
  await ctx.sock.sendMessage(
    ctx.groupId,
    {
      text,
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
    },
    { quoted: ctx.msg }
  );
}

function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}

function requireGroup(ctx: CommandContext): boolean {
  if (!ctx.isGroup) {
    void reply(ctx, 'This command can only be used inside a WhatsApp group.');
    return false;
  }
  return true;
}

function requireBotAdmin(ctx: CommandContext): boolean {
  if (!ctx.botIsAdmin) {
    void reply(
      ctx,
      'I need to be promoted to Group Admin before I can perform this action.'
    );
    return false;
  }
  return true;
}

const serverBootMs = Date.now();

const CASINO_MIN_BET = 10;
const CASINO_MAX_BET = 100_000;
const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '💎', '7️⃣'] as const;
const ROULETTE_RED = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

function formatCoins(n: number): string {
  return `${Math.floor(n).toLocaleString()} coins`;
}

function parseCasinoBet(
  raw: string | undefined,
  balance: number
): { ok: true; bet: number } | { ok: false; error: string } {
  const token = (raw || '').trim().toLowerCase();
  if (!token) {
    return { ok: false, error: `Please enter a bet amount (min ${CASINO_MIN_BET} or "all").` };
  }
  const bet = token === 'all' ? Math.min(balance, CASINO_MAX_BET) : Number(token);
  if (!Number.isInteger(bet) || bet < CASINO_MIN_BET) {
    return { ok: false, error: `Minimum bet is ${CASINO_MIN_BET} virtual coins (whole numbers only).` };
  }
  if (bet > CASINO_MAX_BET) {
    return { ok: false, error: `Maximum bet is ${CASINO_MAX_BET.toLocaleString()} virtual coins.` };
  }
  if (bet > balance) {
    return {
      ok: false,
      error: `Not enough virtual coins. Your balance is ${formatCoins(balance)}.`,
    };
  }
  return { ok: true, bet };
}

function buildVerticalCommandMenu(prefix: string): string {
  const botName = getGlobalSettings().botName;
  const lines = COMMAND_SPECS.map((c) => {
    const aliasText = c.aliases?.length
      ? ` (${c.aliases.map((a) => `${prefix}${a}`).join(', ')})`
      : '';
    return `${prefix}${c.name}${aliasText} - ${c.description}`;
  });
  return [
    `------------${botName}------------------`,
    '',
    ...lines,
    '',
    '> built by melrose',
  ].join('\n');
}

function buildVtexMenu(prefix: string): string {
  const botName = getGlobalSettings().botName.toUpperCase();
  const p = prefix;
  return [
    `🤖 ${botName} `,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '🟢 *Status:* Online',
    `⚡ *Prefix:* ${p}`,
    '🎵 *Music:* Available',
    '🛡️ *Moderation:* Active',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '📌 *GENERAL COMMANDS*',
    `│ ${p}help`,
    `│ ${p}ping`,
    `│ ${p}info`,
    `│ ${p}groupinfo`,
    `│ ${p}rules`,
    `│ ${p}admins`,
    `│ ${p}members`,
    `│ ${p}owner`,
    `│ ${p}about`,
    '',
    '🛡️ *MODERATION COMMANDS*',
    `│ ${p}warn @user`,
    `│ ${p}warnings @user`,
    `│ ${p}resetwarn @user`,
    `│ ${p}kick @user`,
    `│ ${p}promote @user`,
    `│ ${p}demote @user`,
    `│ ${p}tagall`,
    `│ ${p}mute`,
    `│ ${p}unmute`,
    `│ ${p}delete`,
    '',
    '🎵 *MUSIC COMMANDS*',
    `│ ${p}play [song name]`,
    `│ ${p}skip`,
    `│ ${p}stop`,
    `│ ${p}queue`,
    `│ ${p}nowplaying`,
    `│ ${p}pause`,
    `│ ${p}resume`,
    '',
    '⚙️ *UTILITY COMMANDS*',
    `│ ${p}poll`,
    `│ ${p}announce`,
    `│ ${p}welcome on/off`,
    `│ ${p}goodbye on/off`,
    `│ ${p}antispam on/off`,
    `│ ${p}antilink on/off`,
    `│ ${p}setrules`,
    `│ ${p}report @user`,
    `│ ${p}groupstats`,
    `│ ${p}botstatus`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '💡 *HOW TO USE*',
    '',
    'Example:',
    `${p}play Faded`,
    '',
    'Example:',
    `${p}warn @member`,
    '',
    `📖 Type ${p}help for more information.`,
    '',
    "🤖 *Powered by 'da goat'*",
    '━━━━━━━━━━━━━━━━━━',
  ].join('\n');
}

const COMMAND_SPECS: InternalCommandSpec[] = [
  // ==================== GENERAL COMMANDS (1-10) ====================
  {
    name: 'help',
    category: 'general',
    usage: '!help',
    description: 'Display all available commands.',
    permission: 'admin',
    execute: async (ctx) => {
      await reply(ctx, buildVerticalCommandMenu(ctx.prefix));
    },
  },
  {
    name: 'menu',
    category: 'general',
    usage: '!menu',
    description: 'Display all commands.',
    permission: 'admin',
    execute: async (ctx) => {
      await reply(ctx, buildVtexMenu(ctx.prefix));
    },
  },
  {
    name: 'ping',
    category: 'general',
    usage: '!ping',
    description: 'Check if the bot is online and measure response time.',
    permission: 'admin',
    execute: async (ctx) => {
      const start = Date.now();
      await ctx.sock.sendMessage(
        ctx.groupId,
        { text: `Pong! Bot is online.\nResponse time: ${Date.now() - start} ms\nUptime: ${formatUptime(Date.now() - serverBootMs)}` },
        { quoted: ctx.msg }
      );
    },
  },
  {
    name: 'info',
    category: 'general',
    usage: '!info',
    description: 'Show bot information and configuration summary.',
    permission: 'admin',
    execute: async (ctx) => {
      const s = getGlobalSettings();
      await reply(
        ctx,
        [
          `*${s.botName} — Information*`,
          `Owner: ${s.ownerName}`,
          `Prefix: ${s.prefix}`,
          `Total Commands: ${COMMAND_SPECS.length}`,
          `Max Warnings: ${s.maxWarnings}`,
          `Max Audio Size: ${s.maxAudioSizeMb} MB`,
          `Uptime: ${formatUptime(Date.now() - serverBootMs)}`,
        ].join('\n')
      );
    },
  },
  {
    name: 'groupinfo',
    category: 'general',
    usage: '!groupinfo',
    description: 'Display current WhatsApp group details and settings.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      const admins = ctx.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
      await reply(
        ctx,
        [
          `*${ctx.groupName}*`,
          ctx.groupDescription ? `Description: ${ctx.groupDescription.slice(0, 300)}` : 'Description: None',
          `Members: ${ctx.participants.length}`,
          `Admins: ${admins.length}`,
          `Bot Admin: ${ctx.botIsAdmin ? 'Yes' : 'No'}`,
          `Welcome: ${g.welcomeEnabled ? 'On' : 'Off'} | Goodbye: ${g.goodbyeEnabled ? 'On' : 'Off'}`,
          `Anti-Spam: ${g.antispamEnabled ? 'On' : 'Off'} | Anti-Link: ${g.antilinkEnabled ? 'On' : 'Off'}`,
          `Chat Lock: ${g.muted ? 'Muted (Admins only)' : 'Open'}`,
        ].join('\n')
      );
    },
  },
  {
    name: 'rules',
    category: 'general',
    usage: '!rules',
    description: 'Display the custom rules configured for this group.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      await reply(ctx, `*Rules — ${ctx.groupName}*\n\n${g.rules}`);
    },
  },
  {
    name: 'admins',
    category: 'general',
    usage: '!admins',
    description: 'List all group administrators.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const admins = ctx.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
      if (admins.length === 0) {
        await reply(ctx, 'No group admins found.');
        return;
      }
      const list = admins.map(
        (a, i) => `${i + 1}. ${displayParticipantTag(ctx, a)}${a.admin === 'superadmin' ? ' (Creator)' : ''}`
      );
      await reply(
        ctx,
        `*Group Administrators (${admins.length})*\n\n${list.join('\n')}`,
        admins.map((a) => a.id)
      );
    },
  },
  {
    name: 'members',
    category: 'general',
    usage: '!members',
    description: 'Show the total group member count.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const adminCount = ctx.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin').length;
      await reply(
        ctx,
        `*${ctx.groupName} — Members*\nTotal Members: ${ctx.participants.length}\nAdmins: ${adminCount}\nRegular Members: ${Math.max(0, ctx.participants.length - adminCount)}`
      );
    },
  },
  {
    name: 'owner',
    category: 'general',
    usage: '!owner',
    description: 'Show bot owner contact information.',
    permission: 'admin',
    execute: async (ctx) => {
      const s = getGlobalSettings();
      const lines = [`*Bot Owner*`, `Name: ${s.ownerName}`];
      if (s.ownerNumber) {
        lines.push(`WhatsApp: +${s.ownerNumber}`);
      } else {
        lines.push(`WhatsApp: Linked device account`);
      }
      await reply(ctx, lines.join('\n'));
    },
  },
  {
    name: 'about',
    category: 'general',
    usage: '!about',
    description: 'Explain what GroupGuide AI does.',
    permission: 'admin',
    execute: async (ctx) => {
      const s = getGlobalSettings();
      await reply(
        ctx,
        `*About ${s.botName}*\n\nI help WhatsApp group admins manage communities cleanly with automated rules, welcome and goodbye messages, warnings, anti-spam and anti-link moderation, polls, announcements, activity statistics, and authorized MP3 audio playback.\n\nUse *${ctx.prefix}menu* to explore commands.`
      );
    },
  },

  // ==================== MODERATION COMMANDS (11-20) ====================
  {
    name: 'warn',
    category: 'moderation',
    usage: '!warn @user [reason]',
    description: 'Issue a warning to a group member and auto-kick if max warnings is reached.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}warn @user [reason]`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, 'Cannot warn the bot or the bot owner.');
        return;
      }
      const reason =
        ctx.rawArgs
          .replace(/@\d+/g, '')
          .trim() || 'Rule violation';
      const settings = getGlobalSettings();
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      const { totalCount } = addWarning({
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        userId: canonicalTarget,
        userPhone: normalizeDigits(canonicalTarget),
        userName: displayTag(canonicalTarget),
        reason,
        issuedBy: ctx.senderName || displayTag(ctx.senderJid),
      });
      ctx.onDataChanged();

      if (totalCount >= settings.maxWarnings && ctx.botIsAdmin) {
        try {
          await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], 'remove');
          resetWarnings(ctx.groupId, target);
          await reply(
            ctx,
            `${displayTag(target)} received warning ${totalCount}/${settings.maxWarnings} (${reason}) and has been removed from the group.`,
            [target]
          );
          logActivity('warn', 'moderation', `Auto-kicked ${normalizeDigits(target)} after ${totalCount} warnings`, {
            groupId: ctx.groupId,
            groupName: ctx.groupName,
            actor: ctx.senderName,
          });
          ctx.onDataChanged();
          return;
        } catch {
          // Fall through to standard warning message
        }
      }

      await reply(
        ctx,
        `Warning issued to ${displayTag(target)} (${totalCount}/${settings.maxWarnings}).\nReason: ${reason}`,
        [target]
      );
      logActivity('warn', 'moderation', `Warned ${normalizeDigits(target)} (${totalCount}/${settings.maxWarnings}): ${reason}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'warnings',
    category: 'moderation',
    usage: '!warnings @user',
    description: 'Check warning history for a group member.',
    permission: 'admin',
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
        `*Warnings for ${displayTag(canonicalTarget)} (${list.length}/${max})*\n\n${lines.join('\n')}`,
        [target]
      );
    },
  },
  {
    name: 'resetwarn',
    category: 'moderation',
    usage: '!resetwarn @user',
    description: 'Reset all warnings for a group member.',
    permission: 'admin',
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
      logActivity('info', 'moderation', `Reset ${removed} warning(s) for ${normalizeDigits(canonicalTarget)}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'kick',
    category: 'moderation',
    usage: '!kick @user',
    description: 'Remove a member from the group.',
    permission: 'admin',
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}kick @user`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, 'Cannot remove the bot or bot owner.');
        return;
      }
      const targetMeta = findParticipant(ctx.participants, target);
      if (targetMeta?.admin === 'superadmin') {
        await reply(ctx, 'Cannot remove the group creator.');
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], 'remove');
        await reply(ctx, `Removed ${displayTag(target)} from the group.`, [target]);
        logActivity('warn', 'moderation', `Removed ${normalizeDigits(target)}`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Failed to remove member: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },
  {
    name: 'promote',
    category: 'moderation',
    usage: '!promote @user',
    description: 'Promote a member to group administrator.',
    permission: 'admin',
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}promote @user`);
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], 'promote');
        await reply(ctx, `${displayTag(target)} has been promoted to Group Admin.`, [target]);
        logActivity('success', 'moderation', `Promoted ${normalizeDigits(target)} to admin`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Failed to promote member: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },
  {
    name: 'demote',
    category: 'moderation',
    usage: '!demote @user',
    description: 'Remove admin privileges from a group administrator.',
    permission: 'admin',
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}demote @user`);
        return;
      }
      if (isProtectedBotOrOwner(ctx, target)) {
        await reply(ctx, 'Cannot demote the bot or bot owner.');
        return;
      }
      const targetMeta = findParticipant(ctx.participants, target);
      if (targetMeta?.admin === 'superadmin') {
        await reply(ctx, 'Cannot demote the group creator.');
        return;
      }
      try {
        await ctx.sock.groupParticipantsUpdate(ctx.groupId, [target], 'demote');
        await reply(ctx, `${displayTag(target)} has been demoted to regular member.`, [target]);
        logActivity('info', 'moderation', `Demoted ${normalizeDigits(target)}`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Failed to demote member: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },
  {
    name: 'tagall',
    category: 'moderation',
    usage: '!tagall [message]',
    description: 'Mention all members in the group.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const mentions = ctx.participants.map((p) => p.id);
      if (mentions.length === 0) {
        await reply(ctx, 'Could not load group member list right now. Please try again in a moment.');
        return;
      }
      const header = ctx.rawArgs.trim() ? `*${ctx.rawArgs.trim()}*\n\n` : `*Attention Everyone*\n\n`;
      const body = ctx.participants.map((p) => displayParticipantTag(ctx, p)).join(' ');
      await ctx.sock.sendMessage(ctx.groupId, { text: `${header}${body}`, mentions });
      logActivity('info', 'moderation', `Tagged ${mentions.length} members`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'mute',
    category: 'moderation',
    usage: '!mute',
    description: 'Restrict group messaging to administrators only.',
    permission: 'admin',
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      try {
        await ctx.sock.groupSettingUpdate(ctx.groupId, 'announcement');
        updateGroupSettings(ctx.groupId, { muted: true });
        ctx.onDataChanged();
        await reply(ctx, 'Group muted. Only administrators can send messages now.');
        logActivity('info', 'moderation', 'Muted group messaging (admins only)', {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Could not mute group: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },
  {
    name: 'unmute',
    category: 'moderation',
    usage: '!unmute',
    description: 'Restore normal messaging permissions for all members.',
    permission: 'admin',
    requiresBotAdmin: true,
    execute: async (ctx) => {
      if (!requireGroup(ctx) || !requireBotAdmin(ctx)) return;
      try {
        await ctx.sock.groupSettingUpdate(ctx.groupId, 'not_announcement');
        updateGroupSettings(ctx.groupId, { muted: false });
        ctx.onDataChanged();
        await reply(ctx, 'Group unmuted. All members can send messages again.');
        logActivity('info', 'moderation', 'Unmuted group messaging', {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Could not unmute group: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },
  {
    name: 'delete',
    aliases: ['del'],
    category: 'moderation',
    usage: '!delete / !del (reply to a message)',
    description: 'Delete a quoted message sent by the bot or another member.',
    permission: 'admin',
    execute: async (ctx) => {
      const stanzaId = ctx.quotedMsg?.stanzaId;
      const participant = ctx.quotedMsg?.participant;
      if (!stanzaId) {
        await reply(
          ctx,
          `Reply directly to the message you want to delete and type ${ctx.prefix}delete or ${ctx.prefix}del.`
        );
        return;
      }
      const resolvedParticipant =
        participant && ctx.resolveTargetJid ? ctx.resolveTargetJid(participant) : participant;
      const partDigits = normalizeDigits(participant);
      const resolvedDigits = normalizeDigits(resolvedParticipant);
      const botDigits = normalizeDigits(ctx.botJid);
      const botLidDigits = normalizeDigits(ctx.botLid);
      const isBotMsg =
        (Boolean(partDigits) &&
          (partDigits === botDigits || (Boolean(botLidDigits) && partDigits === botLidDigits))) ||
        (Boolean(resolvedDigits) &&
          (resolvedDigits === botDigits || (Boolean(botLidDigits) && resolvedDigits === botLidDigits))) ||
        (!ctx.isGroup && !participant);

      let botIsAdmin = ctx.botIsAdmin;
      if (!isBotMsg && ctx.isGroup && !botIsAdmin && ctx.refreshGroupMeta) {
        const refreshed = await ctx.refreshGroupMeta();
        botIsAdmin = refreshed.botIsAdmin;
      }

      if (!isBotMsg && ctx.isGroup && !botIsAdmin) {
        await reply(ctx, 'I need Group Admin rights to delete messages from other members.');
        return;
      }
      if (!isBotMsg && ctx.isGroup && !participant) {
        await reply(ctx, 'Could not identify the sender of that quoted message. Please try replying to it again.');
        return;
      }
      try {
        await ctx.sock.sendMessage(ctx.groupId, {
          delete: {
            remoteJid: ctx.groupId,
            fromMe: Boolean(isBotMsg),
            id: stanzaId,
            ...(ctx.isGroup && participant ? { participant } : !isBotMsg && participant ? { participant } : {}),
          },
        });
        logActivity('info', 'moderation', `Deleted quoted message (${ctx.prefix}${ctx.commandName})`, {
          groupId: ctx.groupId,
          groupName: ctx.groupName,
          actor: ctx.senderName,
        });
      } catch (err) {
        await reply(ctx, `Failed to delete message: ${err instanceof Error ? err.message : 'Permission denied'}`);
      }
    },
  },

  // ==================== UTILITY COMMANDS (21-30) ====================
  {
    name: 'poll',
    category: 'utility',
    usage: '!poll Question | Option 1 | Option 2',
    description: 'Create a native WhatsApp group poll.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const parts = ctx.rawArgs
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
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
          selectableCount: 1,
        },
      });
      logActivity('info', 'utility', `Created poll: ${name}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'announce',
    category: 'utility',
    usage: '!announce <message>',
    description: 'Broadcast a formatted announcement to the group.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      if (!ctx.rawArgs.trim()) {
        await reply(ctx, `Usage: ${ctx.prefix}announce <message>`);
        return;
      }
      const mentions = ctx.participants.map((p) => p.id);
      await ctx.sock.sendMessage(ctx.groupId, {
        text: `*GROUP ANNOUNCEMENT*\n\n${ctx.rawArgs.trim()}\n\n— ${ctx.senderName || 'Group Admin'}`,
        mentions,
      });
      logActivity('info', 'utility', `Sent announcement: ${ctx.rawArgs.trim().slice(0, 80)}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'welcome',
    category: 'utility',
    usage: '!welcome on/off',
    description: 'Enable or disable automatic welcome messages.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || '').toLowerCase();
      if (val !== 'on' && val !== 'off') {
        await reply(ctx, `Usage: ${ctx.prefix}welcome on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { welcomeEnabled: val === 'on' });
      ctx.onDataChanged();
      await reply(ctx, `Welcome messages turned *${val.toUpperCase()}*.`);
    },
  },
  {
    name: 'goodbye',
    category: 'utility',
    usage: '!goodbye on/off',
    description: 'Enable or disable automatic goodbye messages.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || '').toLowerCase();
      if (val !== 'on' && val !== 'off') {
        await reply(ctx, `Usage: ${ctx.prefix}goodbye on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { goodbyeEnabled: val === 'on' });
      ctx.onDataChanged();
      await reply(ctx, `Goodbye messages turned *${val.toUpperCase()}*.`);
    },
  },
  {
    name: 'antispam',
    category: 'utility',
    usage: '!antispam on/off',
    description: 'Enable or disable anti-spam flood protection.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || '').toLowerCase();
      if (val !== 'on' && val !== 'off') {
        await reply(ctx, `Usage: ${ctx.prefix}antispam on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { antispamEnabled: val === 'on' });
      ctx.onDataChanged();
      await reply(ctx, `Anti-spam protection turned *${val.toUpperCase()}*.`);
    },
  },
  {
    name: 'antilink',
    category: 'utility',
    usage: '!antilink on/off',
    description: 'Enable or disable unwanted link detection and moderation.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const val = (ctx.args[0] || '').toLowerCase();
      if (val !== 'on' && val !== 'off') {
        await reply(ctx, `Usage: ${ctx.prefix}antilink on/off`);
        return;
      }
      updateGroupSettings(ctx.groupId, { antilinkEnabled: val === 'on' });
      ctx.onDataChanged();
      await reply(ctx, `Anti-link protection turned *${val.toUpperCase()}*.`);
    },
  },
  {
    name: 'setrules',
    category: 'utility',
    usage: '!setrules <custom rules>',
    description: 'Save custom rules for the current group.',
    permission: 'admin',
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
    },
  },
  {
    name: 'report',
    category: 'utility',
    usage: '!report @user [reason]',
    description: 'Report a member to group administrators.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}report @user [reason]`);
        return;
      }
      const reason = ctx.rawArgs.replace(/@\d+/g, '').trim() || 'No reason specified';
      addReport({
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        reportedUserId: normalizeDigits(target),
        reportedBy: ctx.senderName || normalizeDigits(ctx.senderJid),
        reason,
      });
      ctx.onDataChanged();
      const admins = ctx.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
      await reply(
        ctx,
        `Report submitted against ${displayTag(target)}.\nReason: ${reason}\nNotifying admins: ${admins
          .slice(0, 8)
          .map((a) => displayParticipantTag(ctx, a))
          .join(' ')}`,
        [target, ...admins.slice(0, 8).map((a) => a.id)]
      );
      logActivity('warn', 'report', `Member ${normalizeDigits(target)} reported: ${reason}`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
    },
  },
  {
    name: 'groupstats',
    category: 'utility',
    usage: '!groupstats',
    description: 'Show message, command, and moderation stats for this group.',
    permission: 'admin',
    execute: async (ctx) => {
      if (!requireGroup(ctx)) return;
      const g = getOrCreateGroup(ctx.groupId);
      await reply(
        ctx,
        [
          `*Statistics — ${ctx.groupName}*`,
          `Members: ${ctx.participants.length}`,
          `Tracked Messages: ${g.messagesCount}`,
          `Commands Executed: ${g.commandsCount}`,
          `Welcome: ${g.welcomeEnabled ? 'On' : 'Off'} | Goodbye: ${g.goodbyeEnabled ? 'On' : 'Off'}`,
          `Anti-Spam: ${g.antispamEnabled ? 'On' : 'Off'} | Anti-Link: ${g.antilinkEnabled ? 'On' : 'Off'}`,
        ].join('\n')
      );
    },
  },
  {
    name: 'botstatus',
    category: 'utility',
    usage: '!botstatus',
    description: 'Show WhatsApp connection and system runtime status.',
    permission: 'admin',
    execute: async (ctx) => {
      const memMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
      await reply(
        ctx,
        [
          `*${getGlobalSettings().botName} — Status*`,
          `Connection: ${ctx.getConnectionStatusText()}`,
          `Uptime: ${formatUptime(Date.now() - serverBootMs)}`,
          `Memory (RSS): ${memMb} MB`,
          `Node.js: ${process.version}`,
          `Platform: ${process.platform}`,
        ].join('\n')
      );
    },
  },

  // ==================== MUSIC COMMANDS (31-37) ====================
  {
    name: 'play',
    category: 'music',
    usage: '!play <song name>',
    description: 'Search authorized MP3 sources and send the song audio directly into the group.',
    permission: 'admin',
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
          `Sorry, "${query}" could not be found as a legally downloadable MP3 on our authorized providers (Audius, licensed Internet Archive audio, or the owner's local MP3 library).\n\nGroupGuide AI does not pull copyrighted tracks from unauthorized sources. You can ask the bot owner to upload an authorized MP3 file via the dashboard Music Library.`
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
          `Added to queue (#${position}): *${track.title}* by ${track.artist} (${formatDuration(track.durationSec)})\nSource: ${track.licenseNote}`
        );
        return;
      }
      await reply(
        ctx,
        `Downloading & validating authorized MP3...\n*${track.title}*\nArtist: ${track.artist}\nDuration: ${formatDuration(track.durationSec) || 'Unknown'}\nSource: ${track.licenseNote}`
      );
      const result = await downloadAuthorizedTrackBuffer(track);
      if (!result.ok || !result.buffer) {
        musicManager.skip(ctx.groupId);
        await reply(
          ctx,
          `Unable to deliver "${track.title}" as a legal MP3 right now: ${result.error || 'Unavailable'}`
        );
        return;
      }
      try {
        await ctx.sock.sendMessage(
          ctx.groupId,
          {
            audio: result.buffer,
            mimetype: 'audio/mpeg',
            ptt: false,
            fileName: `${track.title.replace(/[^\w\s-]/g, '').slice(0, 60) || 'track'}.mp3`,
          },
          { quoted: ctx.msg }
        );
      } catch (err) {
        musicManager.skip(ctx.groupId);
        await reply(
          ctx,
          `Failed to send MP3 for "${track.title}": ${err instanceof Error ? err.message : 'Upload error'}`
        );
        return;
      }
      logActivity('success', 'music', `Sent MP3: ${track.title} — ${track.artist} (${track.source})`, {
        groupId: ctx.groupId,
        groupName: ctx.groupName,
        actor: ctx.senderName,
      });
      ctx.onDataChanged();
    },
  },
  {
    name: 'skip',
    category: 'music',
    usage: '!skip',
    description: 'Skip the current song and move to the next queued request.',
    permission: 'admin',
    execute: async (ctx) => {
      const { skipped, next } = musicManager.skip(ctx.groupId);
      if (!skipped) {
        await reply(ctx, 'No track is currently active in this group.');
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
            mimetype: 'audio/mpeg',
            fileName: `${next.title.replace(/[^\w\s-]/g, '').slice(0, 60) || 'track'}.mp3`,
          });
        } catch (err) {
          musicManager.skip(ctx.groupId);
          await reply(
            ctx,
            `Failed to send next track: ${err instanceof Error ? err.message : 'Upload error'}`
          );
          return;
        }
      } else {
        musicManager.skip(ctx.groupId);
        await reply(ctx, `Could not send next track: ${res.error || 'Unavailable'}`);
      }
      ctx.onDataChanged();
    },
  },
  {
    name: 'stop',
    category: 'music',
    usage: '!stop',
    description: 'Clear the music queue and stop current tracking.',
    permission: 'admin',
    execute: async (ctx) => {
      musicManager.stop(ctx.groupId);
      await reply(ctx, 'Music queue stopped and cleared.');
      ctx.onDataChanged();
    },
  },
  {
    name: 'queue',
    category: 'music',
    usage: '!queue',
    description: 'Display requested songs waiting in the queue.',
    permission: 'admin',
    execute: async (ctx) => {
      const q = musicManager.getQueue(ctx.groupId, ctx.groupName);
      if (!q.nowPlaying && q.queue.length === 0) {
        await reply(ctx, 'The music queue is currently empty.');
        return;
      }
      const lines = ['*Music Queue*'];
      if (q.nowPlaying) {
        lines.push(
          `Now (${q.status}): *${q.nowPlaying.title}* — ${q.nowPlaying.artist} (${formatDuration(
            q.nowPlaying.durationSec
          )})`
        );
      }
      if (q.queue.length > 0) {
        lines.push('', '*Up Next:*');
        q.queue.slice(0, 10).forEach((t, i) => {
          lines.push(`${i + 1}. ${t.title} — ${t.artist} (${formatDuration(t.durationSec)})`);
        });
      }
      await reply(ctx, lines.join('\n'));
    },
  },
  {
    name: 'nowplaying',
    category: 'music',
    usage: '!nowplaying',
    description: 'Show the song currently playing in the group queue.',
    permission: 'admin',
    execute: async (ctx) => {
      const q = musicManager.getQueue(ctx.groupId, ctx.groupName);
      if (!q.nowPlaying) {
        await reply(ctx, 'Nothing is currently playing in this group.');
        return;
      }
      await reply(
        ctx,
        `*Now Playing (${q.status.toUpperCase()})*\nTitle: ${q.nowPlaying.title}\nArtist: ${q.nowPlaying.artist}\nDuration: ${formatDuration(
          q.nowPlaying.durationSec
        )}\nSource: ${q.nowPlaying.licenseNote}`
      );
    },
  },
  {
    name: 'pause',
    category: 'music',
    usage: '!pause',
    description: 'Mark the active queue state as paused.',
    permission: 'admin',
    execute: async (ctx) => {
      const ok = musicManager.pause(ctx.groupId);
      await reply(
        ctx,
        ok
          ? 'Queue paused. Note: WhatsApp delivers audio as static MP3 attachments, so members control local playback inside WhatsApp.'
          : 'No active track to pause.'
      );
      ctx.onDataChanged();
    },
  },
  {
    name: 'resume',
    category: 'music',
    usage: '!resume',
    description: 'Resume the paused music queue state.',
    permission: 'admin',
    execute: async (ctx) => {
      const ok = musicManager.resume(ctx.groupId);
      await reply(ctx, ok ? 'Queue resumed.' : 'The queue is not paused.');
      ctx.onDataChanged();
    },
  },

  // ==================== CASINO COMMANDS (38-45, VIRTUAL COINS ONLY) ====================
  {
    name: 'balance',
    category: 'casino',
    usage: '!balance',
    description: 'Check your virtual casino coin balance and win/loss record.',
    permission: 'admin',
    execute: async (ctx) => {
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      await reply(
        ctx,
        [
          `*🎰 Virtual Casino Wallet — ${wallet.displayName}*`,
          `Balance: *${formatCoins(wallet.balance)}*`,
          `Wins: ${wallet.wins} | Losses: ${wallet.losses}`,
          `Total Wagered: ${formatCoins(wallet.totalWagered)}`,
          '',
          '_Virtual coins only — for group fun, no real money._',
        ].join('\n')
      );
    },
  },
  {
    name: 'daily',
    category: 'casino',
    usage: '!daily',
    description: 'Claim 500 free virtual coins every 24 hours.',
    permission: 'admin',
    execute: async (ctx) => {
      const res = claimCasinoDaily(ctx.senderJid, ctx.senderName);
      if (!res.ok) {
        const hrs = Math.floor(res.remainingMs / 3_600_000);
        const mins = Math.ceil((res.remainingMs % 3_600_000) / 60_000);
        await reply(
          ctx,
          `You already claimed your daily bonus. Come back in *${hrs}h ${mins}m*.`
        );
        return;
      }
      await reply(
        ctx,
        `🎁 Claimed *+${formatCoins(res.bonus)}* daily bonus!\nNew balance: *${formatCoins(res.balance)}*`
      );
    },
  },
  {
    name: 'coinflip',
    category: 'casino',
    usage: '!coinflip <heads|tails> <bet>',
    description: 'Flip a virtual coin for a 2x payout.',
    permission: 'admin',
    execute: async (ctx) => {
      const choice = (ctx.args[0] || '').toLowerCase();
      if (choice !== 'heads' && choice !== 'tails' && choice !== 'h' && choice !== 't') {
        await reply(ctx, `Usage: ${ctx.prefix}coinflip <heads|tails> <bet|all>`);
        return;
      }
      const picked = choice === 'h' || choice === 'heads' ? 'heads' : 'tails';
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[1], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, parsedBet.error);
        return;
      }
      const result = crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails';
      const won = result === picked;
      const payout = won ? parsedBet.bet * 2 : 0;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `🪙 *Coinflip* — Result: *${result.toUpperCase()}*`,
          `Your pick: ${picked.toUpperCase()} | Bet: ${formatCoins(parsedBet.bet)}`,
          won ? `✅ You won *+${formatCoins(parsedBet.bet)}*!` : `❌ You lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`,
        ].join('\n')
      );
    },
  },
  {
    name: 'dice',
    category: 'casino',
    usage: '!dice <1-6> <bet>',
    description: 'Roll a 6-sided virtual die for a 5x payout on an exact match.',
    permission: 'admin',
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
      const rolled = crypto.randomInt(1, 7);
      const won = rolled === pick;
      const payout = won ? parsedBet.bet * 5 : 0;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `🎲 *Dice Roll* — Rolled: *${rolled}*`,
          `Your guess: ${pick} | Bet: ${formatCoins(parsedBet.bet)}`,
          won ? `✅ Exact match! You won *+${formatCoins(payout - parsedBet.bet)}* (5x)!` : `❌ Missed. You lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`,
        ].join('\n')
      );
    },
  },
  {
    name: 'slots',
    category: 'casino',
    usage: '!slots <bet>',
    description: 'Spin the 3-reel virtual slot machine (up to 10x payout).',
    permission: 'admin',
    execute: async (ctx) => {
      const wallet = getOrCreateCasinoWallet(ctx.senderJid, ctx.senderName);
      const parsedBet = parseCasinoBet(ctx.args[0], wallet.balance);
      if (!parsedBet.ok) {
        await reply(ctx, `Usage: ${ctx.prefix}slots <bet|all>\n${parsedBet.error}`);
        return;
      }
      const r1 = SLOT_SYMBOLS[crypto.randomInt(0, SLOT_SYMBOLS.length)];
      const r2 = SLOT_SYMBOLS[crypto.randomInt(0, SLOT_SYMBOLS.length)];
      const r3 = SLOT_SYMBOLS[crypto.randomInt(0, SLOT_SYMBOLS.length)];

      let multiplier = 0;
      let outcome = 'No match';
      if (r1 === r2 && r2 === r3) {
        if (r1 === '7️⃣') {
          multiplier = 10;
          outcome = 'JACKPOT! Triple 7s (10x)';
        } else if (r1 === '💎') {
          multiplier = 8;
          outcome = 'Triple Diamonds (8x)';
        } else {
          multiplier = 5;
          outcome = 'Triple Match (5x)';
        }
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        multiplier = 2;
        outcome = 'Double Match (2x)';
      }

      const payout = parsedBet.bet * multiplier;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          '┌─── *SLOTS* ───┐',
          `│  ${r1} | ${r2} | ${r3}  │`,
          '└───────────────┘',
          multiplier > 0
            ? `✅ ${outcome} — Won *+${formatCoins(payout - parsedBet.bet)}*!`
            : `❌ ${outcome} — Lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`,
        ].join('\n')
      );
    },
  },
  {
    name: 'roulette',
    category: 'casino',
    usage: '!roulette <red|black|green|0-36> <bet>',
    description: 'Spin the virtual roulette wheel (red/black 2x, exact 10x, green 14x).',
    permission: 'admin',
    execute: async (ctx) => {
      const pickRaw = (ctx.args[0] || '').toLowerCase();
      const isColor = pickRaw === 'red' || pickRaw === 'black' || pickRaw === 'green';
      const pickNum = Number(pickRaw);
      const isNumber = !isColor && pickRaw !== '' && Number.isInteger(pickNum) && pickNum >= 0 && pickNum <= 36;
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
      const landed = crypto.randomInt(0, 37);
      const landedColor = landed === 0 ? 'green' : ROULETTE_RED.has(landed) ? 'red' : 'black';
      const colorEmoji = landedColor === 'red' ? '🔴' : landedColor === 'black' ? '⚫' : '🟢';

      let multiplier = 0;
      if (isColor && pickRaw === landedColor) {
        multiplier = landedColor === 'green' ? 14 : 2;
      } else if (isNumber && pickNum === landed) {
        multiplier = landed === 0 ? 14 : 10;
      }

      const payout = parsedBet.bet * multiplier;
      const updated = recordCasinoRound(ctx.senderJid, ctx.senderName, parsedBet.bet, payout);
      await reply(
        ctx,
        [
          `🎡 *Roulette* — ${colorEmoji} *${landed} (${landedColor.toUpperCase()})*`,
          `Your bet: ${pickRaw.toUpperCase()} (${formatCoins(parsedBet.bet)})`,
          multiplier > 0
            ? `✅ Won *+${formatCoins(payout - parsedBet.bet)}* (${multiplier}x)!`
            : `❌ Lost *${formatCoins(parsedBet.bet)}*.`,
          `Balance: *${formatCoins(updated.balance)}*`,
        ].join('\n')
      );
    },
  },
  {
    name: 'give',
    category: 'casino',
    usage: '!give @user <amount>',
    description: 'Transfer virtual casino coins to another member.',
    permission: 'admin',
    execute: async (ctx) => {
      const target = getTargetJid(ctx);
      if (!target) {
        await reply(ctx, `Usage: ${ctx.prefix}give @user <amount>`);
        return;
      }
      const canonicalTarget = ctx.resolveTargetJid ? ctx.resolveTargetJid(target) : target;
      if (normalizeDigits(canonicalTarget) === normalizeDigits(ctx.senderJid)) {
        await reply(ctx, 'You cannot transfer virtual coins to yourself.');
        return;
      }
      const usedFirstArgAsTarget =
        ctx.mentionedJids.length === 0 && !ctx.quotedMsg?.participant;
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
        `💸 Sent *${formatCoins(amount)}* to ${displayTag(canonicalTarget)}.\nYour balance: *${formatCoins(res.fromBalance)}*`,
        [target]
      );
    },
  },
  {
    name: 'leaderboard',
    category: 'casino',
    usage: '!leaderboard',
    description: 'Show the top 10 richest virtual casino players.',
    permission: 'admin',
    execute: async (ctx) => {
      const top = getCasinoLeaderboard(10);
      if (top.length === 0) {
        await reply(
          ctx,
          `No players yet! Try *${ctx.prefix}daily* or *${ctx.prefix}slots 50* to start playing.`
        );
        return;
      }
      const medals = ['🥇', '🥈', '🥉'];
      const lines = top.map(
        (w, i) =>
          `${medals[i] ?? `${i + 1}.`} *${w.displayName}* — ${formatCoins(w.balance)} (${w.wins}W/${w.losses}L)`
      );
      await reply(ctx, `*🏆 Casino Leaderboard (Virtual Coins)*\n\n${lines.join('\n')}`);
    },
  },
];

const COMMAND_MAP = new Map<string, InternalCommandSpec>();
for (const spec of COMMAND_SPECS) {
  COMMAND_MAP.set(spec.name, spec);
  if (spec.aliases) {
    for (const alias of spec.aliases) {
      COMMAND_MAP.set(alias, spec);
    }
  }
}

export function listCommandDefinitions(): CommandDefinition[] {
  const usageMap = getCommandUsageMap();
  return COMMAND_SPECS.map((c) => ({
    name: c.name,
    aliases: c.aliases,
    category: c.category,
    usage: c.usage,
    description: c.description,
    permission: c.permission,
    requiresBotAdmin: c.requiresBotAdmin,
    usageCount: usageMap.get(c.name) ?? 0,
  }));
}

export async function dispatchCommand(ctx: CommandContext): Promise<boolean> {
  const spec = COMMAND_MAP.get(ctx.commandName);
  if (!spec) return false;

  // Anti-command-spam cooldown (owner bypasses)
  if (ctx.userLevel !== 'owner') {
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
    logActivity('warn', 'permission', `Blocked ${ctx.prefix}${spec.name} for ${normalizeDigits(ctx.senderJid)} (${ctx.userLevel})`, {
      groupId: ctx.groupId,
      groupName: ctx.groupName,
      actor: ctx.senderName,
    });
    return true;
  }

  try {
    await spec.execute(ctx);
    queueMicrotask(() => {
      try {
        incrementCommandUsage(ctx.isGroup ? ctx.groupId : null, spec.name, spec.category);
        logActivity('command', spec.category, `${ctx.prefix}${spec.name}${ctx.rawArgs ? ` ${ctx.rawArgs.slice(0, 60)}` : ''}`, {
          groupId: ctx.isGroup ? ctx.groupId : null,
          groupName: ctx.isGroup ? ctx.groupName : 'Direct Message',
          actor: ctx.senderName || normalizeDigits(ctx.senderJid),
        });
        ctx.onDataChanged();
      } catch {
        // Non-fatal post-command bookkeeping error
      }
    });
  } catch (err) {
    logActivity('error', 'command', `Error in ${ctx.prefix}${spec.name}: ${err instanceof Error ? err.message : String(err)}`, {
      groupId: ctx.isGroup ? ctx.groupId : null,
      groupName: ctx.groupName,
      actor: ctx.senderName,
    });
    await reply(ctx, 'An unexpected error occurred while executing that command. Please try again.').catch(() => undefined);
  }
  return true;
}
