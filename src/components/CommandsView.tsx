import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { CommandCategory, CommandDefinition } from '../shared/types.ts';

interface CommandsViewProps {
  commands: CommandDefinition[];
  prefix: string;
}

const CATEGORIES: Array<{ id: 'all' | CommandCategory; label: string }> = [
  { id: 'all', label: 'All Commands' },
  { id: 'general', label: 'General' },
  { id: 'moderation', label: 'Moderation' },
  { id: 'utility', label: 'Utility' },
  { id: 'music', label: 'Music' },
  { id: 'casino', label: 'Casino' },
];

export function CommandsView({ commands, prefix }: CommandsViewProps) {
  const [category, setCategory] = useState<'all' | CommandCategory>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return commands.filter((cmd) => {
      if (category !== 'all' && cmd.category !== category) return false;
      if (!q) return true;
      return (
        cmd.name.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.usage.toLowerCase().includes(q)
      );
    });
  }, [commands, category, query]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Bot Commands ({commands.length})
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Active prefix: <span className="font-mono text-emerald-400">{prefix}</span> · All
            commands are restricted to Bot Owner and Group Admins.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commands..."
            className="w-full pl-9 pr-3.5 py-2 rounded-lg bg-[#0f1612] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60"
          />
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0f1612] border border-white/[0.07] rounded-xl w-fit">
        {CATEGORIES.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setCategory(tab.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
              category === tab.id
                ? 'bg-emerald-600 text-white'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Commands Table */}
      <div className="surface-panel rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/[0.08] text-left text-xs text-zinc-400 bg-white/[0.02]">
                <th className="px-5 py-3.5 font-medium">Command</th>
                <th className="px-5 py-3.5 font-medium">Description</th>
                <th className="px-5 py-3.5 font-medium">Category</th>
                <th className="px-5 py-3.5 font-medium">Access</th>
                <th className="px-5 py-3.5 font-medium text-right">Runs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((cmd) => (
                <tr key={cmd.name} className="hover:bg-white/[0.02] transition-colors">
                  <td className="px-5 py-3.5 font-mono text-xs text-emerald-400 whitespace-nowrap">
                    {cmd.usage.replace(/^!/, prefix)}
                  </td>
                  <td className="px-5 py-3.5 text-zinc-300 text-xs leading-relaxed">
                    {cmd.description}
                    {cmd.requiresBotAdmin && (
                      <span className="ml-2 text-amber-400/90">· Needs Bot Admin</span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-zinc-400 capitalize whitespace-nowrap">
                    {cmd.category}
                  </td>
                  <td className="px-5 py-3.5 text-xs whitespace-nowrap">
                    <span
                      className={
                        cmd.permission === 'owner'
                          ? 'text-emerald-300'
                          : cmd.permission === 'admin'
                            ? 'text-amber-300'
                            : 'text-zinc-400'
                      }
                    >
                      {cmd.permission === 'owner'
                        ? 'Owner'
                        : cmd.permission === 'admin'
                          ? 'Owner & Admin'
                          : 'Member'}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-right font-mono tabular-nums text-xs text-zinc-300">
                    {cmd.usageCount}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-sm text-zinc-500">
                    No commands match your filter.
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
