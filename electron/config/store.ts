import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, ToolPermissionState } from '../../shared/types';

export const DEFAULT_TOOL_PERMISSIONS: ToolPermissionState = {
  web_search: true,
  open_app: true,
  draft_email: true,
  send_email: false,
  list_files: true,
  read_file: true,
  write_file: false,
  delete_file: false,
  app_control: true,
  browser_navigate: true,
};

export const REVOKED_TOOL_PERMISSIONS: ToolPermissionState = {
  web_search: false,
  open_app: false,
  draft_email: false,
  send_email: false,
  list_files: false,
  read_file: false,
  write_file: false,
  delete_file: false,
  app_control: false,
  browser_navigate: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  aiProvider: 'openai',
  aiModel: 'gpt-4.1-mini',
  aiBaseUrl: '',
  searchProvider: 'duckduckgo',
  voiceMode: 'auto',
  voiceLanguage: 'en-US',
  alwaysOnTop: false,
  allowedFolders: [],
  allowedUiApps: [],
  toolPermissions: { ...DEFAULT_TOOL_PERMISSIONS },
  emailOAuth: {
    provider: 'google',
    clientId: '',
    redirectPort: 45821,
  },
  systemPromptExtra: '',
};

const FORBIDDEN_IMPORT_KEYS = ['apiKey', 'aiApiKey', 'searchApiKey', 'clientSecret', 'oauthClientSecret', 'accessToken', 'refreshToken', 'password'];

