# AmBala — Privacy-First Windows Desktop AI Assistant

AmBala is a desktop AI assistant built with **Electron**, **React**, and **TypeScript**, designed around explicit user control, least-privilege permissions, and OS-backed secret encryption.

## First-Release Features

- **Clean desktop chat interface** with text input and a **Push-to-Talk** voice button.
- **Voice transcript review before execution** — recognized speech is displayed in an editable review card and never runs until you explicitly click **Run Command**.
- **Configurable AI providers** (OpenAI, Anthropic Claude, Google Gemini, or any custom OpenAI-compatible endpoint such as Ollama / LM Studio).
- **Secure secret storage** — API keys, OAuth client secrets, and OAuth tokens are encrypted at rest via Windows DPAPI (`electron.safeStorage`). Secrets are never hard-coded and never sent to the renderer process.
- **Built-in tools**:
  - **Web Search** (DuckDuckGo keyless default, plus optional Brave Search or Tavily API keys)
  - **Open Installed App by Name** (Start Menu `.lnk` shortcut discovery & Windows Shell API — no arbitrary shell commands; command interpreters like `cmd` and `PowerShell` are blocked)
  - **Draft & Send Email via OAuth 2.0 PKCE** (Gmail API / Microsoft Graph Outlook) — displays exact recipient, CC, subject, and full message body, requiring explicit approval before sending
  - **Sandboxed Folder Tools** (`list_files`, `read_file`, `write_file`, `delete_file`) — starts with **zero** folder access until you explicitly pick folders
- **Visible tool activity** showing which tool is running, its parameters, status, and untrusted-data isolation indicator.
- **Always-visible Stop button** to immediately abort active AI requests, web searches, or pending approvals.
- **One-click permission revocation** to revoke all folder access, tool permissions, and OAuth tokens instantly.
- **Prompt-injection isolation** — text from websites and local documents is treated as untrusted data, sanitized, and wrapped in `<untrusted_data>` boundary envelopes.

---

## Project Structure

```text
Ambala/
├── electron/
│   ├── main.ts                 # Electron main process, hardened BrowserWindow, IPC handlers
│   ├── preload.ts              # Minimal contextBridge API (window.ambala)
│   ├── ai/provider.ts          # OpenAI / Anthropic / Gemini / Custom tool-calling orchestrator
│   ├── config/store.ts         # Non-secret settings persistence & secret-free import validation
│   ├── security/
│   │   ├── abortManager.ts     # Stop button cancellation manager
│   │   ├── permissions.ts      # Tool toggles & realpath-checked folder containment
│   │   ├── promptDefense.ts    # Untrusted data sanitization & boundary envelopes
│   │   └── vault.ts            # safeStorage (Windows DPAPI) encrypted secret vault
│   ├── tools/
│   │   ├── webSearch.ts        # DuckDuckGo / Brave / Tavily web search
│   │   ├── openApp.ts          # Windows Start Menu app launcher (no shell execution)
│   │   ├── emailOAuth.ts       # OAuth 2.0 PKCE loopback flow, drafts, Gmail/Graph send
│   │   ├── files.ts            # Sandboxed folder listing, read, write, delete
│   │   └── registry.ts         # Tool definitions, status emitter & confirmation broker
│   └── voice/transcribe.ts     # Main-process Whisper transcription helper
├── src/
│   ├── App.tsx                 # Main desktop shell (Chat, Drafts, Settings, Privacy)
│   ├── components/
│   │   ├── ConfirmationModal.tsx
│   │   ├── DraftsView.tsx
│   │   ├── PrivacyView.tsx
│   │   ├── SafeText.tsx        # XSS-safe markdown-lite renderer (no dangerouslySetInnerHTML)
│   │   ├── SettingsView.tsx
│   │   ├── ToolActivityCard.tsx
│   │   └── VoiceButton.tsx
│   └── styles.css
├── shared/types.ts             # Shared TypeScript IPC & domain types
├── build/                      # App icons (icon.ico, icon.png)
├── scripts/generate-icon.mjs   # Zero-dependency icon generator
├── ambala.config.example.json  # Example configuration file (no real secrets)
├── PRIVACY.md                  # Privacy & security documentation
└── docs/WINDOWS_INSTALLER.md   # How to build the downloadable Windows installer
```

