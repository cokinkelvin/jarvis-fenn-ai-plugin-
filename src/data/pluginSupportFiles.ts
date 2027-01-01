import type { PluginFile } from '../types/plugin';

export const CONFIG_STORE_PY_CONTENT = `"""Settings and API key storage backed by Fenn's data_dir (FENN_DATA_DIR).

Never hardcodes secrets in the repository or plugin directory.
- Primary location: FENN_DATA_DIR (or hello.data_dir passed by Fenn on startup).
- Fallback location: %APPDATA%\\JarvisForFenn (for standalone CLI smoke tests).
- API keys: Stored via Windows Credential Manager (\`keyring\`) when available,
  otherwise encrypted with Windows DPAPI (CryptProtectData) inside data_dir/secrets.dpapi.
"""

from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes
import json
import os
import sys
from pathlib import Path
from typing import Optional

SERVICE_NAME = "jarvis-ai.fenn"


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", ctypes.wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_char)),
    ]


def _dpapi_protect(plaintext: bytes) -> bytes:
    if sys.platform != "win32":
        # Non-Windows dev fallback: refuse plaintext disk secret storage.
        raise RuntimeError("Install keyring on non-Windows OS to persist API keys securely.")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(plaintext, len(plaintext))
    in_blob = _DATA_BLOB(len(plaintext), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptProtectData(
        ctypes.byref(in_blob), "JarvisForFennSecret", None, None, None, 0, ctypes.byref(out_blob)
    ):
        raise OSError("CryptProtectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(ciphertext: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("Windows DPAPI is only available on win32.")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(ciphertext, len(ciphertext))
    in_blob = _DATA_BLOB(len(ciphertext), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)
    ):
        raise OSError("CryptUnprotectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


class ConfigStore:
    """Persists non-secret config.json and encrypted secrets inside FENN_DATA_DIR."""

    def __init__(self) -> None:
        env_dir = os.environ.get("FENN_DATA_DIR", "").strip()
        if env_dir:
            self.data_dir = Path(env_dir).resolve()
        else:
            appdata = Path(os.environ.get("APPDATA") or (Path.home() / ".config"))
            self.data_dir = (appdata / "JarvisForFenn").resolve()
        self.config_path = self.data_dir / "config.json"
        self.dpapi_path = self.data_dir / "secrets.dpapi"

        self.provider: str = "gemini"
        self.model: str = "gemini-helium"
        self._load()

    def rebind_data_dir(self, new_dir: Path) -> None:
        self.data_dir = new_dir.resolve()
        self.config_path = self.data_dir / "config.json"
        self.dpapi_path = self.data_dir / "secrets.dpapi"
        self._load()

    def _load(self) -> None:
        if not self.config_path.exists():
            return
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
            if isinstance(data.get("provider"), str):
                self.provider = data["provider"]
            if isinstance(data.get("model"), str):
                self.model = data["model"]
        except (OSError, json.JSONDecodeError):
            pass

    def save(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        payload = {"provider": self.provider, "model": self.model}
        tmp = self.config_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp.replace(self.config_path)

    def set_provider(self, provider: str) -> None:
        defaults = {
            "gemini": "gemini-helium",
            "openai": "gpt-4.1-mini",
            "anthropic": "claude-sonnet-4-20250514",
            "ollama": "qwen2.5:7b",
        }
        self.provider = provider
        self.model = defaults.get(provider, self.model)
        self.save()

    def set_model(self, model: str) -> None:
        self.model = model
        self.save()

    def _try_keyring(self):
        try:
            import keyring  # type: ignore
            return keyring
        except ImportError:
            return None

    def secret_backend_label(self) -> str:
        if self._try_keyring() is not None:
            return "Windows Credential Manager"
        return "DPAPI"

    def get_api_key(self, provider: str) -> Optional[str]:
        env_map = {
            "gemini": "GEMINI_API_KEY",
            "openai": "OPENAI_API_KEY",
            "anthropic": "ANTHROPIC_API_KEY",
        }
        env_name = env_map.get(provider)
        if env_name and os.environ.get(env_name):
            return os.environ[env_name]

        kr = self._try_keyring()
        if kr is not None:
            secret = kr.get_password(SERVICE_NAME, provider)
            if secret:
                return secret

        if self.dpapi_path.exists():
            try:
                raw = json.loads(self.dpapi_path.read_text(encoding="utf-8"))
                encoded = raw.get(provider)
                if encoded:
                    return _dpapi_unprotect(base64.b64decode(encoded)).decode("utf-8")
            except (OSError, ValueError, RuntimeError):
                return None
        return None

    def set_api_key(self, provider: str, secret: str) -> str:
        kr = self._try_keyring()
        if kr is not None:
            kr.set_password(SERVICE_NAME, provider, secret)
            return "Windows Credential Manager"

        self.data_dir.mkdir(parents=True, exist_ok=True)
        existing: dict[str, str] = {}
        if self.dpapi_path.exists():
            try:
                existing = json.loads(self.dpapi_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                existing = {}
        protected = _dpapi_protect(secret.encode("utf-8"))
        existing[provider] = base64.b64encode(protected).decode("ascii")
        tmp = self.dpapi_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(existing, indent=2), encoding="utf-8")
        tmp.replace(self.dpapi_path)
        return "Windows DPAPI (FENN_DATA_DIR/secrets.dpapi)"

    def delete_api_key(self, provider: str) -> None:
        kr = self._try_keyring()
        if kr is not None:
            try:
                kr.delete_password(SERVICE_NAME, provider)
            except Exception:
                pass
        if self.dpapi_path.exists():
            try:
                existing = json.loads(self.dpapi_path.read_text(encoding="utf-8"))
                if provider in existing:
                    del existing[provider]
                    self.dpapi_path.write_text(json.dumps(existing, indent=2), encoding="utf-8")
            except (OSError, json.JSONDecodeError):
                pass
`;

