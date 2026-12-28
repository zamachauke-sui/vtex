import { Menu, Play, RotateCw, Square } from 'lucide-react';
import type { BotConnectionState } from '../shared/types.ts';
import type { NavSection } from './Sidebar.tsx';

interface TopBarProps {
  active: NavSection;
  connection: BotConnectionState;
  busy: boolean;
  onOpenMobile: () => void;
  onStartBot: () => void;
  onStopBot: () => void;
  onRestartBot: () => void;
}

const SECTION_TITLES: Record<NavSection, string> = {
  home: 'Overview',
  connection: 'QR Connection',
  groups: 'Group Management',
  commands: 'Commands Directory',
  tester: 'Virtual Bot Tester',
  music: 'Music Queue & Library',
  warnings: 'Warning Management',
  logs: 'Activity Logs',
  stats: 'Analytics & Statistics',
  settings: 'Bot Settings',
};

export function TopBar({
  active,
  connection,
  busy,
  onOpenMobile,
  onStartBot,
  onStopBot,
  onRestartBot,
}: TopBarProps) {
  const isRunning =
    connection.status === 'connected' ||
    connection.status === 'connecting' ||
    connection.status === 'waiting_for_qr' ||
    connection.status === 'qr_generated' ||
    connection.status === 'waiting_for_pairing_code' ||
    connection.status === 'pairing_code_generated' ||
    connection.status === 'reconnecting';

  return (
    <header className="h-16 shrink-0 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 border-b border-white/[0.07] bg-[#0a0f0c]/90 backdrop-blur-md">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobile}
          aria-label="Open menu"
          className="lg:hidden p-2 -ml-2 text-zinc-400 hover:text-white rounded-lg"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-zinc-500 hidden sm:inline whitespace-nowrap">GroupGuide AI</span>
          <span className="text-zinc-600 hidden sm:inline">/</span>
          <span className="font-medium text-zinc-100 truncate">{SECTION_TITLES[active]}</span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={busy}
          onClick={onRestartBot}
          className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-zinc-200 text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>Restart</span>
        </button>
        {isRunning ? (
          <button
            type="button"
            disabled={busy}
            onClick={onStopBot}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-100 text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Square className="w-3.5 h-3.5 fill-current text-red-400" />
            <span>Stop Bot</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={onStartBot}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Start Bot</span>
          </button>
        )}
      </div>
    </header>
  );
}
