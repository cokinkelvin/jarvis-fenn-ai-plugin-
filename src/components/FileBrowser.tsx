import React, { useMemo, useState } from 'react';
import { Check, ClipboardCopy, Download, FileCode2, FileText } from 'lucide-react';
import { JARVIS_PLUGIN_FILES, PLUGIN_TARGET_PATH } from '../data/pluginFiles';
import { downloadSingleFile } from '../lib/download';
import type { PluginFileCategory } from '../types/plugin';

const CATEGORY_FILTERS: Array<{ id: 'all' | PluginFileCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'manifest', label: 'Manifest' },
  { id: 'runtime', label: 'Runtime' },
  { id: 'security', label: 'Security' },
  { id: 'hotkey', label: 'Hotkey' },
  { id: 'test', label: 'Tests' },
  { id: 'docs', label: 'Docs' },
];

export function FileBrowser() {
  const [selectedPath, setSelectedPath] = useState<string>(JARVIS_PLUGIN_FILES[0].path);
  const [filter, setFilter] = useState<'all' | PluginFileCategory>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const visibleFiles = useMemo(() => {
    if (filter === 'all') return JARVIS_PLUGIN_FILES;
    return JARVIS_PLUGIN_FILES.filter((f) => f.category === filter);
  }, [filter]);

  const activeFile = useMemo(() => {
    return (
      JARVIS_PLUGIN_FILES.find((f) => f.path === selectedPath) ||
      visibleFiles[0] ||
      JARVIS_PLUGIN_FILES[0]
    );
  }, [selectedPath, visibleFiles]);

  const lines = useMemo(() => activeFile.content.split('\n'), [activeFile]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {CATEGORY_FILTERS.map((cat) => (
              <button
                key={cat.id}
                onClick={() => setFilter(cat.id)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  filter === cat.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={() => void copyText(PLUGIN_TARGET_PATH, 'target-path')}
          className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-700 hover:border-slate-400 transition-colors"
        >
          <span>{PLUGIN_TARGET_PATH}</span>
          {copiedKey === 'target-path' ? (
            <Check className="h-3.5 w-3.5 text-emerald-600" />
          ) : (
            <ClipboardCopy className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 overflow-hidden rounded-xl border border-slate-200 bg-white lg:grid-cols-12">
        {/* File Tree */}
        <aside className="border-b border-slate-200 bg-slate-50/70 lg:col-span-3 lg:border-b-0 lg:border-r">
          <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-700">
            jarvis-ai ({visibleFiles.length} files)
          </div>
          <ul className="divide-y divide-slate-200/70">
            {visibleFiles.map((file) => {
              const isSelected = file.path === activeFile.path;
              const lineCount = file.content.split('\n').length;
              return (
                <li key={file.path}>
                  <button
                    onClick={() => setSelectedPath(file.path)}
                    className={`flex w-full items-start justify-between gap-2 px-4 py-3 text-left transition-colors ${
                      isSelected
                        ? 'bg-blue-50/80 text-blue-900'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {file.language === 'markdown' || file.language === 'text' ? (
                        <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                      ) : (
                        <FileCode2 className="h-4 w-4 shrink-0 text-slate-500" />
                      )}
                      <span className="truncate font-mono text-xs font-medium">{file.path}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                      {lineCount}L
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Code Viewer */}
        <section className="flex min-w-0 flex-col lg:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
            <div className="min-w-0">
              <div className="font-mono text-sm font-semibold text-slate-900">{activeFile.path}</div>
              <p className="mt-0.5 text-xs text-slate-500">{activeFile.summary}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => void copyText(activeFile.content, activeFile.path)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 transition-colors"
              >
                {copiedKey === activeFile.path ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    Copy file
                  </>
                )}
              </button>
              <button
                onClick={() => downloadSingleFile(activeFile.path, activeFile.content)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </button>
            </div>
          </div>

          <div className="studio-scroll max-h-[620px] overflow-auto bg-[#0D1117] text-slate-100">
            <table className="w-full border-collapse font-mono text-[12.5px] leading-relaxed">
              <tbody>
                {lines.map((line, index) => (
                  <tr key={index} className="hover:bg-white/[0.03]">
                    <td className="w-12 select-none px-3 text-right text-slate-500 tabular-nums align-top">
                      {index + 1}
                    </td>
                    <td className="whitespace-pre pr-6 text-slate-200">{line || ' '}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
