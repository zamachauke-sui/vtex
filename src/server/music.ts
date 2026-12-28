import fs from 'node:fs';
import { CONFIG, isPrivateOrLocalHostname, resolveSafeChildPath } from './config.ts';
import {
  getGlobalSettings,
  listLocalAudioMeta,
  loadAllMusicQueueStates,
  saveMusicQueueState,
} from './database.ts';
import type { MusicQueueState, MusicTrack } from '../shared/types.ts';

type QueueListener = (queues: MusicQueueState[]) => void;

const ALLOWED_REMOTE_HOSTS = [
  'api.audius.co',
  'discoveryprovider.audius.co',
  'creatornode.audius.co',
  'archive.org',
];

function isAllowedRemoteUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (isPrivateOrLocalHostname(u.hostname)) return false;
    const h = u.hostname.toLowerCase();
    return (
      ALLOWED_REMOTE_HOSTS.some((allowed) => h === allowed || h.endsWith(`.${allowed}`)) ||
      h.endsWith('.audius.co') ||
      h.endsWith('.audius.org') ||
      h.endsWith('.archive.org')
    );
  } catch {
    return false;
  }
}

export function isValidMp3Buffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 16) return false;
  // ID3v2 tag header ("ID3")
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    return true;
  }
  // MPEG Audio Layer III frame sync (0xFF followed by 0xE0..0xFF mask)
  for (let i = 0; i < Math.min(buffer.length - 1, 2048); i++) {
    if (buffer[i] === 0xff && (buffer[i + 1] & 0xe0) === 0xe0) {
      return true;
    }
  }
  return false;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const SEARCH_CACHE_TTL_MS = 5 * 60_000;
const SEARCH_CACHE_MAX = 100;
const searchCache = new Map<string, { expiresAt: number; tracks: MusicTrack[] }>();

function readSearchCache(key: string): MusicTrack[] | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return entry.tracks;
}

function writeSearchCache(key: string, tracks: MusicTrack[]): void {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) searchCache.delete(oldestKey);
  }
  searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, tracks });
}

