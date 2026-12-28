import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Bot,
  Link2,
  Music2,
  Send,
  Shield,
  Trash2,
  User,
  BarChart2,
  RotateCcw,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import type { BotTestEvent, PermissionLevel } from '../shared/types.ts';

interface TesterViewProps {
  botName: string;
  prefix: string;
}

interface ChatItem {
  id: string;
  sender: 'user' | 'bot';
  role?: PermissionLevel;
  text?: string;
  event?: BotTestEvent;
  timestamp: number;
  latencyMs?: number;
}

function renderWhatsAppText(text: string): ReactNode[] {
  // Safely render *bold* and _italic_ spans without raw HTML injection.
  const tokens = text.split(/(\*[^*\n]+\*|_[^_\n]+_)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {token.slice(1, -1)}
        </strong>
      );
    }
    if (token.startsWith('_') && token.endsWith('_') && token.length > 2) {
      return (
        <em key={idx} className="italic text-zinc-300">
          {token.slice(1, -1)}
        </em>
      );
    }
    return <span key={idx}>{token}</span>;
  });
}

export function TesterView({ botName, prefix }: TesterViewProps) {
  const [role, setRole] = useState<PermissionLevel>('owner');
  const [botIsAdmin, setBotIsAdmin] = useState(true);
  const [antilinkEnabled, setAntilinkEnabled] = useState(true);
  const [simulateQuoted, setSimulateQuoted] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatItem[]>(() => [
    {
      id: 'welcome',
      sender: 'bot',
      event: {
        kind: 'system',
        text: `Virtual Bot Tester ready for ${botName}. Send any command (like ${prefix}menu, ${prefix}help, ${prefix}ping, ${prefix}del, or ${prefix}slots 100) or switch role to Member and paste a link to test anti-link without needing a live WhatsApp connection.`,
      },
      timestamp: Date.now(),
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const quickActions = [
    { label: `${prefix}menu`, msg: `${prefix}menu`, quoted: false },
    { label: `${prefix}help`, msg: `${prefix}help`, quoted: false },
    { label: `${prefix}ping`, msg: `${prefix}ping`, quoted: false },
    { label: `${prefix}del (quoted)`, msg: `${prefix}del`, quoted: true },
    { label: `${prefix}groupinfo`, msg: `${prefix}groupinfo`, quoted: false },
    { label: `${prefix}balance`, msg: `${prefix}balance`, quoted: false },
    { label: `${prefix}daily`, msg: `${prefix}daily`, quoted: false },
    { label: `${prefix}slots 50`, msg: `${prefix}slots 50`, quoted: false },
    { label: 'Test Link (Member)', msg: 'https://scam-site.xyz/free', quoted: false, forceMember: true },
  ];

  async function sendTestMessage(
    rawText: string,
    override?: { quoted?: boolean; role?: PermissionLevel }
  ) {
    const text = rawText.trim();
    if (!text || sending) return;
    const activeRole = override?.role ?? role;
    const activeQuoted = override?.quoted ?? simulateQuoted;
    const userItem: ChatItem = {
      id: `u-${Date.now()}-${Math.random()}`,
      sender: 'user',
      role: activeRole,
      text,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, userItem]);
    setSending(true);
    try {
      const res = await api.testBotMessage({
        message: text,
        role: activeRole,
        botIsAdmin,
        antilinkEnabled,
        simulateQuoted: activeQuoted,
      });
      const botItems: ChatItem[] = res.events.map((event, idx) => ({
        id: `b-${Date.now()}-${idx}-${Math.random()}`,
        sender: 'bot',
        event,
        timestamp: Date.now(),
        latencyMs: idx === res.events.length - 1 ? res.latencyMs : undefined,
      }));
      setMessages((prev) => [...prev, ...botItems]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          sender: 'bot',
          event: {
            kind: 'system',
            text: err instanceof Error ? err.message : 'Failed to run virtual command test.',
          },
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const text = input;
    setInput('');
    void sendTestMessage(text);
  }

  function handleClear() {
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        sender: 'bot',
        event: {
          kind: 'system',
          text: `Chat cleared. Ready to test ${botName} commands and anti-link rules.`,
        },
        timestamp: Date.now(),
      },
    ]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Virtual Bot Tester
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Test commands, permissions, {prefix}delete/{prefix}del, casino games, and anti-link
            locally in a sandboxed WhatsApp chat.
          </p>
        </div>

        <button
          type="button"
          onClick={handleClear}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-300 text-xs font-medium transition-colors whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Clear Chat</span>
        </button>
      </div>

      {/* Simulation Controls */}
      <div className="surface-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-400 mr-1">Simulate Role:</span>
          <div className="inline-flex items-center p-1 rounded-lg bg-[#090e0b] border border-white/[0.08]">
            {(['owner', 'admin', 'member'] as PermissionLevel[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={`px-3 py-1 rounded-md text-xs font-medium capitalize transition-colors ${
                  role === r
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <button
            type="button"
            onClick={() => setBotIsAdmin((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium transition-colors ${
              botIsAdmin
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-white/[0.04] border-white/10 text-zinc-400'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>Bot Admin: {botIsAdmin ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => setAntilinkEnabled((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium transition-colors ${
              antilinkEnabled
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-white/[0.04] border-white/10 text-zinc-400'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Anti-Link: {antilinkEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => setSimulateQuoted((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium transition-colors ${
              simulateQuoted
                ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                : 'bg-white/[0.04] border-white/10 text-zinc-400'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Quoted Reply: {simulateQuoted ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* Quick Test Chips */}
      <div className="flex flex-wrap gap-2">
        {quickActions.map((qa) => (
          <button
            key={qa.label}
            type="button"
            disabled={sending}
            onClick={() => {
              if (qa.forceMember) setRole('member');
              void sendTestMessage(qa.msg, {
                quoted: qa.quoted,
                role: qa.forceMember ? 'member' : undefined,
              });
            }}
            className="px-3 py-1.5 rounded-lg bg-[#0f1612] hover:bg-emerald-600/20 border border-white/[0.08] hover:border-emerald-500/35 text-xs font-mono text-zinc-200 transition-colors disabled:opacity-50"
          >
            {qa.label}
          </button>
        ))}
      </div>

      {/* Simulated WhatsApp Chat Panel */}
      <div className="surface-panel rounded-2xl overflow-hidden flex flex-col h-[540px]">
        {/* Chat Header */}
        <div className="px-5 py-3.5 bg-[#0e1511] border-b border-white/[0.07] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full bg-emerald-600/20 border border-emerald-500/35 flex items-center justify-center shrink-0">
              <Bot className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white truncate">
                {botName} — Virtual Test Group
              </p>
              <p className="text-[11px] text-emerald-400">
                Sandbox active · Testing as {role.toUpperCase()}
              </p>
            </div>
          </div>
          <span className="text-[11px] font-mono text-zinc-500 shrink-0">
            Prefix: {prefix}
          </span>
        </div>

        {/* Message Thread */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 bg-[#090e0b]"
        >
          {messages.map((item) => {
            if (item.sender === 'user') {
              return (
                <div key={item.id} className="flex justify-end">
                  <div className="max-w-[82%] rounded-2xl rounded-tr-sm px-4 py-2.5 bg-emerald-700/30 border border-emerald-500/30 text-zinc-100">
                    <div className="flex items-center justify-end gap-1.5 mb-1 text-[10px] uppercase tracking-wider text-emerald-300/80">
                      <User className="w-3 h-3" />
                      <span>{item.role}</span>
                    </div>
                    <p className="text-sm whitespace-pre-wrap break-words">{item.text}</p>
                    <p className="mt-1 text-[10px] text-right font-mono text-zinc-400">
                      {new Date(item.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                  </div>
                </div>
              );
            }

            const ev = item.event!;
            if (ev.kind === 'system') {
              return (
                <div key={item.id} className="flex justify-center">
                  <div className="max-w-[88%] px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-400 text-center">
                    {ev.text}
                  </div>
                </div>
              );
            }

            if (ev.kind === 'delete' || ev.kind === 'moderation' || ev.kind === 'poll' || ev.kind === 'audio') {
              const Icon =
                ev.kind === 'delete'
                  ? Trash2
                  : ev.kind === 'audio'
                    ? Music2
                    : ev.kind === 'poll'
                      ? BarChart2
                      : Shield;
              const badgeColor =
                ev.kind === 'delete'
                  ? 'border-red-500/30 bg-red-500/10 text-red-200'
                  : ev.kind === 'audio'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200';
              return (
                <div key={item.id} className="flex justify-start">
                  <div className={`max-w-[82%] rounded-xl px-4 py-2.5 border ${badgeColor}`}>
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{ev.text}</span>
                    </div>
                    {ev.meta && (
                      <p className="mt-1 text-[11px] font-mono opacity-80 break-words">{ev.meta}</p>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div key={item.id} className="flex justify-start">
                <div className="max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tl-sm px-4 py-3 bg-[#111915] border border-white/[0.08] text-zinc-100">
                  <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words font-sans">
                    {renderWhatsAppText(ev.text)}
                  </p>
                  <p className="mt-1.5 text-[10px] font-mono text-zinc-500 flex items-center justify-between gap-4">
                    <span>{botName}</span>
                    <span>
                      {item.latencyMs !== undefined ? `${item.latencyMs}ms · ` : ''}
                      {new Date(item.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Message Input */}
        <form
          onSubmit={handleSubmit}
          className="p-3.5 bg-[#0e1511] border-t border-white/[0.07] flex items-center gap-2.5"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`Type a command (e.g. ${prefix}menu) or a link to test anti-link...`}
            className="flex-1 px-4 py-2.5 rounded-xl bg-[#090e0b] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-sm font-medium transition-colors whitespace-nowrap"
          >
            <Send className="w-4 h-4" />
            <span>{sending ? 'Running...' : 'Send'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
