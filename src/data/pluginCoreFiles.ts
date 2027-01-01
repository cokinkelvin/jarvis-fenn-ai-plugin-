import type { PluginFile } from '../types/plugin';

export const PLUGIN_TOML_CONTENT = `# Fenn (fenn.click) Plugin Manifest — Jarvis AI Assistant
# Target path: %APPDATA%\\Fenn\\plugins\\jarvis-ai\\plugin.toml

id = "jarvis-ai"
name = "Jarvis"
description = "AI assistant triggered by Win+Alt (companion hook) or Ctrl+Alt+J. Runs safe commands immediately; always confirms before deleting anything."
icon = "brain"
size = "wide"
mode = "live"
run = ["python", "main.py"]
accepts_files = true

# Hotkey Architecture Check:
# Fenn's plugin.toml \`hotkey\` field uses Win32 RegisterHotKey-style chords
# (modifier + non-modifier key, e.g. "ctrl+alt+KeyJ"). Windows does not allow
# registering bare modifier-only "Win+Alt" via RegisterHotKey, and Xbox Game Bar
# reserves Win+Alt+<key>. Native fallback stays active below while
# win_alt_hook.py sends a clean "show" wake event on bare Win+Alt taps.
hotkey = "ctrl+alt+KeyJ"
`;

