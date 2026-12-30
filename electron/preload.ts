import { contextBridge, ipcRenderer } from 'electron';
import type {
  AmbalaAPI,
  AppSettings,
  AssistantStreamEvent,
  ConfirmationDecision,
  ConfirmationRequest,
  SecretKeyName,
  ToolActivityEvent,
  ToolName,
  UIAExecutionEvent,
  UIAPlan,
  WindowStateSnapshot,
} from '../shared/types';

const api: AmbalaAPI = {
  getBootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  saveSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('settings:save', patch),
  setSecret: (key: SecretKeyName, value: string) => ipcRenderer.invoke('vault:set', key, value),
  clearSecret: (key: SecretKeyName) => ipcRenderer.invoke('vault:clear', key),
  pickAllowedFolder: () => ipcRenderer.invoke('permissions:pickFolder'),
  removeAllowedFolder: (folderPath: string) => ipcRenderer.invoke('permissions:removeFolder', folderPath),
  revokeToolPermission: (tool: ToolName) => ipcRenderer.invoke('permissions:revokeTool', tool),
  revokeAllPermissions: () => ipcRenderer.invoke('permissions:revokeAll'),
  clearAllSecrets: () => ipcRenderer.invoke('vault:clearAll'),
  sendMessage: (payload) => ipcRenderer.invoke('assistant:send', payload),
  stopActiveRun: () => ipcRenderer.invoke('assistant:stop'),
  respondToConfirmation: (decision: ConfirmationDecision) =>
    ipcRenderer.invoke('confirm:respond', decision),
  transcribeAudio: (payload) => ipcRenderer.invoke('voice:transcribe', payload),
  connectEmailOAuth: () => ipcRenderer.invoke('email:connectOAuth'),
  disconnectEmailOAuth: () => ipcRenderer.invoke('email:disconnectOAuth'),
  listDrafts: () => ipcRenderer.invoke('email:listDrafts'),
  sendDraft: (draftId: string) => ipcRenderer.invoke('email:sendDraft', draftId),
  deleteDraft: (draftId: string) => ipcRenderer.invoke('email:deleteDraft', draftId),
  openExternalUrl: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  exportExampleConfig: () => ipcRenderer.invoke('config:exportExample'),
  importConfigFile: () => ipcRenderer.invoke('config:import'),
  onToolEvent: (cb: (event: ToolActivityEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, event: ToolActivityEvent) => cb(event);
    ipcRenderer.on('tool:event', listener);
    return () => ipcRenderer.removeListener('tool:event', listener);
  },
  onAssistantStream: (cb: (event: AssistantStreamEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, event: AssistantStreamEvent) => cb(event);
    ipcRenderer.on('assistant:stream', listener);
    return () => ipcRenderer.removeListener('assistant:stream', listener);
  },
  onConfirmationRequest: (cb: (req: ConfirmationRequest) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, req: ConfirmationRequest) => cb(req);
    ipcRenderer.on('confirm:request', listener);
    return () => ipcRenderer.removeListener('confirm:request', listener);
  },
  onConfirmationCleared: (cb: (id: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on('confirm:cleared', listener);
    return () => ipcRenderer.removeListener('confirm:cleared', listener);
  },
  setAlwaysOnTop: (enabled: boolean) => ipcRenderer.invoke('window:setAlwaysOnTop', enabled),
  toggleWindowCollapsed: (collapsed?: boolean) =>
    ipcRenderer.invoke('window:toggleCollapsed', collapsed),
  toggleWindowExpanded: (expanded?: boolean) =>
    ipcRenderer.invoke('window:toggleExpanded', expanded),
  getWindowState: () => ipcRenderer.invoke('window:getState'),
  onWindowState: (cb: (state: WindowStateSnapshot) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: WindowStateSnapshot) => cb(state);
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  },
  uiaListWindows: () => ipcRenderer.invoke('uia:listWindows'),
  uiaAllowApp: (processName: string) => ipcRenderer.invoke('uia:allowApp', processName),
  uiaRevokeApp: (processName: string) => ipcRenderer.invoke('uia:revokeApp', processName),
  uiaOpenCalculator: () => ipcRenderer.invoke('uia:openCalculator'),
  uiaInspectApp: (payload: { processName: string; hwnd?: number }) =>
    ipcRenderer.invoke('uia:inspectApp', payload),
  uiaPlanCommand: (payload: {
    processName: string;
    hwnd?: number;
    command: string;
    viaVoice?: boolean;
  }) => ipcRenderer.invoke('uia:planCommand', payload),
  uiaExecutePlan: (payload: {
    plan: UIAPlan;
    approvedScreenClickFallback?: boolean;
    approvedHighRisk?: boolean;
  }) => ipcRenderer.invoke('uia:executePlan', payload),
  uiaStop: () => ipcRenderer.invoke('uia:stop'),
  onUiaEvent: (cb: (event: UIAExecutionEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, event: UIAExecutionEvent) => cb(event);
    ipcRenderer.on('uia:event', listener);
    return () => ipcRenderer.removeListener('uia:event', listener);
  },
};

contextBridge.exposeInMainWorld('ambala', api);
