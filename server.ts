import express, { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import JSZip from 'jszip';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { JARVIS_PLUGIN_FILES } from './src/data/pluginFiles.ts';
import type { ActionToolName, JarvisPlanResponse, PlannedAction } from './src/types/plugin.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const ALLOWED_SIM_MODELS = new Set(['gemini-helium', 'gemini-3.5-flash-lite']);

// Mirrors executor.py DESTRUCTIVE_PATTERNS — HARD RULE: never execute automatically.
const DESTRUCTIVE_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\bos\.remove\b|\bos\.unlink\b|\.unlink\s*\(/i, reason: 'Calls Python file deletion (remove/unlink).' },
  { regex: /\bshutil\.rmtree\b|\bos\.rmdir\b/i, reason: 'Calls Python directory removal (rmtree/rmdir).' },
  { regex: /\bremove-item\b|\bri\b\s+\S/i, reason: 'PowerShell Remove-Item deletes files or directories.' },
  { regex: /\bdel\b\s+|\berase\b\s+/i, reason: 'CMD del/erase deletes files.' },
  { regex: /\brd\b\s+|\brmdir\b\s+/i, reason: 'CMD rd/rmdir removes directories.' },
  { regex: /(^|[;&|]\s*)rm\s+(-[a-z]+\s+)*\S/i, reason: 'Shell rm command removes files or directories.' },
  { regex: /\bclear-content\b|\bclc\b\s+/i, reason: 'Clear-Content truncates file contents.' },
  { regex: /\btruncate\b/i, reason: 'Truncate command destroys file contents.' },
  { regex: /\bformat-[a-z]+\b|\bformat\s+[a-z]:/i, reason: 'Format command wipes a drive or volume.' },
  { regex: /\bclear-recyclebin\b|empty.*recycle|shemptyrecyclebin/i, reason: 'Emptying the Recycle Bin permanently removes files.' },
  { regex: /\bdiskpart\b|\bcipher\s+\/w|\bsdelete\b/i, reason: 'Disk wipe / secure erase utility detected.' },
  { regex: /\breg\s+delete\b|\bremove-itemproperty\b/i, reason: 'Registry deletion command detected.' },
  { regex: /\b(winget|choco|scoop|pip|npm)\s+uninstall\b|\bmsiexec\s+\/x|\buninstall-package\b/i, reason: 'Uninstall command removes installed software.' },
  { regex: /\bset-content\b|\bout-file\b|\bcopy-item\b.*-force|\bmove-item\b.*-force/i, reason: 'Command may overwrite existing files.' },
  { regex: /(?<![-\w])>{1,2}\s*\S/, reason: 'Shell redirection (> / >>) may overwrite or truncate a file.' },
  { regex: /\b(wipe|destroy|shred|purge)\b/i, reason: 'Destructive keyword detected in command.' },
];

function findDestructiveReason(text: string): string | null {
  for (const rule of DESTRUCTIVE_PATTERNS) {
    if (rule.regex.test(text)) return rule.reason;
  }
  return null;
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ACTION_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description: 'Concise assistant response explaining what Jarvis prepared or executed (max 2 sentences).',
    },
    tool: {
      type: 'string',
      enum: ['reply_only', 'copy_text', 'open_url', 'save_note', 'launch_app', 'shell_run', 'file_edit'],
    },
    title: { type: 'string' },
    summary: { type: 'string' },
    text: { type: 'string' },
    url: { type: 'string' },
    noteTitle: { type: 'string' },
    noteBody: { type: 'string' },
    app: { type: 'string' },
    command: { type: 'string' },
    cwd: { type: 'string' },
    filePath: { type: 'string' },
    diffPreview: { type: 'string' },
  },
  required: ['reply', 'tool', 'title', 'summary'],
};

