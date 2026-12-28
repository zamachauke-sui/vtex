import { useMemo, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { ActivityLog, LogLevel } from '../shared/types.ts';

interface LogsViewProps {
  logs: ActivityLog[];
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

const LEVELS: Array<'all' | LogLevel> = ['all', 'command', 'info', 'success', 'warn', 'error'];

const LEVEL_COLORS: Record<LogLevel, string> = {
  info: 'text-zinc-300',
  success: 'text-emerald-400',
  warn: 'text-amber-300',
  error: 'text-red-400',
  command: 'text-emerald-300',
};

export function LogsView({ logs, onRefresh, onToast }: LogsViewProps) {
  const [level, setLevel] = useState<'all' | LogLevel>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (level !== 'all' && entry.level !== level) return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        (entry.groupName || '').toLowerCase().includes(q) ||
        (entry.actor || '').toLowerCase().includes(q)
      );
    });
  }, [logs, level, query]);

  async function handleClear() {
    try {
      await api.clearLogs();
      onRefresh();
      onToast('Cleared activity logs.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to clear logs.', true);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Real-Time Activity Logs
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Live event stream pushed from Socket.IO and persisted to SQLite.
          </p>
        </div>

        <button
          type="button"
          onClick={handleClear}
          className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-medium text-zinc-300 whitespace-nowrap"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Clear Logs</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0f1612] border border-white/[0.07] rounded-xl">
          {LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setLevel(l)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors ${
                level === l ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {l}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter logs..."
            className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#0f1612] border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
        </div>
      </div>

      <div className="surface-panel rounded-xl overflow-hidden">
        <div className="divide-y divide-white/[0.05]">
          {filtered.map((entry) => (
            <div
              key={entry.id}
              className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-white/[0.02]"
            >
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <span
                  className={`font-mono text-[11px] uppercase w-16 shrink-0 ${LEVEL_COLORS[entry.level]}`}
                >
                  {entry.level}
                </span>
                <div className="min-w-0">
                  <p className="text-xs text-zinc-100 break-words">{entry.message}</p>
                  <p className="text-[11px] text-zinc-500">
                    {entry.category}
                    {entry.groupName ? ` · ${entry.groupName}` : ''}
                    {entry.actor ? ` · ${entry.actor}` : ''}
                  </p>
                </div>
              </div>
              <span className="font-mono tabular-nums text-[11px] text-zinc-500 shrink-0">
                {new Date(entry.createdAt).toLocaleString()}
              </span>
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="px-6 py-10 text-center text-sm text-zinc-500">No matching logs found.</p>
          )}
        </div>
      </div>
    </div>
  );
}
