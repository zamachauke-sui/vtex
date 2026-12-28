import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  LogOut,
  Play,
  Power,
  QrCode,
  RefreshCw,
  RotateCw,
  Smartphone,
  Square,
} from 'lucide-react';
import type { BotConnectionState, ConnectionPhase } from '../shared/types.ts';

interface ConnectionViewProps {
  connection: BotConnectionState;
  autoStart: boolean;
  busy: boolean;
  onStartBot: () => void;
  onStopBot: () => void;
  onRestartBot: () => void;
  onToggleAutoStart: () => void;
  onGenerateQr: () => void;
  onRequestPairingCode: (phoneNumber: string) => void;
  onReconnect: () => void;
  onLogout: () => void;
}

const PHASE_COPY: Record<
  ConnectionPhase,
  { label: string; detail: string; colorClass: string }
> = {
  disconnected: {
    label: 'Disconnected',
    detail: 'WhatsApp socket is offline. Choose QR Code or Pairing Code to link your device.',
    colorClass: 'text-zinc-300',
  },
  waiting_for_qr: {
    label: 'Waiting for QR scan',
    detail: 'Initializing Baileys session and requesting a fresh QR code from WhatsApp...',
    colorClass: 'text-amber-300',
  },
  qr_generated: {
    label: 'QR code generated',
    detail: 'Scan the QR code below using WhatsApp > Linked Devices > Link a Device.',
    colorClass: 'text-emerald-300',
  },
  waiting_for_pairing_code: {
    label: 'Waiting for pairing code',
    detail: 'Contacting WhatsApp to generate an 8-character pairing code for your number...',
    colorClass: 'text-amber-300',
  },
  pairing_code_generated: {
    label: 'Pairing code ready',
    detail:
      'Enter the 8-character code in WhatsApp > Linked Devices > Link a Device > Link with phone number instead.',
    colorClass: 'text-emerald-300',
  },
  connecting: {
    label: 'Connecting',
    detail: 'Authenticating with WhatsApp servers using your credentials...',
    colorClass: 'text-amber-300',
  },
  connected: {
    label: 'Connected',
    detail: 'Your WhatsApp account is actively linked and listening for group commands.',
    colorClass: 'text-emerald-400',
  },
  reconnecting: {
    label: 'Reconnecting',
    detail: 'Connection dropped unexpectedly. Automatic backoff reconnect is in progress.',
    colorClass: 'text-amber-300',
  },
};

