import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Download, Play, Power, QrCode, Radio, RefreshCw, RotateCw, Square } from 'lucide-react';
import type { DashboardSnapshot } from '../shared/types.ts';
import type { NavSection } from './Sidebar.tsx';

interface HomeViewProps {
  data: DashboardSnapshot;
  onNavigate: (section: NavSection) => void;
  onSyncGroups: () => void;
  onBroadcastOnline: () => void;
  onStartBot: () => void;
  onStopBot: () => void;
  onRestartBot: () => void;
  onToggleAutoStart: () => void;
  onDownloadZip: () => void;
  busy: boolean;
}

const CONNECTION_LABELS: Record<string, string> = {
  disconnected: 'Disconnected',
  waiting_for_qr: 'Waiting for QR scan',
  qr_generated: 'QR code generated',
  waiting_for_pairing_code: 'Waiting for pairing code',
  pairing_code_generated: 'Pairing code ready',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
};

export function HomeView({
  data,
  onNavigate,
  onSyncGroups,
  onBroadcastOnline,
  onStartBot,
  onStopBot,
  onRestartBot,
  onToggleAutoStart,
  onDownloadZip,
  busy,
}: HomeViewProps) {
  const { connection, stats, logs, groups, settings } = data;
  const recentLogs = logs.slice(0, 7);

  return (
    <div className="space-y-6">
      {/* Hero Split Panel */}
      <div className="surface-panel rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div>
            <p className="text-xs font-medium text-emerald-400">
              {CONNECTION_LABELS[connection.status] || connection.status}
              <span className="mx-2 text-zinc-600">·</span>
              <span className="text-zinc-400">
                {connection.account ? `+${connection.account.phone}` : 'No linked device'}
              </span>
            </p>
            <h1 className="mt-3 font-display text-3xl sm:text-4xl font-semibold tracking-tight text-white">
              {data.settings.botName} Command Center
            </h1>
            <p className="mt-3 text-sm text-zinc-400 leading-relaxed max-w-xl">
              Manage WhatsApp Linked Devices pairing, enforce per-group moderation rules, track
              member warnings, execute {data.commands.length} commands, and dispatch authorized MP3 tracks from one
              real-time console.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('connection')}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <QrCode className="w-4 h-4" />
              <span>{connection.status === 'connected' ? 'Connection Status' : 'Link WhatsApp QR'}</span>
            </button>
            <button
              type="button"
              disabled={busy || connection.status !== 'connected'}
              onClick={onSyncGroups}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-200 text-sm font-medium disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Sync Groups</span>
            </button>
            <button
              type="button"
              disabled={busy || connection.status !== 'connected'}
              onClick={onBroadcastOnline}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-sm font-medium disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <Radio className="w-4 h-4" />
              <span>Broadcast Online</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onDownloadZip}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-200 text-sm font-medium disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Download Folder (.zip)</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 relative min-h-[200px] lg:min-h-full bg-[#0b110e] overflow-hidden">
          <img
            src="/src/assets/images/hero_bot_core_1798388885369.jpg"
            alt="GroupGuide AI geometric obsidian hardware core"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-90"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0d1310] via-transparent to-transparent lg:block hidden" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0d1310]/80 via-transparent to-transparent lg:hidden" />
        </div>
      </div>

      {/* Bot Lifecycle & Auto-Start Control Bar */}
      <div className="surface-panel rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-zinc-400">Connection Status</p>
          <p className="text-sm font-semibold text-white">
            {CONNECTION_LABELS[connection.status] || connection.status}
            <span className="mx-2 text-zinc-600">·</span>
            <span className="text-xs font-normal text-zinc-400 tabular-nums">
              {connection.status === 'reconnecting'
                ? `Attempt ${connection.reconnectAttempts} (${connection.retryDelaySeconds}s interval)`
                : connection.hasSavedSession
                  ? 'Saved session preserved'
                  : 'QR scan required once'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busy || connection.status === 'connected'}
            onClick={onStartBot}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-medium transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Start Bot</span>
          </button>
          <button
            type="button"
            disabled={busy || connection.status === 'disconnected'}
            onClick={onStopBot}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 disabled:opacity-45 text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap"
          >
            <Square className="w-3.5 h-3.5 fill-current text-red-400" />
            <span>Stop Bot</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onRestartBot}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 disabled:opacity-45 text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>Restart Bot</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onToggleAutoStart}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
              settings.autoStart
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-white/[0.04] border-white/10 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>Auto Start: {settings.autoStart ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Active Groups</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.totalGroups}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {stats.totalMembers} total members
          </p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Commands Executed</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.totalCommands}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {data.commands.length} available commands
          </p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Tracked Messages</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.totalMessages}
          </p>
          <p className="mt-1 text-xs text-zinc-500">Across linked groups</p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Active Warnings</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.activeWarnings}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {stats.openReports} open reports
          </p>
        </div>
      </div>

      {/* Activity Chart & Live Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 surface-panel rounded-xl p-6">
          <div className="flex items-center justify-between gap-4 mb-5">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">7-Day Group Activity</h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Messages and command executions recorded in SQLite
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('stats')}
              className="flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
            >
              <span>Full Analytics</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-[250px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={stats.dailyActivity} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="emeraldGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="slateGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#71717a" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#71717a" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis dataKey="date" stroke="#71717a" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis stroke="#71717a" fontSize={12} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f1612',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#e6ece8',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="messages"
                  name="Messages"
                  stroke="#a1a1aa"
                  strokeWidth={1.75}
                  fill="url(#slateGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="commands"
                  name="Commands"
                  stroke="#10b981"
                  strokeWidth={2}
                  fill="url(#emeraldGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 surface-panel rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="font-display text-lg font-semibold text-white">Recent Events</h2>
            <button
              type="button"
              onClick={() => onNavigate('logs')}
              className="text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
            >
              View All
            </button>
          </div>

          {recentLogs.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-8">
              <p className="text-sm text-zinc-300">No events logged yet</p>
              <p className="text-xs text-zinc-500 mt-1">
                Link WhatsApp via QR code to stream live activity here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] flex-1">
              {recentLogs.map((log) => (
                <div key={log.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs text-zinc-200 leading-snug break-words">{log.message}</p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      {log.category}
                      {log.groupName ? ` · ${log.groupName}` : ''}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-zinc-500 shrink-0">
                    {new Date(log.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Connected Groups Summary */}
      {groups.length > 0 && (
        <div className="surface-panel rounded-xl p-6">
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="font-display text-lg font-semibold text-white">Synced WhatsApp Groups</h2>
            <button
              type="button"
              onClick={() => onNavigate('groups')}
              className="text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
            >
              Manage Groups
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/[0.08] text-left text-xs text-zinc-400">
                  <th className="pb-3 font-medium">Group Name</th>
                  <th className="pb-3 font-medium text-right">Members</th>
                  <th className="pb-3 font-medium text-right">Messages</th>
                  <th className="pb-3 font-medium text-right">Commands</th>
                  <th className="pb-3 font-medium text-right">Protection</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {groups.slice(0, 5).map((g) => (
                  <tr key={g.groupId} className="hover:bg-white/[0.02]">
                    <td className="py-3 text-zinc-100 font-medium">{g.name}</td>
                    <td className="py-3 text-right font-mono tabular-nums text-zinc-300">
                      {g.memberCount}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-zinc-300">
                      {g.messagesCount}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-emerald-400">
                      {g.commandsCount}
                    </td>
                    <td className="py-3 text-right text-xs text-zinc-400">
                      {g.antispamEnabled ? 'Spam On' : 'Spam Off'} ·{' '}
                      {g.antilinkEnabled ? 'Link On' : 'Link Off'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
