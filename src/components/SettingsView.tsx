import { useEffect, useState, type FormEvent } from 'react';
import { Download, Save, Terminal } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { GlobalBotSettings } from '../shared/types.ts';

interface SettingsViewProps {
  settings: GlobalBotSettings;
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function SettingsView({ settings, onRefresh, onToast }: SettingsViewProps) {
  const [form, setForm] = useState<GlobalBotSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  async function handleDownloadZip() {
    setDownloading(true);
    try {
      await api.downloadProjectZip();
      onToast('Downloading groupguide-ai-project.zip...');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Download failed.', true);
    } finally {
      setDownloading(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.updateSettings(form);
      onRefresh();
      onToast('Global bot settings saved to SQLite.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save settings.', true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
          Global Bot Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Owner-only configuration applied across all WhatsApp groups.
        </p>
      </div>

      <form onSubmit={handleSave} className="surface-panel rounded-2xl p-6 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">Bot Name</label>
            <input
              type="text"
              value={form.botName}
              onChange={(e) => setForm({ ...form, botName: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">Command Prefix</label>
            <input
              type="text"
              maxLength={2}
              value={form.prefix}
              onChange={(e) => setForm({ ...form, prefix: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono text-emerald-400 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">Owner Name</label>
            <input
              type="text"
              value={form.ownerName}
              onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              Owner WhatsApp Number (digits only)
            </label>
            <input
              type="text"
              value={form.ownerNumber}
              onChange={(e) => setForm({ ...form, ownerNumber: e.target.value.replace(/[^\d]/g, '') })}
              placeholder="27821234567"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              Max Warnings Before Kick
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={form.maxWarnings}
              onChange={(e) => setForm({ ...form, maxWarnings: Number(e.target.value) })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              Command Cooldown (ms)
            </label>
            <input
              type="number"
              min={250}
              max={15000}
              step={100}
              value={form.commandCooldownMs}
              onChange={(e) => setForm({ ...form, commandCooldownMs: Number(e.target.value) })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              Anti-Spam Limit (msgs per {form.spamWindowSeconds}s)
            </label>
            <input
              type="number"
              min={3}
              max={30}
              value={form.spamLimitPerWindow}
              onChange={(e) => setForm({ ...form, spamLimitPerWindow: Number(e.target.value) })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              Max MP3 File Size (MB)
            </label>
            <input
              type="number"
              min={1}
              max={16}
              value={form.maxAudioSizeMb}
              onChange={(e) => setForm({ ...form, maxAudioSizeMb: Number(e.target.value) })}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
          <label className="flex items-center justify-between gap-3 p-4 rounded-xl bg-[#090e0b] border border-white/[0.08] cursor-pointer">
            <div>
              <p className="text-sm font-medium text-zinc-100">Auto Start on Boot</p>
              <p className="text-xs text-zinc-500">Connect saved session automatically</p>
            </div>
            <input
              type="checkbox"
              checked={form.autoStart}
              onChange={(e) => setForm({ ...form, autoStart: e.target.checked })}
              className="w-4 h-4 accent-emerald-500"
            />
          </label>
          <label className="flex items-center justify-between gap-3 p-4 rounded-xl bg-[#090e0b] border border-white/[0.08] cursor-pointer">
            <div>
              <p className="text-sm font-medium text-zinc-100">Automatic Reconnect</p>
              <p className="text-xs text-zinc-500">10s × 10 retries, then longer delays</p>
            </div>
            <input
              type="checkbox"
              checked={form.autoReconnect}
              onChange={(e) => setForm({ ...form, autoReconnect: e.target.checked })}
              className="w-4 h-4 accent-emerald-500"
            />
          </label>
          <div className="flex items-center justify-between gap-3 p-4 rounded-xl bg-[#090e0b] border border-white/[0.08]">
            <div>
              <p className="text-sm font-medium text-zinc-100">Command Access</p>
              <p className="text-xs text-zinc-500">Owner &amp; Group Admins only</p>
            </div>
            <span className="text-xs font-semibold text-emerald-400 shrink-0">Protected</span>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-300 mb-1.5">
            Default Rules Template for New Groups
          </label>
          <textarea
            rows={4}
            value={form.defaultRules}
            onChange={(e) => setForm({ ...form, defaultRules: e.target.value })}
            className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500/60"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors"
        >
          <Save className="w-4 h-4" />
          <span>{saving ? 'Saving...' : 'Save Settings'}</span>
        </button>
      </form>

      <div className="surface-panel rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-emerald-400">
            <Terminal className="w-4 h-4" />
            <h2 className="font-display text-base font-semibold text-white">
              Download Project Folder &amp; Windows 10 Setup
            </h2>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadZip}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloading ? 'Preparing ZIP...' : 'Download Project (.zip)'}</span>
          </button>
        </div>
        <p className="text-xs text-zinc-400 leading-relaxed">
          Exports the clean project folder (<span className="font-mono text-zinc-300">groupguide-ai/</span>)
          including source code, <span className="font-mono text-zinc-300">ecosystem.config.js</span>,
          startup scripts, <span className="font-mono text-zinc-300">.env.example</span>, and{' '}
          <span className="font-mono text-zinc-300">README.md</span>. Private session files,
          databases, secrets, and <span className="font-mono text-zinc-300">node_modules/</span> are
          excluded automatically.
        </p>
        <pre className="p-4 rounded-lg bg-[#070a08] border border-white/[0.07] font-mono text-xs text-zinc-200 overflow-x-auto leading-relaxed">
{`copy .env.example .env
npm install
npm run build
powershell -ExecutionPolicy Bypass -File scripts\\setup-pm2-windows.ps1`}
        </pre>
        <p className="text-xs text-zinc-500">
          Then open <span className="font-mono text-zinc-300">http://localhost:3000</span>, claim
          your owner password, and link your WhatsApp account via QR code. Full instructions are in{' '}
          <span className="font-mono text-zinc-300">README.md</span>.
        </p>
      </div>
    </div>
  );
}
