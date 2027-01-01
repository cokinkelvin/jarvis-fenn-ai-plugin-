import React, { useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ClipboardCopy,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  Keyboard,
  Maximize2,
  Moon,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DroppedFileItem,
  FennViewMode,
  JarvisPlanResponse,
  PlannedAction,
  ProtocolDirection,
  ProtocolLogEntry,
} from '../types/plugin';

interface FennSimulatorProps {
  logs: ProtocolLogEntry[];
  onEmitProtocol: (direction: ProtocolDirection, messageType: string, payload: object | string) => void;
  onOpenFullLog: () => void;
}

const SAMPLE_PROMPTS = [
  { label: 'Copy git undo', text: 'Copy git reset --soft HEAD~1 to my clipboard' },
  { label: 'Open Fenn docs', text: 'Open the Fenn plugin documentation at https://fenn.click/docs' },
  { label: 'Save note', text: 'Save a quick note titled release-checklist about FENN_DATA_DIR and confirm_delete' },
  { label: 'List Downloads', text: 'Run PowerShell to list the 5 largest files in C:\\Users\\Developer\\Downloads' },
  { label: 'Delete test.txt', text: 'delete test.txt' },
  { label: 'Empty Recycle Bin', text: 'Run PowerShell Clear-RecycleBin -Force' },
];

