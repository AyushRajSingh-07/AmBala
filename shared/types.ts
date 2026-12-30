export type AIProviderId = 'openai' | 'anthropic' | 'gemini' | 'custom';
export type SearchProviderId = 'duckduckgo' | 'brave' | 'tavily';
export type EmailOAuthProvider = 'google' | 'microsoft';
export type VoiceMode = 'auto' | 'whisper' | 'browser';

export type ToolName =
  | 'web_search'
  | 'open_app'
  | 'draft_email'
  | 'send_email'
  | 'list_files'
  | 'read_file'
  | 'write_file'
  | 'delete_file'
  | 'app_control'
  | 'browser_navigate';

export type SecretKeyName =
  | 'aiApiKey'
  | 'searchApiKey'
  | 'oauthClientSecret'
  | 'oauthAccessToken'
  | 'oauthRefreshToken';

export interface ToolPermissionState {
  web_search: boolean;
  open_app: boolean;
  draft_email: boolean;
  send_email: boolean;
  list_files: boolean;
  read_file: boolean;
  write_file: boolean;
  delete_file: boolean;
  app_control: boolean;
  browser_navigate: boolean;
}

export interface EmailOAuthConfig {
  provider: EmailOAuthProvider;
  clientId: string;
  redirectPort: number;
  connectedEmail?: string;
  tokenExpiresAt?: number;
  scopes?: string[];
}

export interface WindowBoundsState {
  x: number;
  y: number;
  width: number;
  height: number;
  compactWidth: number;
  compactHeight: number;
  expandedMode: boolean;
  collapsed: boolean;
}

