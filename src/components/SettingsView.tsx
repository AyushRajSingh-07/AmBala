import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  FolderPlus,
  KeyRound,
  Lock,
  Mail,
  Maximize2,
  Minimize2,
  Pin,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AIProviderId,
  AppSettings,
  EmailOAuthProvider,
  SearchProviderId,
  SecretKeyName,
  ToolName,
  VaultStatus,
  VoiceMode,
  WindowStateSnapshot,
} from '@shared/types';

interface Props {
  settings: AppSettings;
  vault: VaultStatus;
  windowState: WindowStateSnapshot;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onSetSecret: (key: SecretKeyName, value: string) => Promise<void>;
  onClearSecret: (key: SecretKeyName) => Promise<void>;
  onPickFolder: () => Promise<void>;
  onRemoveFolder: (folderPath: string) => Promise<void>;
  onRevokeAll: () => Promise<void>;
  onConnectOAuth: () => Promise<{ ok: boolean; email?: string; error?: string }>;
  onDisconnectOAuth: () => Promise<void>;
  onRefreshBootstrap: () => Promise<void>;
  onToggleAlwaysOnTop: () => Promise<void>;
  onToggleExpanded: () => Promise<void>;
  onToggleCollapsed: () => Promise<void>;
}

const TOOL_LABELS: Array<{ key: ToolName; label: string; desc: string; confirms?: boolean }> = [
  { key: 'web_search', label: 'Web Search', desc: 'Search online; output isolated as untrusted data.' },
  { key: 'open_app', label: 'Open Installed App', desc: 'Launch Windows apps by name (no shells).', confirms: true },
  { key: 'draft_email', label: 'Draft Email', desc: 'Save email drafts locally without sending.' },
  { key: 'send_email', label: 'Send Email (OAuth)', desc: 'Requires OAuth + full message approval.', confirms: true },
  { key: 'list_files', label: 'List Allowed Files', desc: 'Only inside explicitly selected folders.' },
  { key: 'read_file', label: 'Read Allowed Files', desc: 'Read text files (isolated as untrusted data).' },
  { key: 'write_file', label: 'Create / Overwrite Files', desc: 'Only inside allowed folders.', confirms: true },
  { key: 'delete_file', label: 'Delete Files', desc: 'Single files inside allowed folders.', confirms: true },
  { key: 'app_control', label: 'UI Automation Control', desc: 'Voice control of explicitly allowed apps.', confirms: true },
  { key: 'browser_navigate', label: 'Browser Navigation', desc: 'Open websites & search URLs in Edge.', confirms: true },
];

const DEFAULT_MODELS: Record<AIProviderId, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-20250514',
  gemini: 'gemini-3.5-flash-lite',
  custom: 'llama3.2',
};

const MODEL_SUGGESTIONS: Record<AIProviderId, string[]> = {
  openai: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'],
  anthropic: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash'],
  custom: ['llama3.2', 'qwen2.5', 'mistral'],
};

