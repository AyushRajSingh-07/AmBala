import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  ConfirmationDecision,
  SecretKeyName,
  ToolName,
  UIAPlan,
  WindowBoundsState,
  WindowStateSnapshot,
} from '../shared/types';
import { AssistantOrchestrator } from './ai/provider';
import { SettingsStore } from './config/store';
import { AbortManager } from './security/abortManager';
import { PermissionManager } from './security/permissions';
import { SecretVault } from './security/vault';
import { EmailManager } from './tools/emailOAuth';
import { ConfirmationBroker, ToolExecutor } from './tools/registry';
import { UIAutomationManager } from './tools/uiAutomation';
import { transcribeAudioBuffer } from './voice/transcribe';

const DEFAULT_COMPACT_WIDTH = 400;
const DEFAULT_COMPACT_HEIGHT = 700;
const EXPANDED_DEFAULT_WIDTH = 980;
const EXPANDED_DEFAULT_HEIGHT = 720;
const COLLAPSED_HEIGHT = 104;
const MIN_WIDTH = 340;
const MIN_EXPANDED_HEIGHT = 480;

let mainWindow: BrowserWindow | null = null;
let currentWindowState: WindowBoundsState | null = null;
let isProgrammaticResize = false;

function getDefaultRightEdgeBounds(width = DEFAULT_COMPACT_WIDTH, height = DEFAULT_COMPACT_HEIGHT): WindowBoundsState {
  const { workArea } = screen.getPrimaryDisplay();
  const clampedW = Math.min(width, workArea.width);
  const clampedH = Math.min(height, workArea.height);
  const x = workArea.x + workArea.width - clampedW;
  const y = workArea.y + Math.max(0, Math.round((workArea.height - clampedH) / 2));
  return {
    x,
    y,
    width: clampedW,
    height: clampedH,
    compactWidth: clampedW,
    compactHeight: clampedH,
    expandedMode: false,
    collapsed: false,
  };
}

function isBoundsVisible(bounds: { x: number; y: number; width: number; height: number }): boolean {
  const displays = screen.getAllDisplays();
  return displays.some(({ workArea }) => {
    const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);
    return overlapX >= 100 && overlapY >= 60;
  });
}