export interface WindowStateSnapshot {
  alwaysOnTop: boolean;
  collapsed: boolean;
  expandedMode: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface AppSettings {
  aiProvider: AIProviderId;
  aiModel: string;
  aiBaseUrl: string;
  searchProvider: SearchProviderId;
  voiceMode: VoiceMode;
  voiceLanguage: string;
  alwaysOnTop: boolean;
  windowBounds?: WindowBoundsState;
  allowedFolders: string[];
  allowedUiApps: string[];
  toolPermissions: ToolPermissionState;
  emailOAuth: EmailOAuthConfig;
  systemPromptExtra: string;
}

export interface VaultStatus {
  encryptionAvailable: boolean;
  encryptionBackend: string;
  secrets: Record<SecretKeyName, { configured: boolean; hint?: string }>;
}

export interface ChatAttachment {
  name: string;
  source: 'file' | 'web' | 'email';
}

export interface EmailDraft {
  id: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  createdAt: number;
  status: 'draft' | 'sent' | 'cancelled';
}

export type ToolEventStatus =
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'denied'
  | 'stopped'
  | 'error';

export interface ToolActivityEvent {
  id: string;
  runId: string;
  toolName: ToolName;
  title: string;
  summary: string;
  status: ToolEventStatus;
  details?: Record<string, string | number | boolean | string[]>;
  untrustedSource?: boolean;
  timestamp: number;
}

export type ConfirmationKind =
  | 'send_email'
  | 'open_app'
  | 'write_file'
  | 'delete_file'
  | 'ui_automation'
  | 'browser_navigate';

export interface ConfirmationRequest {
  id: string;
  runId: string;
  kind: ConfirmationKind;
  toolName: ToolName;
  title: string;
  description: string;
  riskLevel: 'medium' | 'high';
  email?: {
    to: string[];
    cc: string[];
    subject: string;
    body: string;
  };
  app?: {
    requestedName: string;
    resolvedName: string;
    targetPath: string;
  };
  file?: {
    action: 'create' | 'overwrite' | 'delete';
    path: string;
    bytes?: number;
    existingBytes?: number;
    preview?: string;
  };
  uia?: {
    targetProcess: string;
    targetTitle: string;
    command: string;
    needsAllowApp: boolean;
    mode: 'uia' | 'screen_click_fallback';
    note?: string;
    steps: Array<{
      label: string;
      risk: 'low' | 'medium' | 'high';
      riskReason?: string;
    }>;
  };
  browser?: {
    browserName: string;
    siteName: string;
    url: string;
    query?: string;
  };
}

export interface ConfirmationDecision {
  id: string;
  approved: boolean;
  emailOverride?: {
    to: string[];
    cc: string[];
    subject: string;
    body: string;
  };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  viaVoice?: boolean;
  stopped?: boolean;
  error?: boolean;
  toolEvents?: ToolActivityEvent[];
  drafts?: EmailDraft[];
}

export interface AssistantRunResponse {
  runId: string;
  assistantText: string;
  stopped: boolean;
  toolEvents: ToolActivityEvent[];
  drafts: EmailDraft[];
  error?: string;
}

export interface AssistantStreamEvent {
  runId: string;
  delta?: string;
  reset?: boolean;
  phase?: 'thinking' | 'streaming';
}

export interface VoiceTranscriptionResult {
  ok: boolean;
  text?: string;
  error?: string;
  provider?: string;
}

export interface AppBootstrapState {
  settings: AppSettings;
  vault: VaultStatus;
  appVersion: string;
  platform: string;
  isWindows: boolean;
  configPath: string;
}

export interface OAuthConnectResult {
  ok: boolean;
  email?: string;
  error?: string;
}

export interface UIAWindowInfo {
  hwnd: number;
  pid: number;
  processName: string;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface UIAControlInfo {
  name: string;
  automationId: string;
  controlType: string;
  isEnabled: boolean;
  patterns: string[];
  value?: string | null;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface UIAInspectResult {
  ok: boolean;
  error?: string;
  window?: UIAWindowInfo;
  controls: UIAControlInfo[];
  interactiveCount: number;
  accessibilityAvailable: boolean;
  displayText?: string | null;
  fallbackExplanation?: string;
}

export type UIAActionKind = 'invoke' | 'set_value' | 'click_point';
export type UIAActionRisk = 'low' | 'medium' | 'high';

export interface UIAProposedAction {
  id: string;
  actionType: UIAActionKind;
  label: string;
  controlName?: string;
  automationId?: string;
  controlType?: string;
  value?: string;
  x?: number;
  y?: number;
  risk: UIAActionRisk;
  riskReason?: string;
}

export interface UIAPlan {
  id: string;
  command: string;
  viaVoice: boolean;
  targetProcess: string;
  targetTitle: string;
  targetHwnd: number;
  mode: 'uia' | 'screen_click_fallback';
  accessibilityAvailable: boolean;
  requiresConfirmation: boolean;
  highRiskReason?: string;
  note?: string;
  actions: UIAProposedAction[];
}

export interface UIAExecutionEvent {
  planId: string;
  targetProcess: string;
  targetTitle: string;
  stepIndex: number;
  totalSteps: number;
  label: string;
  status: 'running' | 'completed' | 'stopped' | 'error';
  displayText?: string | null;
  message?: string;
}

export interface UIAExecutionResult {
  ok: boolean;
  stopped: boolean;
  completedSteps: number;
  totalSteps: number;
  displayText?: string | null;
  error?: string;
  stepResults: Array<{
    label: string;
    ok: boolean;
    method?: string;
    error?: string;
  }>;
}

export interface AmbalaAPI {
  getBootstrap(): Promise<AppBootstrapState>;
  saveSettings(patch: Partial<AppSettings>): Promise<{ settings: AppSettings; vault: VaultStatus }>;
  setSecret(key: SecretKeyName, value: string): Promise<VaultStatus>;
  clearSecret(key: SecretKeyName): Promise<VaultStatus>;
  pickAllowedFolder(): Promise<AppSettings>;
  removeAllowedFolder(folderPath: string): Promise<AppSettings>;
  revokeToolPermission(tool: ToolName): Promise<AppSettings>;
  revokeAllPermissions(): Promise<{ settings: AppSettings; vault: VaultStatus }>;
  clearAllSecrets(): Promise<VaultStatus>;
  sendMessage(payload: {
    text: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    viaVoice?: boolean;
  }): Promise<AssistantRunResponse>;
  stopActiveRun(): Promise<{ stopped: boolean }>;
  respondToConfirmation(decision: ConfirmationDecision): Promise<{ ok: boolean }>;
  transcribeAudio(payload: {
    audioBase64: string;
    mimeType: string;
    language: string;
  }): Promise<VoiceTranscriptionResult>;
  connectEmailOAuth(): Promise<OAuthConnectResult>;
  disconnectEmailOAuth(): Promise<{ settings: AppSettings; vault: VaultStatus }>;
  listDrafts(): Promise<EmailDraft[]>;
  sendDraft(draftId: string): Promise<{ ok: boolean; error?: string; draft?: EmailDraft }>;
  deleteDraft(draftId: string): Promise<EmailDraft[]>;
  openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }>;
  exportExampleConfig(): Promise<{ ok: boolean; path?: string; error?: string }>;
  importConfigFile(): Promise<{ ok: boolean; settings?: AppSettings; error?: string }>;
  onToolEvent(cb: (event: ToolActivityEvent) => void): () => void;
  onAssistantStream(cb: (event: AssistantStreamEvent) => void): () => void;
  onConfirmationRequest(cb: (req: ConfirmationRequest) => void): () => void;
  onConfirmationCleared(cb: (id: string) => void): () => void;
  setAlwaysOnTop(enabled: boolean): Promise<WindowStateSnapshot>;
  toggleWindowCollapsed(collapsed?: boolean): Promise<WindowStateSnapshot>;
  toggleWindowExpanded(expanded?: boolean): Promise<WindowStateSnapshot>;
  getWindowState(): Promise<WindowStateSnapshot>;
  onWindowState(cb: (state: WindowStateSnapshot) => void): () => void;
  uiaListWindows(): Promise<{ ok: boolean; windows: UIAWindowInfo[]; error?: string }>;
  uiaAllowApp(processName: string): Promise<AppSettings>;
  uiaRevokeApp(processName: string): Promise<AppSettings>;
  uiaOpenCalculator(): Promise<{ ok: boolean; error?: string }>;
  uiaInspectApp(payload: { processName: string; hwnd?: number }): Promise<UIAInspectResult>;
  uiaPlanCommand(payload: {
    processName: string;
    hwnd?: number;
    command: string;
    viaVoice?: boolean;
  }): Promise<{ ok: boolean; plan?: UIAPlan; inspect?: UIAInspectResult; error?: string }>;
  uiaExecutePlan(payload: {
    plan: UIAPlan;
    approvedScreenClickFallback?: boolean;
    approvedHighRisk?: boolean;
  }): Promise<UIAExecutionResult>;
  uiaStop(): Promise<{ stopped: boolean }>;
  onUiaEvent(cb: (event: UIAExecutionEvent) => void): () => void;
}