export function FennSimulator({ logs, onEmitProtocol, onOpenFullLog }: FennSimulatorProps) {
  const [viewMode, setViewMode] = useState<FennViewMode>('page');
  const [notchTheme, setNotchTheme] = useState<'dark' | 'light'>('dark');
  const [notchWidth, setNotchWidth] = useState<number>(520);
  const [model, setModel] = useState<'gemini-helium' | 'gemini-3.5-flash-lite'>('gemini-helium');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState('Ready');
  const [reply, setReply] = useState(
    'Ask Jarvis to run any command, open apps/URLs, copy text, or create notes. Any delete or destructive command always pauses for Confirm Delete.'
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PlannedAction | null>(null);
  const [blockedAction, setBlockedAction] = useState<PlannedAction | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<DroppedFileItem[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [crashCount, setCrashCount] = useState(0);
  const [restarting, setRestarting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isShutdown, setIsShutdown] = useState(false);

  const isDarkNotch = notchTheme === 'dark';

  const triggerHotkey = (source: 'win_alt_hook' | 'fenn_hotkey') => {
    setIsShutdown(false);
    if (source === 'win_alt_hook') {
      onEmitProtocol('stderr', 'ipc', '[INFO] jarvis-ai: External companion trigger from win_alt_hook');
    } else {
      onEmitProtocol('stdin', 'hotkey', { type: 'hotkey', source: 'fenn_hotkey' });
    }
    onEmitProtocol('stdout', 'show', { type: 'show' });
    setViewMode('page');
    setStatusLabel('Opened via ' + (source === 'win_alt_hook' ? 'Win+Alt' : 'Ctrl+Alt+J'));
  };

  const toggleNotchTheme = () => {
    const next = notchTheme === 'dark' ? 'light' : 'dark';
    setNotchTheme(next);
    onEmitProtocol('stdin', 'theme', {
      type: 'theme',
      theme: { mode: next, accent: next === 'dark' ? '#3B82F6' : '#2563EB' },
    });
    onEmitProtocol('stdout', 'page', { type: 'page', title: 'Jarvis', themeMode: next });
  };

  const cycleLayout = () => {
    const nextWidth = notchWidth === 520 ? 440 : 520;
    setNotchWidth(nextWidth);
    onEmitProtocol('stdin', 'layout', {
      type: 'layout',
      layout: { width: nextWidth, height: nextWidth === 520 ? 580 : 520 },
    });
    onEmitProtocol('stdout', 'page', { type: 'page', title: 'Jarvis', width: nextWidth });
  };

  const attachSampleFile = () => {
    const sample: DroppedFileItem =
      attachedFiles.length % 2 === 0
        ? { name: 'error.log', path: 'C:\\Users\\Developer\\Desktop\\error.log' }
        : { name: 'plugin.toml', path: '%APPDATA%\\Fenn\\plugins\\jarvis-ai\\plugin.toml' };
    const next = [...attachedFiles.filter((f) => f.path !== sample.path), sample];
    setAttachedFiles(next);
    onEmitProtocol('stdin', 'files', { type: 'files', paths: next.map((f) => f.path) });
    onEmitProtocol('stdout', 'log', {
      type: 'log',
      level: 'info',
      message: `Attached ${next.length} dropped file(s)`,
    });
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    const mapped = files.slice(0, 6).map((f) => ({
      name: f.name,
      path: `C:\\Users\\Developer\\Dropped\\${f.name}`,
    }));
    const next = [...attachedFiles, ...mapped].slice(0, 6);
    setAttachedFiles(next);
    onEmitProtocol('stdin', 'files', { type: 'files', paths: next.map((f) => f.path) });
    setViewMode('page');
  };

  const simulateCrashRestart = () => {
    const nextCrash = crashCount + 1;
    setCrashCount(nextCrash);
    setRestarting(true);
    setStatusLabel('Crashed · Restarting');
    onEmitProtocol(
      'stderr',
      'crash',
      `Traceback (most recent call last):\n  File "main.py", line 284, in _run_prompt_worker\nRuntimeError: Simulated transient worker crash (#${nextCrash}/3 per minute)`
    );
    window.setTimeout(() => {
      setRestarting(false);
      setIsShutdown(false);
      setStatusLabel('Restarted');
      onEmitProtocol('stdin', 'hello', {
        type: 'hello',
        protocol: 1,
        plugin_id: 'jarvis-ai',
        theme: { mode: notchTheme, accent: '#3B82F6' },
      });
      onEmitProtocol('stdout', 'tile', { type: 'tile', view: { type: 'row', status: 'Ready' } });
      onEmitProtocol('stdout', 'log', {
        type: 'log',
        level: 'info',
        message: `Process recovered by Fenn live supervisor (${nextCrash}/3 restarts in window)`,
      });
    }, 900);
  };

  const simulateShutdown = () => {
    setIsShutdown(true);
    setBusy(false);
    setStatusLabel('Stopped (0.12s)');
    onEmitProtocol('stdin', 'shutdown', { type: 'shutdown' });
    onEmitProtocol('stderr', 'exit', '[INFO] jarvis-ai: Graceful shutdown completed in 0.12s (0.4s budget)');
  };

  const handleRestartAfterShutdown = () => {
    setIsShutdown(false);
    setStatusLabel('Ready');
    onEmitProtocol('stdin', 'hello', {
      type: 'hello',
      protocol: 1,
      plugin_id: 'jarvis-ai',
      theme: { mode: notchTheme, accent: '#3B82F6' },
    });
    onEmitProtocol('stdout', 'tile', { type: 'tile', view: { type: 'row', status: 'Ready' } });
  };

  const copySnippet = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setCopiedId(null);
    }
  };

  const runJarvisPrompt = async (inputPrompt?: string) => {
    const query = (inputPrompt ?? prompt).trim();
    if (!query || busy || isShutdown) return;
    if (pendingAction) {
      onEmitProtocol('stdout', 'log', {
        type: 'log',
        level: 'info',
        message: `Cancelled pending destructive action '${pendingAction.title}': user submitted a new command`,
      });
    }
    setPrompt('');
    setBusy(true);
    setErrorMsg(null);
    setActionResult(null);
    setPendingAction(null);
    setBlockedAction(null);
    setStatusLabel('Planning');

    onEmitProtocol('stdin', 'event', {
      type: 'event',
      id: 'prompt_input',
      kind: 'submit',
      value: query,
    });
    onEmitProtocol('stdout', 'active', { type: 'active', active: true });
    onEmitProtocol('stdout', 'badge', { type: 'badge', badge: { kind: 'dot', label: 'Planning' } });

    let didSetPending = false;
    try {
      const response = await fetch('/api/jarvis/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: query,
          model,
          attachedFiles: attachedFiles.map((f) => f.path),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }

      const plan = data as JarvisPlanResponse;
      setReply(plan.reply);
      const act = plan.action;

      if (act.risk === 'blocked') {
        setBlockedAction(act);
        setStatusLabel('Blocked');
        setActionResult(`Blocked by policy: ${act.denylistReason}`);
        onEmitProtocol('stdout', 'log', {
          type: 'log',
          level: 'warn',
          message: `Blocked ${act.tool}: ${act.denylistReason}`,
        });
      } else if (act.requiresConfirmation) {
        didSetPending = true;
        setPendingAction(act);
        setStatusLabel('Confirm delete');
        setActionResult('Paused — waiting for Confirm Delete or Cancel.');
        onEmitProtocol('stdout', 'show', { type: 'show' });
        onEmitProtocol('stdout', 'badge', {
          type: 'badge',
          badge: { kind: 'glyph', icon: 'trash', label: 'Confirm' },
        });
        onEmitProtocol('stdout', 'page', {
          type: 'page',
          title: 'Jarvis',
          pendingAction: act.title,
          target: act.target,
          buttons: ['confirm_delete', 'cancel_delete'],
        });
      } else if (act.tool === 'copy_text') {
        const textToCopy = act.args.text || '';
        onEmitProtocol('stdout', 'copy', { type: 'copy', text: textToCopy });
        await copySnippet(textToCopy, 'auto-copy');
        setActionResult(`Copied immediately via Fenn copy (${textToCopy.length} chars).`);
        setStatusLabel('Done');
      } else if (act.tool === 'open_url') {
        const url = act.args.url || '';
        onEmitProtocol('stdout', 'open', { type: 'open', target: url });
        setActionResult(`Opened immediately via Fenn open -> ${url}`);
        setStatusLabel('Done');
      } else if (act.tool === 'save_note') {
        setActionResult(`Saved note immediately to ${act.target}`);
        onEmitProtocol('stdout', 'log', {
          type: 'log',
          level: 'info',
          message: `save_note wrote ${act.target}`,
        });
        setStatusLabel('Done');
      } else if (act.tool === 'launch_app') {
        onEmitProtocol('stdout', 'open', { type: 'open', target: act.target });
        setActionResult(`Opened app immediately: ${act.target}`);
        onEmitProtocol('stdout', 'log', {
          type: 'log',
          level: 'info',
          message: `launch_app opened ${act.target}`,
        });
        setStatusLabel('Done');
      } else if (act.tool === 'shell_run') {
        setActionResult(`Safe command executed immediately: ${act.args.command || act.title}`);
        onEmitProtocol('stdout', 'log', {
          type: 'log',
          level: 'info',
          message: `Immediate non-destructive shell_run: ${act.args.command}`,
        });
        setStatusLabel('Done');
      } else {
        setStatusLabel('Done');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      setErrorMsg(msg);
      setStatusLabel('Error');
      onEmitProtocol('stderr', 'error', `[ERROR] jarvis-ai: ${msg}`);
    } finally {
      setBusy(false);
      onEmitProtocol('stdout', 'active', { type: 'active', active: false });
      if (!didSetPending) {
        onEmitProtocol('stdout', 'badge', { type: 'badge', badge: null });
      }
    }
  };

  const approvePendingAction = () => {
    if (!pendingAction) return;
    const act = pendingAction;
    setPendingAction(null);
    onEmitProtocol('stdin', 'event', { type: 'event', id: 'confirm_delete', kind: 'click' });
    onEmitProtocol('stdout', 'log', {
      type: 'log',
      level: 'info',
      message: `Confirmed delete executed: ${act.title} (${act.target})`,
    });
    setReply('Confirmed destructive action finished.');
    setActionResult(`Confirmed via confirm_delete and executed: ${act.target}`);
    setStatusLabel('Ready');
    onEmitProtocol('stdout', 'badge', { type: 'badge', badge: null });
  };

  const cancelPendingAction = () => {
    const title = pendingAction?.title || 'pending action';
    setPendingAction(null);
    onEmitProtocol('stdin', 'event', { type: 'event', id: 'cancel_delete', kind: 'click' });
    onEmitProtocol('stdout', 'log', {
      type: 'log',
      level: 'info',
      message: `Cancelled pending destructive action '${title}': user clicked Cancel`,
    });
    setActionResult('Delete action cancelled. Nothing was deleted or modified.');
    setStatusLabel('Cancelled');
    onEmitProtocol('stdout', 'badge', { type: 'badge', badge: null });
  };

  const recentLogs = logs.slice(-9).reverse();

  return (
    <div className="space-y-6">
      {/* Control Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {(
            [
              { id: 'pill', label: 'Collapsed Pill' },
              { id: 'tile', label: 'Tile View' },
              { id: 'page', label: 'Full Page' },
            ] as Array<{ id: FennViewMode; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setViewMode(item.id);
                if (item.id === 'page') {
                  onEmitProtocol('stdin', 'page_open', { type: 'page_open' });
                } else if (viewMode === 'page') {
                  onEmitProtocol('stdin', 'page_close', { type: 'page_close' });
                }
              }}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === item.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => triggerHotkey('win_alt_hook')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 transition-colors"
          >
            <Keyboard className="h-3.5 w-3.5" />
            Win+Alt Hook
          </button>
          <button
            onClick={() => triggerHotkey('fenn_hotkey')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 transition-colors"
          >
            Ctrl+Alt+J
          </button>
          <button
            onClick={attachSampleFile}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 transition-colors"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            Drop File
          </button>
          <button
            onClick={toggleNotchTheme}
            aria-label="Toggle Fenn notch theme"
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 transition-colors"
          >
            {isDarkNotch ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {isDarkNotch ? 'Light Notch' : 'Dark Notch'}
          </button>
          <button
            onClick={cycleLayout}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 transition-colors"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Resize
          </button>
          <button
            onClick={simulateCrashRestart}
            disabled={restarting}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${restarting ? 'animate-spin' : ''}`} />
            Test Crash
          </button>
          <button
            onClick={simulateShutdown}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-red-300 hover:text-red-700 transition-colors"
          >
            <Power className="h-3.5 w-3.5" />
            Shutdown
          </button>
        </div>
      </div>

      {/* Main Split: Notch Stage + Compact Protocol Stream */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        {/* Simulated Windows Top-Edge Notch Stage */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          className={`relative flex min-h-[540px] flex-col items-center justify-start rounded-xl border p-6 pt-0 transition-colors lg:col-span-7 ${
            isDragOver
              ? 'border-blue-500 bg-blue-50/70'
              : 'border-slate-200 bg-gradient-to-b from-slate-200/70 via-slate-100/80 to-slate-200/50'
          }`}
        >
          {/* Simulated Screen Top Bezel */}
          <div className="mb-6 flex w-full items-center justify-between pt-3 text-xs text-slate-500">
            <span>Windows 11 Desktop · Fenn Notch Preview</span>
            <span className="font-mono tabular-nums">
              {notchWidth}px · Restarts {crashCount}/3 min
            </span>
          </div>

          {isShutdown ? (
            <div className="mt-16 w-full max-w-md rounded-xl border border-slate-300 bg-white p-6 text-center shadow-sm">
              <p className="text-sm font-semibold text-slate-900">Plugin stopped cleanly</p>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                Received <code className="font-mono">shutdown</code>, flushed preferences atomically, removed{' '}
                <code className="font-mono">ipc.json</code>, and exited inside Fenn&apos;s 0.4s grace window.
              </p>
              <button
                onClick={handleRestartAfterShutdown}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Restart live process
              </button>
            </div>
          ) : viewMode === 'pill' ? (
            <button
              onClick={() => {
                onEmitProtocol('stdin', 'tile_click', { type: 'tile_click' });
                onEmitProtocol('stdout', 'show', { type: 'show' });
                setViewMode('page');
              }}
              className={`mt-4 flex items-center gap-3 rounded-full border px-5 py-2.5 shadow-lg transition-transform hover:scale-[1.02] ${
                isDarkNotch
                  ? 'border-slate-700/80 bg-[#0F141C] text-slate-100'
                  : 'border-slate-300 bg-white text-slate-900'
              }`}
            >
              <span className="text-xs font-semibold tracking-tight">Jarvis</span>
              <span className={`text-xs ${isDarkNotch ? 'text-slate-400' : 'text-slate-500'}`}>
                {busy ? statusLabel : pendingAction ? 'Confirm action' : 'Win+Alt'}
              </span>
              {pendingAction && <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />}
            </button>
          ) : viewMode === 'tile' ? (
            <div
              className={`mt-6 w-full max-w-[360px] rounded-2xl border p-4 shadow-lg transition-colors ${
                isDarkNotch
                  ? 'border-slate-700/80 bg-[#0F141C] text-slate-100'
                  : 'border-slate-300 bg-white text-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">Jarvis</div>
                  <div className={`truncate text-xs ${isDarkNotch ? 'text-slate-400' : 'text-slate-500'}`}>
                    {busy ? statusLabel : pendingAction ? 'Approval needed' : 'Ready · Win+Alt'}
                  </div>
                </div>
                <button
                  onClick={() => {
                    onEmitProtocol('stdin', 'event', { type: 'event', id: 'open_assistant', kind: 'click' });
                    onEmitProtocol('stdout', 'show', { type: 'show' });
                    setViewMode('page');
                  }}
                  className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
                >
                  Ask
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div
                className={`mt-3 border-t pt-2.5 text-[11px] ${
                  isDarkNotch ? 'border-slate-800 text-slate-400' : 'border-slate-200 text-slate-500'
                }`}
              >
                size = &quot;wide&quot; · mode = &quot;live&quot; · accepts_files = true
              </div>
            </div>
          ) : (
            /* Full Fenn Page View */
            <div
              style={{ maxWidth: `${notchWidth}px` }}
              className={`w-full rounded-2xl border p-5 shadow-xl transition-all ${
                isDarkNotch
                  ? 'border-slate-700/90 bg-[#0F141C] text-slate-100'
                  : 'border-slate-300 bg-white text-slate-900'
              }`}
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-4 pb-3">
                <div>
                  <h3 className="text-base font-semibold tracking-tight">Jarvis</h3>
                  <p className={`text-xs ${isDarkNotch ? 'text-slate-400' : 'text-slate-500'}`}>
                    {statusLabel} · Google Gemini · {model}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Model selector"
                    value={model}
                    onChange={(e) => {
                      const next = e.target.value as 'gemini-helium' | 'gemini-3.5-flash-lite';
                      setModel(next);
                      onEmitProtocol('stdin', 'event', {
                        type: 'event',
                        id: 'model_select',
                        kind: 'change',
                        value: next,
                      });
                    }}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      isDarkNotch
                        ? 'border-slate-700 bg-slate-900 text-slate-200'
                        : 'border-slate-300 bg-slate-50 text-slate-800'
                    }`}
                  >
                    <option value="gemini-helium">gemini-helium</option>
                    <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                  </select>
                </div>
              </div>

              {/* Prompt Input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runJarvisPrompt();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Ask Jarvis to copy, open, save a note, or preview a command..."
                  disabled={busy}
                  className={`min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    isDarkNotch
                      ? 'border-slate-700 bg-slate-900/90 text-slate-100 placeholder:text-slate-500'
                      : 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400'
                  }`}
                />
                <button
                  type="submit"
                  disabled={busy || !prompt.trim()}
                  className="whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
                >
                  {busy ? 'Running…' : 'Run'}
                </button>
              </form>

              {/* Quick Sample Commands */}
              <div className="mt-3 flex flex-wrap gap-1.5">
                {SAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    disabled={busy}
                    onClick={() => void runJarvisPrompt(sample.text)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                      isDarkNotch
                        ? 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:text-slate-900'
                    }`}
                  >
                    {sample.label}
                  </button>
                ))}
              </div>

              {/* Attached Files */}
              {attachedFiles.length > 0 && (
                <div
                  className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    isDarkNotch
                      ? 'border-slate-800 bg-slate-900/70 text-slate-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2 truncate">
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                    <span className="truncate font-mono text-[11px]">
                      {attachedFiles.map((f) => f.name).join(', ')}
                    </span>
                  </div>
                  <button
                    onClick={() => {
                      setAttachedFiles([]);
                      onEmitProtocol('stdin', 'event', { type: 'event', id: 'clear_files', kind: 'click' });
                    }}
                    className="text-slate-400 hover:text-red-500"
                    aria-label="Clear attached files"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Assistant Output */}
              <div
                className={`mt-4 border-t pt-4 text-sm leading-relaxed ${
                  isDarkNotch ? 'border-slate-800 text-slate-200' : 'border-slate-200 text-slate-800'
                }`}
              >
                {errorMsg ? (
                  <p className="text-xs text-red-500">{errorMsg}</p>
                ) : (
                  <p>{reply}</p>
                )}

                {actionResult && (
                  <div
                    className={`mt-2.5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                      isDarkNotch
                        ? 'border-slate-800 bg-slate-900/80 text-slate-300'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      {actionResult}
                    </span>
                    {actionResult.includes('copy') && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-500">
                        <Check className="h-3 w-3" />
                        {copiedId === 'auto-copy' ? 'Copied' : 'Ready'}
                      </span>
                    )}
                    {actionResult.includes('https://') && (
                      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                    )}
                  </div>
                )}
              </div>

              {/* Confirmation Gate */}
              {pendingAction && (
                <div
                  className={`mt-4 rounded-xl border p-3.5 ${
                    isDarkNotch
                      ? 'border-amber-500/40 bg-amber-950/20'
                      : 'border-amber-300 bg-amber-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                        isDarkNotch ? 'text-amber-300' : 'text-amber-900'
                      }`}
                    >
                      <ShieldAlert className="h-4 w-4" />
                      Delete confirmation required: {pendingAction.title}
                    </span>
                    <span className={`font-mono text-[11px] tabular-nums ${isDarkNotch ? 'text-amber-200/80' : 'text-amber-800'}`}>
                      Target: {pendingAction.target}
                    </span>
                  </div>
                  {pendingAction.denylistReason && (
                    <p className={`mt-1.5 text-[11px] ${isDarkNotch ? 'text-amber-200/90' : 'text-amber-800'}`}>
                      {pendingAction.denylistReason}
                    </p>
                  )}
                  <pre
                    className={`mt-2 overflow-x-auto rounded-lg p-2.5 font-mono text-[11px] leading-relaxed ${
                      isDarkNotch ? 'bg-slate-950 text-slate-200' : 'bg-white text-slate-800 border border-amber-200'
                    }`}
                  >
                    {pendingAction.dryRunPreview}
                  </pre>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      onClick={approvePendingAction}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 transition-colors"
                    >
                      Confirm Delete
                    </button>
                    <button
                      onClick={cancelPendingAction}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                        isDarkNotch
                          ? 'border-slate-700 text-slate-300 hover:bg-slate-800'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Denylist Block Notice */}
              {blockedAction && (
                <div
                  className={`mt-4 rounded-xl border p-3.5 text-xs ${
                    isDarkNotch
                      ? 'border-red-500/40 bg-red-950/25 text-red-200'
                      : 'border-red-300 bg-red-50 text-red-800'
                  }`}
                >
                  <p className="font-semibold">Blocked by denylist: {blockedAction.title}</p>
                  <p className="mt-1 opacity-90">{blockedAction.denylistReason}</p>
                </div>
              )}

              {/* Vault Footer Note */}
              <div
                className={`mt-4 flex items-center justify-between border-t pt-3 text-[11px] ${
                  isDarkNotch ? 'border-slate-800 text-slate-400' : 'border-slate-200 text-slate-500'
                }`}
              >
                <span>Storage: FENN_DATA_DIR (config.json + DPAPI/Credential Vault)</span>
                <button
                  onClick={() => {
                    setReply('Output cleared.');
                    setActionResult(null);
                    setPendingAction(null);
                    setBlockedAction(null);
                    setErrorMsg(null);
                    onEmitProtocol('stdin', 'event', { type: 'event', id: 'clear_history', kind: 'click' });
                  }}
                  className="inline-flex items-center gap-1 hover:text-slate-200"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              </div>
            </div>
          )}

          <p className="mt-6 text-center text-xs text-slate-500">
            Drag any file onto the stage to simulate Fenn&apos;s <code className="font-mono">files</code> stdin message.
          </p>
        </div>

        {/* Right Compact JSON-Lines Inspector */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900">Protocol stream</h3>
              <span className="text-xs text-slate-500 tabular-nums">· {logs.length} frames</span>
            </div>
            <button
              onClick={onOpenFullLog}
              className="text-xs font-medium text-blue-600 hover:text-blue-700"
            >
              Open full log
            </button>
          </div>
          <div className="studio-scroll flex-1 divide-y divide-slate-100 overflow-y-auto max-h-[470px]">
            {recentLogs.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-slate-500">
                No protocol messages yet. Press Win+Alt Hook or run a prompt to inspect frames.
              </div>
            ) : (
              recentLogs.map((entry) => (
                <div key={entry.id} className="px-4 py-2.5 hover:bg-slate-50/80 transition-colors">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono font-semibold ${
                          entry.direction === 'stdin'
                            ? 'text-blue-600'
                            : entry.direction === 'stderr'
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                        }`}
                      >
                        {entry.direction}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-medium text-slate-800">{entry.messageType}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-400 tabular-nums">{entry.timestamp}</span>
                      <button
                        onClick={() => void copySnippet(entry.payload, entry.id)}
                        aria-label="Copy JSON frame"
                        className="text-slate-400 hover:text-slate-700"
                      >
                        {copiedId === entry.id ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <ClipboardCopy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                  <pre className="mt-1 overflow-x-auto font-mono text-[11px] leading-snug text-slate-600">
                    {entry.payload}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