async function searchAudiusTracks(cleanQuery: string, groupId: string, requestedBy: string): Promise<MusicTrack[]> {
  try {
    const audiusUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(
      cleanQuery
    )}&app_name=GroupGuideAI`;
    const res = await fetch(audiusUrl, {
      signal: AbortSignal.timeout(4500),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        is_downloadable?: boolean;
        is_streamable?: boolean;
        user?: { name?: string };
        artwork?: { '480x480'?: string; '150x150'?: string };
      }>;
    };
    const items = Array.isArray(json.data) ? json.data : [];
    const now = Date.now();
    const out: MusicTrack[] = [];
    for (const item of items.slice(0, 5)) {
      if (!item.id || !item.title) continue;
      if (item.is_streamable === false) continue;
      out.push({
        id: `audius:${item.id}`,
        title: String(item.title).slice(0, 120),
        artist: String(item.user?.name || 'Independent Artist').slice(0, 80),
        durationSec: Number(item.duration) || 0,
        source: 'audius',
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(
          item.id
        )}/stream?app_name=GroupGuideAI`,
        artworkUrl: item.artwork?.['480x480'] || item.artwork?.['150x150'],
        licenseNote: 'Audius public streaming API (artist-published)',
        requestedBy,
        groupId,
        addedAt: now,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchArchiveTracks(cleanQuery: string, groupId: string, requestedBy: string): Promise<MusicTrack[]> {
  try {
    const iaQuery = `mediatype:(audio) AND title:(${cleanQuery.replace(/[^\w\s-]/g, '')}) AND format:(VBR MP3)`;
    const iaUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
      iaQuery
    )}&fl[]=identifier,title,creator,licenseurl&rows=3&page=1&output=json`;
    const res = await fetch(iaUrl, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      response?: {
        docs?: Array<{
          identifier?: string;
          title?: string;
          creator?: string | string[];
          licenseurl?: string;
        }>;
      };
    };
    const docs = (json.response?.docs ?? []).filter(
      (doc): doc is { identifier: string; title: string; creator?: string | string[]; licenseurl: string } =>
        Boolean(doc.identifier && doc.title && doc.licenseurl)
    );
    if (docs.length === 0) return [];
    const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;
    const now = Date.now();
    const settled = await Promise.allSettled(
      docs.map(async (doc): Promise<MusicTrack | null> => {
        const metaRes = await fetch(
          `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`,
          { signal: AbortSignal.timeout(3500) }
        );
        if (!metaRes.ok) return null;
        const metaJson = (await metaRes.json()) as {
          result?: Array<{ name?: string; format?: string; length?: string; size?: string }>;
        };
        const mp3File = (metaJson.result ?? []).find((f) => {
          const name = (f.name || '').toLowerCase();
          const size = Number(f.size) || 0;
          return name.endsWith('.mp3') && size > 0 && size <= maxBytes;
        });
        if (!mp3File?.name) return null;
        const creator = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
        return {
          id: `archive:${doc.identifier}:${mp3File.name}`,
          title: String(doc.title).slice(0, 120),
          artist: String(creator || 'Archive Contributor').slice(0, 80),
          durationSec: Math.round(Number(mp3File.length) || 0),
          source: 'archive',
          streamUrl: `https://archive.org/download/${encodeURIComponent(
            doc.identifier
          )}/${encodeURIComponent(mp3File.name)}`,
          licenseNote: `Open license (${doc.licenseurl})`,
          requestedBy,
          groupId,
          addedAt: now,
          sizeBytes: Number(mp3File.size) || undefined,
        };
      })
    );
    const out: MusicTrack[] = [];
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value) {
        out.push(item.value);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function searchLegalMusic(
  query: string,
  groupId: string,
  requestedBy: string
): Promise<MusicTrack[]> {
  const cleanQuery = query.trim().slice(0, 120);
  if (!cleanQuery) return [];
  const lower = cleanQuery.toLowerCase();
  const results: MusicTrack[] = [];
  const now = Date.now();

  // 1. Check authorized local MP3 library first (owner-provided audio, always fresh)
  const localItems = listLocalAudioMeta();
  for (const item of localItems) {
    if (
      item.title.toLowerCase().includes(lower) ||
      item.artist.toLowerCase().includes(lower) ||
      item.filename.toLowerCase().includes(lower)
    ) {
      results.push({
        id: `local:${item.filename}`,
        title: item.title,
        artist: item.artist,
        durationSec: 0,
        source: 'local',
        streamUrl: '',
        localFile: item.filename,
        licenseNote: 'Owner-uploaded authorized local MP3',
        requestedBy,
        groupId,
        addedAt: now,
        sizeBytes: item.sizeBytes,
      });
    }
  }

  // 2. Check cached remote results before making outbound requests
  const cachedRemote = readSearchCache(lower);
  if (cachedRemote) {
    for (const track of cachedRemote) {
      results.push({ ...track, groupId, requestedBy, addedAt: now });
    }
    return results;
  }

  // 3. Query Audius and Internet Archive in parallel
  const [audiusSettled, archiveSettled] = await Promise.allSettled([
    searchAudiusTracks(cleanQuery, groupId, requestedBy),
    searchArchiveTracks(cleanQuery, groupId, requestedBy),
  ]);

  const remoteResults: MusicTrack[] = [];
  if (audiusSettled.status === 'fulfilled') {
    remoteResults.push(...audiusSettled.value);
  }
  if (archiveSettled.status === 'fulfilled') {
    remoteResults.push(...archiveSettled.value);
  }

  if (remoteResults.length > 0) {
    writeSearchCache(lower, remoteResults);
    results.push(...remoteResults);
  }

  return results;
}

export async function downloadAuthorizedTrackBuffer(track: MusicTrack): Promise<{
  ok: boolean;
  buffer?: Buffer;
  error?: string;
}> {
  const maxBytes = getGlobalSettings().maxAudioSizeMb * 1024 * 1024;

  if (track.source === 'local' && track.localFile) {
    try {
      const fullPath = resolveSafeChildPath(CONFIG.MUSIC_DIR, track.localFile);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, error: 'Local audio file is no longer available on disk.' };
      }
      const stat = fs.statSync(fullPath);
      if (stat.size > maxBytes) {
        return {
          ok: false,
          error: `Audio file exceeds the ${getGlobalSettings().maxAudioSizeMb} MB upload limit.`,
        };
      }
      const buf = fs.readFileSync(fullPath);
      if (!isValidMp3Buffer(buf)) {
        return { ok: false, error: 'File does not pass MP3 format validation.' };
      }
      return { ok: true, buffer: buf };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to read local MP3.' };
    }
  }

  if (!track.streamUrl || !isAllowedRemoteUrl(track.streamUrl)) {
    return {
      ok: false,
      error: 'Track source URL is not from an authorized legal audio provider.',
    };
  }

  try {
    const res = await fetch(track.streamUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      return { ok: false, error: `Audio provider returned status ${res.status}.` };
    }
    if (res.url && isPrivateOrLocalHostname(new URL(res.url).hostname)) {
      return { ok: false, error: 'Blocked redirect to disallowed host.' };
    }

    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      return {
        ok: false,
        error: `Track size (${(contentLength / (1024 * 1024)).toFixed(1)} MB) exceeds the ${
          getGlobalSettings().maxAudioSizeMb
        } MB limit.`,
      };
    }

    const reader = res.body?.getReader();
    if (!reader) {
      return { ok: false, error: 'Empty audio stream received.' };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            error: `Audio download stopped because it exceeds the ${
              getGlobalSettings().maxAudioSizeMb
            } MB limit.`,
          };
        }
        chunks.push(value);
      }
    }

    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    if (!isValidMp3Buffer(buffer)) {
      return { ok: false, error: 'Downloaded audio stream is not a valid MP3 file.' };
    }
    return { ok: true, buffer };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to retrieve authorized audio.',
    };
  }
}

class MusicQueueManager {
  private queues = new Map<string, MusicQueueState>();
  private listeners = new Set<QueueListener>();

  onChange(listener: QueueListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  restoreFromDb(): number {
    const saved = loadAllMusicQueueStates();
    this.queues.clear();
    for (const q of saved) {
      this.queues.set(q.groupId, q);
    }
    return saved.length;
  }

  private persist(groupId: string): void {
    const q = this.queues.get(groupId);
    if (!q) return;
    try {
      saveMusicQueueState(q);
    } catch {
      // Non-fatal persistence error
    }
  }

  private emit(): void {
    const snapshot = this.getAllQueues();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private ensure(groupId: string, groupName = 'WhatsApp Group'): MusicQueueState {
    let q = this.queues.get(groupId);
    if (!q) {
      q = {
        groupId,
        groupName,
        nowPlaying: null,
        status: 'idle',
        queue: [],
      };
      this.queues.set(groupId, q);
    } else if (groupName && groupName !== 'WhatsApp Group') {
      q.groupName = groupName;
    }
    return q;
  }

  getQueue(groupId: string, groupName = 'WhatsApp Group'): MusicQueueState {
    const q = this.ensure(groupId, groupName);
    return { ...q, queue: [...q.queue] };
  }

  getAllQueues(): MusicQueueState[] {
    return Array.from(this.queues.values()).map((q) => ({ ...q, queue: [...q.queue] }));
  }

  enqueueOrPlay(groupId: string, groupName: string, track: MusicTrack): {
    startedImmediately: boolean;
    position: number;
    state: MusicQueueState;
  } {
    const q = this.ensure(groupId, groupName);
    if (!q.nowPlaying || q.status === 'idle') {
      q.nowPlaying = track;
      q.status = 'playing';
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
      state: this.getQueue(groupId, groupName),
    };
  }

  skip(groupId: string): { skipped: MusicTrack | null; next: MusicTrack | null } {
    const q = this.ensure(groupId);
    const skipped = q.nowPlaying;
    const next = q.queue.shift() ?? null;
    q.nowPlaying = next;
    q.status = next ? 'playing' : 'idle';
    this.persist(groupId);
    this.emit();
    return { skipped, next };
  }

  stop(groupId: string): void {
    const q = this.ensure(groupId);
    q.nowPlaying = null;
    q.queue = [];
    q.status = 'idle';
    this.persist(groupId);
    this.emit();
  }

  pause(groupId: string): boolean {
    const q = this.ensure(groupId);
    if (!q.nowPlaying || q.status !== 'playing') return false;
    q.status = 'paused';
    this.persist(groupId);
    this.emit();
    return true;
  }

  resume(groupId: string): boolean {
    const q = this.ensure(groupId);
    if (!q.nowPlaying || q.status !== 'paused') return false;
    q.status = 'playing';
    this.persist(groupId);
    this.emit();
    return true;
  }
}

export const musicManager = new MusicQueueManager();