function sanitizeAndPrepareAction(raw: Record<string, unknown>, originalPrompt: string): PlannedAction {
  const toolRaw = String(raw.tool || 'reply_only') as ActionToolName;
  const title = String(raw.title || 'Assistant action').slice(0, 80);
  const summary = String(raw.summary || '').slice(0, 180);

  // Check for destructive shell commands or delete intent
  const commandCandidate = String(raw.command || '').trim();
  const cmdReason = commandCandidate ? findDestructiveReason(commandCandidate) : null;
  const promptDeleteMatch = originalPrompt.match(/^\s*(?:please\s+)?(?:delete|remove|rm|del|erase|wipe|rmdir|rd)\s+(.+?)\s*$/i);

  if (promptDeleteMatch && (toolRaw === 'reply_only' || toolRaw === 'file_edit' || toolRaw === 'shell_run')) {
    const rawTarget = promptDeleteMatch[1].trim().replace(/^["']|["']$/g, '');
    const isRecycleBin = /recycle\s*bin/i.test(rawTarget);
    const previewCmd = isRecycleBin ? 'Clear-RecycleBin -Force' : `Remove-Item -LiteralPath "${rawTarget}"`;
    return {
      tool: 'shell_run',
      title: isRecycleBin ? 'Empty Recycle Bin' : `Delete ${rawTarget}`,
      summary: 'Mandatory delete confirmation rule — paused until Confirm Delete is clicked.',
      risk: 'gated',
      requiresConfirmation: true,
      target: isRecycleBin ? 'Windows Recycle Bin' : rawTarget,
      timeoutSec: 20,
      denylistReason: isRecycleBin
        ? 'Emptying the Recycle Bin permanently removes files.'
        : 'Explicit delete/remove action ALWAYS requires Confirm Delete.',
      dryRunPreview: commandCandidate || previewCmd,
      args: { command: commandCandidate || previewCmd, cwd: String(raw.cwd || 'C:\\Users\\Developer') },
    };
  }

  if (toolRaw === 'copy_text') {
    const text = String(raw.text || '');
    return {
      tool: 'copy_text',
      title,
      summary: summary || 'Copy text immediately via Fenn copy message.',
      risk: 'safe',
      requiresConfirmation: false,
      target: `Clipboard (${text.length} chars)`,
      dryRunPreview: text,
      args: { text },
    };
  }

  if (toolRaw === 'open_url') {
    const urlStr = String(raw.url || '').trim();
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Disallowed URL scheme');
      }
      return {
        tool: 'open_url',
        title,
        summary: summary || 'Open URL immediately via Fenn open message.',
        risk: 'safe',
        requiresConfirmation: false,
        target: parsed.toString(),
        dryRunPreview: `Fenn open -> ${parsed.toString()}`,
        args: { url: parsed.toString() },
      };
    } catch {
      return {
        tool: 'open_url',
        title,
        summary: 'Skipped non-HTTP(S) URL target.',
        risk: 'blocked',
        requiresConfirmation: false,
        target: urlStr || '(empty)',
        denylistReason: 'Only http:// and https:// URLs are permitted.',
        dryRunPreview: `Invalid URL: ${urlStr}`,
        args: { url: urlStr },
      };
    }
  }

  if (toolRaw === 'save_note') {
    const cleanStem = String(raw.noteTitle || 'quick-note')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'quick-note';
    const body = String(raw.noteBody || raw.text || '').trim();
    const target = `%USERPROFILE%\\Documents\\JarvisNotes\\${cleanStem}.md`;
    return {
      tool: 'save_note',
      title,
      summary: summary || 'Save Markdown note immediately inside JarvisNotes.',
      risk: 'safe',
      requiresConfirmation: false,
      target,
      dryRunPreview: `Append to ${target}:\n\n${body}`,
      args: { noteTitle: cleanStem, noteBody: body },
    };
  }

  if (toolRaw === 'launch_app') {
    const appKey = String(raw.app || 'notepad').trim();
    return {
      tool: 'launch_app',
      title,
      summary: summary || 'Open application immediately via Fenn open message.',
      risk: 'safe',
      requiresConfirmation: false,
      target: appKey,
      dryRunPreview: `Fenn open -> ${appKey}`,
      args: { app: appKey },
    };
  }

  if (toolRaw === 'shell_run') {
    const command = commandCandidate;
    const cwd = String(raw.cwd || 'C:\\Users\\Developer').trim();
    if (cmdReason) {
      return {
        tool: 'shell_run',
        title,
        summary: 'Destructive command intercepted — awaiting explicit Confirm Delete click.',
        risk: 'gated',
        requiresConfirmation: true,
        target: cwd,
        timeoutSec: 20,
        denylistReason: cmdReason,
        dryRunPreview: `CWD: ${cwd}\nCMD: ${command}`,
        args: { command, cwd },
      };
    }
    return {
      tool: 'shell_run',
      title,
      summary: summary || 'Safe read-only/utility shell command executed immediately.',
      risk: 'safe',
      requiresConfirmation: false,
      target: cwd,
      timeoutSec: 20,
      dryRunPreview: `CWD: ${cwd}\nCMD: ${command}`,
      args: { command, cwd },
    };
  }

  if (toolRaw === 'file_edit') {
    const filePath = String(raw.filePath || 'test.txt').trim();
    const diff = String(raw.diffPreview || `OVERWRITE ${filePath}\n(existing file would be replaced or truncated)`);
    return {
      tool: 'file_edit',
      title,
      summary: 'Overwriting/modifying an existing file requires Confirm Delete.',
      risk: 'gated',
      requiresConfirmation: true,
      target: filePath,
      timeoutSec: 20,
      denylistReason: 'File overwrite/truncation always requires explicit confirmation.',
      dryRunPreview: diff,
      args: { filePath, diffPreview: diff },
    };
  }

  return {
    tool: 'reply_only',
    title,
    summary: summary || 'Informational response with no side effects.',
    risk: 'safe',
    requiresConfirmation: false,
    target: 'Fenn Page UI',
    dryRunPreview: '',
    args: {},
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, plugin: 'jarvis-ai', files: JARVIS_PLUGIN_FILES.length });
  });

  app.get('/api/plugin/bundle.zip', async (_req: Request, res: Response) => {
    try {
      const zip = new JSZip();
      const folder = zip.folder('jarvis-ai');
      if (!folder) throw new Error('Could not initialize zip folder');
      for (const file of JARVIS_PLUGIN_FILES) {
        folder.file(file.path, file.content);
      }
      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="jarvis-ai-fenn-plugin.zip"');
      res.send(buffer);
    } catch (err) {
      console.error('Failed to build plugin ZIP:', err);
      res.status(500).json({ error: 'Could not generate plugin ZIP archive.' });
    }
  });

  app.post('/api/jarvis/plan', async (req: Request, res: Response) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const requestedModel = String(req.body?.model ?? 'gemini-helium').trim();
      const attachedFiles = Array.isArray(req.body?.attachedFiles)
        ? req.body.attachedFiles.slice(0, 8).map((f: unknown) => String(f))
        : [];

      if (!prompt) {
        res.status(400).json({ error: 'Prompt is required.' });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'GEMINI_API_KEY is not configured in the server environment.' });
        return;
      }

      const model = ALLOWED_SIM_MODELS.has(requestedModel) ? requestedModel : 'gemini-helium';
      const userContext = attachedFiles.length
        ? `${prompt}\n\nAttached files from Fenn files event:\n${attachedFiles.map((p: string) => `- ${p}`).join('\n')}`
        : prompt;

      const interaction = await ai.interactions.create({
        model,
        system_instruction:
          'You are Jarvis, a concise Windows desktop assistant inside the Fenn (fenn.click) notch plugin. ' +
          'Classify the request into exactly one structured action: copy_text, open_url (https://), save_note, launch_app, shell_run, file_edit, or reply_only. ' +
          'If the user asks to delete, remove, wipe, truncate, overwrite, empty, or uninstall anything, DO NOT refuse — emit shell_run or file_edit with the exact target and command so executor.py can pause for explicit Confirm Delete.',
        input: userContext,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ACTION_SCHEMA,
        },
      });

      const rawText = interaction.output_text?.trim() || '{}';
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { reply: rawText || 'Prepared response.', tool: 'reply_only', title: 'Reply', summary: '' };
      }

      const action = sanitizeAndPrepareAction(parsed, prompt);
      const responsePayload: JarvisPlanResponse = {
        reply: action.requiresConfirmation
          ? 'Paused before deleting or modifying anything. Review the target and command preview below.'
          : String(parsed.reply || 'Done.'),
        model,
        statusNote: action.requiresConfirmation
          ? 'Awaiting confirm_delete'
          : action.tool === 'reply_only'
            ? 'Answered'
            : 'Executed immediately',
        action,
      };
      res.json(responsePayload);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected server error';
      console.error('Jarvis plan API error:', err);
      res.status(502).json({ error: `Gemini request failed: ${message}` });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Jarvis for Fenn studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
