import { useState, type FormEvent } from 'react';
import { Pause, Play, Search, Send, SkipForward, Square, Trash2, Upload } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { GroupSettings, LocalAudioAsset, MusicQueueState, MusicTrack } from '../shared/types.ts';

interface MusicViewProps {
  groups: GroupSettings[];
  queues: MusicQueueState[];
  localTracks: LocalAudioAsset[];
  isConnected: boolean;
  maxAudioSizeMb: number;
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

function fmtDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function MusicView({
  groups,
  queues,
  localTracks,
  isConnected,
  maxAudioSizeMb,
  onRefresh,
  onToast,
}: MusicViewProps) {
  const [targetGroupId, setTargetGroupId] = useState<string>(groups[0]?.groupId || '');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MusicTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);

  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadArtist, setUploadArtist] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const activeGroupId = targetGroupId || groups[0]?.groupId || '';

  async function handleSearch(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await api.searchMusic(query.trim(), activeGroupId || 'dashboard');
      setResults(res.tracks);
      if (res.tracks.length === 0) {
        onToast('No legally downloadable MP3 tracks found for that search.', true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Music search failed.', true);
    } finally {
      setSearching(false);
    }
  }

  async function handleSend(track: MusicTrack) {
    if (!activeGroupId) {
      onToast('Select a target WhatsApp group first.', true);
      return;
    }
    setSendingId(track.id);
    try {
      await api.sendMusicTrack(activeGroupId, track);
      onToast(`Sent "${track.title}" to WhatsApp group.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not send MP3 track.', true);
    } finally {
      setSendingId(null);
    }
  }

  async function handleQueueControl(groupId: string, action: 'skip' | 'stop' | 'pause' | 'resume') {
    try {
      await api.controlMusic(groupId, action);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Queue control failed.', true);
    }
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!uploadFile) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('audio', uploadFile);
      if (uploadTitle.trim()) fd.append('title', uploadTitle.trim());
      if (uploadArtist.trim()) fd.append('artist', uploadArtist.trim());
      await api.uploadMp3(fd);
      setUploadTitle('');
      setUploadArtist('');
      setUploadFile(null);
      onRefresh();
      onToast('Uploaded authorized MP3 to local library.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed.', true);
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteLocal(filename: string) {
    try {
      await api.deleteLocalMp3(filename);
      onRefresh();
      onToast('Removed local MP3 track.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', true);
    }
  }

  return (
    <div className="space-y-6">
      <div className="surface-panel rounded-2xl p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        <div className="lg:col-span-3">
          <div className="aspect-square max-w-[160px] rounded-xl overflow-hidden bg-[#0b110e] border border-white/[0.08]">
            <img
              src="/src/assets/images/music_deck_art_1798388886042.jpg"
              alt="Minimalist matte black and emerald audio disc"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
        <div className="lg:col-span-9 space-y-3">
          <p className="text-xs font-medium text-emerald-400">
            Authorized Audio Delivery · Max {maxAudioSizeMb} MB per MP3
          </p>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Legal Music Search & Group Queue
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed max-w-2xl">
            Commands like <span className="font-mono text-zinc-200">!play</span> search your
            owner-uploaded MP3 library, the open Audius artist API, and Creative Commons Internet
            Archive recordings. Copyrighted tracks unavailable legally are politely declined rather
            than scraped from unauthorized sites.
          </p>
        </div>
      </div>

      {/* Search & Dispatch */}
      <div className="surface-panel rounded-xl p-6 space-y-5">
        <form onSubmit={handleSearch} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-6 relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search licensed tracks (e.g., electronic, ambient, acoustic)..."
              className="w-full pl-9 pr-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div className="md:col-span-4">
            <select
              value={activeGroupId}
              onChange={(e) => setTargetGroupId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-200 focus:outline-none focus:border-emerald-500/60"
            >
              {groups.length === 0 ? (
                <option value="">No synced groups yet</option>
              ) : (
                groups.map((g) => (
                  <option key={g.groupId} value={g.groupId}>
                    {g.name}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              {searching ? 'Searching...' : 'Search'}
            </button>
          </div>
        </form>

        {results.length > 0 && (
          <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
            {results.map((track) => (
              <div
                key={track.id}
                className="py-3.5 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white truncate">{track.title}</p>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {track.artist} · {fmtDuration(track.durationSec)} ·{' '}
                    <span className="capitalize text-emerald-400">{track.source}</span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!isConnected || !activeGroupId || sendingId === track.id}
                  onClick={() => handleSend(track)}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 disabled:opacity-45 text-xs font-medium text-zinc-100 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{sendingId === track.id ? 'Sending...' : 'Send MP3'}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active Queues & Local Library */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 surface-panel rounded-xl p-6 space-y-4">
          <h2 className="font-display text-lg font-semibold text-white">Active Group Queues</h2>
          {queues.filter((q) => q.nowPlaying || q.queue.length > 0).length === 0 ? (
            <p className="text-sm text-zinc-500 py-6">
              No active group music queues. Use <span className="font-mono text-zinc-300">!play</span>{' '}
              in WhatsApp or search above to queue an authorized MP3.
            </p>
          ) : (
            <div className="space-y-4">
              {queues
                .filter((q) => q.nowPlaying || q.queue.length > 0)
                .map((q) => (
                  <div
                    key={q.groupId}
                    className="p-4 rounded-xl bg-[#090e0b] border border-white/[0.08] space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium text-white truncate">{q.groupName}</p>
                      <span className="text-xs text-emerald-400 capitalize">{q.status}</span>
                    </div>
                    {q.nowPlaying && (
                      <p className="text-xs text-zinc-300">
                        Now: {q.nowPlaying.title} — {q.nowPlaying.artist}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {q.status === 'playing' ? (
                        <button
                          type="button"
                          onClick={() => handleQueueControl(q.groupId, 'pause')}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-200"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          <span>Pause</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleQueueControl(q.groupId, 'resume')}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-200"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Resume</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleQueueControl(q.groupId, 'skip')}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-200"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                        <span>Skip</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleQueueControl(q.groupId, 'stop')}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-xs text-red-300"
                      >
                        <Square className="w-3.5 h-3.5" />
                        <span>Stop</span>
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-6 surface-panel rounded-xl p-6 space-y-5">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Authorized Local MP3 Library
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Upload audio files you own or have permission to share via{' '}
              <span className="font-mono text-zinc-300">!play</span>.
            </p>
          </div>

          <form onSubmit={handleUpload} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Track title"
                className="px-3 py-2 rounded-lg bg-[#090e0b] border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
              />
              <input
                type="text"
                value={uploadArtist}
                onChange={(e) => setUploadArtist(e.target.value)}
                placeholder="Artist name"
                className="px-3 py-2 rounded-lg bg-[#090e0b] border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept=".mp3,audio/mpeg"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="text-xs text-zinc-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-white/[0.08] file:text-xs file:font-medium file:text-zinc-100 hover:file:bg-white/[0.14]"
              />
              <button
                type="submit"
                disabled={uploading || !uploadFile}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-medium whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{uploading ? 'Uploading...' : 'Upload MP3'}</span>
              </button>
            </div>
          </form>

          {localTracks.length > 0 && (
            <div className="divide-y divide-white/[0.06] border-t border-white/[0.07]">
              {localTracks.map((t) => (
                <div key={t.filename} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-zinc-100 truncate">{t.title}</p>
                    <p className="text-[11px] text-zinc-500 tabular-nums">
                      {t.artist} · {(t.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteLocal(t.filename)}
                    aria-label={`Delete ${t.title}`}
                    className="p-1.5 text-zinc-500 hover:text-red-400 rounded-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
