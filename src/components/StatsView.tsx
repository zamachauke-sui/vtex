import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DashboardSnapshot } from '../shared/types.ts';

interface StatsViewProps {
  data: DashboardSnapshot;
}

export function StatsView({ data }: StatsViewProps) {
  const { stats, groups } = data;
  const uptimeHours = ((Date.now() - stats.serverStartedAt) / (1000 * 60 * 60)).toFixed(2);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
          Analytics & Runtime Statistics
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Aggregate command metrics, moderation trends, and Node.js server health.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Server Uptime</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {uptimeHours}h
          </p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Memory (RSS)</p>
          <p className="mt-2 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.memoryRssMb} MB
          </p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Node.js Runtime</p>
          <p className="mt-2 font-mono text-xl font-semibold text-emerald-400 tabular-nums">
            {stats.nodeVersion}
          </p>
        </div>
        <div className="surface-panel rounded-xl p-5">
          <p className="text-xs text-zinc-400">Platform</p>
          <p className="mt-2 font-mono text-xl font-semibold text-zinc-100">{stats.platform}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 surface-panel rounded-xl p-6">
          <h2 className="font-display text-lg font-semibold text-white mb-4">Top Commands</h2>
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stats.topCommands} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis dataKey="name" stroke="#71717a" fontSize={12} tickLine={false} axisLine={false} />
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
                <Bar dataKey="count" name="Executions" fill="#10b981" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 surface-panel rounded-xl p-6">
          <h2 className="font-display text-lg font-semibold text-white mb-4">
            Daily Warnings & Commands
          </h2>
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stats.dailyActivity} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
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
                <Bar dataKey="commands" name="Commands" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="warnings" name="Warnings" fill="#d97706" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="surface-panel rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.07]">
          <h2 className="font-display text-base font-semibold text-white">Per-Group Breakdown</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] text-left text-xs text-zinc-400">
                <th className="px-6 py-3 font-medium">Group</th>
                <th className="px-6 py-3 font-medium text-right">Members</th>
                <th className="px-6 py-3 font-medium text-right">Messages</th>
                <th className="px-6 py-3 font-medium text-right">Commands</th>
                <th className="px-6 py-3 font-medium text-right">Bot Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {groups.map((g) => (
                <tr key={g.groupId}>
                  <td className="px-6 py-3 text-xs text-zinc-100 font-medium">{g.name}</td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums text-xs text-zinc-300">
                    {g.memberCount}
                  </td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums text-xs text-zinc-300">
                    {g.messagesCount}
                  </td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums text-xs text-emerald-400">
                    {g.commandsCount}
                  </td>
                  <td className="px-6 py-3 text-right text-xs text-zinc-400">
                    {g.botIsAdmin ? 'Admin' : 'Member'}
                  </td>
                </tr>
              ))}
              {groups.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-sm text-zinc-500">
                    Connect WhatsApp and sync groups to see per-group metrics.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
