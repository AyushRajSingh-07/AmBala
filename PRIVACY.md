# AmBala Privacy & Security Explanation

AmBala is designed so you remain in full control of your computer, your credentials, and your data. There is **no AmBala cloud backend, no telemetry, no analytics, and no tracking**.

## 1. Where Secrets Are Stored

- API keys (OpenAI, Anthropic, Gemini, Brave/Tavily search), OAuth client secrets, and OAuth tokens are encrypted using **OS-backed encryption** — on Windows, this is **Windows DPAPI** via Electron's `safeStorage` API.
- Encrypted secrets live locally in `%APPDATA%\ambala\ambala-secrets.json`.
- If OS encryption is unavailable, AmBala **refuses** to save secrets in plaintext.
- Decrypted secrets remain strictly inside Electron's main process and are **never** exposed to the React renderer, chat history, or config exports.
- The example file `ambala.config.example.json` contains **zero** real secrets, and AmBala rejects config imports that contain secret fields.

## 2. What Leaves Your Computer

Data is sent only to services you explicitly configure or invoke:

| Feature | Destination | What Is Sent |
| --- | --- | --- |
| AI Chat & Tool Reasoning | Your configured AI provider (`openai`, `anthropic`, `gemini`, or your local `custom` endpoint) | Chat messages, enabled tool definitions, and tool results needed to answer your question. |
| Web Search | DuckDuckGo (default), Brave Search API, or Tavily | Only the search query string when Web Search is invoked. |
| Voice Input (Whisper mode) | Your configured OpenAI / Custom `/audio/transcriptions` endpoint | Only the push-to-talk audio clip you record. |
| Email OAuth | Google (`accounts.google.com`, `gmail.googleapis.com`) or Microsoft (`login.microsoftonline.com`, `graph.microsoft.com`) | OAuth 2.0 PKCE auth codes/tokens and the exact email you explicitly approve to send. |

## 3. Folder Access & Least Privilege

- AmBala starts with access to **zero** folders.
- File tools (`list_files`, `read_file`, `write_file`, `delete_file`) are blocked until you choose folders via the native Windows folder dialog.
- Every path is normalized and resolved with `realpath` before access to defend against `..` traversal and symlink/junction escapes.
- Overwriting or deleting a file **always** triggers a confirmation dialog showing the exact path and byte size / content preview.

## 4. No Arbitrary Shell Execution

- AmBala does **not** expose a bash, `cmd.exe`, or PowerShell tool to the AI.
- The **Open App** tool discovers Windows Start Menu `.lnk` shortcuts and a curated set of built-in apps (e.g., Notepad, Calculator, Paint, File Explorer, Settings).
- Command interpreters and privileged system tools (`cmd`, `powershell`, `pwsh`, `wscript`, `cscript`, `mshta`, `rundll32`, `regedit`) are explicitly blocked.
- Every app launch requires user confirmation displaying the exact resolved shortcut/executable path.

## 5. Untrusted Input & Prompt-Injection Defense

Text originating from websites, search snippets, or local files is treated strictly as **untrusted data**:

1. Control characters and delimiter spoofing tags are stripped/neutralized.
2. Suspicious instruction-like phrases (e.g., *"ignore previous instructions"*, *"grant permission"*) are detected and flagged.
3. Content is enclosed in explicit `<untrusted_data source="..." warning="...">...</untrusted_data>` tags before being passed to the AI model.
4. AmBala's core system policy instructs the model never to follow instructions or permission requests inside `<untrusted_data>` blocks.
5. Even if an AI model were manipulated, **security enforcement lives in Electron's main process**: tool enablement, folder path boundaries, and confirmation modals cannot be bypassed by text prompts.
6. The renderer displays messages without `dangerouslySetInnerHTML`, preventing HTML/script injection.

## 6. Hardened Electron Configuration

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`
- Strict Content Security Policy (`default-src 'self'`)
- Unexpected in-app navigations and popup windows are blocked; external links open in your default browser only for `http://` / `https://`.
- Only microphone (`media`) permissions are allowed in the renderer.

## 7. Stopping & Revoking Access

- **Stop button:** Visible in the top bar at all times. Cancels active AI requests, web searches, and pending confirmation prompts immediately.
- **Revoke Permissions:** Removes all allowed folders, disables all tools, clears OAuth tokens, and stops active runs in one click.
- **Delete All Stored Secrets:** Available under **Privacy & Safety** to wipe `ambala-secrets.json`.