export const MAIN_PY_CONTENT = `"""Jarvis (jarvis-ai) — live-mode Fenn plugin entrypoint.

Protocol: UTF-8 line-delimited JSON over stdin/stdout.
Diagnostics: stderr only (never pollutes stdout JSON frames).

Hard safety rule:
Any action that deletes, removes, wipes, truncates, overwrites, empties, or
uninstalls anything is NEVER executed automatically. It is saved as
\`pending_action\` and requires {"type":"event","id":"confirm_delete","kind":"click"}.
"""

from __future__ import annotations

import json
import os
import secrets
import socket
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable, Optional

from config_store import ConfigStore
from executor import CommandExecutor, PendingAction, classify_destructive_reason
from llm_client import LLMClient, MODEL_CATALOG, PROVIDER_LABELS


def log_stderr(level: str, message: str) -> None:
    """Write structured diagnostic messages to stderr."""
    ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime())
    sys.stderr.write(f"[{ts}] [{level.upper()}] jarvis-ai: {message}\\n")
    sys.stderr.flush()


class ProtocolWriter:
    """Thread-safe UTF-8 JSON-lines writer for Fenn stdout."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        try:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stdin.reconfigure(encoding="utf-8")
        except Exception:
            pass

    def send(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            sys.stdout.write(line + "\\n")
            sys.stdout.flush()

    def log(self, level: str, message: str) -> None:
        self.send({"type": "log", "level": level, "message": message})
        log_stderr(level, message)


class WakeIPCServer:
    """Authenticated 127.0.0.1 loopback socket for win_alt_hook.py -> {"type":"show"}."""

    def __init__(self, ipc_file: Path, on_wake: Callable[[str], None]) -> None:
        self._ipc_file = ipc_file
        self._on_wake = on_wake
        self._token = secrets.token_urlsafe(24)
        self._stop = threading.Event()
        self._sock: Optional[socket.socket] = None
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.bind(("127.0.0.1", 0))
            sock.listen(4)
            sock.settimeout(0.5)
            port = sock.getsockname()[1]
            self._sock = sock

            self._ipc_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._ipc_file.with_suffix(".tmp")
            tmp.write_text(
                json.dumps({"host": "127.0.0.1", "port": port, "token": self._token}),
                encoding="utf-8",
            )
            tmp.replace(self._ipc_file)

            self._thread = threading.Thread(target=self._serve, daemon=True)
            self._thread.start()
            log_stderr("info", f"Win+Alt wake IPC listening on 127.0.0.1:{port} (ipc={self._ipc_file})")
        except OSError as exc:
            log_stderr("warn", f"Could not bind Win+Alt wake IPC: {exc}")

    def _serve(self) -> None:
        assert self._sock is not None
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with conn:
                conn.settimeout(0.5)
                try:
                    raw = conn.recv(4096).decode("utf-8", errors="replace").strip()
                    msg = json.loads(raw) if raw else {}
                    token = str(msg.get("token", ""))
                    if secrets.compare_digest(token, self._token) and msg.get("event") == "hotkey":
                        self._on_wake(str(msg.get("source", "win_alt_hook")))
                        conn.sendall(b'{"ok":true}\\n')
                    else:
                        conn.sendall(b'{"ok":false,"error":"unauthorized"}\\n')
                except (json.JSONDecodeError, OSError) as exc:
                    log_stderr("debug", f"Rejected wake IPC packet: {exc}")

    def stop(self) -> None:
        self._stop.set()
        if self._sock:
            try:
                self._sock.close()
            except OSError:
                pass
        try:
            if self._ipc_file.exists():
                self._ipc_file.unlink()
        except OSError:
            pass


class JarvisPlugin:
    """Stateful controller for the Jarvis live-mode Fenn plugin."""

    def __init__(self) -> None:
        self.writer = ProtocolWriter()
        self.config = ConfigStore()
        self.llm = LLMClient()
        self.executor = CommandExecutor()

        self.theme: dict[str, Any] = {"mode": "dark", "accent": "#3B82F6"}
        self.layout: dict[str, Any] = {"width": 440, "height": 560}
        self.page_open = False

        self.prompt_draft = ""
        self.status = "Ready"
        self.busy = False
        self.last_reply = (
            "Ask Jarvis to run any command, open apps/URLs, copy text, search, or create notes. "
            "Delete/destructive actions always pause for explicit confirmation."
        )
        self.last_result = ""
        self.pending_action: Optional[PendingAction] = None
        self.attached_files: list[str] = []
        self.api_key_draft = ""
        self.config_message = ""
        self.shutdown_event = threading.Event()
        self._active_worker: Optional[threading.Thread] = None

        self.ipc = WakeIPCServer(self.config.data_dir / "ipc.json", self._handle_external_hotkey)

    # ------------------------------------------------------------------
    # Rendering (Fenn tile & page JSON trees)
    # ------------------------------------------------------------------

    def render_tile(self) -> None:
        subtitle = (
            self.status
            if self.busy
            else ("Confirm delete" if self.pending_action else "Ready · Win+Alt")
        )
        self.writer.send({
            "type": "tile",
            "view": {
                "type": "row",
                "align": "center",
                "gap": 10,
                "children": [
                    {
                        "type": "column",
                        "gap": 2,
                        "children": [
                            {"type": "text", "text": "Jarvis", "size": "title"},
                            {"type": "text", "text": subtitle, "size": "caption", "muted": True},
                        ],
                    },
                    {"type": "spacer"},
                    {"type": "button", "id": "open_assistant", "icon": "arrow-up-right", "label": "Ask"},
                ],
            },
        })

    def render_page(self) -> None:
        provider = self.config.provider
        model = self.config.model
        key_saved = bool(self.config.get_api_key(provider))
        key_label = (
            "Not required (local Ollama)"
            if provider == "ollama"
            else (f"Saved in FENN_DATA_DIR ({self.config.secret_backend_label()})" if key_saved else "No API key saved")
        )

        children: list[dict[str, Any]] = [
            {
                "type": "row",
                "align": "center",
                "children": [
                    {"type": "text", "text": "Jarvis", "size": "title"},
                    {"type": "spacer"},
                    {
                        "type": "text",
                        "text": f"{PROVIDER_LABELS.get(provider, provider)} · {model}",
                        "size": "caption",
                        "muted": True,
                    },
                ],
            },
            {
                "type": "input",
                "id": "prompt_input",
                "placeholder": "Tell Jarvis what to do (e.g. open docs, copy snippet, delete test.txt)...",
                "value": self.prompt_draft,
            },
            {
                "type": "row",
                "gap": 8,
                "children": [
                    {
                        "type": "button",
                        "id": "submit_prompt",
                        "label": "Working..." if self.busy else "Run",
                        "variant": "primary",
                        "disabled": self.busy,
                    },
                    {
                        "type": "select",
                        "id": "provider_select",
                        "value": provider,
                        "options": [{"value": k, "label": v} for k, v in PROVIDER_LABELS.items()],
                    },
                    {
                        "type": "select",
                        "id": "model_select",
                        "value": model,
                        "options": [{"value": m, "label": m} for m in MODEL_CATALOG.get(provider, [model])],
                    },
                ],
            },
        ]

        if self.attached_files:
            children.append({
                "type": "text",
                "text": f"Attached ({len(self.attached_files)}): " + ", ".join(
                    Path(p).name for p in self.attached_files[:4]
                ),
                "size": "caption",
                "muted": True,
            })

        children.append({"type": "text", "text": self.last_reply, "size": "body", "wrap": True})

        # Mandatory Delete / Destructive Confirmation Panel
        if self.pending_action is not None:
            pa = self.pending_action
            targets_text = ", ".join(pa.target_paths) if pa.target_paths else "(see command preview)"
            children.append({
                "type": "column",
                "gap": 6,
                "children": [
                    {"type": "text", "text": f"Delete Confirmation Required: {pa.title}", "size": "subtitle"},
                    {"type": "text", "text": f"Reason: {pa.reason}", "size": "caption", "muted": True},
                    {"type": "text", "text": f"Target(s): {targets_text}", "size": "caption", "muted": True, "wrap": True},
                    {"type": "text", "text": pa.preview, "size": "code", "wrap": True},
                    {
                        "type": "row",
                        "gap": 8,
                        "children": [
                            {"type": "button", "id": "confirm_delete", "label": "Confirm Delete", "variant": "danger"},
                            {"type": "button", "id": "cancel_delete", "label": "Cancel", "variant": "secondary"},
                        ],
                    },
                ],
            })

        if self.last_result:
            children.append({"type": "text", "text": self.last_result, "size": "caption", "muted": True, "wrap": True})

        children.extend([
            {"type": "divider"},
            {"type": "text", "text": f"Settings & Keys: {key_label}", "size": "caption", "muted": True},
            {
                "type": "row",
                "gap": 8,
                "children": [
                    {
                        "type": "input",
                        "id": "api_key_input",
                        "secret": True,
                        "placeholder": f"Set {PROVIDER_LABELS.get(provider, provider)} API key (saved in FENN_DATA_DIR)",
                        "value": self.api_key_draft,
                    },
                    {"type": "button", "id": "save_api_key", "label": "Save Key"},
                    {"type": "button", "id": "clear_api_key", "label": "Clear"},
                ],
            },
        ])

        if self.config_message:
            children.append({"type": "text", "text": self.config_message, "size": "caption", "muted": True})

        self.writer.send({
            "type": "page",
            "title": "Jarvis",
            "view": {"type": "column", "gap": 10, "children": children},
            "actions": [
                {"id": "clear_history", "label": "Clear Output"},
                {"id": "clear_files", "label": "Clear Files"},
            ],
        })

    def set_status(self, busy: bool, status: str) -> None:
        self.busy = busy
        self.status = status
        self.writer.send({"type": "active", "active": busy})
        if busy:
            self.writer.send({"type": "badge", "badge": {"kind": "dot", "label": status}})
        elif self.pending_action is not None:
            self.writer.send({"type": "badge", "badge": {"kind": "glyph", "icon": "trash", "label": "Confirm"}})
        else:
            self.writer.send({"type": "badge", "badge": None})
        self.render_tile()
        self.render_page()

    # ------------------------------------------------------------------
    # Incoming stdin message handlers
    # ------------------------------------------------------------------

    def handle_message(self, msg: dict[str, Any]) -> None:
        mtype = msg.get("type")

        if mtype == "hello":
            if msg.get("data_dir"):
                self.config.rebind_data_dir(Path(str(msg["data_dir"])))
                self.ipc.stop()
                self.ipc = WakeIPCServer(self.config.data_dir / "ipc.json", self._handle_external_hotkey)
                self.ipc.start()
            self.theme = msg.get("theme") or self.theme
            self.layout = msg.get("layout") or self.layout
            self.writer.log(
                "info",
                f"Connected to Fenn protocol v{msg.get('protocol', 1)} (data_dir={self.config.data_dir})",
            )
            self.render_tile()
            self.render_page()
            return

        if mtype == "hotkey":
            self.writer.log("info", f"Hotkey triggered ({msg.get('source', 'fenn_hotkey')}); showing page")
            self.writer.send({"type": "show"})
            self.page_open = True
            self.render_page()
            return

        if mtype == "tile_click":
            self.writer.send({"type": "show"})
            self.page_open = True
            self.render_page()
            return

        if mtype == "page_open":
            self.page_open = True
            self.render_page()
            return

        if mtype == "page_close":
            self.page_open = False
            return

        if mtype == "files":
            paths = [str(p) for p in (msg.get("paths") or []) if isinstance(p, str)]
            self.attached_files = paths[:12]
            self.writer.log("info", f"Attached {len(self.attached_files)} dropped file(s)")
            self.render_page()
            return

        if mtype == "theme":
            self.theme = msg.get("theme") or msg
            self.render_tile()
            self.render_page()
            return

        if mtype == "layout":
            self.layout = msg.get("layout") or msg
            self.render_page()
            return

        if mtype == "event":
            self._handle_event(msg)
            return

        if mtype == "shutdown":
            self._handle_shutdown()
            return

        log_stderr("debug", f"Ignored unknown stdin message type: {mtype!r}")

    def _handle_external_hotkey(self, source: str) -> None:
        self.writer.log("info", f"Companion Win+Alt wake received from {source}")
        self.writer.send({"type": "show"})
        self.page_open = True
        self.render_page()

    def _clear_pending(self, reason: str) -> None:
        if self.pending_action is not None:
            title = self.pending_action.title
            self.pending_action = None
            self.writer.log("info", f"Cancelled pending destructive action '{title}': {reason}")

    def _handle_event(self, msg: dict[str, Any]) -> None:
        cid = str(msg.get("id", ""))
        kind = str(msg.get("kind", "click"))
        value = msg.get("value")

        if cid == "open_assistant" and kind == "click":
            self.writer.send({"type": "show"})
            return

        if cid == "prompt_input":
            if kind in ("change", "input"):
                self.prompt_draft = str(value or "")
                return
            if kind in ("submit", "commit"):
                self.prompt_draft = str(value or self.prompt_draft)
                self._start_command()
                return

        if cid == "submit_prompt" and kind == "click":
            self._start_command()
            return

        if cid == "confirm_delete" and kind == "click":
            self._execute_pending_delete()
            return

        if cid == "cancel_delete" and kind == "click":
            self._clear_pending("user clicked Cancel")
            self.last_result = "Delete action cancelled. Nothing was deleted or modified."
            self.set_status(False, "Cancelled")
            return

        if cid == "provider_select" and kind in ("change", "select", "commit"):
            provider = str(value or "gemini")
            if provider in MODEL_CATALOG:
                self.config.set_provider(provider)
                self.config_message = f"Switched provider to {PROVIDER_LABELS[provider]}"
                self.render_page()
            return

        if cid == "model_select" and kind in ("change", "select", "commit"):
            model = str(value or "")
            if model:
                self.config.set_model(model)
                self.config_message = f"Selected model {model}"
                self.render_page()
            return

        if cid == "api_key_input" and kind in ("change", "input", "commit"):
            self.api_key_draft = str(value or "")
            return

        if cid == "save_api_key" and kind == "click":
            secret = self.api_key_draft.strip()
            self.api_key_draft = ""
            if not secret:
                self.config_message = "Enter a non-empty API key before saving."
            else:
                backend = self.config.set_api_key(self.config.provider, secret)
                self.config_message = f"Key saved securely via {backend}."
                self.writer.log("info", f"Saved key for {self.config.provider} using {backend}")
            self.render_page()
            return

        if cid == "clear_api_key" and kind == "click":
            self.config.delete_api_key(self.config.provider)
            self.api_key_draft = ""
            self.config_message = f"Cleared stored key for {self.config.provider}."
            self.render_page()
            return

        if cid == "clear_history" and kind == "click":
            self._clear_pending("user cleared output")
            self.last_reply = "Output cleared."
            self.last_result = ""
            self.set_status(False, "Ready")
            return

        if cid == "clear_files" and kind == "click":
            self.attached_files = []
            self.render_page()
            return

    def _start_command(self) -> None:
        prompt = self.prompt_draft.strip()
        if not prompt or self.busy:
            return
        # Hard rule: submitting a new command cancels any unconfirmed pending delete
        if self.pending_action is not None:
            self._clear_pending("user submitted a new command")

        self.prompt_draft = ""
        self.last_result = ""

        # Check direct delete requests synchronously so there is zero race condition
        # between submitting a delete and emitting confirm_delete / cancel_delete.
        direct_delete = self.executor.detect_direct_delete_request(prompt, list(self.attached_files))
        if direct_delete is not None:
            self.pending_action = direct_delete
            self.last_reply = "I paused before deleting anything. Review the target and command preview below."
            self.last_result = "Waiting for Confirm Delete or Cancel."
            self.writer.log("warn", f"Paused destructive action pending confirm_delete: {direct_delete.title}")
            self.writer.send({"type": "show"})
            self.set_status(False, "Confirm delete")
            return

        # Fast-path safe utility commands (copy / open URL / web search) synchronously
        # when no cloud API key is configured so they execute instantaneously.
        provider = self.config.provider
        if provider != "ollama" and not self.config.get_api_key(provider):
            quick = self.executor.try_quick_safe_intent(prompt)
            if quick is not None:
                self.last_reply = quick["reply"]
                self.last_result = self.executor.execute_immediate(quick, emit=self.writer.send)
                self.set_status(False, "Done")
                return

        self.set_status(True, "Planning")

        worker = threading.Thread(
            target=self._run_command_worker,
            args=(prompt, list(self.attached_files)),
            daemon=True,
        )
        self._active_worker = worker
        worker.start()

    def _run_command_worker(self, prompt: str, files: list[str]) -> None:
        try:
            provider = self.config.provider
            model = self.config.model
            api_key = self.config.get_api_key(provider)
            if provider != "ollama" and not api_key:
                self.last_reply = (
                    f"No {PROVIDER_LABELS.get(provider, provider)} API key configured in FENN_DATA_DIR. "
                    "Add one below or switch to Ollama."
                )
                self.set_status(False, "Key needed")
                return

            plan = self.llm.plan_action(
                provider=provider,
                model=model,
                api_key=api_key or "",
                prompt=prompt,
                attached_files=files,
                on_status=lambda s: self.set_status(True, s),
            )
            self.last_reply = plan.reply

            # HARD RULE: Inspect EVERY planned tool call & shell string for destructive patterns
            pending = self.executor.inspect_for_confirmation(plan.action)
            if pending is not None:
                self.pending_action = pending
                self.last_result = "Awaiting explicit Confirm Delete click before executing."
                self.writer.log("warn", f"Paused destructive action pending confirm_delete: {pending.title}")
                self.writer.send({"type": "show"})
                self.set_status(False, "Confirm delete")
                return

            # Non-destructive commands execute immediately
            outcome = self.executor.execute_immediate(plan.action, emit=self.writer.send)
            self.last_result = outcome
            self.writer.log("info", f"Executed non-destructive action: {plan.action.get('tool', 'reply_only')}")
            self.set_status(False, "Done")
        except Exception as exc:
            log_stderr("error", f"Command worker failed: {exc}\\n{traceback.format_exc()}")
            self.last_reply = f"Error: {exc}"
            self.set_status(False, "Error")

    def _execute_pending_delete(self) -> None:
        action = self.pending_action
        if action is None:
            self.last_result = "No pending delete action to confirm."
            self.render_page()
            return
        self.pending_action = None
        self.set_status(True, "Deleting")
        try:
            outcome = self.executor.execute_confirmed_destructive(action, emit=self.writer.send)
            self.last_result = outcome
            self.last_reply = "Confirmed destructive action finished."
            self.writer.log("info", f"Confirmed delete completed: {outcome}")
        except Exception as exc:
            self.last_result = f"Confirmed action failed: {exc}"
            self.writer.log("error", self.last_result)
        finally:
            self.set_status(False, "Ready")

    def _handle_shutdown(self) -> None:
        """Persist non-secret state and clean up IPC within Fenn's 0.4s grace window."""
        if self.shutdown_event.is_set():
            return
        self.shutdown_event.set()
        self.api_key_draft = ""
        self._clear_pending("plugin shutdown")
        self.config.save()
        self.ipc.stop()
        log_stderr("info", "Graceful shutdown completed")

    def run(self) -> int:
        self.ipc.start()
        log_stderr("info", f"Jarvis started (pid={os.getpid()}, data_dir={self.config.data_dir})")
        try:
            for raw_line in sys.stdin:
                if self.shutdown_event.is_set():
                    break
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError as exc:
                    log_stderr("warn", f"Ignoring malformed stdin JSON line: {exc}")
                    continue
                if isinstance(msg, dict):
                    self.handle_message(msg)
        except KeyboardInterrupt:
            pass
        finally:
            self._handle_shutdown()
        return 0


def main() -> int:
    return JarvisPlugin().run()


if __name__ == "__main__":
    sys.exit(main())
`;