export function ConnectionView({
  connection,
  autoStart,
  busy,
  onStartBot,
  onStopBot,
  onRestartBot,
  onToggleAutoStart,
  onGenerateQr,
  onRequestPairingCode,
  onReconnect,
  onLogout,
}: ConnectionViewProps) {
  const [method, setMethod] = useState<'qr' | 'pairing'>(
    connection.status === 'waiting_for_pairing_code' ||
      connection.status === 'pairing_code_generated'
      ? 'pairing'
      : 'qr'
  );
  const [phoneNumber, setPhoneNumber] = useState(connection.pairingPhone || '');
  const [copied, setCopied] = useState(false);

  const phaseInfo = PHASE_COPY[connection.status];

  function handlePairingSubmit(e: FormEvent) {
    e.preventDefault();
    const digits = phoneNumber.replace(/[^\d]/g, '');
    if (digits.length < 7) return;
    onRequestPairingCode(digits);
  }

  async function handleCopyCode() {
    if (!connection.pairingCode) return;
    try {
      await navigator.clipboard.writeText(connection.pairingCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Pairing Display Panel */}
        <div className="lg:col-span-5 surface-panel rounded-2xl p-6 sm:p-8 flex flex-col items-center justify-center text-center gap-5">
          {connection.status === 'connected' && connection.account ? (
            <div className="py-8 flex flex-col items-center">
              <div className="w-16 h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mb-4">
                <CheckCircle2 className="w-8 h-8 text-emerald-400" />
              </div>
              <h2 className="font-display text-xl font-semibold text-white">Device Linked</h2>
              <p className="mt-2 text-sm text-zinc-300">{connection.account.name}</p>
              <p className="mt-1 text-xs font-mono tabular-nums text-zinc-400">
                +{connection.account.phone}
              </p>
              <p className="mt-4 text-xs text-zinc-500 max-w-xs">
                Session credentials are stored securely on disk so you do not need to pair again on
                restart.
              </p>
            </div>
          ) : (
            <>
              <div className="inline-flex items-center p-1 rounded-xl bg-[#090e0b] border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setMethod('qr')}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    method === 'qr'
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>QR Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMethod('pairing')}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    method === 'pairing'
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Pairing Code</span>
                </button>
              </div>

              {method === 'qr' ? (
                connection.qrCodeDataUrl ? (
                  <div className="flex flex-col items-center">
                    <div className="p-4 rounded-2xl bg-white shadow-2xl">
                      <img
                        src={connection.qrCodeDataUrl}
                        alt="WhatsApp Linked Devices QR Code"
                        className="w-60 h-60 sm:w-64 sm:h-64 block"
                      />
                    </div>
                    <p className="mt-4 text-xs font-medium text-emerald-400">
                      QR code refreshes automatically when WhatsApp rotates it
                    </p>
                    {connection.qrUpdatedAt && (
                      <p className="mt-1 text-[11px] font-mono tabular-nums text-zinc-500">
                        Updated at {new Date(connection.qrUpdatedAt).toLocaleTimeString()}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="py-6 flex flex-col items-center">
                    <div className="w-16 h-16 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center mb-4">
                      <QrCode className="w-8 h-8 text-zinc-400" />
                    </div>
                    <h2 className="font-display text-lg font-semibold text-white">
                      {connection.status === 'waiting_for_qr' || connection.status === 'connecting'
                        ? 'Requesting QR Code...'
                        : 'No Active QR Code'}
                    </h2>
                    <p className="mt-2 text-xs text-zinc-400 max-w-xs leading-relaxed">
                      Click Generate QR Code to pair with your phone camera, or switch to Pairing
                      Code to link with your phone number.
                    </p>
                  </div>
                )
              ) : (
                <div className="w-full max-w-xs space-y-4">
                  <form onSubmit={handlePairingSubmit} className="space-y-3 text-left">
                    <div>
                      <label
                        htmlFor="pairing-phone"
                        className="block text-xs font-medium text-zinc-300 mb-1.5"
                      >
                        WhatsApp phone number (with country code)
                      </label>
                      <input
                        id="pairing-phone"
                        type="tel"
                        inputMode="numeric"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="e.g. 27821234567"
                        required
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#090e0b] border border-white/10 text-sm font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/70"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || phoneNumber.replace(/[^\d]/g, '').length < 7}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-sm font-medium transition-colors whitespace-nowrap"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>
                        {connection.status === 'waiting_for_pairing_code'
                          ? 'Generating Code...'
                          : 'Get Pairing Code'}
                      </span>
                    </button>
                  </form>

                  {connection.pairingCode ? (
                    <div className="p-4 rounded-xl bg-[#090e0b] border border-emerald-500/35 space-y-3">
                      <p className="text-[11px] font-medium text-emerald-400">
                        Enter this code in WhatsApp (+{connection.pairingPhone})
                      </p>
                      <p className="font-mono text-3xl font-semibold tracking-[0.2em] text-white tabular-nums">
                        {connection.pairingCode}
                      </p>
                      <button
                        type="button"
                        onClick={handleCopyCode}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-zinc-200 transition-colors"
                      >
                        {copied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy Code</span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs text-zinc-500 leading-relaxed">
                      On your phone open{' '}
                      <strong className="text-zinc-300">
                        WhatsApp → Linked Devices → Link a Device → Link with phone number instead
                      </strong>
                      .
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Status & Controls Panel */}
        <div className="lg:col-span-7 surface-panel rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div>
            <p className={`text-sm font-semibold ${phaseInfo.colorClass}`}>{phaseInfo.label}</p>
            <h1 className="mt-2 font-display text-2xl font-semibold text-white tracking-tight">
              WhatsApp Linked Devices Pairing
            </h1>
            <p className="mt-2 text-sm text-zinc-400 leading-relaxed">{phaseInfo.detail}</p>

            {connection.lastError && (
              <div className="mt-4 px-4 py-3 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 leading-relaxed">
                {connection.lastError}
              </div>
            )}

            <dl className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 border-t border-white/[0.07] pt-5 text-sm">
              <div>
                <dt className="text-xs text-zinc-500">Saved Session</dt>
                <dd className="mt-1 text-zinc-200 font-medium">
                  {connection.hasSavedSession ? 'Stored locally (private)' : 'None saved'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Connected Account</dt>
                <dd className="mt-1 text-zinc-200 font-mono tabular-nums">
                  {connection.account ? `+${connection.account.phone}` : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Reconnect Attempts</dt>
                <dd className="mt-1 text-zinc-200 font-mono tabular-nums">
                  {connection.reconnectAttempts}
                  {connection.status === 'reconnecting'
                    ? ` (next in ${connection.retryDelaySeconds}s)`
                    : ' (10s × 10, then extended)'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Connected Since</dt>
                <dd className="mt-1 text-zinc-200 font-mono tabular-nums">
                  {connection.connectedAt
                    ? new Date(connection.connectedAt).toLocaleString()
                    : '—'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-5">
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={busy || connection.status === 'connected'}
                onClick={onStartBot}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Start Bot</span>
              </button>
              <button
                type="button"
                disabled={busy || connection.status === 'disconnected'}
                onClick={onStopBot}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/10 disabled:opacity-45 text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap"
              >
                <Square className="w-4 h-4 fill-current text-red-400" />
                <span>Stop Bot</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onRestartBot}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/10 disabled:opacity-50 text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap"
              >
                <RotateCw className="w-4 h-4" />
                <span>Restart Bot</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onToggleAutoStart}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-medium transition-colors whitespace-nowrap ${
                  autoStart
                    ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                    : 'bg-white/[0.04] border-white/10 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Power className="w-4 h-4" />
                <span>Auto Start: {autoStart ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={onGenerateQr}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/10 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                <QrCode className="w-4 h-4" />
                <span>Generate QR Code</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onReconnect}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/10 disabled:opacity-50 text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reconnect</span>
              </button>
              <button
                type="button"
                disabled={busy || (!connection.hasSavedSession && connection.status === 'disconnected')}
                onClick={onLogout}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 disabled:opacity-40 text-red-300 text-sm font-medium transition-colors whitespace-nowrap"
              >
                <LogOut className="w-4 h-4" />
                <span>Logout & Clear Session</span>
              </button>
            </div>

            <div className="border-t border-white/[0.07] pt-4 flex items-start gap-3 text-xs text-zinc-400">
              <Smartphone className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Session credentials are never deleted automatically on disconnects or restarts.
                To link a new device: click Logout &amp; Clear Session, generate a fresh QR code,
                and scan from <strong className="text-zinc-200">WhatsApp &gt; Linked Devices</strong>.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Unofficial library transparency notice */}
      <div className="surface-panel rounded-xl p-6 flex items-start gap-4">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1.5 text-xs text-zinc-400 leading-relaxed">
          <h3 className="text-sm font-semibold text-zinc-100">
            Important Notice: Baileys WhatsApp Web Connection
          </h3>
          <p>
            GroupGuide AI connects via <strong className="text-zinc-200">@whiskeysockets/baileys</strong>,
            an open-source WhatsApp Web Multi-Device client. It is not affiliated with Meta or the
            official WhatsApp Business Platform Cloud API.
          </p>
          <p>
            Use a dedicated number when running automated group bots, keep command cooldowns
            enabled, avoid bulk unsolicited messaging, and never share the private{' '}
            <code className="font-mono text-zinc-300">auth_session/</code> folder. Official
            production deployments requiring commercial SLA guarantees should use the Meta
            WhatsApp Business Platform.
          </p>
        </div>
      </div>
    </div>
  );
}
