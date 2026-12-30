import React, { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderLock,
  Globe,
  Mail,
  Maximize2,
  MessageSquare,
  Mic,
  Minimize2,
  Pin,
  PinOff,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  ChatMessage,
  ConfirmationDecision,
  ConfirmationRequest,
  EmailDraft,
  SecretKeyName,
  ToolActivityEvent,
  VaultStatus,
  WindowStateSnapshot,
} from '@shared/types';
import { AppControlView } from './components/AppControlView';
import { ConfirmationModal } from './components/ConfirmationModal';
import { DraftsView } from './components/DraftsView';
import { PrivacyView } from './components/PrivacyView';
import { SafeText } from './components/SafeText';
import { SettingsView } from './components/SettingsView';
import { ToolActivityCard } from './components/ToolActivityCard';
import { VoiceButton } from './components/VoiceButton';

type TabId = 'chat' | 'apps' | 'drafts' | 'settings' | 'privacy';

const QUICK_PROMPTS = [
  {
    title: 'Quick chat',
    prompt: 'Who are you and how do you protect my privacy?',
  },
  {
    title: 'Search the web',
    prompt: 'Search the web for the latest Electron release notes and summarize them.',
  },
  {
    title: 'Open an app',
    prompt: 'Open Calculator for me.',
  },
  {
    title: 'Draft an email',
    prompt: 'Draft an email to team@example.com with subject "Project Update" saying our release is ready.',
  },
];

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>('chat');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [configPath, setConfigPath] = useState('');
  const [appVersion, setAppVersion] = useState('1.0.0');

  const [windowState, setWindowState] = useState<WindowStateSnapshot>({
    alwaysOnTop: false,
    collapsed: false,
    expandedMode: false,
    bounds: { x: 0, y: 0, width: 400, height: 700 },
  });
  const [isCompactWidth, setIsCompactWidth] = useState(window.innerWidth < 720);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveToolEvents, setLiveToolEvents] = useState<ToolActivityEvent[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmationRequest | null>(null);
  const [drafts, setDrafts] = useState<EmailDraft[]>([]);

  const [pendingTranscript, setPendingTranscript] = useState<{
    text: string;
    source: string;
  } | null>(null);
  const [voiceError, setVoiceError] = useState('');

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const loadBootstrap = async () => {
    const boot = await window.ambala.getBootstrap();
    setSettings(boot.settings);
    setVault(boot.vault);
    setConfigPath(boot.configPath);
    setAppVersion(boot.appVersion);
    const ws = await window.ambala.getWindowState();
    setWindowState(ws);
  };

  const loadDrafts = async () => {
    const list = await window.ambala.listDrafts();
    setDrafts(list);
  };

  useEffect(() => {
    loadBootstrap();
    loadDrafts();

    const handleResize = () => {
      setIsCompactWidth(window.innerWidth < 720);
    };
    window.addEventListener('resize', handleResize);

    const offTool = window.ambala.onToolEvent((ev) => {
      setLiveToolEvents((prev) => {
        const idx = prev.findIndex((item) => item.id === ev.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = ev;
          return next;
        }
        return [...prev, ev];
      });
    });

    const offStream = window.ambala.onAssistantStream((ev) => {
      if (ev.reset) {
        setStreamingText('');
        return;
      }
      if (ev.delta) {
        setStreamingText((prev) => prev + ev.delta);
      }
    });

    const offConfirm = window.ambala.onConfirmationRequest((req) => {
      setPendingConfirm(req);
      // Automatically expand the panel if a safety confirmation arrives while collapsed
      setWindowState((cur) => {
        if (cur.collapsed) {
          window.ambala.toggleWindowCollapsed(false).catch(() => {});
        }
        return cur;
      });
    });

    const offCleared = window.ambala.onConfirmationCleared((id) => {
      setPendingConfirm((cur) => (cur && cur.id === id ? null : cur));
    });

    const offWin = window.ambala.onWindowState((ws) => {
      setWindowState(ws);
    });

    return () => {
      window.removeEventListener('resize', handleResize);
      offTool();
      offStream();
      offConfirm();
      offCleared();
      offWin();
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveToolEvents, streamingText, isRunning]);

  const handleSend = async (rawText: string, viaVoice = false) => {
    const text = rawText.trim();
    if (!text || isRunning) return;

    setInput('');
    setPendingTranscript(null);
    setVoiceError('');
    setLiveToolEvents([]);
    setStreamingText('');

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      viaVoice,
    };

    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-12)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setIsRunning(true);

    try {
      const res = await window.ambala.sendMessage({ text, history, viaVoice });
      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.assistantText,
        timestamp: Date.now(),
        stopped: res.stopped,
        error: Boolean(res.error) && !res.stopped,
        toolEvents: res.toolEvents,
        drafts: res.drafts,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (res.drafts.length > 0) {
        loadDrafts();
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: `Unexpected error: ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
          error: true,
        },
      ]);
    } finally {
      setIsRunning(false);
      setStreamingText('');
      setLiveToolEvents([]);
    }
  };

  const handleStop = async () => {
    await window.ambala.stopActiveRun();
  };

  const handleConfirmDecision = async (decision: ConfirmationDecision) => {
    setPendingConfirm(null);
    await window.ambala.respondToConfirmation(decision);
  };

  const handleSaveSettings = async (patch: Partial<AppSettings>) => {
    const res = await window.ambala.saveSettings(patch);
    setSettings(res.settings);
    setVault(res.vault);
  };

  const handleSetSecret = async (key: SecretKeyName, value: string) => {
    const nextVault = await window.ambala.setSecret(key, value);
    setVault(nextVault);
  };

  const handleClearSecret = async (key: SecretKeyName) => {
    const nextVault = await window.ambala.clearSecret(key);
    setVault(nextVault);
  };

  const handlePickFolder = async () => {
    const next = await window.ambala.pickAllowedFolder();
    setSettings(next);
  };

  const handleRemoveFolder = async (folderPath: string) => {
    const next = await window.ambala.removeAllowedFolder(folderPath);
    setSettings(next);
  };

  const handleRevokeAll = async () => {
    const res = await window.ambala.revokeAllPermissions();
    setSettings(res.settings);
    setVault(res.vault);
    setPendingConfirm(null);
  };

  const handleClearAllSecrets = async () => {
    const nextVault = await window.ambala.clearAllSecrets();
    setVault(nextVault);
    await loadBootstrap();
  };

  const handleConnectOAuth = async () => {
    const res = await window.ambala.connectEmailOAuth();
    await loadBootstrap();
    return res;
  };

  const handleDisconnectOAuth = async () => {
    const res = await window.ambala.disconnectEmailOAuth();
    setSettings(res.settings);
    setVault(res.vault);
  };

  const handleToggleAlwaysOnTop = async () => {
    const ws = await window.ambala.setAlwaysOnTop(!windowState.alwaysOnTop);
    setWindowState(ws);
    setSettings((prev) => (prev ? { ...prev, alwaysOnTop: ws.alwaysOnTop } : prev));
  };

  const handleToggleCollapsed = async () => {
    const ws = await window.ambala.toggleWindowCollapsed();
    setWindowState(ws);
  };

  const handleToggleExpanded = async () => {
    const ws = await window.ambala.toggleWindowExpanded();
    setWindowState(ws);
  };

  if (!settings || !vault) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#94a3b8',
          background: '#0b0f19',
        }}
      >
        Loading AmBala...
      </div>
    );
  }

  const enabledToolCount = Object.values(settings.toolPermissions).filter(Boolean).length;
  const apiReady = settings.aiProvider === 'custom' || vault.secrets.aiApiKey.configured;
  const pendingDraftCount = drafts.filter((d) => d.status === 'draft').length;

  const windowControls = (
    <div className="win-controls">
      <button
        type="button"
        className={`icon-btn ${windowState.alwaysOnTop ? 'pinned' : ''}`}
        onClick={handleToggleAlwaysOnTop}
        title={windowState.alwaysOnTop ? 'Unpin window (currently always on top)' : 'Keep panel on top of other windows'}
        aria-label="Toggle keep on top"
        aria-pressed={windowState.alwaysOnTop}
      >
        {windowState.alwaysOnTop ? <Pin size={14} /> : <PinOff size={14} />}
      </button>
      {!windowState.collapsed ? (
        <button
          type="button"
          className="icon-btn"
          onClick={handleToggleExpanded}
          title={windowState.expandedMode ? 'Dock as compact side panel' : 'Expand to larger window'}
          aria-label={windowState.expandedMode ? 'Dock compact' : 'Expand window'}
        >
          {windowState.expandedMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      ) : null}
      <button
        type="button"
        className="icon-btn"
        onClick={handleToggleCollapsed}
        title={windowState.collapsed ? 'Expand AmBala panel' : 'Collapse AmBala panel'}
        aria-label={windowState.collapsed ? 'Expand panel' : 'Collapse panel'}
      >
        {windowState.collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      </button>
    </div>
  );

  // Sleek collapsed strip view
  if (windowState.collapsed) {
    return (
      <div className="collapsed-strip">
        <div className="collapsed-left" onClick={handleToggleCollapsed} role="button" tabIndex={0}>
          <div className="brand-mark sm">A</div>
          <div className="collapsed-meta">
            <strong>AmBala</strong>
            <span className="collapsed-status">
              <span className={`status-dot ${isRunning ? 'busy' : apiReady ? 'ok' : 'warn'}`} />
              {isRunning
                ? streamingText
                  ? 'Streaming...'
                  : 'Working...'
                : apiReady
                  ? 'Ready — click to expand'
                  : 'API key needed'}
            </span>
          </div>
        </div>

        <div className="collapsed-actions">
          {isRunning || pendingConfirm ? (
            <button
              type="button"
              className="btn btn-sm btn-stop active"
              onClick={handleStop}
              title="Stop active request"
            >
              <Square size={11} fill="currentColor" />
            </button>
          ) : null}
          {windowControls}
        </div>
      </div>
    );
  }

  const navButtons = (compact: boolean) => (
    <>
      <button
        type="button"
        className={compact ? `compact-tab ${tab === 'chat' ? 'active' : ''}` : `nav-item ${tab === 'chat' ? 'active' : ''}`}
        onClick={() => setTab('chat')}
      >
        <MessageSquare size={compact ? 14 : 16} />
        <span>Chat</span>
      </button>
      <button
        type="button"
        className={compact ? `compact-tab ${tab === 'apps' ? 'active' : ''}` : `nav-item ${tab === 'apps' ? 'active' : ''}`}
        onClick={() => setTab('apps')}
      >
        <AppWindow size={compact ? 14 : 16} />
        <span>Apps</span>
      </button>
      <button
        type="button"
        className={compact ? `compact-tab ${tab === 'drafts' ? 'active' : ''}` : `nav-item ${tab === 'drafts' ? 'active' : ''}`}
        onClick={() => {
          setTab('drafts');
          loadDrafts();
        }}
      >
        <Mail size={compact ? 14 : 16} />
        <span>Drafts</span>
        {pendingDraftCount > 0 ? <span className="nav-badge">{pendingDraftCount}</span> : null}
      </button>
      <button
        type="button"
        className={compact ? `compact-tab ${tab === 'settings' ? 'active' : ''}` : `nav-item ${tab === 'settings' ? 'active' : ''}`}
        onClick={() => setTab('settings')}
      >
        <Settings size={compact ? 14 : 16} />
        <span>Settings</span>
      </button>
      <button
        type="button"
        className={compact ? `compact-tab ${tab === 'privacy' ? 'active' : ''}` : `nav-item ${tab === 'privacy' ? 'active' : ''}`}
        onClick={() => setTab('privacy')}
      >
        <ShieldCheck size={compact ? 14 : 16} />
        <span>Privacy</span>
      </button>
    </>
  );

  return (
    <div className={`app-shell ${isCompactWidth ? 'compact' : 'expanded'}`}>
      {/* Full sidebar only in expanded window mode */}
      {!isCompactWidth ? (
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">A</div>
            <div className="brand-text">
              <h1>AmBala</h1>
              <span>Side AI Assistant</span>
            </div>
          </div>

          <nav className="nav-list">{navButtons(false)}</nav>

          <div className="sidebar-footer">
            <div className="status-pill">
              <span className={`status-dot ${isRunning ? 'busy' : apiReady ? 'ok' : 'warn'}`} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {isRunning
                  ? streamingText
                    ? 'Streaming...'
                    : 'Running...'
                  : apiReady
                    ? `${settings.aiProvider} · ${settings.aiModel}`
                    : 'API key needed'}
              </span>
            </div>
            <div style={{ fontSize: 11, color: '#64748b', padding: '0 6px' }}>
              v{appVersion} · {vault.encryptionAvailable ? 'Vault Encrypted' : 'Vault Unavailable'}
            </div>
          </div>
        </aside>
      ) : null}

      {/* Main Content */}
      <main className="main-area">
        {isCompactWidth ? (
          <>
            <header className="compact-header">
              <div className="compact-brand">
                <div className="brand-mark sm">A</div>
                <div style={{ minWidth: 0 }}>
                  <div className="compact-title-row">
                    <strong>AmBala</strong>
                    <span className={`status-dot ${isRunning ? 'busy' : apiReady ? 'ok' : 'warn'}`} />
                  </div>
                  <span className="compact-subtitle">
                    {isRunning
                      ? streamingText
                        ? 'Streaming reply...'
                        : 'Thinking...'
                      : apiReady
                        ? settings.aiModel
                        : 'Setup key in Settings'}
                  </span>
                </div>
              </div>
              {windowControls}
            </header>

            <nav className="compact-nav">{navButtons(true)}</nav>

            <div className="compact-control-bar">
              <div className="compact-perms">
                <button
                  type="button"
                  className="chip chip-btn"
                  onClick={() => setTab('settings')}
                  title="Manage allowed folders and tool permissions"
                >
                  <FolderLock size={11} />
                  {settings.allowedFolders.length}f · {enabledToolCount}/10 tools
                </button>
                {settings.emailOAuth.connectedEmail ? (
                  <span className="chip success" title="Email connected via OAuth">
                    <Mail size={10} /> OAuth
                  </span>
                ) : null}
              </div>

              <div className="compact-bar-actions">
                <button
                  type="button"
                  className={`btn btn-xs btn-stop ${isRunning || pendingConfirm ? 'active' : ''}`}
                  onClick={handleStop}
                  disabled={!isRunning && !pendingConfirm}
                  title="Stop active request"
                >
                  <Square size={10} fill="currentColor" />
                  Stop
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={handleRevokeAll}
                  title="Revoke all permissions and OAuth tokens"
                >
                  <ShieldAlert size={12} />
                  Revoke
                </button>
              </div>
            </div>
          </>
        ) : (
          <header className="topbar">
            <div className="topbar-left">
              <h2 className="topbar-title">
                {tab === 'chat'
                  ? 'Assistant Chat'
                  : tab === 'apps'
                    ? 'App Control (UI Automation)'
                    : tab === 'drafts'
                      ? 'Email Drafts'
                      : tab === 'settings'
                        ? 'Settings & Permissions'
                        : 'Privacy & Security'}
              </h2>
              <button
                type="button"
                className="chip chip-btn"
                onClick={() => setTab('settings')}
                title="Folders explicitly granted to AmBala"
              >
                <FolderLock size={11} />
                {settings.allowedFolders.length} folder{settings.allowedFolders.length === 1 ? '' : 's'}
              </button>
              <button
                type="button"
                className="chip chip-btn"
                onClick={() => setTab('settings')}
                title="Enabled tool permissions"
              >
                <Globe size={11} />
                {enabledToolCount}/10 tools
              </button>
              {settings.emailOAuth.connectedEmail ? (
                <span className="chip success" title="Email connected via OAuth">
                  <Mail size={11} />
                  OAuth connected
                </span>
              ) : null}
            </div>

            <div className="topbar-actions">
              <button
                type="button"
                className={`btn btn-sm btn-stop ${isRunning || pendingConfirm ? 'active' : ''}`}
                onClick={handleStop}
                disabled={!isRunning && !pendingConfirm}
                title="Immediately stop the active request and cancel pending actions"
              >
                <Square size={12} fill="currentColor" />
                Stop
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleRevokeAll}
                title="Revoke all folder permissions, tool toggles, and OAuth tokens"
              >
                <ShieldAlert size={13} />
                Revoke Permissions
              </button>
              {windowControls}
            </div>
          </header>
        )}

        {tab === 'chat' ? (
          <>
            <div className="chat-scroll">
              {!apiReady ? (
                <div className="banner info" style={{ maxWidth: 820, width: '100%', margin: '0 auto' }}>
                  <span>
                    Configure your AI provider and API key in{' '}
                    <button
                      type="button"
                      className="safe-link"
                      onClick={() => setTab('settings')}
                    >
                      Settings
                    </button>{' '}
                    to start chatting.
                  </span>
                </div>
              ) : null}

              {messages.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">
                    <Sparkles size={22} />
                  </div>
                  <h2>AmBala Side Assistant</h2>
                  <p>
                    Ask anything, use Push to Talk, or run approved actions right beside your open apps.
                  </p>
                  <div className="prompt-grid">
                    {QUICK_PROMPTS.map((item) => (
                      <button
                        key={item.title}
                        type="button"
                        className="prompt-card"
                        onClick={() => setInput(item.prompt)}
                      >
                        <strong>{item.title}</strong>
                        <span>{item.prompt}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div className={`msg-row ${msg.role}`} key={msg.id}>
                    <div className="msg-meta">
                      <span>{msg.role === 'user' ? 'You' : 'AmBala'}</span>
                      {msg.viaVoice ? (
                        <span className="chip">
                          <Mic size={10} /> Voice
                        </span>
                      ) : null}
                      <span>{new Date(msg.timestamp).toLocaleTimeString()}</span>
                    </div>

                    {msg.toolEvents && msg.toolEvents.length > 0 ? (
                      <div className="tool-stack">
                        {msg.toolEvents.map((ev) => (
                          <ToolActivityCard key={ev.id} event={ev} />
                        ))}
                      </div>
                    ) : null}

                    <div
                      className={`msg-bubble ${msg.error ? 'error' : ''} ${msg.stopped ? 'stopped' : ''}`}
                    >
                      <SafeText text={msg.content} />
                    </div>

                    {msg.drafts && msg.drafts.length > 0 ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {msg.drafts.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              loadDrafts();
                              setTab('drafts');
                            }}
                          >
                            <FileText size={13} />
                            View {d.status === 'sent' ? 'Sent' : 'Draft'}: {d.subject}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              )}

              {isRunning ? (
                <div className="msg-row assistant">
                  <div className="msg-meta">
                    <span>AmBala</span>
                    <span className="chip accent">
                      {streamingText ? 'Streaming...' : 'Working...'}
                    </span>
                  </div>
                  {liveToolEvents.length > 0 ? (
                    <div className="tool-stack">
                      {liveToolEvents.map((ev) => (
                        <ToolActivityCard key={ev.id} event={ev} />
                      ))}
                    </div>
                  ) : null}
                  {streamingText ? (
                    <div className="msg-bubble streaming-bubble">
                      <SafeText text={streamingText} />
                      <span className="stream-cursor" aria-hidden="true" />
                    </div>
                  ) : (
                    <div className="msg-bubble" style={{ color: '#94a3b8' }}>
                      Thinking... (30s timeout · click <strong>Stop</strong> anytime)
                    </div>
                  )}
                </div>
              ) : null}
              <div ref={chatEndRef} />
            </div>

            <div className="composer-wrap">
              <div className="composer-inner">
                {voiceError ? <div className="voice-notice">{voiceError}</div> : null}

                {pendingTranscript ? (
                  <div className="transcript-review">
                    <div className="transcript-header">
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Mic size={13} />
                        Review Transcript ({pendingTranscript.source})
                      </span>
                    </div>
                    <textarea
                      className="transcript-textarea"
                      value={pendingTranscript.text}
                      onChange={(e) =>
                        setPendingTranscript({ ...pendingTranscript, text: e.target.value })
                      }
                    />
                    <div className="transcript-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setPendingTranscript(null)}
                      >
                        <Trash2 size={13} />
                        Discard
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setInput(pendingTranscript.text);
                          setPendingTranscript(null);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={!pendingTranscript.text.trim() || isRunning}
                        onClick={() => handleSend(pendingTranscript.text, true)}
                      >
                        <Send size={13} />
                        Run
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className={`composer-box ${isCompactWidth ? 'compact' : ''}`}>
                  <textarea
                    className="composer-input"
                    rows={isCompactWidth ? 2 : 1}
                    placeholder={
                      isCompactWidth
                        ? 'Ask AmBala...'
                        : 'Ask AmBala to search the web, open an app, draft an email, or inspect an allowed folder...'
                    }
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend(input, false);
                      }
                    }}
                  />
                  <div className="composer-buttons">
                    <VoiceButton
                      voiceMode={settings.voiceMode}
                      language={settings.voiceLanguage}
                      aiProvider={settings.aiProvider}
                      hasApiKey={vault.secrets.aiApiKey.configured}
                      disabled={isRunning}
                      onTranscriptReady={(text, source) => {
                        setVoiceError('');
                        setPendingTranscript({ text, source });
                      }}
                      onError={setVoiceError}
                    />
                    <button
                      type="button"
                      className="btn btn-primary composer-send-btn"
                      disabled={!input.trim() || isRunning}
                      onClick={() => handleSend(input, false)}
                    >
                      <Send size={14} />
                      Send
                    </button>
                  </div>
                </div>

                {!isCompactWidth ? (
                  <div className="composer-hint">
                    <span>Enter to send · Shift+Enter for new line · Voice previews transcript first</span>
                    <span>No shell execution · Consequential actions require approval</span>
                  </div>
                ) : (
                  <div className="composer-hint compact">
                    <span>Voice previews first · Safety approvals enabled</span>
                  </div>
                )}
              </div>
            </div>
          </>
        ) : null}

        {tab === 'apps' ? (
          <AppControlView
            settings={settings}
            vault={vault}
            onSettingsChanged={setSettings}
            onGoSettings={() => setTab('settings')}
          />
        ) : null}

        {tab === 'drafts' ? (
          <DraftsView
            drafts={drafts}
            oauthConnected={Boolean(settings.emailOAuth.connectedEmail)}
            sendPermissionEnabled={settings.toolPermissions.send_email}
            onRefresh={loadDrafts}
            onGoSettings={() => setTab('settings')}
          />
        ) : null}

        {tab === 'settings' ? (
          <SettingsView
            settings={settings}
            vault={vault}
            windowState={windowState}
            onSaveSettings={handleSaveSettings}
            onSetSecret={handleSetSecret}
            onClearSecret={handleClearSecret}
            onPickFolder={handlePickFolder}
            onRemoveFolder={handleRemoveFolder}
            onRevokeAll={handleRevokeAll}
            onConnectOAuth={handleConnectOAuth}
            onDisconnectOAuth={handleDisconnectOAuth}
            onRefreshBootstrap={loadBootstrap}
            onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
            onToggleExpanded={handleToggleExpanded}
            onToggleCollapsed={handleToggleCollapsed}
          />
        ) : null}

        {tab === 'privacy' ? (
          <PrivacyView
            settings={settings}
            vault={vault}
            configPath={configPath}
            onRevokeAll={handleRevokeAll}
            onClearAllSecrets={handleClearAllSecrets}
          />
        ) : null}
      </main>

      {pendingConfirm ? (
        <ConfirmationModal request={pendingConfirm} onRespond={handleConfirmDecision} />
      ) : null}
    </div>
  );
};
