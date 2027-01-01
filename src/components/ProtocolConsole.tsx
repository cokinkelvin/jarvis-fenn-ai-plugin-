import React, { useMemo, useState } from 'react';
import { Check, ClipboardCopy, Download, Search, Send, Trash2 } from 'lucide-react';
import type { ProtocolDirection, ProtocolLogEntry } from '../types/plugin';

interface ProtocolConsoleProps {
  logs: ProtocolLogEntry[];
  onEmitProtocol: (direction: ProtocolDirection, messageType: string, payload: object | string) => void;
  onClearLogs: () => void;
}

const TEST_PAYLOADS: Array<{
  label: string;
  direction: ProtocolDirection;
  messageType: string;
  payload: object;
}> = [
  {
    label: 'hello',
    direction: 'stdin',
    messageType: 'hello',
    payload: { type: 'hello', protocol: 1, plugin_id: 'jarvis-ai', theme: { mode: 'dark', accent: '#3B82F6' } },
  },
  {
    label: 'hotkey',
    direction: 'stdin',
    messageType: 'hotkey',
    payload: { type: 'hotkey', source: 'fenn_hotkey' },
  },
  {
    label: 'event (click)',
    direction: 'stdin',
    messageType: 'event',
    payload: { type: 'event', id: 'open_assistant', kind: 'click' },
  },
  {
    label: 'files',
    direction: 'stdin',
    messageType: 'files',
    payload: { type: 'files', paths: ['C:\\Users\\Developer\\Desktop\\report.pdf'] },
  },
  {
    label: 'layout',
    direction: 'stdin',
    messageType: 'layout',
    payload: { type: 'layout', layout: { width: 520, height: 580 } },
  },
  {
    label: 'theme',
    direction: 'stdin',
    messageType: 'theme',
    payload: { type: 'theme', theme: { mode: 'light', accent: '#2563EB' } },
  },
  {
    label: 'shutdown',
    direction: 'stdin',
    messageType: 'shutdown',
    payload: { type: 'shutdown' },
  },
];

export function ProtocolConsole({ logs, onEmitProtocol, onClearLogs }: ProtocolConsoleProps) {
  const [dirFilter, setDirFilter] = useState<'all' | ProtocolDirection>('all');
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (dirFilter !== 'all' && entry.direction !== dirFilter) return false;
      if (!q) return true;
      return (
        entry.messageType.toLowerCase().includes(q) ||
        entry.payload.toLowerCase().includes(q)
      );
    });
  }, [logs, dirFilter, search]);

  const exportJsonl = () => {
    const content = filtered
      .map((entry) =>
        JSON.stringify({
          timestamp: entry.timestamp,
          direction: entry.direction,
          type: entry.messageType,
          payload: entry.payload,
        })
      )
      .join('\n');
    const blob = new Blob([content + '\n'], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jarvis-fenn-protocol.jsonl';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const copyPayload = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Test Payload Injector Row */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Send test stdin payload</h3>
            <p className="text-xs text-slate-500">
              Append valid Fenn protocol frames directly to the live session log.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {TEST_PAYLOADS.map((item) => (
              <button
                key={item.label}
                onClick={() => onEmitProtocol(item.direction, item.messageType, item.payload)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 transition-colors"
              >
                <Send className="h-3 w-3" />
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Filter & Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(['all', 'stdin', 'stdout', 'stderr'] as const).map((dir) => (
              <button
                key={dir}
                onClick={() => setDirFilter(dir)}
                className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  dirFilter === dir
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {dir === 'all' ? 'All' : dir}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter JSON frames..."
                className="w-52 rounded-md border border-slate-300 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              />
            </div>
            <button
              onClick={exportJsonl}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export .jsonl
            </button>
            <button
              onClick={onClearLogs}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-red-300 hover:text-red-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          </div>
        </div>

        <div className="studio-scroll max-h-[540px] overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="w-24 px-4 py-2.5 font-medium">Time</th>
                <th className="w-24 px-4 py-2.5 font-medium">Stream</th>
                <th className="w-28 px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">JSON Line / Diagnostic</th>
                <th className="w-16 px-4 py-2.5 text-right font-medium">Copy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-slate-500">
                    No matching protocol entries. Click a test payload button above or interact with the Simulator.
                  </td>
                </tr>
              ) : (
                filtered.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 tabular-nums align-top">
                      {entry.timestamp}
                    </td>
                    <td className="px-4 py-2.5 align-top">
                      <span
                        className={`font-mono text-[11px] font-semibold ${
                          entry.direction === 'stdin'
                            ? 'text-blue-600'
                            : entry.direction === 'stderr'
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                        }`}
                      >
                        {entry.direction}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-800 align-top">
                      {entry.messageType}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] leading-relaxed text-slate-600 whitespace-pre-wrap break-all">
                      {entry.payload}
                    </td>
                    <td className="px-4 py-2.5 text-right align-top">
                      <button
                        onClick={() => void copyPayload(entry.id, entry.payload)}
                        aria-label="Copy payload"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/60 hover:text-slate-800"
                      >
                        {copiedId === entry.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <ClipboardCopy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