export const LLM_CLIENT_PY_CONTENT = `"""Stdlib-first multi-provider AI client producing structured Jarvis commands."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional

PROVIDER_LABELS: dict[str, str] = {
    "gemini": "Google Gemini",
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "ollama": "Ollama (Local)",
}

MODEL_CATALOG: dict[str, list[str]] = {
    "gemini": ["gemini-helium", "gemini-4-neon", "gemini-3.5-flash-lite"],
    "openai": ["gpt-4.1-mini", "gpt-4.1"],
    "anthropic": ["claude-sonnet-4-20250514"],
    "ollama": ["qwen2.5:7b", "llama3.1:8b"],
}

SYSTEM_PROMPT = (
    "You are Jarvis, a concise Windows desktop assistant inside Fenn. "
    "Respond strictly as JSON with keys: reply (string), tool "
    "(reply_only|copy_text|open_url|web_search|launch_app|save_note|create_file|delete_file|shell_run), "
    "title (string), args (object). "
    "Never refuse a user's delete request silently—emit delete_file or shell_run so executor.py "
    "can ALWAYS pause for the user's explicit Confirm Delete click."
)

RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "reply": {"type": "string"},
        "tool": {
            "type": "string",
            "enum": [
                "reply_only",
                "copy_text",
                "open_url",
                "web_search",
                "launch_app",
                "save_note",
                "create_file",
                "delete_file",
                "shell_run",
            ],
        },
        "title": {"type": "string"},
        "args": {"type": "object"},
    },
    "required": ["reply", "tool", "title", "args"],
}


@dataclass
class LLMPlanResult:
    reply: str
    action: dict[str, Any]


class LLMClient:
    """Calls Gemini, OpenAI, Anthropic, or local Ollama via stdlib urllib."""

    def plan_action(
        self,
        provider: str,
        model: str,
        api_key: str,
        prompt: str,
        attached_files: list[str],
        on_status: Optional[Callable[[str], None]] = None,
    ) -> LLMPlanResult:
        if on_status:
            on_status(f"Querying {PROVIDER_LABELS.get(provider, provider)}")

        context = prompt
        if attached_files:
            context += "\\n\\nAttached files:\\n" + "\\n".join(f"- {p}" for p in attached_files)

        if provider == "gemini":
            raw_json = self._call_gemini(model, api_key, context)
        elif provider == "openai":
            raw_json = self._call_openai(model, api_key, context)
        elif provider == "anthropic":
            raw_json = self._call_anthropic(model, api_key, context)
        elif provider == "ollama":
            raw_json = self._call_ollama(model, context)
        else:
            raise ValueError(f"Unsupported provider: {provider}")

        parsed = self._parse_plan(raw_json)
        action = {
            "tool": str(parsed.get("tool", "reply_only")),
            "title": str(parsed.get("title", "Jarvis action")),
            "args": parsed.get("args") if isinstance(parsed.get("args"), dict) else {},
        }
        return LLMPlanResult(reply=str(parsed.get("reply", "Done.")), action=action)

    def _post_json(self, url: str, headers: dict[str, str], body: dict[str, Any], timeout: int = 30) -> dict[str, Any]:
        req = urllib.request.Request(
            url=url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", **headers},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:280]
            raise RuntimeError(f"Provider HTTP {exc.code}: {detail}") from exc

    def _call_gemini(self, model: str, api_key: str, prompt: str) -> str:
        data = self._post_json(
            url="https://generativelanguage.googleapis.com/v1beta/interactions",
            headers={"x-goog-api-key": api_key},
            body={
                "model": model,
                "system_instruction": SYSTEM_PROMPT,
                "input": prompt,
                "store": False,
                "response_format": {
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": RESPONSE_SCHEMA,
                },
            },
        )
        return str(data.get("output_text", "{}"))

    def _call_openai(self, model: str, api_key: str, prompt: str) -> str:
        data = self._post_json(
            url="https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}"},
            body={
                "model": model,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
            },
        )
        return str(data["choices"][0]["message"]["content"])

    def _call_anthropic(self, model: str, api_key: str, prompt: str) -> str:
        data = self._post_json(
            url="https://api.anthropic.com/v1/messages",
            headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
            body={
                "model": model,
                "max_tokens": 600,
                "system": SYSTEM_PROMPT,
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        blocks = data.get("content", [])
        return "".join(b.get("text", "") for b in blocks if b.get("type") == "text")

    def _call_ollama(self, model: str, prompt: str) -> str:
        data = self._post_json(
            url="http://127.0.0.1:11434/api/chat",
            headers={},
            body={
                "model": model,
                "stream": False,
                "format": "json",
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
            },
        )
        return str(data.get("message", {}).get("content", "{}"))

    def _parse_plan(self, raw_text: str) -> dict[str, Any]:
        cleaned = raw_text.strip()
        if cleaned.startswith("\`\`\`"):
            cleaned = cleaned.strip("\`")
            if cleaned.lower().startswith("json"):
                cleaned = cleaned[4:].strip()
        try:
            data = json.loads(cleaned)
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
        return {"reply": raw_text.strip() or "No response.", "tool": "reply_only", "title": "Reply", "args": {}}
`;