---

## Setup Instructions (Development)

### Prerequisites

- **Windows 10 or 11 (x64)**
- **Node.js 20+** (tested on Node 24) and **npm 10+**

### 1. Install Dependencies

```powershell
npm install
```

> **Note for npm 11+ users:** If npm warns that install scripts were skipped for `electron` or `esbuild`, approve and run them:
> ```powershell
> npm install-scripts approve electron esbuild
> node node_modules/electron/install.js
> ```

### 2. Run in Development Mode

```powershell
npm run dev
```

This starts Vite on `http://localhost:5173`, compiles the Electron TypeScript code, and launches the AmBala desktop window.

### 3. Typecheck and Build

```powershell
npm run typecheck
npm run build
npm start
```

---

## Configuring AmBala

See [ambala.config.example.json](./ambala.config.example.json) for a non-secret configuration template. **Never place real API keys in JSON config files.** Enter secrets in **AmBala → Settings** so they are encrypted via Windows DPAPI.

### Voice Input Notes

- **Auto mode (default):** Uses **OpenAI Whisper** (`whisper-1` via main process IPC) when an OpenAI or Custom OpenAI-compatible API key is configured. Otherwise falls back to Browser Speech Recognition.
- In standard Electron builds without Google Speech API keys, `webkitSpeechRecognition` may return a `network` error. Configuring an OpenAI (or compatible local Whisper server like `faster-whisper-server`) gives reliable push-to-talk transcription.
- Regardless of transcription engine, AmBala **always** shows the recognized transcript in an editable review card before running a command.

### Email OAuth 2.0 Setup (Gmail or Outlook)

AmBala uses OAuth 2.0 Authorization Code flow with **PKCE** and a temporary local loopback listener on `http://127.0.0.1:<port>/oauth/callback` (default port `45821`).

#### Option A: Google (Gmail API)
1. Open Google Cloud Console and create a project.
2. Enable the **Gmail API**.
3. Configure the **OAuth consent screen** (add your email as a test user while in Testing mode).
4. Create **Credentials → OAuth client ID → Desktop app**.
5. Copy the **Client ID** (and optional **Client Secret**) into **AmBala → Settings → Email OAuth**.
6. Click **Connect via OAuth** and complete sign-in in your browser.

#### Option B: Microsoft (Outlook / Graph API)
1. Open Azure Portal → **Microsoft Entra ID → App registrations → New registration**.
2. Set Supported account types as needed (e.g., personal Microsoft accounts + organizational accounts).
3. Add a **Redirect URI** under *Mobile and desktop applications* or *Web*:
   `http://127.0.0.1:45821/oauth/callback`
4. Under **API permissions**, add Microsoft Graph delegated permissions: `Mail.Send`, `Mail.ReadWrite`, `User.Read`, `offline_access`.
5. Copy the **Application (client) ID** into **AmBala → Settings → Email OAuth**.
6. Click **Connect via OAuth**.

> Sending emails is disabled by default until you explicitly toggle **Send Email (OAuth)** in **Settings → Tool Permissions**. Every email send still requires approving the recipient, subject, and full body.

---

## Building the Windows Installer

See [docs/WINDOWS_INSTALLER.md](./docs/WINDOWS_INSTALLER.md) for full instructions on creating, testing, and code-signing the downloadable `.exe` installer.

Quick command:

```powershell
npm run dist:win
```

Output installer location:

```text
release/AmBala-Setup-1.0.0-x64.exe
```

## Privacy & Security

Read [PRIVACY.md](./PRIVACY.md) for a plain-language overview of how AmBala handles your data, secrets, permissions, and untrusted input.
