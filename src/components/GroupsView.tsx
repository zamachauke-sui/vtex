import { useState } from 'react';
import { RefreshCw, Send, Volume2, VolumeX } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { GroupSettings } from '../shared/types.ts';

interface GroupsViewProps {
  groups: GroupSettings[];
  isConnected: boolean;
  onSyncGroups: () => void;
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function GroupsView({
  groups,
  isConnected,
  onSyncGroups,
  onRefresh,
  onToast,
}: GroupsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(groups[0]?.groupId || '');
  const selected = groups.find((g) => g.groupId === selectedId) || groups[0] || null;
  const [rulesDraft, setRulesDraft] = useState<string | null>(null);
  const [welcomeDraft, setWelcomeDraft] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [saving, setSaving] = useState(false);

  async function toggleFlag(
    group: GroupSettings,
    field: 'welcomeEnabled' | 'goodbyeEnabled' | 'antispamEnabled' | 'antilinkEnabled'
  ) {
    setSaving(true);
    try {
      await api.updateGroup(group.groupId, { [field]: !group[field] });
      onRefresh();
      onToast(`Updated ${group.name} settings.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', true);
    } finally {
      setSaving(false);
    }
  }

  async function toggleMute(group: GroupSettings) {
    setSaving(true);
    try {
      await api.setGroupMuted(group.groupId, !group.muted);
      onRefresh();
      onToast(group.muted ? `Unmuted ${group.name}.` : `Muted ${group.name} (admins only).`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not change mute state.', true);
    } finally {
      setSaving(false);
    }
  }

  async function saveTexts(group: GroupSettings) {
    setSaving(true);
    try {
      await api.updateGroup(group.groupId, {
        rules: rulesDraft ?? group.rules,
        welcomeMessage: welcomeDraft ?? group.welcomeMessage,
      });
      setRulesDraft(null);
      setWelcomeDraft(null);
      onRefresh();
      onToast('Saved group rules and welcome message.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save group text.', true);
    } finally {
      setSaving(false);
    }
  }

  async function sendAnnouncement(group: GroupSettings) {
    if (!announcement.trim()) return;
    setSaving(true);
    try {
      await api.announceGroup(group.groupId, announcement.trim());
      setAnnouncement('');
      onToast(`Announcement sent to ${group.name}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Announcement failed.', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Multi-Group Management
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Configure rules, welcome/goodbye automation, anti-spam, and anti-link independently per
            group.
          </p>
        </div>
        <button
          type="button"
          disabled={!isConnected || saving}
          onClick={onSyncGroups}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-sm font-medium transition-colors whitespace-nowrap"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Sync Groups</span>
        </button>
      </div>

      {groups.length === 0 ? (
        <div className="surface-panel rounded-2xl p-12 text-center">
          <h2 className="font-display text-lg font-semibold text-white">No WhatsApp Groups Synced</h2>
          <p className="mt-2 text-sm text-zinc-400 max-w-md mx-auto">
            Connect your WhatsApp account on the QR Connection page, then click Sync Groups to load
            every group the bot participates in.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 space-y-2">
            {groups.map((g) => {
              const active = selected?.groupId === g.groupId;
              return (
                <button
                  key={g.groupId}
                  type="button"
                  onClick={() => {
                    setSelectedId(g.groupId);
                    setRulesDraft(null);
                    setWelcomeDraft(null);
                  }}
                  className={`w-full text-left p-4 rounded-xl border transition-colors ${
                    active
                      ? 'bg-emerald-500/10 border-emerald-500/35'
                      : 'surface-panel hover:border-white/20'
                  }`}
                >
                  <p className="font-medium text-sm text-white truncate">{g.name}</p>
                  <p className="mt-1 text-xs text-zinc-400 tabular-nums">
                    {g.memberCount} members · {g.adminCount} admins ·{' '}
                    {g.botIsAdmin ? 'Bot Admin' : 'Member'}
                  </p>
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="lg:col-span-8 surface-panel rounded-2xl p-6 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.07] pb-5">
                <div>
                  <h2 className="font-display text-xl font-semibold text-white">{selected.name}</h2>
                  <p className="mt-1 text-xs text-zinc-400 tabular-nums">
                    {selected.messagesCount} messages · {selected.commandsCount} commands ·{' '}
                    {selected.memberCount} members
                  </p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => toggleMute(selected)}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap"
                >
                  {selected.muted ? (
                    <>
                      <Volume2 className="w-4 h-4 text-emerald-400" />
                      <span>Unmute Group</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="w-4 h-4 text-amber-400" />
                      <span>Mute Group</span>
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(
                  [
                    ['welcomeEnabled', 'Welcome Messages', 'Greet new members on join'],
                    ['goodbyeEnabled', 'Goodbye Messages', 'Send farewell on leave'],
                    ['antispamEnabled', 'Anti-Spam Guard', 'Warn & limit rapid flooding'],
                    ['antilinkEnabled', 'Anti-Link Guard', 'Moderate unwanted invite/web links'],
                  ] as const
                ).map(([key, label, desc]) => (
                  <button
                    key={key}
                    type="button"
                    disabled={saving}
                    onClick={() => toggleFlag(selected, key)}
                    className="flex items-center justify-between gap-3 p-4 rounded-xl bg-[#090e0b] border border-white/[0.08] hover:border-white/20 transition-colors text-left"
                  >
                    <div>
                      <p className="text-sm font-medium text-zinc-100">{label}</p>
                      <p className="text-xs text-zinc-500 mt-0.5">{desc}</p>
                    </div>
                    <span
                      className={`text-xs font-semibold tabular-nums shrink-0 ${
                        selected[key] ? 'text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {selected[key] ? 'ON' : 'OFF'}
                    </span>
                  </button>
                ))}
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Custom Group Rules (!rules)
                  </label>
                  <textarea
                    rows={4}
                    value={rulesDraft ?? selected.rules}
                    onChange={(e) => setRulesDraft(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500/60"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Welcome Message Template (supports {'{user}'} and {'{group}'})
                  </label>
                  <textarea
                    rows={2}
                    value={welcomeDraft ?? selected.welcomeMessage}
                    onChange={(e) => setWelcomeDraft(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500/60"
                  />
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => saveTexts(selected)}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
                >
                  Save Group Text
                </button>
              </div>

              <div className="border-t border-white/[0.07] pt-5">
                <label className="block text-xs font-medium text-zinc-300 mb-2">
                  Send Announcement to {selected.name}
                </label>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={announcement}
                    onChange={(e) => setAnnouncement(e.target.value)}
                    placeholder="Write an announcement mentioning all members..."
                    className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
                  />
                  <button
                    type="button"
                    disabled={saving || !isConnected || !announcement.trim()}
                    onClick={() => sendAnnouncement(selected)}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 disabled:opacity-45 text-white text-xs font-medium transition-colors whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Announce</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