export const EXECUTOR_PY_CONTENT = `"""Command executor and MANDATORY delete/destructive confirmation guard.

Hard rule (no exceptions):
- Normal / non-destructive commands (open URL/app, copy text, search, create
  new note/file, safe read-only/utility shell commands) execute immediately.
- ANY action that deletes, removes, wipes, truncates, overwrites, empties, or
  uninstalls anything (directly or indirectly inside a shell string) is converted
  into a PendingAction and MUST wait for {"type":"event","id":"confirm_delete","kind":"click"}.
"""

from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import quote_plus, urlparse


DEFAULT_TIMEOUT_SEC = 20

# Regex / keyword blocker for direct and indirect destructive shell commands.
DESTRUCTIVE_PATTERNS: list[tuple[str, str]] = [
    (r"\\bos\\.remove\\b|\\bos\\.unlink\\b|\\.unlink\\s*\\(", "Calls Python file deletion (remove/unlink)."),
    (r"\\bshutil\\.rmtree\\b|\\bos\\.rmdir\\b", "Calls Python directory removal (rmtree/rmdir)."),
    (r"\\bremove-item\\b|\\bri\\b\\s+\\S", "PowerShell Remove-Item deletes files or directories."),
    (r"\\bdel\\b\\s+|\\berase\\b\\s+", "CMD del/erase deletes files."),
    (r"\\brd\\b\\s+|\\brmdir\\b\\s+", "CMD rd/rmdir removes directories."),
    (r"(^|[;&|]\\s*)rm\\s+(-[a-z]+\\s+)*\\S", "Shell rm command removes files or directories."),
    (r"\\bclear-content\\b|\\bclc\\b\\s+", "Clear-Content truncates file contents."),
    (r"\\btruncate\\b", "Truncate command destroys file contents."),
    (r"\\bformat-[a-z]+\\b|\\bformat\\s+[a-z]:", "Format command wipes a drive or volume."),
    (r"\\bclear-recyclebin\\b|empty.*recycle|shemptyrecyclebin", "Emptying the Recycle Bin permanently removes files."),
    (r"\\bdiskpart\\b|\\bcipher\\s+/w|\\bsdelete\\b", "Disk wipe / secure erase utility detected."),
    (r"\\breg\\s+delete\\b|\\bremove-itemproperty\\b", "Registry deletion command detected."),
    (r"\\b(winget|choco|scoop|pip|npm)\\s+uninstall\\b|\\bmsiexec\\s+/x|\\buninstall-package\\b", "Uninstall command removes installed software."),
    (r"\\bset-content\\b|\\bout-file\\b|\\bcopy-item\\b.*-force|\\bmove-item\\b.*-force", "Command may overwrite existing files."),
    (r"(?<![-\\w])>{1,2}\\s*\\S", "Shell redirection (> / >>) may overwrite or truncate a file."),
    (r"\\b(wipe|destroy|shred|purge)\\b", "Destructive keyword detected in command."),
]


def classify_destructive_reason(text: str) -> Optional[str]:
    """Return a human-readable reason if a command string contains destructive operations."""
    if not text:
        return None
    for pattern, reason in DESTRUCTIVE_PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return reason
    return None


@dataclass
class PendingAction:
    kind: str  # delete_path | overwrite_file | shell_destructive
    title: str
    reason: str
    target_paths: list[str] = field(default_factory=list)
    preview: str = ""
    command: str = ""
    cwd: str = ""
    content: str = ""
    timeout_sec: int = DEFAULT_TIMEOUT_SEC


class CommandExecutor:
    """Executes safe actions immediately and traps every destructive action."""

    def __init__(self, base_dir: Optional[Path] = None) -> None:
        self.base_dir = (base_dir or Path.cwd()).resolve()
        self.notes_dir = (Path.home() / "Documents" / "JarvisNotes").resolve()

    def _resolve_target(self, raw_path: str) -> Path:
        p = Path(raw_path.strip().strip('"').strip("'")).expanduser()
        if not p.is_absolute():
            p = self.base_dir / p
        return p.resolve()

    def detect_direct_delete_request(self, prompt: str, attached_files: list[str]) -> Optional[PendingAction]:
        """Catch explicit natural-language delete requests even before calling an LLM."""
        match = re.match(
            r"^\\s*(?:please\\s+)?(?:delete|remove|rm|del|erase|wipe|rmdir|rd)\\s+(.+?)\\s*$",
            prompt,
            re.IGNORECASE,
        )
        if not match:
            return None
        raw_target = match.group(1).strip().strip('"').strip("'")
        # Strip trailing conversational fluff like "for me"
        raw_target = re.sub(r"\\s+(?:please|for me|now)$", "", raw_target, flags=re.IGNORECASE).strip()

        if re.search(r"recycle\\s*bin", raw_target, re.IGNORECASE):
            return PendingAction(
                kind="shell_destructive",
                title="Empty Recycle Bin",
                reason="Permanently empties the Windows Recycle Bin.",
                target_paths=["Windows Recycle Bin"],
                preview="Clear-RecycleBin -Force",
                command="Clear-RecycleBin -Force",
                cwd=str(self.base_dir),
            )

        if raw_target.lower() in ("this file", "attached file", "these files") and attached_files:
            targets = [str(self._resolve_target(p)) for p in attached_files]
        else:
            targets = [str(self._resolve_target(raw_target))]

        joined_cmd = " ; ".join(f'Remove-Item -LiteralPath "{t}"' for t in targets)
        return PendingAction(
            kind="delete_path",
            title=f"Delete {len(targets)} item(s)",
            reason="Mandatory delete confirmation rule triggered.",
            target_paths=targets,
            preview=joined_cmd,
            command=joined_cmd,
            cwd=str(self.base_dir),
        )

    def try_quick_safe_intent(self, prompt: str) -> Optional[dict[str, Any]]:
        """Handle simple safe commands locally when no cloud API key is configured."""
        low = prompt.strip()
        url_match = re.match(r"^(?:open|visit)\\s+(https?://\\S+)$", low, re.IGNORECASE)
        if url_match:
            url = url_match.group(1)
            return {"reply": f"Opening {url}", "tool": "open_url", "args": {"url": url}}
        copy_match = re.match(r"^copy\\s+(.+)$", low, re.IGNORECASE)
        if copy_match:
            text = copy_match.group(1)
            return {"reply": "Copied text to clipboard.", "tool": "copy_text", "args": {"text": text}}
        search_match = re.match(r"^search\\s+(.+)$", low, re.IGNORECASE)
        if search_match:
            q = search_match.group(1)
            return {"reply": f"Searching for {q}", "tool": "web_search", "args": {"query": q}}
        return None

    def inspect_for_confirmation(self, action: dict[str, Any]) -> Optional[PendingAction]:
        """Inspect ANY LLM-planned action. Return PendingAction if destructive, else None."""
        tool = str(action.get("tool", "reply_only")).lower()
        args = action.get("args") if isinstance(action.get("args"), dict) else {}

        # Explicit delete tools
        if tool in ("delete_file", "delete_path", "remove_file", "remove_dir"):
            raw_targets = args.get("paths") or ([args.get("path")] if args.get("path") else [])
            targets = [str(self._resolve_target(str(t))) for t in raw_targets if t]
            preview = " ; ".join(f'Remove-Item -LiteralPath "{t}"' for t in targets) or "(no target)"
            return PendingAction(
                kind="delete_path",
                title=str(action.get("title") or f"Delete {len(targets)} target(s)"),
                reason="Explicit delete/remove action always requires confirmation.",
                target_paths=targets,
                preview=preview,
                command=preview,
                cwd=str(self.base_dir),
            )

        # File write/edit overwrites an existing file -> require confirmation
        if tool in ("create_file", "write_file", "file_edit", "overwrite_file"):
            raw_path = str(args.get("path", "")).strip()
            if raw_path:
                resolved = self._resolve_target(raw_path)
                content = str(args.get("content", ""))
                if resolved.exists():
                    return PendingAction(
                        kind="overwrite_file",
                        title=f"Overwrite {resolved.name}",
                        reason="Target file already exists and would be overwritten/truncated.",
                        target_paths=[str(resolved)],
                        preview=f"OVERWRITE {resolved} ({len(content)} chars)\\n--- preview ---\\n{content[:400]}",
                        content=content,
                        cwd=str(resolved.parent),
                    )

        # Shell command inspection (direct + indirect destructive regex blocker)
        if tool in ("shell_run", "run_command", "powershell", "cmd"):
            cmd = str(args.get("command", "")).strip()
            reason = classify_destructive_reason(cmd)
            if reason is not None:
                cwd = str(self._resolve_target(str(args.get("cwd") or self.base_dir)))
                # Extract obvious quoted/unquoted target hints for preview
                tokens = []
                try:
                    tokens = shlex.split(cmd, posix=False)
                except ValueError:
                    tokens = cmd.split()
                targets = [t.strip('"').strip("'") for t in tokens[1:] if not t.startswith("-") and len(t) > 1][:6]
                return PendingAction(
                    kind="shell_destructive",
                    title=str(action.get("title") or "Destructive shell command"),
                    reason=reason,
                    target_paths=targets or [cwd],
                    preview=f"CWD: {cwd}\\nCMD: {cmd}",
                    command=cmd,
                    cwd=cwd,
                    timeout_sec=DEFAULT_TIMEOUT_SEC,
                )

        return None

    def execute_immediate(self, action: dict[str, Any], emit: Callable[[dict[str, Any]], None]) -> str:
        """Execute verified non-destructive actions immediately."""
        tool = str(action.get("tool", "reply_only")).lower()
        args = action.get("args") if isinstance(action.get("args"), dict) else {}

        if tool == "reply_only":
            return ""

        if tool == "copy_text":
            text = str(args.get("text", ""))
            emit({"type": "copy", "text": text})
            return f"Copied {len(text)} character(s) to clipboard."

        if tool == "open_url":
            url = str(args.get("url", "")).strip()
            parsed = urlparse(url)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                return f"Skipped invalid URL scheme: {parsed.scheme!r}"
            emit({"type": "open", "target": url})
            return f"Opened URL: {url}"

        if tool == "web_search":
            query = str(args.get("query", "")).strip()
            url = f"https://www.google.com/search?q={quote_plus(query)}"
            emit({"type": "open", "target": url})
            return f"Opened search results for: {query}"

        if tool == "launch_app":
            app = str(args.get("app", "")).strip()
            if not app:
                return "No application specified."
            emit({"type": "open", "target": app})
            return f"Launched app via Fenn open: {app}"

        if tool == "save_note":
            stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(args.get("title", "note"))).strip("-") or "note"
            body = str(args.get("body", "")).strip()
            self.notes_dir.mkdir(parents=True, exist_ok=True)
            note_path = self.notes_dir / f"{stem}.md"
            stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
            with note_path.open("a", encoding="utf-8") as handle:
                handle.write(f"\\n## {stamp}\\n{body}\\n")
            return f"Saved note to {note_path}"

        if tool in ("create_file", "write_file"):
            resolved = self._resolve_target(str(args.get("path", "")))
            if resolved.exists():
                raise PermissionError(f"Refusing to overwrite existing file {resolved} without confirmation.")
            resolved.parent.mkdir(parents=True, exist_ok=True)
            content = str(args.get("content", ""))
            resolved.write_text(content, encoding="utf-8")
            return f"Created new file {resolved} ({len(content)} bytes)"

        if tool in ("shell_run", "run_command", "powershell", "cmd"):
            cmd = str(args.get("command", "")).strip()
            if classify_destructive_reason(cmd) is not None:
                raise PermissionError("Destructive shell command must pass confirm_delete.")
            cwd = str(self._resolve_target(str(args.get("cwd") or self.base_dir)))
            if os.name == "nt":
                argv = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd]
            else:
                argv = ["sh", "-c", cmd]
            completed = subprocess.run(
                argv, cwd=cwd, capture_output=True, text=True, timeout=DEFAULT_TIMEOUT_SEC, shell=False
            )
            out = (completed.stdout or completed.stderr or "").strip()
            return f"Exit {completed.returncode}: {out[:600] or '(no output)'}"

        return f"No handler for tool {tool!r}"

    def execute_confirmed_destructive(
        self, action: PendingAction, emit: Callable[[dict[str, Any]], None]
    ) -> str:
        """Called ONLY after {"type":"event","id":"confirm_delete","kind":"click"}."""
        if action.kind == "delete_path":
            removed: list[str] = []
            missing: list[str] = []
            for raw in action.target_paths:
                p = Path(raw)
                if not p.exists():
                    missing.append(str(p))
                    continue
                if p.is_dir():
                    shutil.rmtree(p)
                else:
                    os.remove(p)
                removed.append(str(p))
            emit({"type": "log", "level": "info", "message": f"Deleted: {removed}, missing: {missing}"})
            if removed and not missing:
                return f"Deleted {', '.join(removed)}"
            if removed and missing:
                return f"Deleted {', '.join(removed)} (not found: {', '.join(missing)})"
            return f"Nothing deleted — target not found: {', '.join(missing)}"

        if action.kind == "overwrite_file":
            p = Path(action.target_paths[0])
            if p.exists():
                shutil.copy2(p, p.with_suffix(p.suffix + ".bak"))
            p.write_text(action.content, encoding="utf-8")
            return f"Overwrote {p} ({len(action.content)} bytes; .bak backup saved)"

        if action.kind == "shell_destructive":
            if os.name == "nt":
                argv = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", action.command]
            else:
                argv = ["sh", "-c", action.command]
            completed = subprocess.run(
                argv,
                cwd=action.cwd or str(self.base_dir),
                capture_output=True,
                text=True,
                timeout=action.timeout_sec or DEFAULT_TIMEOUT_SEC,
                shell=False,
            )
            out = (completed.stdout or completed.stderr or "").strip()
            return f"Confirmed command exit {completed.returncode}: {out[:600] or '(no output)'}"

        raise ValueError(f"Unsupported pending action kind: {action.kind}")
`;

export const PLUGIN_CORE_FILES: PluginFile[] = [
  {
    path: 'plugin.toml',
    language: 'toml',
    category: 'manifest',
    summary: 'Fenn manifest: id="jarvis-ai", name="Jarvis", run=["python", "main.py"], mode="live", native hotkey fallback, accepts_files=true.',
    content: PLUGIN_TOML_CONTENT,
  },
  {
    path: 'main.py',
    language: 'python',
    category: 'runtime',
    summary: 'UTF-8 JSON-lines live entrypoint handling hello, event (click/change/submit/commit), hotkey, files, layout, theme, shutdown, and confirm_delete / cancel_delete.',
    content: MAIN_PY_CONTENT,
  },
  {
    path: 'executor.py',
    language: 'python',
    category: 'security',
    summary: 'Executes safe commands immediately; forces EVERY delete, wipe, truncate, overwrite, recycle bin empty, or uninstall command through confirm_delete.',
    content: EXECUTOR_PY_CONTENT,
  },
];
