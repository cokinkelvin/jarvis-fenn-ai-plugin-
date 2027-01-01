import React, { useState } from 'react';
import { Check, ClipboardCopy } from 'lucide-react';

const SNIPPETS = {
  install: `Expand-Archive .\\jarvis-ai-fenn-plugin.zip -DestinationPath "$env:APPDATA\\Fenn\\plugins\\" -Force
pip install -r "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\requirements.txt"`,
  devmode: `$env:FENN_PLUGIN_DEV = "1"
# Or launch Fenn with the --plugin-dev flag for hot-reload on file save`,
  deleteTest: `# 1. Create a disposable test file
Set-Content -Path "$env:TEMP\\test.txt" -Value "keep me"

# 2. In Jarvis (Ctrl+Alt+J or Win+Alt), submit:
#    delete C:\\Users\\<You>\\AppData\\Local\\Temp\\test.txt
# 3. Verify: page pauses with Confirm Delete (confirm_delete) + Cancel (cancel_delete)
Test-Path "$env:TEMP\\test.txt"   # -> MUST return True

# 4. Click Cancel (or submit a new command like "copy hello") -> still True
# 5. Run the delete command again and click Confirm Delete -> now returns False`,
  smokeTest: `python "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\tests\\test_protocol.py"`,
  manualJson: `@(
  '{"type":"hello","protocol":1,"plugin_id":"jarvis-ai","data_dir":"C:\\\\Temp\\\\jarvis-data"}'
  '{"type":"hotkey","source":"fenn_hotkey"}'
  '{"type":"event","id":"prompt_input","kind":"submit","value":"delete test.txt"}'
  '{"type":"event","id":"cancel_delete","kind":"click"}'
  '{"type":"shutdown"}'
) | python -u "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\main.py"`,
  hookStart: `pythonw "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\win_alt_hook.py"`,
};