export class SettingsStore {
  private filePath: string;
  private settings: AppSettings;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'ambala-settings.json');
    this.settings = this.load();
  }

  getFilePath(): string {
    return this.filePath;
  }

  private mergeSettings(base: AppSettings, patch: Partial<AppSettings>): AppSettings {
    const cleanFolders = Array.isArray(patch.allowedFolders)
      ? Array.from(new Set(patch.allowedFolders.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => path.resolve(p))))
      : base.allowedFolders;

    const cleanUiApps = Array.isArray(patch.allowedUiApps)
      ? Array.from(new Set(patch.allowedUiApps.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim().toLowerCase())))
      : base.allowedUiApps;

    const mergedPermissions: ToolPermissionState = {
      ...base.toolPermissions,
      ...(patch.toolPermissions
        ? {
            web_search: typeof patch.toolPermissions.web_search === 'boolean' ? patch.toolPermissions.web_search : base.toolPermissions.web_search,
            open_app: typeof patch.toolPermissions.open_app === 'boolean' ? patch.toolPermissions.open_app : base.toolPermissions.open_app,
            draft_email: typeof patch.toolPermissions.draft_email === 'boolean' ? patch.toolPermissions.draft_email : base.toolPermissions.draft_email,
            send_email: typeof patch.toolPermissions.send_email === 'boolean' ? patch.toolPermissions.send_email : base.toolPermissions.send_email,
            list_files: typeof patch.toolPermissions.list_files === 'boolean' ? patch.toolPermissions.list_files : base.toolPermissions.list_files,
            read_file: typeof patch.toolPermissions.read_file === 'boolean' ? patch.toolPermissions.read_file : base.toolPermissions.read_file,
            write_file: typeof patch.toolPermissions.write_file === 'boolean' ? patch.toolPermissions.write_file : base.toolPermissions.write_file,
            delete_file: typeof patch.toolPermissions.delete_file === 'boolean' ? patch.toolPermissions.delete_file : base.toolPermissions.delete_file,
            app_control: typeof patch.toolPermissions.app_control === 'boolean' ? patch.toolPermissions.app_control : base.toolPermissions.app_control,
            browser_navigate: typeof patch.toolPermissions.browser_navigate === 'boolean' ? patch.toolPermissions.browser_navigate : base.toolPermissions.browser_navigate,
          }
        : {}),
    };

    const mergedOAuth = {
      ...base.emailOAuth,
      ...(patch.emailOAuth ?? {}),
      redirectPort:
        typeof patch.emailOAuth?.redirectPort === 'number' &&
        patch.emailOAuth.redirectPort >= 1024 &&
        patch.emailOAuth.redirectPort <= 65535
          ? Math.floor(patch.emailOAuth.redirectPort)
          : base.emailOAuth.redirectPort,
    };

    const mergedWindowBounds =
      patch.windowBounds &&
      typeof patch.windowBounds.x === 'number' &&
      typeof patch.windowBounds.y === 'number' &&
      typeof patch.windowBounds.width === 'number' &&
      typeof patch.windowBounds.height === 'number'
        ? {
            x: Math.round(patch.windowBounds.x),
            y: Math.round(patch.windowBounds.y),
            width: Math.max(320, Math.round(patch.windowBounds.width)),
            height: Math.max(58, Math.round(patch.windowBounds.height)),
            compactWidth: Math.max(320, Math.round(patch.windowBounds.compactWidth || 400)),
            compactHeight: Math.max(460, Math.round(patch.windowBounds.compactHeight || 700)),
            expandedMode: Boolean(patch.windowBounds.expandedMode),
            collapsed: Boolean(patch.windowBounds.collapsed),
          }
        : base.windowBounds;

    return {
      ...base,
      aiProvider: patch.aiProvider ?? base.aiProvider,
      aiModel: typeof patch.aiModel === 'string' ? patch.aiModel.trim() : base.aiModel,
      aiBaseUrl: typeof patch.aiBaseUrl === 'string' ? patch.aiBaseUrl.trim() : base.aiBaseUrl,
      searchProvider: patch.searchProvider ?? base.searchProvider,
      voiceMode: patch.voiceMode ?? base.voiceMode,
      voiceLanguage: typeof patch.voiceLanguage === 'string' && patch.voiceLanguage.trim() ? patch.voiceLanguage.trim() : base.voiceLanguage,
      alwaysOnTop: typeof patch.alwaysOnTop === 'boolean' ? patch.alwaysOnTop : base.alwaysOnTop,
      windowBounds: mergedWindowBounds,
      allowedFolders: cleanFolders,
      allowedUiApps: cleanUiApps,
      toolPermissions: mergedPermissions,
      emailOAuth: mergedOAuth,
      systemPromptExtra: typeof patch.systemPromptExtra === 'string' ? patch.systemPromptExtra.slice(0, 2000) : base.systemPromptExtra,
    };
  }

  private load(): AppSettings {
    try {
      if (!fs.existsSync(this.filePath)) {
        return structuredClone(DEFAULT_SETTINGS);
      }
      const raw = fs.readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return this.mergeSettings(structuredClone(DEFAULT_SETTINGS), parsed);
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), 'utf8');
  }

  get(): AppSettings {
    return structuredClone(this.settings);
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.settings = this.mergeSettings(this.settings, patch);
    this.save();
    return this.get();
  }

  addAllowedFolder(folderPath: string): AppSettings {
    const resolved = path.resolve(folderPath);
    if (!this.settings.allowedFolders.includes(resolved)) {
      this.settings.allowedFolders.push(resolved);
      this.save();
    }
    return this.get();
  }

  removeAllowedFolder(folderPath: string): AppSettings {
    const resolved = path.resolve(folderPath);
    this.settings.allowedFolders = this.settings.allowedFolders.filter((p) => p !== resolved);
    this.save();
    return this.get();
  }

  allowUiApp(processName: string): AppSettings {
    const norm = processName.trim().toLowerCase();
    if (norm && !this.settings.allowedUiApps.includes(norm)) {
      this.settings.allowedUiApps.push(norm);
      this.save();
    }
    return this.get();
  }

  revokeUiApp(processName: string): AppSettings {
    const norm = processName.trim().toLowerCase();
    this.settings.allowedUiApps = this.settings.allowedUiApps.filter((a) => a !== norm);
    this.save();
    return this.get();
  }

  revokeAll(): AppSettings {
    this.settings.allowedFolders = [];
    this.settings.allowedUiApps = [];
    this.settings.toolPermissions = { ...REVOKED_TOOL_PERMISSIONS };
    this.settings.emailOAuth = {
      ...this.settings.emailOAuth,
      connectedEmail: undefined,
      tokenExpiresAt: undefined,
      scopes: undefined,
    };
    this.save();
    return this.get();
  }

  importFromObject(raw: Record<string, unknown>): AppSettings {
    for (const bad of FORBIDDEN_IMPORT_KEYS) {
      if (bad in raw) {
        throw new Error(`Config file contains secret field "${bad}". Remove secrets before importing and enter them in Settings.`);
      }
    }
    return this.update(raw as Partial<AppSettings>);
  }
}