function clampToWorkArea(bounds: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const display = screen.getDisplayMatching(bounds);
  const { workArea } = display;
  const width = Math.min(Math.max(MIN_WIDTH, bounds.width), workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  const x = Math.min(Math.max(workArea.x, bounds.x), workArea.x + workArea.width - width);
  const y = Math.min(Math.max(workArea.y, bounds.y), workArea.y + workArea.height - height);
  return { x, y, width, height };
}

function resolveInitialBounds(saved?: WindowBoundsState): WindowBoundsState {
  if (!saved) {
    return getDefaultRightEdgeBounds();
  }
  const compactW = Math.max(MIN_WIDTH, saved.compactWidth || DEFAULT_COMPACT_WIDTH);
  const compactH = Math.max(MIN_EXPANDED_HEIGHT, saved.compactHeight || DEFAULT_COMPACT_HEIGHT);

  const candidate = {
    x: saved.x,
    y: saved.y,
    width: Math.max(MIN_WIDTH, saved.width || compactW),
    height: saved.collapsed ? COLLAPSED_HEIGHT : Math.max(MIN_EXPANDED_HEIGHT, saved.height || compactH),
  };

  if (!isBoundsVisible(candidate)) {
    return getDefaultRightEdgeBounds(compactW, compactH);
  }

  const clamped = clampToWorkArea(candidate);
  return {
    ...clamped,
    compactWidth: compactW,
    compactHeight: compactH,
    expandedMode: Boolean(saved.expandedMode),
    collapsed: Boolean(saved.collapsed),
  };
}

function buildWindowSnapshot(store: SettingsStore, win: BrowserWindow | null): WindowStateSnapshot {
  const settings = store.get();
  const bounds = win && !win.isDestroyed() ? win.getBounds() : getDefaultRightEdgeBounds();
  return {
    alwaysOnTop: Boolean(settings.alwaysOnTop),
    collapsed: Boolean(currentWindowState?.collapsed),
    expandedMode: Boolean(currentWindowState?.expandedMode),
    bounds,
  };
}

function createWindow(
  store: SettingsStore,
  onWindowState: (snapshot: WindowStateSnapshot) => void,
): BrowserWindow {
  const iconPath = path.join(__dirname, '..', '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const settings = store.get();
  const initial = resolveInitialBounds(settings.windowBounds);
  currentWindowState = { ...initial };

  const win = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    minWidth: MIN_WIDTH,
    minHeight: initial.collapsed ? COLLAPSED_HEIGHT : MIN_EXPANDED_HEIGHT,
    title: 'AmBala — Side Assistant',
    backgroundColor: '#0b0f19',
    show: false,
    autoHideMenuBar: true,
    resizable: true,
    movable: true,
    maximizable: true,
    minimizable: true,
    alwaysOnTop: Boolean(settings.alwaysOnTop),
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  if (settings.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'floating');
  }

  let saveTimer: NodeJS.Timeout | null = null;
  const persistBounds = () => {
    if (win.isDestroyed() || !currentWindowState) return;
    if (win.isMinimized() || win.isMaximized()) return;
    const b = win.getBounds();
    if (!isProgrammaticResize) {
      currentWindowState.x = b.x;
      currentWindowState.y = b.y;
      currentWindowState.width = b.width;
      currentWindowState.height = b.height;
      if (!currentWindowState.collapsed) {
        if (b.width >= 720) {
          currentWindowState.expandedMode = true;
        } else {
          currentWindowState.expandedMode = false;
          currentWindowState.compactWidth = b.width;
          currentWindowState.compactHeight = b.height;
        }
      }
    }
    store.update({ windowBounds: { ...currentWindowState } });
    onWindowState(buildWindowSnapshot(store, win));
  };

  const schedulePersist = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistBounds, 250);
  };

  win.on('move', schedulePersist);
  win.on('resize', schedulePersist);
  win.on('close', () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    persistBounds();
  });

  // Block unexpected navigations inside the app window
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  // Only allow microphone permission in renderer (deny camera, geolocation, etc.)
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media') {
      callback(true);
      return;
    }
    callback(false);
  });

  win.once('ready-to-show', () => {
    // Ensure we never launch maximized
    if (win.isMaximized()) {
      win.unmaximize();
    }
    win.show();
    onWindowState(buildWindowSnapshot(store, win));
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    win.loadURL(devServerUrl);
  } else {
    win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  return win;
}

function registerApp(): void {
  const store = new SettingsStore();
  const vault = new SecretVault();
  const permissions = new PermissionManager(store);
  const abortManager = new AbortManager();
  const emailManager = new EmailManager(store, vault);
  const uiaManager = new UIAutomationManager(store, permissions);

  const sendToRenderer = (channel: string, data: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, data);
    }
  };

  const confirmationBroker = new ConfirmationBroker(
    (req) => sendToRenderer('confirm:request', req),
    (id) => sendToRenderer('confirm:cleared', id),
    abortManager,
  );

  const toolExecutor = new ToolExecutor(store, vault, permissions, emailManager, confirmationBroker, uiaManager);
  const orchestrator = new AssistantOrchestrator(
    store,
    vault,
    toolExecutor,
    abortManager,
    (event) => sendToRenderer('tool:event', event),
    (event) => sendToRenderer('assistant:stream', event),
  );

  ipcMain.handle('app:bootstrap', () => ({
    settings: store.get(),
    vault: vault.getStatus(),
    appVersion: app.getVersion(),
    platform: process.platform,
    isWindows: process.platform === 'win32',
    configPath: store.getFilePath(),
  }));

  ipcMain.handle('settings:save', (_e, patch: Partial<AppSettings>) => {
    const settings = store.update(patch);
    if (typeof patch.alwaysOnTop === 'boolean' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(patch.alwaysOnTop, 'floating');
      sendToRenderer('window:state', buildWindowSnapshot(store, mainWindow));
    }
    return { settings, vault: vault.getStatus() };
  });

  ipcMain.handle('window:getState', () => buildWindowSnapshot(store, mainWindow));

  ipcMain.handle('window:setAlwaysOnTop', (_e, enabled: boolean) => {
    const flag = Boolean(enabled);
    store.update({ alwaysOnTop: flag });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(flag, 'floating');
    }
    const snap = buildWindowSnapshot(store, mainWindow);
    sendToRenderer('window:state', snap);
    return snap;
  });

  ipcMain.handle('window:toggleCollapsed', (_e, forced?: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed() || !currentWindowState) {
      return buildWindowSnapshot(store, mainWindow);
    }
    const nextCollapsed = typeof forced === 'boolean' ? forced : !currentWindowState.collapsed;
    const b = mainWindow.getBounds();
    isProgrammaticResize = true;
    try {
      if (nextCollapsed) {
        // Save the expanded height before collapsing into a compact strip
        if (!currentWindowState.collapsed) {
          currentWindowState.height = b.height;
          if (!currentWindowState.expandedMode) {
            currentWindowState.compactWidth = b.width;
            currentWindowState.compactHeight = b.height;
          }
        }
        currentWindowState.collapsed = true;
        mainWindow.setMinimumSize(MIN_WIDTH, COLLAPSED_HEIGHT);
        const nextBounds = clampToWorkArea({
          x: b.x,
          y: b.y,
          width: b.width,
          height: COLLAPSED_HEIGHT,
        });
        mainWindow.setBounds(nextBounds, true);
        currentWindowState.x = nextBounds.x;
        currentWindowState.y = nextBounds.y;
        currentWindowState.width = nextBounds.width;
      } else {
        const restoreHeight = currentWindowState.expandedMode
          ? Math.max(MIN_EXPANDED_HEIGHT, currentWindowState.height || EXPANDED_DEFAULT_HEIGHT)
          : Math.max(MIN_EXPANDED_HEIGHT, currentWindowState.compactHeight || DEFAULT_COMPACT_HEIGHT);
        currentWindowState.collapsed = false;
        mainWindow.setMinimumSize(MIN_WIDTH, MIN_EXPANDED_HEIGHT);
        const nextBounds = clampToWorkArea({
          x: b.x,
          y: b.y,
          width: b.width,
          height: restoreHeight,
        });
        mainWindow.setBounds(nextBounds, true);
        currentWindowState.x = nextBounds.x;
        currentWindowState.y = nextBounds.y;
        currentWindowState.width = nextBounds.width;
        currentWindowState.height = nextBounds.height;
      }
      store.update({ windowBounds: { ...currentWindowState } });
    } finally {
      setTimeout(() => {
        isProgrammaticResize = false;
      }, 150);
    }
    const snap = buildWindowSnapshot(store, mainWindow);
    sendToRenderer('window:state', snap);
    return snap;
  });

  ipcMain.handle('window:toggleExpanded', (_e, forced?: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed() || !currentWindowState) {
      return buildWindowSnapshot(store, mainWindow);
    }
    const nextExpanded = typeof forced === 'boolean' ? forced : !currentWindowState.expandedMode;
    const b = mainWindow.getBounds();
    const display = screen.getDisplayMatching(b);
    const { workArea } = display;

    isProgrammaticResize = true;
    try {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      }
      mainWindow.setMinimumSize(MIN_WIDTH, MIN_EXPANDED_HEIGHT);

      if (nextExpanded) {
        if (!currentWindowState.expandedMode && !currentWindowState.collapsed) {
          currentWindowState.compactWidth = Math.max(MIN_WIDTH, b.width);
          currentWindowState.compactHeight = Math.max(MIN_EXPANDED_HEIGHT, b.height);
        }
        const width = Math.min(EXPANDED_DEFAULT_WIDTH, workArea.width - 40);
        const height = Math.min(EXPANDED_DEFAULT_HEIGHT, workArea.height - 40);
        const nextBounds = clampToWorkArea({
          x: workArea.x + Math.round((workArea.width - width) / 2),
          y: workArea.y + Math.round((workArea.height - height) / 2),
          width,
          height,
        });
        currentWindowState.expandedMode = true;
        currentWindowState.collapsed = false;
        currentWindowState.x = nextBounds.x;
        currentWindowState.y = nextBounds.y;
        currentWindowState.width = nextBounds.width;
        currentWindowState.height = nextBounds.height;
        mainWindow.setBounds(nextBounds, true);
      } else {
        const width = Math.min(
          Math.max(MIN_WIDTH, currentWindowState.compactWidth || DEFAULT_COMPACT_WIDTH),
          workArea.width,
        );
        const height = Math.min(
          Math.max(MIN_EXPANDED_HEIGHT, currentWindowState.compactHeight || DEFAULT_COMPACT_HEIGHT),
          workArea.height,
        );
        const nextBounds = clampToWorkArea({
          x: workArea.x + workArea.width - width,
          y: workArea.y + Math.max(0, Math.round((workArea.height - height) / 2)),
          width,
          height,
        });
        currentWindowState.expandedMode = false;
        currentWindowState.collapsed = false;
        currentWindowState.x = nextBounds.x;
        currentWindowState.y = nextBounds.y;
        currentWindowState.width = nextBounds.width;
        currentWindowState.height = nextBounds.height;
        mainWindow.setBounds(nextBounds, true);
      }
      store.update({ windowBounds: { ...currentWindowState } });
    } finally {
      setTimeout(() => {
        isProgrammaticResize = false;
      }, 150);
    }
    const snap = buildWindowSnapshot(store, mainWindow);
    sendToRenderer('window:state', snap);
    return snap;
  });

  ipcMain.handle('vault:set', (_e, key: SecretKeyName, value: string) => vault.setSecret(key, value));
  ipcMain.handle('vault:clear', (_e, key: SecretKeyName) => vault.clearSecret(key));
  ipcMain.handle('vault:clearAll', () => {
    const status = vault.clearAll();
    store.update({
      emailOAuth: {
        ...store.get().emailOAuth,
        connectedEmail: undefined,
        tokenExpiresAt: undefined,
        scopes: undefined,
      },
    });
    return status;
  });

  ipcMain.handle('permissions:pickFolder', async () => {
    if (!mainWindow) return store.get();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select a folder AmBala may access',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return store.get();
    }
    return store.addAllowedFolder(res.filePaths[0]);
  });

  ipcMain.handle('permissions:removeFolder', (_e, folderPath: string) =>
    store.removeAllowedFolder(folderPath),
  );

  ipcMain.handle('permissions:revokeTool', (_e, tool: ToolName) => {
    const current = store.get();
    return store.update({
      toolPermissions: {
        ...current.toolPermissions,
        [tool]: false,
      },
    });
  });

  ipcMain.handle('permissions:revokeAll', () => {
    abortManager.stopActive();
    uiaManager.stop();
    confirmationBroker.clearAll();
    emailManager.disconnect();
    const settings = store.revokeAll();
    return { settings, vault: vault.getStatus() };
  });

  ipcMain.handle(
    'assistant:send',
    (_e, payload: { text: string; history: Array<{ role: 'user' | 'assistant'; content: string }> }) =>
      orchestrator.run(payload),
  );

  ipcMain.handle('assistant:stop', () => {
    const stoppedAi = abortManager.stopActive();
    const stoppedUia = uiaManager.stop();
    confirmationBroker.clearAll();
    return { stopped: stoppedAi || stoppedUia };
  });

  ipcMain.handle('uia:listWindows', () => uiaManager.listWindows());
  ipcMain.handle('uia:allowApp', (_e, processName: string) => store.allowUiApp(processName));
  ipcMain.handle('uia:revokeApp', (_e, processName: string) => {
    uiaManager.stop();
    return store.revokeUiApp(processName);
  });
  ipcMain.handle('uia:openCalculator', () => uiaManager.openCalculator());
  ipcMain.handle('uia:inspectApp', (_e, payload: { processName: string; hwnd?: number }) =>
    uiaManager.inspectApp(payload.processName, payload.hwnd),
  );
  ipcMain.handle(
    'uia:planCommand',
    (_e, payload: { processName: string; hwnd?: number; command: string; viaVoice?: boolean }) =>
      uiaManager.planCommand(payload),
  );
  ipcMain.handle(
    'uia:executePlan',
    (
      _e,
      payload: {
        plan: UIAPlan;
        approvedScreenClickFallback?: boolean;
        approvedHighRisk?: boolean;
      },
    ) => uiaManager.executePlan(payload, (ev) => sendToRenderer('uia:event', ev)),
  );
  ipcMain.handle('uia:stop', () => ({ stopped: uiaManager.stop() }));

  ipcMain.handle('confirm:respond', (_e, decision: ConfirmationDecision) => ({
    ok: confirmationBroker.respond(decision),
  }));

  ipcMain.handle(
    'voice:transcribe',
    (_e, payload: { audioBase64: string; mimeType: string; language: string }) =>
      transcribeAudioBuffer(payload, store, vault),
  );

  ipcMain.handle('email:connectOAuth', () => emailManager.connectOAuth());

  ipcMain.handle('email:disconnectOAuth', () => {
    emailManager.disconnect();
    return { settings: store.get(), vault: vault.getStatus() };
  });

  ipcMain.handle('email:listDrafts', () => emailManager.listDrafts());

  ipcMain.handle('email:sendDraft', async (_e, draftId: string) => {
    const draft = emailManager.getDraft(draftId);
    if (!draft) {
      return { ok: false, error: 'Draft not found.' };
    }
    if (!permissions.isToolEnabled('send_email')) {
      return {
        ok: false,
        error: 'The send_email permission is disabled. Enable it in Settings → Permissions first.',
      };
    }

    const runId = crypto.randomUUID();
    const signal = abortManager.startRun(runId);
    try {
      const decision = await confirmationBroker.request(
        {
          id: crypto.randomUUID(),
          runId,
          kind: 'send_email',
          toolName: 'send_email',
          title: 'Approve email draft before sending?',
          description:
            'Review the recipient, subject, and complete message body. Nothing is sent until you click Approve & Send.',
          riskLevel: 'high',
          email: {
            to: draft.to,
            cc: draft.cc,
            subject: draft.subject,
            body: draft.body,
          },
        },
        signal,
      );
      if (!decision.approved) {
        return { ok: false, error: 'Sending cancelled by user.' };
      }

      const finalPayload = decision.emailOverride ?? {
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        body: draft.body,
      };
      await emailManager.sendEmail(finalPayload, signal);
      emailManager.updateDraft(draft.id, finalPayload);
      const updated = emailManager.markDraftStatus(draft.id, 'sent');
      return { ok: true, draft: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      abortManager.finishRun(runId);
    }
  });

  ipcMain.handle('email:deleteDraft', (_e, draftId: string) => emailManager.deleteDraft(draftId));

  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'Only http/https URLs may be opened externally.' };
    }
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('config:exportExample', async () => {
    if (!mainWindow) return { ok: false, error: 'Window unavailable.' };
    const exampleSrc = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'ambala.config.example.json');
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Save example AmBala configuration',
      defaultPath: 'ambala.config.example.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false };
    }
    if (fs.existsSync(exampleSrc)) {
      fs.copyFileSync(exampleSrc, saveRes.filePath);
    } else {
      fs.writeFileSync(saveRes.filePath, JSON.stringify({ ...store.get(), emailOAuth: { provider: 'google', clientId: '', redirectPort: 45821 } }, null, 2));
    }
    return { ok: true, path: saveRes.filePath };
  });

  ipcMain.handle('config:import', async () => {
    if (!mainWindow) return { ok: false, error: 'Window unavailable.' };
    const openRes = await dialog.showOpenDialog(mainWindow, {
      title: 'Import non-secret AmBala configuration JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (openRes.canceled || openRes.filePaths.length === 0) {
      return { ok: false };
    }
    try {
      const content = fs.readFileSync(openRes.filePaths[0], 'utf8');
      const parsed = JSON.parse(content) as Record<string, unknown>;
      const updated = store.importFromObject(parsed);
      return { ok: true, settings: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid configuration file.' };
    }
  });

  mainWindow = createWindow(store, (snap) => sendToRenderer('window:state', snap));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(store, (snap) => sendToRenderer('window:state', snap));
    }
  });
}

const gotSingleInstance = app.requestSingleInstanceLock();
if (!gotSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(registerApp);

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