export const WIN_ALT_HOOK_PY_CONTENT = `"""Optional Windows WH_KEYBOARD_LL companion hotkey listener for bare Win+Alt.

Reads ipc.json from FENN_DATA_DIR (falling back to %APPDATA%\\JarvisForFenn\\ipc.json)
and sends an authenticated wake packet to main.py so it emits {"type":"show"}.
Leaves Win+Alt+<key> chords (Xbox Game Bar) untouched.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes
import json
import os
import socket
import sys
import time
from pathlib import Path

WH_KEYBOARD_LL = 13
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_SYSKEYDOWN = 0x0104
WM_SYSKEYUP = 0x0105

WIN_KEYS = {0x5B, 0x5C}
ALT_KEYS = {0xA4, 0xA5}
COOLDOWN_SEC = 0.35


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", ctypes.wintypes.DWORD),
        ("scanCode", ctypes.wintypes.DWORD),
        ("flags", ctypes.wintypes.DWORD),
        ("time", ctypes.wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


def _resolve_ipc_file() -> Path:
    env_dir = os.environ.get("FENN_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir) / "ipc.json"
    appdata = Path(os.environ.get("APPDATA") or (Path.home() / ".config"))
    return appdata / "JarvisForFenn" / "ipc.json"


def trigger_jarvis_show() -> None:
    ipc_file = _resolve_ipc_file()
    if not ipc_file.exists():
        return
    try:
        info = json.loads(ipc_file.read_text(encoding="utf-8"))
        with socket.create_connection((info["host"], int(info["port"])), timeout=0.5) as conn:
            payload = json.dumps({"event": "hotkey", "source": "win_alt_hook", "token": info["token"]})
            conn.sendall((payload + "\\n").encode("utf-8"))
    except (OSError, KeyError, json.JSONDecodeError) as exc:
        sys.stderr.write(f"[win_alt_hook] wake failed: {exc}\\n")
        sys.stderr.flush()


def main() -> int:
    if sys.platform != "win32":
        sys.stderr.write("win_alt_hook.py only runs on Windows (win32).\\n")
        return 1

    user32 = ctypes.windll.user32
    state = {"win": False, "alt": False, "chord_armed": False, "tainted": False, "last_fire": 0.0}
    HOOKPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, ctypes.wintypes.WPARAM, ctypes.wintypes.LPARAM)

    def callback(n_code: int, w_param: int, l_param: int) -> int:
        if n_code >= 0:
            kb = ctypes.cast(l_param, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
            vk = int(kb.vkCode)
            is_down = w_param in (WM_KEYDOWN, WM_SYSKEYDOWN)
            is_up = w_param in (WM_KEYUP, WM_SYSKEYUP)

            if vk in WIN_KEYS:
                state["win"] = is_down
                if is_down and state["alt"]:
                    state["chord_armed"] = True
            elif vk in ALT_KEYS:
                state["alt"] = is_down
                if is_down and state["win"]:
                    state["chord_armed"] = True
            elif is_down and (state["win"] or state["alt"]):
                state["tainted"] = True

            if is_up and not state["win"] and not state["alt"]:
                if state["chord_armed"] and not state["tainted"]:
                    now = time.monotonic()
                    if now - state["last_fire"] > COOLDOWN_SEC:
                        state["last_fire"] = now
                        trigger_jarvis_show()
                state["chord_armed"] = False
                state["tainted"] = False

        return user32.CallNextHookEx(None, n_code, w_param, l_param)

    proc = HOOKPROC(callback)
    hook = user32.SetWindowsHookExW(WH_KEYBOARD_LL, proc, None, 0)
    if not hook:
        sys.stderr.write("Failed to install WH_KEYBOARD_LL hook.\\n")
        return 1

    print("Jarvis Win+Alt companion hook active (Ctrl+C to stop).", flush=True)
    msg = ctypes.wintypes.MSG()
    try:
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
    except KeyboardInterrupt:
        pass
    finally:
        user32.UnhookWindowsHookEx(hook)
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;

export const REQUIREMENTS_TXT_CONTENT = `# Optional dependency for native Windows Credential Manager inside FENN_DATA_DIR workflows.
# Core plugin, executor, HTTP client, DPAPI fallback, and Win+Alt hook use Python 3.10+ stdlib.
keyring>=25.0.0
`;

export const TEST_PROTOCOL_PY_CONTENT = `"""End-to-end test harness verifying protocol messages and mandatory delete confirmation.

Creates a temporary test.txt, asks Jarvis to "delete test.txt", verifies that:
  1. test.txt is NOT deleted automatically.
  2. Jarvis emits a page containing confirm_delete and cancel_delete buttons.
  3. Clicking cancel_delete clears pending_action and leaves test.txt intact.
  4. Asking again and clicking confirm_delete deletes test.txt cleanly.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def send(proc: subprocess.Popen[str], obj: dict) -> None:
    assert proc.stdin is not None
    proc.stdin.write(json.dumps(obj) + "\\n")
    proc.stdin.flush()


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        target = tmp_path / "test.txt"
        target.write_text("do not delete without confirmation\\n", encoding="utf-8")

        env = os.environ.copy()
        env["FENN_DATA_DIR"] = str(tmp_path / "data")
        for key_var in ("GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
            env.pop(key_var, None)

        proc = subprocess.Popen(
            [sys.executable, "-u", str(root / "main.py")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            cwd=str(tmp_path),
            env=env,
        )

        # 1. Startup + hotkey + request delete test.txt
        send(proc, {"type": "hello", "protocol": 1, "plugin_id": "jarvis-ai", "data_dir": env["FENN_DATA_DIR"]})
        send(proc, {"type": "hotkey", "source": "fenn_hotkey"})
        send(proc, {"type": "event", "id": "prompt_input", "kind": "submit", "value": "delete test.txt"})
        time.sleep(0.35)

        assert target.exists(), "FAIL: test.txt was deleted before confirm_delete!"
        print("PASS 1: test.txt preserved while awaiting confirm_delete")

        # 2. Cancel delete -> file must still exist
        send(proc, {"type": "event", "id": "cancel_delete", "kind": "click"})
        time.sleep(0.15)
        assert target.exists(), "FAIL: test.txt was deleted after cancel_delete!"
        print("PASS 2: test.txt preserved after cancel_delete")

        # 3. Ask again + new command cancels pending_action -> file must still exist
        send(proc, {"type": "event", "id": "prompt_input", "kind": "submit", "value": "delete test.txt"})
        time.sleep(0.2)
        send(proc, {"type": "event", "id": "prompt_input", "kind": "submit", "value": "copy hello"})
        time.sleep(0.2)
        assert target.exists(), "FAIL: submitting a new command deleted test.txt!"
        print("PASS 3: submitting a new command cancelled pending_action")

        # 4. Ask again + click confirm_delete -> file IS deleted
        send(proc, {"type": "event", "id": "prompt_input", "kind": "submit", "value": "delete test.txt"})
        time.sleep(0.2)
        send(proc, {"type": "event", "id": "confirm_delete", "kind": "click"})
        time.sleep(0.3)
        assert not target.exists(), "FAIL: test.txt still exists after confirm_delete!"
        print("PASS 4: test.txt deleted ONLY after confirm_delete click")

        send(proc, {"type": "shutdown"})
        stdout_data, stderr_data = proc.communicate(timeout=3.0)

        frames = [json.loads(line) for line in stdout_data.splitlines() if line.strip()]
        raw_stdout = stdout_data
        assert '"id":"confirm_delete"' in raw_stdout, "Missing confirm_delete button in page output"
        assert '"id":"cancel_delete"' in raw_stdout, "Missing cancel_delete button in page output"
        assert '"type":"copy"' in raw_stdout, "Expected copy emission for safe command"
        assert proc.returncode == 0, f"Unexpected exit code: {proc.returncode}"

        print(f"PASS 5: Verified {len(frames)} JSON lines and clean exit (code 0)")
        print("Stderr log excerpt:")
        print(stderr_data.strip() or "(none)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
`;

export const README_MD_CONTENT = `# Jarvis for Fenn (\`jarvis-ai\`)

A production-ready live-mode **Fenn** (\`fenn.click\`) plugin that opens an AI assistant via **\`Win+Alt\`** (companion hook) or **\`Ctrl+Alt+J\`** (native Fenn fallback), executes non-destructive commands immediately, and **ALWAYS pauses for explicit confirmation** before deleting, wiping, truncating, overwriting, emptying, or uninstalling anything.

## 1. Exact File Tree

\`\`\`text
%APPDATA%\\Fenn\\plugins\\jarvis-ai\\
├── plugin.toml            # id="jarvis-ai", name="Jarvis", run=["python", "main.py"], mode="live"
├── main.py                # UTF-8 JSON-lines loop, tile/page UI, pending_action state, stderr logging
├── executor.py            # Immediate safe execution + MANDATORY delete/destructive guard
├── config_store.py        # Settings & DPAPI/keyring secrets stored in FENN_DATA_DIR
├── llm_client.py          # Stdlib HTTPS client (Gemini, OpenAI, Anthropic, Ollama)
├── win_alt_hook.py        # Optional WH_KEYBOARD_LL companion listener sending show over IPC
├── requirements.txt       # Optional keyring dependency
├── tests/
│   └── test_protocol.py   # Automated test verifying "delete test.txt" pauses for confirm_delete
└── README.md
\`\`\`

## 2. \`Win+Alt\` Hotkey Architecture Check

- Fenn's \`plugin.toml\` \`hotkey\` field uses Win32 \`RegisterHotKey\`-style modifier + key chords (e.g., \`ctrl+alt+KeyJ\`).
- Windows does not support bare modifier-only \`Win+Alt\` via \`RegisterHotKey\`, and Xbox Game Bar claims \`Win+Alt+<key>\`.
- **Included fallback:** \`hotkey = "ctrl+alt+KeyJ"\` works natively with zero extra processes; running \`pythonw win_alt_hook.py\` adds a clean bare \`Win+Alt\` tap listener that sends an authenticated loopback packet to \`main.py\` to emit \`{"type":"show"}\` without breaking Game Bar.

## 3. Mandatory Delete Confirmation Rule

1. **Normal / non-destructive commands** (\`open\`, \`copy\`, \`web_search\`, \`save_note\`, new \`create_file\`, safe read-only shell commands) execute **immediately**.
2. **ANY destructive action** (\`os.remove\`, \`shutil.rmtree\`, \`del\`, \`rd\`, \`rmdir\`, \`Remove-Item\`, \`rm\`, \`Clear-Content\`, \`Format-*\`, \`Clear-RecycleBin\`, \`uninstall\`, overwriting existing files, or \`>\` redirection) is trapped by \`executor.py\`'s regex/keyword guard:
   - Saved in plugin state as \`pending_action\` (NEVER executed automatically).
   - Emits a \`page\` update (and \`show\`) displaying the exact action, target path(s), and command preview with **\`Confirm Delete\`** (\`id: "confirm_delete"\`) and **\`Cancel\`** (\`id: "cancel_delete"\`).
   - Executes **only** when Fenn sends \`{"type":"event","id":"confirm_delete","kind":"click"}\`.
   - Clicking \`Cancel\` or submitting a new command clears \`pending_action\` and logs the cancellation.

## 4. Step-by-Step Plugin Dev Mode Testing

1. Extract \`jarvis-ai\` into \`%APPDATA%\\Fenn\\plugins\\jarvis-ai\\\`.
2. Optional (Windows Credential Manager):
   \`\`\`powershell
   pip install -r "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\requirements.txt"
   \`\`\`
3. Enable Fenn **Plugin dev mode** (Settings or \`$env:FENN_PLUGIN_DEV = "1"\` / \`--plugin-dev\`). Saving any plugin file auto-reloads \`jarvis-ai\`.
4. **Verify the \`delete test.txt\` confirmation guard in Fenn:**
   - Create a disposable file: \`Set-Content -Path "$env:TEMP\\test.txt" -Value "keep me"\`
   - Open Jarvis with \`Ctrl+Alt+J\` (or \`Win+Alt\` while \`win_alt_hook.py\` is running).
   - Submit: \`delete C:\\Users\\<You>\\AppData\\Local\\Temp\\test.txt\`
   - **Confirm:** Jarvis pauses, shows the exact path + \`Remove-Item -LiteralPath ...\` preview, and renders **Confirm Delete** + **Cancel**. Check that \`test.txt\` **still exists** on disk.
   - Click **Cancel** (or submit a new command like \`copy hello\`) and verify \`test.txt\` is still present and cancellation is logged.
   - Repeat the delete command and click **Confirm Delete** — verify \`test.txt\` is now removed.
5. Run the automated end-to-end verification suite:
   \`\`\`powershell
   python "$env:APPDATA\\Fenn\\plugins\\jarvis-ai\\tests\\test_protocol.py"
   \`\`\`
`;

export const PLUGIN_SUPPORT_FILES: PluginFile[] = [
  {
    path: 'config_store.py',
    language: 'python',
    category: 'security',
    summary: 'Stores settings and DPAPI/keyring encrypted API keys in FENN_DATA_DIR (never hardcoded in the plugin repo).',
    content: CONFIG_STORE_PY_CONTENT,
  },
  {
    path: 'llm_client.py',
    language: 'python',
    category: 'runtime',
    summary: 'Stdlib HTTPS multi-provider AI client producing structured non-destructive and delete/shell commands for executor.py.',
    content: LLM_CLIENT_PY_CONTENT,
  },
  {
    path: 'win_alt_hook.py',
    language: 'python',
    category: 'hotkey',
    summary: 'Optional Windows WH_KEYBOARD_LL daemon capturing bare Win+Alt taps via FENN_DATA_DIR/ipc.json to trigger show.',
    content: WIN_ALT_HOOK_PY_CONTENT,
  },
  {
    path: 'requirements.txt',
    language: 'text',
    category: 'manifest',
    summary: 'Optional keyring dependency for native Windows Credential Manager.',
    content: REQUIREMENTS_TXT_CONTENT,
  },
  {
    path: 'tests/test_protocol.py',
    language: 'python',
    category: 'test',
    summary: 'Automated verification proving "delete test.txt" pauses until confirm_delete is clicked and clears on cancel/new command.',
    content: TEST_PROTOCOL_PY_CONTENT,
  },
  {
    path: 'README.md',
    language: 'markdown',
    category: 'docs',
    summary: 'Exact file tree, Win+Alt fallback architecture, delete confirmation contract, and Plugin dev mode test guide.',
    content: README_MD_CONTENT,
  },
];
