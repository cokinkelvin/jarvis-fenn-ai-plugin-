import React, { useCallback, useState } from 'react';
import { Download } from 'lucide-react';
import { FennSimulator } from './components/FennSimulator';
import { FileBrowser } from './components/FileBrowser';
import { ProtocolConsole } from './components/ProtocolConsole';
import { SetupGuide } from './components/SetupGuide';
import { downloadPluginZip } from './lib/download';
import type { AppSection, ProtocolDirection, ProtocolLogEntry } from './types/plugin';

function nowTimestamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

const INITIAL_LOGS: ProtocolLogEntry[] = [
  {
    id: 'boot-1',
    timestamp: nowTimestamp(),
    direction: 'stderr',
    messageType: 'startup',
    payload: '[INFO] jarvis-ai: Win+Alt wake IPC bound on 127.0.0.1:54812',
  },
  {
    id: 'boot-2',
    timestamp: nowTimestamp(),
    direction: 'stdin',
    messageType: 'hello',
    payload: '{"type":"hello","protocol":1,"plugin_id":"jarvis-ai","theme":{"mode":"dark","accent":"#3B82F6"}}',
  },
  {
    id: 'boot-3',
    timestamp: nowTimestamp(),
    direction: 'stdout',
    messageType: 'log',
    payload: '{"type":"log","level":"info","message":"Connected to Fenn protocol v1 (jarvis-ai)"}',
  },
  {
    id: 'boot-4',
    timestamp: nowTimestamp(),
    direction: 'stdout',
    messageType: 'tile',
    payload: '{"type":"tile","view":{"type":"row","align":"center","title":"Jarvis","status":"Ready · Win+Alt"}}',
  },
];

export default function App() {
  const [section, setSection] = useState<AppSection>('simulator');
  const [logs, setLogs] = useState<ProtocolLogEntry[]>(INITIAL_LOGS);
  const [downloading, setDownloading] = useState(false);

  const emitProtocol = useCallback(
    (direction: ProtocolDirection, messageType: string, payload: object | string) => {
      const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
      setLogs((prev) => [
        ...prev.slice(-199),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: nowTimestamp(),
          direction,
          messageType,
          payload: serialized,
        },
      ]);
    },
    []
  );

  const handleDownloadBundle = async () => {
    setDownloading(true);
    try {
      await downloadPluginZip();
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-slate-900">
      {/* Top Bar Contract: 3 zones, gap-8, single-line controls */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-6">
          {/* Zone 1: Single text wordmark */}
          <button
            onClick={() => setSection('simulator')}
            className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-slate-900"
          >
            Jarvis for Fenn
          </button>

          {/* Zone 2: 4 clean single-line navigation links */}
          <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
            {(
              [
                { id: 'simulator', label: 'Simulator' },
                { id: 'files', label: 'Plugin Files' },
                { id: 'protocol', label: 'Protocol Log' },
                { id: 'guide', label: 'Setup Guide' },
              ] as Array<{ id: AppSection; label: string }>
            ).map((nav) => (
              <button
                key={nav.id}
                onClick={() => setSection(nav.id)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-5 transition-colors ${
                  section === nav.id
                    ? 'border-blue-600 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {nav.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0">
            <button
              onClick={() => void handleDownloadBundle()}
              disabled={downloading}
              className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              {downloading ? 'Packaging…' : 'Download ZIP'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1280px] px-6 py-8">
        {/* Quiet editorial heading strip */}
        <div className="mb-8 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
              {section === 'simulator' && 'Interactive Fenn notch & protocol preview'}
              {section === 'files' && 'Complete jarvis-ai plugin source tree'}
              {section === 'protocol' && 'Line-delimited JSON stream inspector'}
              {section === 'guide' && 'Hotkey architecture, security & dev-mode guide'}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              jarvis-ai · live mode · protocol v1 · Win+Alt hook with Ctrl+Alt+J fallback
            </p>
          </div>
        </div>

        {section === 'simulator' && (
          <FennSimulator
            logs={logs}
            onEmitProtocol={emitProtocol}
            onOpenFullLog={() => setSection('protocol')}
          />
        )}
        {section === 'files' && <FileBrowser />}
        {section === 'protocol' && (
          <ProtocolConsole
            logs={logs}
            onEmitProtocol={emitProtocol}
            onClearLogs={() => setLogs([])}
          />
        )}
        {section === 'guide' && <SetupGuide />}
      </main>
    </div>
  );
}