export function SetupGuide() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      setCopiedKey(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Architecture Check: Win+Alt */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-slate-900">01. Hotkey Architecture Check: Win+Alt</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
          Fenn&apos;s <code className="font-mono text-xs">plugin.toml</code> <code className="font-mono text-xs">hotkey</code> field
          expects modifier plus key chords (such as <code className="font-mono text-xs">ctrl+alt+KeyJ</code>) backed by Win32{' '}
          <code className="font-mono text-xs">RegisterHotKey</code>. Bare modifier-only <code className="font-mono text-xs">Win+Alt</code>{' '}
          cannot be registered reliably through <code className="font-mono text-xs">RegisterHotKey</code>, and Windows / Xbox Game Bar
          reserves <code className="font-mono text-xs">Win+Alt+&lt;key&gt;</code>. Jarvis ships both paths cleanly:
        </p>

        <div className="mt-5 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Trigger Path</th>
                <th className="px-4 py-2.5 font-medium">Shortcut</th>
                <th className="px-4 py-2.5 font-medium">Mechanism</th>
                <th className="px-4 py-2.5 font-medium">Game Bar Conflict</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              <tr>
                <td className="px-4 py-3 font-medium text-slate-900">Native Fenn Fallback</td>
                <td className="px-4 py-3 font-mono">ctrl+alt+KeyJ</td>
                <td className="px-4 py-3">Declared in <code className="font-mono">plugin.toml</code>; sends <code className="font-mono">hotkey</code> on stdin.</td>
                <td className="px-4 py-3">None</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-slate-900">Companion Windows Hook</td>
                <td className="px-4 py-3 font-mono">Win+Alt (bare tap)</td>
                <td className="px-4 py-3"><code className="font-mono">win_alt_hook.py</code> reads <code className="font-mono">FENN_DATA_DIR/ipc.json</code> and wakes <code className="font-mono">main.py</code> to emit <code className="font-mono">show</code>.</td>
                <td className="px-4 py-3">Ignored if a 3rd key is pressed</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Mandatory Delete Confirmation Guard */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-slate-900">02. Immediate Actions vs. Mandatory Delete Guard</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
          Non-destructive commands execute right away inside <code className="font-mono text-xs">executor.py</code>. Any direct or indirect
          delete, remove, wipe, truncate, overwrite, recycle-bin empty, or uninstall command is saved as{' '}
          <code className="font-mono text-xs">pending_action</code> and blocked until Fenn sends{' '}
          <code className="font-mono text-xs">{`{"type":"event","id":"confirm_delete","kind":"click"}`}</code>.
        </p>

        <div className="mt-5 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Command Category</th>
                <th className="px-4 py-2.5 font-medium">Behavior</th>
                <th className="px-4 py-2.5 font-medium">Patterns / Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              <tr>
                <td className="px-4 py-2.5 font-medium text-slate-900">Safe utility &amp; creation</td>
                <td className="px-4 py-2.5">Executes immediately</td>
                <td className="px-4 py-2.5"><code className="font-mono">open</code> URLs/apps, <code className="font-mono">copy</code> text, web search, new notes/files, read-only shell commands.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium text-slate-900">Delete / remove / wipe</td>
                <td className="px-4 py-2.5">Pauses for <code className="font-mono">confirm_delete</code></td>
                <td className="px-4 py-2.5"><code className="font-mono">os.remove</code>, <code className="font-mono">shutil.rmtree</code>, <code className="font-mono">del</code>, <code className="font-mono">rd</code>, <code className="font-mono">rmdir</code>, <code className="font-mono">Remove-Item</code>, <code className="font-mono">rm</code>, <code className="font-mono">Clear-Content</code>, <code className="font-mono">Format-*</code>, Recycle Bin empty.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium text-slate-900">Overwrite / uninstall</td>
                <td className="px-4 py-2.5">Pauses for <code className="font-mono">confirm_delete</code></td>
                <td className="px-4 py-2.5">Existing file overwrites, <code className="font-mono">Set-Content</code>/<code className="font-mono">Out-File</code>, <code className="font-mono">&gt;</code>/<code className="font-mono">&gt;&gt;</code> redirects, <code className="font-mono">winget/choco/pip/npm uninstall</code>, <code className="font-mono">msiexec /x</code>.</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-medium text-slate-900">Cancel / new prompt</td>
                <td className="px-4 py-2.5">Clears <code className="font-mono">pending_action</code></td>
                <td className="px-4 py-2.5">Clicking <code className="font-mono">cancel_delete</code> or submitting any new command clears the pending delete and logs the cancellation.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Step-by-Step Plugin Dev Mode Testing */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-slate-900">03. Plugin Dev Mode &amp; Delete Guard Testing</h2>
        <div className="mt-5 space-y-5">
          {(
            [
              {
                key: 'install',
                title: '1. Extract plugin & install optional keyring package',
                code: SNIPPETS.install,
              },
              {
                key: 'devmode',
                title: '2. Enable Fenn Plugin dev mode (auto-reload on save)',
                code: SNIPPETS.devmode,
              },
              {
                key: 'deleteTest',
                title: '3. Verify "delete test.txt" pauses until confirm_delete is clicked',
                code: SNIPPETS.deleteTest,
              },
              {
                key: 'smokeTest',
                title: '4. Run the automated end-to-end confirmation test script',
                code: SNIPPETS.smokeTest,
              },
              {
                key: 'manualJson',
                title: '5. Pipe manual stdin JSON lines directly into main.py',
                code: SNIPPETS.manualJson,
              },
              {
                key: 'hookStart',
                title: '6. Launch optional Win+Alt companion hook (windowless)',
                code: SNIPPETS.hookStart,
              },
            ] as const
          ).map((block) => (
            <div key={block.key} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-800">{block.title}</h3>
                <button
                  onClick={() => void copy(block.key, block.code)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
                >
                  {copiedKey === block.key ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="h-3.5 w-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-[#0D1117] px-4 py-3 font-mono text-xs leading-relaxed text-slate-200">
                {block.code}
              </pre>
            </div>
          ))}
        </div>

        <div className="mt-6 border-t border-slate-200 pt-4 text-xs leading-relaxed text-slate-600">
          <strong className="font-semibold text-slate-900">Storage &amp; crash behavior:</strong> Settings and encrypted API keys live
          inside <code className="font-mono">FENN_DATA_DIR</code> (<code className="font-mono">config.json</code> + Windows Credential
          Manager or DPAPI <code className="font-mono">secrets.dpapi</code>). All diagnostics write to <code className="font-mono">stderr</code>,
          and Fenn automatically restarts <code className="font-mono">main.py</code> up to 3 times per minute on unexpected exits.
        </div>
      </section>
    </div>
  );
}
