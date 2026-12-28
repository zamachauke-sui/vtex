import {
  Activity,
  BarChart3,
  FlaskConical,
  Home,
  LogOut,
  Music2,
  QrCode,
  ScrollText,
  Settings,
  ShieldAlert,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import type { ConnectionPhase } from '../shared/types.ts';

export type NavSection =
  | 'home'
  | 'connection'
  | 'groups'
  | 'commands'
  | 'tester'
  | 'music'
  | 'warnings'
  | 'logs'
  | 'stats'
  | 'settings';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  connectionStatus: ConnectionPhase;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'connection', label: 'QR Connection', icon: QrCode },
  { id: 'groups', label: 'Groups', icon: Users },
  { id: 'commands', label: 'Commands', icon: Terminal },
  { id: 'tester', label: 'Bot Tester', icon: FlaskConical },
  { id: 'music', label: 'Music Queue', icon: Music2 },
  { id: 'warnings', label: 'Warnings', icon: ShieldAlert },
  { id: 'logs', label: 'Activity Logs', icon: ScrollText },
  { id: 'stats', label: 'Statistics', icon: BarChart3 },
  { id: 'settings', label: 'Bot Settings', icon: Settings },
];

const STATUS_LABELS: Record<ConnectionPhase, string> = {
  disconnected: 'Disconnected',
  waiting_for_qr: 'Waiting for QR scan',
  qr_generated: 'QR code ready',
  waiting_for_pairing_code: 'Waiting for code',
  pairing_code_generated: 'Pairing code ready',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
};

export function Sidebar({
  active,
  onSelect,
  connectionStatus,
  mobileOpen,
  onCloseMobile,
  onSignOut,
}: SidebarProps) {
  const isConnected = connectionStatus === 'connected';
  const isBusy =
    connectionStatus === 'connecting' ||
    connectionStatus === 'reconnecting' ||
    connectionStatus === 'waiting_for_qr' ||
    connectionStatus === 'qr_generated' ||
    connectionStatus === 'waiting_for_pairing_code' ||
    connectionStatus === 'pairing_code_generated';

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-[248px] shrink-0 bg-[#0b100d] border-r border-white/[0.07] flex flex-col transition-transform duration-200 ease-out ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-white/[0.06]">
          <button
            type="button"
            onClick={() => {
              onSelect('home');
              onCloseMobile();
            }}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-600/15 border border-emerald-500/30 flex items-center justify-center">
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>
            <span className="font-display text-base font-semibold tracking-tight text-white">
              GroupGuide AI
            </span>
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="lg:hidden p-1.5 text-zinc-400 hover:text-white rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-emerald-500/12 text-emerald-300 border border-emerald-500/25'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/[0.06] space-y-3">
          <button
            type="button"
            onClick={() => {
              onSelect('connection');
              onCloseMobile();
            }}
            className="w-full text-left px-3 py-2 rounded-lg bg-white/[0.025] border border-white/[0.07] hover:border-white/15 transition-colors"
          >
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isConnected
                    ? 'bg-emerald-400'
                    : isBusy
                      ? 'bg-amber-400'
                      : 'bg-zinc-500'
                }`}
                aria-hidden="true"
              />
              <span className="text-xs font-medium text-zinc-200 truncate">
                {STATUS_LABELS[connectionStatus]}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-zinc-500">WhatsApp Link Status</p>
          </button>

          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-white hover:bg-white/[0.05] transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock Dashboard</span>
          </button>
        </div>
      </aside>
    </>
  );
}
