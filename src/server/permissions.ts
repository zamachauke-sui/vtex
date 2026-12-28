import { getGlobalSettings } from './database.ts';
import type { PermissionLevel } from '../shared/types.ts';

export function normalizeDigits(jidOrNumber: string | null | undefined): string {
  if (!jidOrNumber) return '';
  return jidOrNumber.split('@')[0].split(':')[0].replace(/[^\d]/g, '');
}

export function isOwnerJid(
  senderJid: string,
  botJid?: string | null,
  extra?: {
    senderCandidates?: Array<string | null | undefined>;
    botLid?: string | null;
    ownerLid?: string | null;
  }
): boolean {
  const settings = getGlobalSettings();
  const ownerDigits = normalizeDigits(settings.ownerNumber);
  const botDigits = normalizeDigits(botJid);
  const botLidDigits = normalizeDigits(extra?.botLid);
  const ownerLidDigits = normalizeDigits(extra?.ownerLid);

  const candidates = new Set<string>();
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

export function hasRequiredPermission(
  userLevel: PermissionLevel,
  requiredLevel: PermissionLevel
): boolean {
  const rank: Record<PermissionLevel, number> = {
    member: 1,
    admin: 2,
    owner: 3,
  };
  return rank[userLevel] >= rank[requiredLevel];
}

// Per-user command cooldown & spam detection maps
const commandCooldowns = new Map<string, number>();
const messageTimestamps = new Map<string, number[]>();

export function checkCommandCooldown(groupId: string, userId: string): { allowed: boolean; retryAfterMs: number } {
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

export function recordMessageAndCheckSpam(groupId: string, userId: string): boolean {
  const settings = getGlobalSettings();
  const key = `${groupId}:${userId}`;
  const now = Date.now();
  const windowMs = settings.spamWindowSeconds * 1000;
  const history = (messageTimestamps.get(key) ?? []).filter((ts) => now - ts < windowMs);
  history.push(now);
  messageTimestamps.set(key, history);
  return history.length > settings.spamLimitPerWindow;
}

const LINK_REGEX =
  /(?:https?:\/\/\S+|www\.\S+|(?<![@\w])(?:chat\.whatsapp\.com|whatsapp\.com\/channel|whatsapp\.com|wa\.me|t\.me|telegram\.me|discord\.gg|discord\.com\/invite|youtu\.be|bit\.ly|tinyurl\.com|linktr\.ee|goo\.gl|shorturl\.at|is\.gd|rebrand\.ly|rb\.gy)\/\S+|(?<![@\w])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com\.za|co\.za|org\.za|co\.uk|com|net|org|io|me|gg|ly|be|app|dev|xyz|info|biz|tv|cc|uk|us|de|fr|in|ng|ke|za|shop|site|online|link|click|top|store|live|club|vip|ai|edu|gov)(?::\d{2,5})?(?:[/?#]\S*)?(?![a-z0-9]))/i;

export function containsUnwantedLink(text: string): boolean {
  return LINK_REGEX.test(text);
}