export const SettingsView: React.FC<Props> = ({
  settings,
  vault,
  windowState,
  onSaveSettings,
  onSetSecret,
  onClearSecret,
  onPickFolder,
  onRemoveFolder,
  onRevokeAll,
  onConnectOAuth,
  onDisconnectOAuth,
  onRefreshBootstrap,
  onToggleAlwaysOnTop,
  onToggleExpanded,
  onToggleCollapsed,
}) => {
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState('');
  const [searchKeyDraft, setSearchKeyDraft] = useState('');
  const [oauthSecretDraft, setOauthSecretDraft] = useState('');
  const [modelDraft, setModelDraft] = useState(settings.aiModel);
  const [baseUrlDraft, setBaseUrlDraft] = useState(settings.aiBaseUrl);
  const [clientIdDraft, setClientIdDraft] = useState(settings.emailOAuth.clientId);
  const [redirectPortDraft, setRedirectPortDraft] = useState(String(settings.emailOAuth.redirectPort));
  const [voiceLangDraft, setVoiceLangDraft] = useState(settings.voiceLanguage);
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);

  const showNotice = (kind: 'success' | 'error', text: string) => {
    setStatus({ kind, text });
  };

  const handleSaveAI = async () => {
    try {
      await onSaveSettings({
        aiModel: modelDraft.trim() || DEFAULT_MODELS[settings.aiProvider],
        aiBaseUrl: baseUrlDraft.trim(),
        voiceLanguage: voiceLangDraft.trim() || 'en-US',
      });
      if (aiApiKeyDraft.trim()) {
        await onSetSecret('aiApiKey', aiApiKeyDraft);
        setAiApiKeyDraft('');
      }
      if (searchKeyDraft.trim()) {
        await onSetSecret('searchApiKey', searchKeyDraft);
        setSearchKeyDraft('');
      }
      showNotice('success', 'Settings saved. Secrets are encrypted in the OS vault.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleProviderChange = async (provider: AIProviderId) => {
    const nextModel = DEFAULT_MODELS[provider];
    setModelDraft(nextModel);
    await onSaveSettings({
      aiProvider: provider,
      aiModel: nextModel,
      aiBaseUrl: provider === 'custom' ? baseUrlDraft || 'http://127.0.0.1:11434/v1' : baseUrlDraft,
    });
  };

  const handleSaveOAuthConfig = async () => {
    const port = Number(redirectPortDraft);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) {
      showNotice('error', 'Redirect port must be between 1024 and 65535.');
      return;
    }
    try {
      await onSaveSettings({
        emailOAuth: {
          ...settings.emailOAuth,
          clientId: clientIdDraft.trim(),
          redirectPort: Math.floor(port),
        },
      });
      if (oauthSecretDraft.trim()) {
        await onSetSecret('oauthClientSecret', oauthSecretDraft);
        setOauthSecretDraft('');
      }
      showNotice('success', 'OAuth configuration saved securely.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save OAuth config.');
    }
  };

  const handleConnectOAuth = async () => {
    setOauthBusy(true);
    setStatus(null);
    try {
      await handleSaveOAuthConfig();
      const res = await onConnectOAuth();
      if (res.ok) {
        showNotice('success', `Connected email account via OAuth: ${res.email ?? 'connected'}`);
      } else {
        showNotice('error', res.error || 'OAuth connection failed.');
      }
    } finally {
      setOauthBusy(false);
    }
  };

  const handleToggleTool = async (tool: ToolName) => {
    await onSaveSettings({
      toolPermissions: {
        ...settings.toolPermissions,
        [tool]: !settings.toolPermissions[tool],
      },
    });
  };

  const handleExportExample = async () => {
    const res = await window.ambala.exportExampleConfig();
    if (res.ok && res.path) {
      showNotice('success', `Saved example config to ${res.path}`);
    } else if (res.error) {
      showNotice('error', res.error);
    }
  };

  const handleImportConfig = async () => {
    const res = await window.ambala.importConfigFile();
    if (res.ok && res.settings) {
      await onRefreshBootstrap();
      setModelDraft(res.settings.aiModel);
      setBaseUrlDraft(res.settings.aiBaseUrl);
      setClientIdDraft(res.settings.emailOAuth.clientId);
      setRedirectPortDraft(String(res.settings.emailOAuth.redirectPort));
      setVoiceLangDraft(res.settings.voiceLanguage);
      showNotice('success', 'Imported non-secret configuration JSON.');
    } else if (res.error) {
      showNotice('error', res.error);
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-container">
        {status ? <div className={`banner ${status.kind}`}>{status.text}</div> : null}

        {/* Side Panel & Window */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Side Panel & Window</h3>
              <p>AmBala opens as a resizable right-edge side assistant and remembers its last size and position.</p>
            </div>
          </div>

          <div className="perm-item">
            <div className="perm-info">
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Pin size={13} />
                Keep on top of other windows
              </strong>
              <span>Pin the AmBala panel above other open apps while you work.</span>
            </div>
            <button
              type="button"
              className={`toggle ${windowState.alwaysOnTop ? 'on' : ''}`}
              onClick={onToggleAlwaysOnTop}
              aria-label="Toggle keep on top"
              aria-pressed={windowState.alwaysOnTop}
            >
              <span className="toggle-knob" />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={onToggleExpanded}>
              {windowState.expandedMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              {windowState.expandedMode ? 'Return to Compact Side Panel' : 'Expand to Larger Window'}
            </button>
            <button type="button" className="btn btn-sm" onClick={onToggleCollapsed}>
              {windowState.collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              {windowState.collapsed ? 'Expand Panel' : 'Collapse Panel'}
            </button>
          </div>
        </section>

        {/* AI Provider */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>AI Provider & Secure API Key</h3>
              <p>Choose your model provider. API keys are write-only and encrypted with {vault.encryptionBackend}.</p>
            </div>
            <span className={`chip ${vault.secrets.aiApiKey.configured ? 'success' : 'warning'}`}>
              <Lock size={11} />
              {vault.secrets.aiApiKey.configured
                ? `Key stored (${vault.secrets.aiApiKey.hint})`
                : 'No key stored'}
            </span>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Provider</label>
              <select
                className="select"
                value={settings.aiProvider}
                onChange={(e) => handleProviderChange(e.target.value as AIProviderId)}
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic (Claude)</option>
                <option value="gemini">Google Gemini</option>
                <option value="custom">Custom OpenAI-Compatible (Ollama / LM Studio)</option>
              </select>
            </div>

            <div className="field">
              <label>Model</label>
              <input
                className="input"
                list="ambala-model-suggestions"
                value={modelDraft}
                onChange={(e) => setModelDraft(e.target.value)}
                placeholder={DEFAULT_MODELS[settings.aiProvider]}
              />
              <datalist id="ambala-model-suggestions">
                {MODEL_SUGGESTIONS[settings.aiProvider].map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            {settings.aiProvider === 'custom' ? (
              <div className="field full">
                <label>Custom Base URL</label>
                <input
                  className="input"
                  value={baseUrlDraft}
                  onChange={(e) => setBaseUrlDraft(e.target.value)}
                  placeholder="http://127.0.0.1:11434/v1"
                />
              </div>
            ) : null}

            <div className="field full">
              <label>API Key (never hard-coded; stored encrypted via safeStorage)</label>
              <div className="secret-row">
                <input
                  type="password"
                  className="input"
                  value={aiApiKeyDraft}
                  onChange={(e) => setAiApiKeyDraft(e.target.value)}
                  placeholder={
                    vault.secrets.aiApiKey.configured
                      ? `Stored (${vault.secrets.aiApiKey.hint}) — enter a new key to replace`
                      : 'sk-...'
                  }
                />
                {vault.secrets.aiApiKey.configured ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await onClearSecret('aiApiKey');
                      showNotice('success', 'AI API key removed from vault.');
                    }}
                  >
                    <Trash2 size={13} />
                    Clear
                  </button>
                ) : null}
              </div>
            </div>

            <div className="field">
              <label>Web Search Provider</label>
              <select
                className="select"
                value={settings.searchProvider}
                onChange={(e) =>
                  onSaveSettings({ searchProvider: e.target.value as SearchProviderId })
                }
              >
                <option value="duckduckgo">DuckDuckGo (Keyless default)</option>
                <option value="brave">Brave Search API</option>
                <option value="tavily">Tavily Search API</option>
              </select>
            </div>

            <div className="field">
              <label>Search API Key (optional for Brave/Tavily)</label>
              <div className="secret-row">
                <input
                  type="password"
                  className="input"
                  value={searchKeyDraft}
                  onChange={(e) => setSearchKeyDraft(e.target.value)}
                  placeholder={
                    vault.secrets.searchApiKey.configured
                      ? `Stored (${vault.secrets.searchApiKey.hint})`
                      : 'Optional'
                  }
                />
                {vault.secrets.searchApiKey.configured ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onClearSecret('searchApiKey')}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary" onClick={handleSaveAI}>
              <Save size={14} />
              Save AI & Search Settings
            </button>
          </div>
        </section>

        {/* Voice Input */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Push-to-Talk Voice Input</h3>
              <p>Transcripts are always displayed for your review and editing before any command runs.</p>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Transcription Mode</label>
              <select
                className="select"
                value={settings.voiceMode}
                onChange={(e) => onSaveSettings({ voiceMode: e.target.value as VoiceMode })}
              >
                <option value="auto">Auto (Whisper when OpenAI/Custom key set, else Browser Speech)</option>
                <option value="whisper">Whisper API (uses configured OpenAI/Custom key)</option>
                <option value="browser">Browser Speech Recognition</option>
              </select>
            </div>
            <div className="field">
              <label>Voice Language (BCP-47)</label>
              <input
                className="input"
                value={voiceLangDraft}
                onChange={(e) => setVoiceLangDraft(e.target.value)}
                onBlur={() => onSaveSettings({ voiceLanguage: voiceLangDraft.trim() || 'en-US' })}
                placeholder="en-US"
              />
            </div>
          </div>
        </section>

        {/* Email OAuth */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Email OAuth 2.0 (PKCE)</h3>
              <p>No email passwords are ever requested or stored. Tokens stay encrypted in the vault.</p>
            </div>
            <span className={`chip ${settings.emailOAuth.connectedEmail ? 'success' : ''}`}>
              <Mail size={11} />
              {settings.emailOAuth.connectedEmail
                ? `Connected: ${settings.emailOAuth.connectedEmail}`
                : 'Not connected'}
            </span>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Email Provider</label>
              <select
                className="select"
                value={settings.emailOAuth.provider}
                onChange={(e) =>
                  onSaveSettings({
                    emailOAuth: {
                      ...settings.emailOAuth,
                      provider: e.target.value as EmailOAuthProvider,
                    },
                  })
                }
              >
                <option value="google">Google (Gmail API)</option>
                <option value="microsoft">Microsoft (Outlook / Graph API)</option>
              </select>
            </div>

            <div className="field">
              <label>Loopback Redirect Port</label>
              <input
                className="input"
                value={redirectPortDraft}
                onChange={(e) => setRedirectPortDraft(e.target.value)}
                placeholder="45821"
              />
            </div>

            <div className="field full">
              <label>OAuth Client ID (public desktop app ID)</label>
              <input
                className="input"
                value={clientIdDraft}
                onChange={(e) => setClientIdDraft(e.target.value)}
                placeholder="YOUR_OAUTH_CLIENT_ID"
              />
            </div>

            <div className="field full">
              <label>OAuth Client Secret (optional for Google Desktop apps; encrypted in vault)</label>
              <div className="secret-row">
                <input
                  type="password"
                  className="input"
                  value={oauthSecretDraft}
                  onChange={(e) => setOauthSecretDraft(e.target.value)}
                  placeholder={
                    vault.secrets.oauthClientSecret.configured
                      ? `Stored (${vault.secrets.oauthClientSecret.hint})`
                      : 'Optional'
                  }
                />
                {vault.secrets.oauthClientSecret.configured ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onClearSecret('oauthClientSecret')}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <div style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'var(--mono)' }}>
            Redirect URI to register: http://127.0.0.1:{redirectPortDraft || '45821'}/oauth/callback
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={handleSaveOAuthConfig}>
              <KeyRound size={14} />
              Save OAuth Settings
            </button>
            {settings.emailOAuth.connectedEmail ? (
              <button type="button" className="btn btn-danger" onClick={onDisconnectOAuth}>
                Disconnect & Revoke Token
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={oauthBusy}
                onClick={handleConnectOAuth}
              >
                <Mail size={14} />
                {oauthBusy ? 'Waiting for Browser Sign-In...' : 'Connect via OAuth'}
              </button>
            )}
          </div>
        </section>

        {/* Allowed Folders */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Allowed Folders</h3>
              <p>AmBala starts with zero folder access. File tools are strictly sandboxed to the folders you select here.</p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={onPickFolder}>
              <FolderPlus size={14} />
              Add Folder
            </button>
          </div>

          {settings.allowedFolders.length === 0 ? (
            <div className="banner info">
              No folders selected yet. AmBala cannot list, read, write, or delete any local files until you add a folder.
            </div>
          ) : (
            <div className="folder-list">
              {settings.allowedFolders.map((folder) => (
                <div className="folder-item" key={folder}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {folder}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onRemoveFolder(folder)}
                  >
                    <Trash2 size={13} />
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Tool Permissions */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Tool Permissions</h3>
              <p>Enable or revoke individual tools at any time. Consequential actions always require confirmation.</p>
            </div>
            <button type="button" className="btn btn-danger btn-sm" onClick={onRevokeAll}>
              <ShieldAlert size={13} />
              Revoke All
            </button>
          </div>

          <div className="perm-grid">
            {TOOL_LABELS.map((item) => {
              const on = settings.toolPermissions[item.key];
              return (
                <div className="perm-item" key={item.key}>
                  <div className="perm-info">
                    <strong>
                      {item.label}{' '}
                      {item.confirms ? (
                        <span className="chip warning" style={{ marginLeft: 4 }}>
                          Always confirms
                        </span>
                      ) : null}
                    </strong>
                    <span>{item.desc}</span>
                  </div>
                  <button
                    type="button"
                    className={`toggle ${on ? 'on' : ''}`}
                    onClick={() => handleToggleTool(item.key)}
                    aria-label={`Toggle ${item.label}`}
                    aria-pressed={on}
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Example config import/export */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Configuration File</h3>
              <p>Export the secret-free example JSON template or import a non-secret configuration file.</p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn" onClick={handleExportExample}>
              <Download size={14} />
              Export Example Config
            </button>
            <button type="button" className="btn" onClick={handleImportConfig}>
              <Upload size={14} />
              Import Config JSON
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
