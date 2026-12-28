import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, ArrowRight } from 'lucide-react';
import { api, setAuthToken } from '../lib/api.ts';

interface AuthGateProps {
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  onAuthenticated: () => void;
}

export function AuthGate({ needsSetup, envPasscodeConfigured, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (needsSetup && password.trim().length < 8) {
      setError('Choose a password with at least 8 characters.');
      return;
    }
    if (needsSetup && password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = needsSetup ? await api.setupOwner(password) : await api.loginOwner(password);
      setAuthToken(res.token);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to authenticate.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-6 bg-[#080c0a] relative overflow-hidden">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 surface-panel rounded-2xl overflow-hidden">
        <div className="lg:col-span-6 relative min-h-[240px] lg:min-h-[460px] bg-[#0b110e] overflow-hidden">
          <img
            src="/src/assets/images/hero_bot_core_1798388885369.jpg"
            alt="GroupGuide AI geometric obsidian glass core"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-85"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#080c0a] via-[#080c0a]/45 to-transparent" />
          <div className="absolute bottom-0 left-0 right-0 p-7">
            <p className="font-display text-2xl font-semibold tracking-tight text-white">
              GroupGuide AI
            </p>
            <p className="mt-2 text-sm text-zinc-300 leading-relaxed max-w-sm">
              Multi-group WhatsApp automation console with QR pairing, moderation controls,
              persistent SQLite storage, and legal audio queues.
            </p>
          </div>
        </div>

        <div className="lg:col-span-6 p-8 lg:p-10 flex flex-col justify-center">
          <div className="flex items-center gap-2.5 text-emerald-400 text-xs font-medium mb-4">
            {needsSetup ? <ShieldCheck className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            <span>{needsSetup ? 'First-run owner setup' : 'Protected control panel'}</span>
          </div>

          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {needsSetup ? 'Create Owner Password' : 'Sign in to Dashboard'}
          </h1>
          <p className="mt-2 text-sm text-zinc-400 leading-relaxed">
            {needsSetup
              ? 'Protect your WhatsApp QR session, group moderation rules, and global bot configuration with an owner password stored securely as a salted hash.'
              : envPasscodeConfigured
                ? 'Enter the dashboard passcode configured in your environment settings.'
                : 'Enter your owner password to manage WhatsApp connections, commands, and groups.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <div>
              <label
                htmlFor="owner-password"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                {needsSetup ? 'New owner password' : 'Owner password'}
              </label>
              <input
                id="owner-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={needsSetup ? 'new-password' : 'current-password'}
                placeholder={needsSetup ? 'Minimum 8 characters' : 'Enter password'}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/70 transition-colors"
                required
              />
            </div>

            {needsSetup && (
              <div>
                <label
                  htmlFor="confirm-password"
                  className="block text-xs font-medium text-zinc-300 mb-1.5"
                >
                  Confirm password
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Re-enter password"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/70 transition-colors"
                  required
                />
              </div>
            )}

            {error && (
              <div className="px-3.5 py-2.5 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <span>
                {submitting
                  ? 'Verifying...'
                  : needsSetup
                    ? 'Claim Owner Access'
                    : 'Unlock Dashboard'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
