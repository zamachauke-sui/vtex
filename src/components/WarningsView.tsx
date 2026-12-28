import { useState, type FormEvent } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { GroupSettings, ReportRecord, WarningSummary } from '../shared/types.ts';

interface WarningsViewProps {
  groups: GroupSettings[];
  warnings: WarningSummary[];
  reports: ReportRecord[];
  maxWarnings: number;
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function WarningsView({
  groups,
  warnings,
  reports,
  maxWarnings,
  onRefresh,
  onToast,
}: WarningsViewProps) {
  const [groupId, setGroupId] = useState(groups[0]?.groupId || '');
  const [userPhone, setUserPhone] = useState('');
  const [userName, setUserName] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleAddWarning(e: FormEvent) {
    e.preventDefault();
    const gid = groupId || groups[0]?.groupId;
    if (!gid) {
      onToast('Sync or select a group before issuing a warning.', true);
      return;
    }
    setSubmitting(true);
    try {
      await api.addWarning({
        groupId: gid,
        userPhone,
        userName: userName || undefined,
        reason,
      });
      setUserPhone('');
      setUserName('');
      setReason('');
      onRefresh();
      onToast('Warning recorded in SQLite.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not add warning.', true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReset(w: WarningSummary) {
    try {
      await api.resetWarnings(w.groupId, w.userId);
      onRefresh();
      onToast(`Reset warnings for ${w.userName}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not reset warnings.', true);
    }
  }

  async function handleReportStatus(id: number, status: 'resolved' | 'dismissed') {
    try {
      await api.updateReportStatus(id, status);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Report update failed.', true);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
          Warning & Report Management
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Members are auto-removed when warnings reach {maxWarnings} (when the bot is Group Admin).
        </p>
      </div>

      {/* Add Warning Form */}
      <form onSubmit={handleAddWarning} className="surface-panel rounded-xl p-6 space-y-4">
        <h2 className="font-display text-base font-semibold text-white">Issue Manual Warning</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <select
            value={groupId || groups[0]?.groupId || ''}
            onChange={(e) => setGroupId(e.target.value)}
            className="px-3 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-200 focus:outline-none focus:border-emerald-500/60"
          >
            {groups.length === 0 ? (
              <option value="">No synced groups</option>
            ) : (
              groups.map((g) => (
                <option key={g.groupId} value={g.groupId}>
                  {g.name}
                </option>
              ))
            )}
          </select>
          <input
            type="text"
            value={userPhone}
            onChange={(e) => setUserPhone(e.target.value)}
            placeholder="Phone (e.g. 27821234567)"
            required
            className="px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
          <input
            type="text"
            value={userName}
            onChange={(e) => setUserName(e.target.value)}
            placeholder="Display name (optional)"
            className="px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason for warning"
            required
            className="px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
        </div>
        <button
          type="submit"
          disabled={submitting || groups.length === 0}
          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-medium transition-colors"
        >
          {submitting ? 'Saving...' : 'Record Warning'}
        </button>
      </form>

      {/* Active Warnings Table */}
      <div className="surface-panel rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.07]">
          <h2 className="font-display text-base font-semibold text-white">Active Member Warnings</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] text-left text-xs text-zinc-400">
                <th className="px-6 py-3 font-medium">Member</th>
                <th className="px-6 py-3 font-medium">Group</th>
                <th className="px-6 py-3 font-medium">Latest Reason</th>
                <th className="px-6 py-3 font-medium text-right">Count</th>
                <th className="px-6 py-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {warnings.map((w) => (
                <tr key={`${w.groupId}:${w.userId}`} className="hover:bg-white/[0.02]">
                  <td className="px-6 py-3">
                    <p className="text-xs font-medium text-zinc-100">{w.userName}</p>
                    <p className="text-[11px] font-mono text-zinc-500">+{w.userPhone}</p>
                  </td>
                  <td className="px-6 py-3 text-xs text-zinc-300">{w.groupName}</td>
                  <td className="px-6 py-3 text-xs text-zinc-400">{w.lastReason}</td>
                  <td className="px-6 py-3 text-right font-mono tabular-nums text-xs text-amber-300">
                    {w.count}/{maxWarnings}
                  </td>
                  <td className="px-6 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => handleReset(w)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-200 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset</span>
                    </button>
                  </td>
                </tr>
              ))}
              {warnings.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-sm text-zinc-500">
                    No active warnings recorded.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reports Queue */}
      <div className="surface-panel rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.07]">
          <h2 className="font-display text-base font-semibold text-white">Member Reports (!report)</h2>
        </div>
        <div className="divide-y divide-white/[0.05]">
          {reports.map((r) => (
            <div key={r.id} className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-sm text-zinc-100">
                  Reported +{r.reportedUserId} · <span className="text-zinc-400">{r.groupName}</span>
                </p>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {r.reason} · By {r.reportedBy} ·{' '}
                  <span
                    className={
                      r.status === 'open'
                        ? 'text-amber-400'
                        : r.status === 'resolved'
                          ? 'text-emerald-400'
                          : 'text-zinc-500'
                    }
                  >
                    {r.status}
                  </span>
                </p>
              </div>
              {r.status === 'open' && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleReportStatus(r.id, 'resolved')}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-xs text-emerald-300"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Resolve</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleReportStatus(r.id, 'dismissed')}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-zinc-300"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Dismiss</span>
                  </button>
                </div>
              )}
            </div>
          ))}
          {reports.length === 0 && (
            <p className="px-6 py-8 text-center text-sm text-zinc-500">
              No member reports submitted yet.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
