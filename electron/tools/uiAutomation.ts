import { app, shell } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  UIAActionRisk,
  UIAControlInfo,
  UIAExecutionEvent,
  UIAExecutionResult,
  UIAInspectResult,
  UIAPlan,
  UIAProposedAction,
  UIAWindowInfo,
} from '../../shared/types';
import type { SettingsStore } from '../config/store';
import type { PermissionManager } from '../security/permissions';

const BLOCKED_UI_PROCESSES = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'windowsterminal',
  'wt',
  'bash',
  'wsl',
  'regedit',
  'mmc',
  'taskmgr',
  'csrss',
  'winlogon',
  'lsass',
  'services',
]);

const HIGH_RISK_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\b(buy|purchase|checkout|check out|pay now|pay|place order|confirm order|subscribe|complete payment)\b/i,
    reason: 'This action appears to initiate a purchase or payment.',
  },
  {
    re: /\b(send|post|publish|tweet|submit|reply all|reply|forward)\b/i,
    reason: 'This action appears to send or publish a message.',
  },
  {
    re: /\b(delete|remove|erase|overwrite|replace|discard|trash|uninstall|format|empty recycle)\b/i,
    reason: 'This action appears to delete or overwrite data.',
  },
];

function isCalculatorProcess(processName: string): boolean {
  const norm = processName.trim().toLowerCase();
  return norm === 'calculatorapp' || norm === 'calc' || norm === 'calculator';
}

function classifyControlRisk(
  processName: string,
  label: string,
  actionType: UIAProposedAction['actionType'],
): { risk: UIAActionRisk; reason?: string } {
  if (actionType === 'click_point') {
    return {
      risk: 'medium',
      reason: 'Uses screen-based coordinate clicking fallback instead of Windows UI Automation.',
    };
  }

  for (const rule of HIGH_RISK_PATTERNS) {
    if (rule.re.test(label)) {
      return { risk: 'high', reason: rule.reason };
    }
  }

  if (!isCalculatorProcess(processName) && /\b(clear|reset|save as|overwrite)\b/i.test(label)) {
    return {
      risk: 'high',
      reason: 'This action may clear or overwrite existing app data.',
    };
  }

  if (actionType === 'set_value') {
    return { risk: 'medium', reason: 'Enters text into an application input field.' };
  }

  return { risk: 'low' };
}

function normalizeCalcText(input: string): string {
  return input
    .toLowerCase()
    .replace(/\b(please|can you|could you|ambala|calculator|calculate|compute|what is|what's|solve|evaluate|press|click)\b/g, ' ')
    .replace(/\bmultiplied\s+by\b|\bmultiply\s+by\b|\btimes\b|\bmultiply\b|\bx\b|×/g, ' * ')
    .replace(/\bdivided\s+by\b|\bdivide\s+by\b|\bdivide\b|÷/g, ' / ')
    .replace(/\bplus\b|\badd\b|\band\b/g, ' + ')
    .replace(/\bminus\b|\bsubtract\b/g, ' - ')
    .replace(/\bpoint\b|\bdot\b/g, '.')
    .replace(/\bequals\b|\bequal\b/g, ' = ')
    .replace(/\bzero\b/g, '0')
    .replace(/\bone\b/g, '1')
    .replace(/\btwo\b/g, '2')
    .replace(/\bthree\b/g, '3')
    .replace(/\bfour\b/g, '4')
    .replace(/\bfive\b/g, '5')
    .replace(/\bsix\b/g, '6')
    .replace(/\bseven\b/g, '7')
    .replace(/\beight\b/g, '8')
    .replace(/\bnine\b/g, '9')
    .replace(/\s+/g, ' ')
    .trim();
}

const DIGIT_IDS: Record<string, { id: string; name: string }> = {
  '0': { id: 'num0Button', name: 'Zero' },
  '1': { id: 'num1Button', name: 'One' },
  '2': { id: 'num2Button', name: 'Two' },
  '3': { id: 'num3Button', name: 'Three' },
  '4': { id: 'num4Button', name: 'Four' },
  '5': { id: 'num5Button', name: 'Five' },
  '6': { id: 'num6Button', name: 'Six' },
  '7': { id: 'num7Button', name: 'Seven' },
  '8': { id: 'num8Button', name: 'Eight' },
  '9': { id: 'num9Button', name: 'Nine' },
  '.': { id: 'decimalSeparatorButton', name: 'Decimal separator' },
  '+': { id: 'plusButton', name: 'Plus' },
  '-': { id: 'minusButton', name: 'Minus' },
  '*': { id: 'multiplyButton', name: 'Multiply by' },
  '/': { id: 'divideButton', name: 'Divide by' },
  '=': { id: 'equalButton', name: 'Equals' },
};

function findControl(
  controls: UIAControlInfo[],
  preferredAid: string,
  preferredName: string,
): UIAControlInfo | undefined {
  const aidLower = preferredAid.toLowerCase();
  const nameLower = preferredName.toLowerCase();
  return (
    controls.find((c) => c.automationId.toLowerCase() === aidLower) ??
    controls.find((c) => c.name.toLowerCase() === nameLower)
  );
}

function buildCalculatorActions(
  command: string,
  controls: UIAControlInfo[],
  processName: string,
): UIAProposedAction[] | null {
  const lower = command.toLowerCase().trim();
  if (/\b(clear|reset)\b/.test(lower) && !/\d/.test(lower)) {
    const clearCtrl = findControl(controls, 'clearButton', 'Clear');
    if (clearCtrl) {
      return [
        {
          id: crypto.randomUUID(),
          actionType: 'invoke',
          label: `Press "${clearCtrl.name}"`,
          controlName: clearCtrl.name,
          automationId: clearCtrl.automationId,
          controlType: clearCtrl.controlType,
          risk: 'low',
        },
      ];
    }
  }

  // Handle "subtract A from B" phrasing cleanly
  let expr = '';
  const subFrom = lower.match(/subtract\s+(\d+(?:\.\d+)?)\s+from\s+(\d+(?:\.\d+)?)/);
  if (subFrom) {
    expr = `${subFrom[2]} - ${subFrom[1]}`;
  } else {
    expr = normalizeCalcText(command);
  }

  // Extract a safe math sequence containing only digits, decimal points, and basic ops
  const rawTokens = expr.match(/\d+(?:\.\d+)?|[+\-*/=]/g);
  if (!rawTokens || rawTokens.length === 0) return null;
  // Strip stray leading operator (e.g. "add 2+2" -> ["+", "2", "+", "2"] -> ["2", "+", "2"])
  const tokens = [...rawTokens];
  while (tokens.length > 0 && /^[+*/=]$/.test(tokens[0])) {
    tokens.shift();
  }
  if (tokens.length === 0) return null;

  const hasDigit = tokens.some((t) => /^\d/.test(t));
  if (!hasDigit) return null;

  const actions: UIAProposedAction[] = [];

  // Always start with Clear if computing a new arithmetic expression so prior state doesn't pollute the result
  const hasOperator = tokens.some((t) => /^[+\-*/]$/.test(t));
  const clearCtrl = findControl(controls, 'clearButton', 'Clear');
  if (hasOperator && clearCtrl) {
    actions.push({
      id: crypto.randomUUID(),
      actionType: 'invoke',
      label: `Press "${clearCtrl.name}" (reset display)`,
      controlName: clearCtrl.name,
      automationId: clearCtrl.automationId,
      controlType: clearCtrl.controlType,
      risk: 'low',
    });
  }

  for (const token of tokens) {
    if (/^\d/.test(token)) {
      for (const ch of token) {
        const meta = DIGIT_IDS[ch];
        if (!meta) continue;
        const ctrl = findControl(controls, meta.id, meta.name);
        if (!ctrl) continue;
        actions.push({
          id: crypto.randomUUID(),
          actionType: 'invoke',
          label: `Press "${ctrl.name}"`,
          controlName: ctrl.name,
          automationId: ctrl.automationId,
          controlType: ctrl.controlType,
          risk: 'low',
        });
      }
    } else if (DIGIT_IDS[token]) {
      const meta = DIGIT_IDS[token];
      const ctrl = findControl(controls, meta.id, meta.name);
      if (!ctrl) continue;
      const risk = classifyControlRisk(processName, ctrl.name, 'invoke');
      actions.push({
        id: crypto.randomUUID(),
        actionType: 'invoke',
        label: `Press "${ctrl.name}"`,
        controlName: ctrl.name,
        automationId: ctrl.automationId,
        controlType: ctrl.controlType,
        risk: risk.risk,
        riskReason: risk.reason,
      });
    }
  }

  // Append Equals automatically for expressions like "2 + 3" if not already included
  const lastToken = tokens[tokens.length - 1];
  if (hasOperator && lastToken !== '=') {
    const eqCtrl = findControl(controls, 'equalButton', 'Equals');
    if (eqCtrl) {
      actions.push({
        id: crypto.randomUUID(),
        actionType: 'invoke',
        label: `Press "${eqCtrl.name}"`,
        controlName: eqCtrl.name,
        automationId: eqCtrl.automationId,
        controlType: eqCtrl.controlType,
        risk: 'low',
      });
    }
  }

  return actions.length > 0 ? actions : null;
}

function matchControlByName(
  controls: UIAControlInfo[],
  targetPhrase: string,
  preferredTypes?: string[],
): UIAControlInfo | undefined {
  const needle = targetPhrase.trim().toLowerCase();
  if (!needle) return undefined;
  const pool = controls.filter(
    (c) =>
      c.isEnabled &&
      c.controlType !== 'Text' &&
      (!preferredTypes || preferredTypes.includes(c.controlType)),
  );
  const searchPool = pool.length > 0 ? pool : controls.filter((c) => c.controlType !== 'Text');

  return (
    searchPool.find((c) => c.name.toLowerCase() === needle) ??
    searchPool.find((c) => c.automationId.toLowerCase() === needle) ??
    searchPool.find((c) => c.name.toLowerCase().startsWith(needle)) ??
    searchPool.find((c) => c.name.toLowerCase().includes(needle))
  );
}

export class UIAutomationManager {
  private activeChild: ChildProcess | null = null;
  private activeAbort: AbortController | null = null;

  constructor(
    private readonly store: SettingsStore,
    private readonly permissions: PermissionManager,
  ) {}

  private getHelperPath(): string {
    const candidates = [
      path.join(process.resourcesPath || '', 'win-uia-helper.ps1'),
      path.join(__dirname, 'win-uia-helper.ps1'),
      path.resolve(__dirname, '..', '..', '..', 'electron', 'tools', 'win-uia-helper.ps1'),
      path.join(app.getAppPath(), 'electron', 'tools', 'win-uia-helper.ps1'),
      path.join(process.cwd(), 'electron', 'tools', 'win-uia-helper.ps1'),
    ];
    const found = candidates.find((p) => p && fs.existsSync(p));
    if (!found) {
      throw new Error('Windows UI Automation helper script (win-uia-helper.ps1) was not found.');
    }
    return found;
  }

  private assertAllowedProcess(processName: string): string {
    this.permissions.assertToolEnabled('app_control');
    const norm = processName.trim().toLowerCase();
    if (!norm) {
      throw new Error('A target application process name is required.');
    }
    if (BLOCKED_UI_PROCESSES.has(norm)) {
      throw new Error(
        `Security policy: AmBala is not permitted to automate "${processName}" (system/command tool).`,
      );
    }
    const allowed = this.store.get().allowedUiApps.map((a) => a.toLowerCase());
    if (!allowed.includes(norm)) {
      throw new Error(
        `Permission required: "${processName}" is not in your Allowed Apps list. Click Allow next to the app before controlling it.`,
      );
    }
    return norm;
  }

  /**
   * Executes the fixed PowerShell UIA helper script using exec/spawn file args
   * (zero shell command string interpolation) with JSON sent over stdin.
   */
  private callHelper<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    if (process.platform !== 'win32') {
      return Promise.reject(new Error('Windows UI Automation is only available on Windows.'));
    }

    const helperPath = this.getHelperPath();

    return new Promise<T>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperPath],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      this.activeChild = child;

      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (err: Error | null, value?: T) => {
        if (settled) return;
        settled = true;
        if (this.activeChild === child) this.activeChild = null;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(value as T);
      };

      const onAbort = () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish(new Error('Stopped by user.'));
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish(new Error('Windows UI Automation helper timed out after 15 seconds.'));
      }, 15_000);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => finish(err));
      child.on('close', () => {
        const trimmed = stdout.trim();
        if (!trimmed) {
          finish(new Error(stderr.trim() || 'UI Automation helper returned no output.'));
          return;
        }
        try {
          const lines = trimmed.split(/\r?\n/);
          const parsed = JSON.parse(lines[lines.length - 1]) as T;
          finish(null, parsed);
        } catch {
          finish(new Error(`Invalid JSON from UIA helper: ${trimmed.slice(0, 200)}`));
        }
      });

      child.stdin.write(JSON.stringify(payload), 'utf8');
      child.stdin.end();
    });
  }

  stop(): boolean {
    let had = false;
    if (this.activeAbort) {
      had = true;
      this.activeAbort.abort(new Error('Stopped by user.'));
      this.activeAbort = null;
    }
    if (this.activeChild) {
      had = true;
      try {
        this.activeChild.kill();
      } catch {
        // ignore
      }
      this.activeChild = null;
    }
    return had;
  }

  async listWindows(): Promise<{ ok: boolean; windows: UIAWindowInfo[]; error?: string }> {
    try {
      const res = await this.callHelper<{ ok: boolean; windows?: UIAWindowInfo[]; error?: string }>({
        op: 'list_windows',
      });
      return {
        ok: Boolean(res.ok),
        windows: (res.windows ?? []).filter((w) => !BLOCKED_UI_PROCESSES.has(w.processName.toLowerCase())),
        error: res.error,
      };
    } catch (err) {
      return {
        ok: false,
        windows: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async openCalculator(): Promise<{ ok: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'Calculator is only available on Windows.' };
    }
    try {
      // Launch built-in Windows Calculator via Electron shell (no arbitrary command line)
      const calcExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'calc.exe');
      const errMsg = await shell.openPath(calcExe);
      if (errMsg) return { ok: false, error: errMsg };
      // Brief pause so UWP Calculator initializes its window
      await new Promise((r) => setTimeout(r, 1200));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async readDisplay(processName: string, hwnd?: number): Promise<{ ok: boolean; displayText?: string; error?: string }> {
    try {
      this.assertAllowedProcess(processName);
      const res = await this.callHelper<{ ok: boolean; displayText?: string; error?: string }>({
        op: 'read_display',
        processName,
        hwnd: hwnd ?? 0,
      });
      if (!res.ok || !res.displayText?.trim()) {
        return { ok: false, error: res.error || 'Display text was empty or unavailable.' };
      }
      return { ok: true, displayText: res.displayText.trim() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Checks whether a display string (like "Display is 4") matches the expected
   * result for a simple Calculator arithmetic command, returning null if unknown.
   */
  computeExpectedCalculatorResult(command: string): number | null {
    const lower = command.toLowerCase();
    let expr = '';
    const subFrom = lower.match(/subtract\s+(\d+(?:\.\d+)?)\s+from\s+(\d+(?:\.\d+)?)/);
    if (subFrom) {
      expr = `${subFrom[2]} - ${subFrom[1]}`;
    } else {
      expr = normalizeCalcText(command);
    }
    const rawTokens = expr.match(/\d+(?:\.\d+)?|[+\-*/]/g);
    if (!rawTokens) return null;
    const tokens = [...rawTokens];
    while (tokens.length > 0 && /^[+*/]$/.test(tokens[0])) {
      tokens.shift();
    }
    if (tokens.length < 3) return null;
    // Simple left-to-right evaluator matching Windows Standard Calculator behavior
    const first = Number(tokens[0]);
    if (!Number.isFinite(first)) return null;
    let acc = first;
    for (let i = 1; i + 1 < tokens.length; i += 2) {
      const op = tokens[i];
      const rhs = Number(tokens[i + 1]);
      if (!Number.isFinite(rhs)) return null;
      if (op === '+') acc += rhs;
      else if (op === '-') acc -= rhs;
      else if (op === '*') acc *= rhs;
      else if (op === '/') {
        if (rhs === 0) return null;
        acc /= rhs;
      } else {
        return null;
      }
    }
    return Number(acc.toPrecision(12));
  }

  parseDisplayedNumber(displayText: string | null | undefined): number | null {
    if (!displayText) return null;
    const cleaned = displayText.replace(/^display\s+is\s+/i, '').replace(/,/g, '').trim();
    if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  isProcessAllowed(processName: string): boolean {
    const norm = processName.trim().toLowerCase();
    return this.store.get().allowedUiApps.map((a) => a.toLowerCase()).includes(norm);
  }

  private async inspectAppUnchecked(processName: string, hwnd?: number): Promise<UIAInspectResult> {
    this.permissions.assertToolEnabled('app_control');
    const norm = processName.trim().toLowerCase();
    if (BLOCKED_UI_PROCESSES.has(norm)) {
      return {
        ok: false,
        error: `Security policy: AmBala is not permitted to automate "${processName}".`,
        controls: [],
        interactiveCount: 0,
        accessibilityAvailable: false,
      };
    }
    try {
      const res = await this.callHelper<{
        ok: boolean;
        error?: string;
        window?: UIAWindowInfo;
        controls?: UIAControlInfo[];
        interactiveCount?: number;
        accessibilityAvailable?: boolean;
        displayText?: string | null;
      }>({
        op: 'inspect_app',
        processName,
        hwnd: hwnd ?? 0,
        maxControls: 140,
      });

      if (!res.ok) {
        return {
          ok: false,
          error: res.error || `Could not inspect ${processName}.`,
          controls: [],
          interactiveCount: 0,
          accessibilityAvailable: false,
        };
      }

      const controls = res.controls ?? [];
      const interactiveCount = res.interactiveCount ?? controls.filter((c) => c.controlType !== 'Text').length;
      const accessibilityAvailable = Boolean(res.accessibilityAvailable && interactiveCount >= 1);

      return {
        ok: true,
        window: res.window,
        controls,
        interactiveCount,
        accessibilityAvailable,
        displayText: res.displayText ?? null,
        fallbackExplanation: accessibilityAvailable
          ? undefined
          : `"${res.window?.title || processName}" does not expose interactive controls to Windows UI Automation.`,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        controls: [],
        interactiveCount: 0,
        accessibilityAvailable: false,
      };
    }
  }

  async inspectApp(processName: string, hwnd?: number): Promise<UIAInspectResult> {
    try {
      this.assertAllowedProcess(processName);
      return await this.inspectAppUnchecked(processName, hwnd);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        controls: [],
        interactiveCount: 0,
        accessibilityAvailable: false,
      };
    }
  }

  async planCommand(payload: {
    processName: string;
    hwnd?: number;
    command: string;
    viaVoice?: boolean;
    skipAllowCheck?: boolean;
  }): Promise<{ ok: boolean; plan?: UIAPlan; inspect?: UIAInspectResult; error?: string }> {
    const cleanCmd = payload.command.trim();
    if (!cleanCmd) {
      return { ok: false, error: 'Enter or speak a command first.' };
    }

    const inspect = payload.skipAllowCheck
      ? await this.inspectAppUnchecked(payload.processName, payload.hwnd)
      : await this.inspectApp(payload.processName, payload.hwnd);
    if (!inspect.ok || !inspect.window) {
      return { ok: false, inspect, error: inspect.error || 'Could not inspect target app.' };
    }

    const targetWin = inspect.window;

    // UIA unavailable — explicitly ask before screen-based clicking fallback
    if (!inspect.accessibilityAvailable) {
      const centerX = Math.round(targetWin.bounds.x + targetWin.bounds.width / 2);
      const centerY = Math.round(targetWin.bounds.y + targetWin.bounds.height / 2);
      const plan: UIAPlan = {
        id: crypto.randomUUID(),
        command: cleanCmd,
        viaVoice: Boolean(payload.viaVoice),
        targetProcess: targetWin.processName,
        targetTitle: targetWin.title,
        targetHwnd: targetWin.hwnd,
        mode: 'screen_click_fallback',
        accessibilityAvailable: false,
        requiresConfirmation: true,
        highRiskReason:
          'This app does not expose controls to Windows UI Automation. Screen-based coordinate clicking is a fallback and requires your explicit approval.',
        note: inspect.fallbackExplanation,
        actions: [
          {
            id: crypto.randomUUID(),
            actionType: 'click_point',
            label: `Screen-click inside "${targetWin.title}" at (${centerX}, ${centerY})`,
            x: centerX,
            y: centerY,
            risk: 'medium',
            riskReason: 'Fallback coordinate click because UI Automation controls were unavailable.',
          },
        ],
      };
      return { ok: true, plan, inspect };
    }

    let actions: UIAProposedAction[] = [];

    // 1. Safe Calculator arithmetic & button demo planner
    if (isCalculatorProcess(targetWin.processName)) {
      const calcActions = buildCalculatorActions(cleanCmd, inspect.controls, targetWin.processName);
      if (calcActions && calcActions.length > 0) {
        actions = calcActions;
      }
    }

    // 2. General "type <text> into <field>" pattern
    if (actions.length === 0) {
      const typeMatch = cleanCmd.match(/^(?:type|enter|write|fill|put)\s+["']?(.+?)["']?\s+(?:into|in|to)\s+(?:the\s+)?["']?(.+?)["']?$/i);
      if (typeMatch) {
        const valueToType = typeMatch[1].trim();
        const fieldPhrase = typeMatch[2].trim();
        const fieldCtrl = matchControlByName(inspect.controls, fieldPhrase, ['Edit', 'Document', 'ComboBox']);
        if (fieldCtrl) {
          const risk = classifyControlRisk(targetWin.processName, `${fieldCtrl.name} ${valueToType}`, 'set_value');
          actions.push({
            id: crypto.randomUUID(),
            actionType: 'set_value',
            label: `Set field "${fieldCtrl.name}" to "${valueToType}"`,
            controlName: fieldCtrl.name,
            automationId: fieldCtrl.automationId,
            controlType: fieldCtrl.controlType,
            value: valueToType,
            risk: risk.risk,
            riskReason: risk.reason,
          });
        }
      }
    }

    // 3. General "click / press / open menu / select / toggle <control name>" pattern
    if (actions.length === 0) {
      const clickMatch = cleanCmd.match(
        /^(?:click|press|tap|activate|open\s+menu|open|select|toggle|hit)\s+(?:the\s+|button\s+|menu\s+|item\s+)?["']?(.+?)["']?$/i,
      );
      const phrase = clickMatch ? clickMatch[1].trim() : cleanCmd;
      const ctrl = matchControlByName(inspect.controls, phrase);
      if (ctrl) {
        const risk = classifyControlRisk(targetWin.processName, ctrl.name, 'invoke');
        actions.push({
          id: crypto.randomUUID(),
          actionType: 'invoke',
          label: `Activate ${ctrl.controlType} "${ctrl.name}"`,
          controlName: ctrl.name,
          automationId: ctrl.automationId,
          controlType: ctrl.controlType,
          risk: risk.risk,
          riskReason: risk.reason,
        });
      }
    }

    if (actions.length === 0) {
      return {
        ok: false,
        inspect,
        error: `Could not match "${cleanCmd}" to an accessible control in "${targetWin.title}". Try inspecting the available control names below (e.g., for Calculator: "Calculate 2 + 3" or "Press Plus").`,
      };
    }

    const highRiskAction = actions.find((a) => a.risk === 'high');
    const plan: UIAPlan = {
      id: crypto.randomUUID(),
      command: cleanCmd,
      viaVoice: Boolean(payload.viaVoice),
      targetProcess: targetWin.processName,
      targetTitle: targetWin.title,
      targetHwnd: targetWin.hwnd,
      mode: 'uia',
      accessibilityAvailable: true,
      requiresConfirmation: Boolean(highRiskAction),
      highRiskReason: highRiskAction?.riskReason,
      actions,
    };

    return { ok: true, plan, inspect };
  }

  async executePlan(
    payload: {
      plan: UIAPlan;
      approvedScreenClickFallback?: boolean;
      approvedHighRisk?: boolean;
    },
    emitEvent: (ev: UIAExecutionEvent) => void,
  ): Promise<UIAExecutionResult> {
    const { plan } = payload;

    try {
      this.assertAllowedProcess(plan.targetProcess);
    } catch (err) {
      return {
        ok: false,
        stopped: false,
        completedSteps: 0,
        totalSteps: plan.actions.length,
        error: err instanceof Error ? err.message : String(err),
        stepResults: [],
      };
    }

    if (plan.mode === 'screen_click_fallback' && !payload.approvedScreenClickFallback) {
      return {
        ok: false,
        stopped: false,
        completedSteps: 0,
        totalSteps: plan.actions.length,
        error: 'Screen-based coordinate clicking fallback requires explicit user approval.',
        stepResults: [],
      };
    }

    const hasHighRisk = plan.actions.some((a) => a.risk === 'high');
    if (hasHighRisk && !payload.approvedHighRisk) {
      return {
        ok: false,
        stopped: false,
        completedSteps: 0,
        totalSteps: plan.actions.length,
        error: 'One or more actions involve sending messages, deleting/overwriting data, or making purchases and require explicit confirmation.',
        stepResults: [],
      };
    }

    this.stop();
    const controller = new AbortController();
    this.activeAbort = controller;

    const stepResults: UIAExecutionResult['stepResults'] = [];
    let latestDisplayText: string | null = null;

    try {
      for (let i = 0; i < plan.actions.length; i++) {
        if (controller.signal.aborted) {
          emitEvent({
            planId: plan.id,
            targetProcess: plan.targetProcess,
            targetTitle: plan.targetTitle,
            stepIndex: i,
            totalSteps: plan.actions.length,
            label: plan.actions[i].label,
            status: 'stopped',
            message: 'Stopped by user.',
          });
          return {
            ok: false,
            stopped: true,
            completedSteps: i,
            totalSteps: plan.actions.length,
            displayText: latestDisplayText,
            stepResults,
          };
        }

        const action = plan.actions[i];
        emitEvent({
          planId: plan.id,
          targetProcess: plan.targetProcess,
          targetTitle: plan.targetTitle,
          stepIndex: i + 1,
          totalSteps: plan.actions.length,
          label: action.label,
          status: 'running',
          displayText: latestDisplayText,
        });

        const res = await this.callHelper<{
          ok: boolean;
          method?: string;
          displayText?: string | null;
          error?: string;
        }>(
          {
            op: 'execute_action',
            hwnd: plan.targetHwnd,
            processName: plan.targetProcess,
            actionType: action.actionType,
            automationId: action.automationId ?? '',
            name: action.controlName ?? '',
            controlType: action.controlType ?? '',
            value: action.value ?? '',
            x: action.x ?? 0,
            y: action.y ?? 0,
          },
          controller.signal,
        );

        if (typeof res.displayText === 'string' && res.displayText.length > 0) {
          latestDisplayText = res.displayText;
        }

        if (!res.ok) {
          stepResults.push({ label: action.label, ok: false, error: res.error });
          emitEvent({
            planId: plan.id,
            targetProcess: plan.targetProcess,
            targetTitle: plan.targetTitle,
            stepIndex: i + 1,
            totalSteps: plan.actions.length,
            label: action.label,
            status: 'error',
            displayText: latestDisplayText,
            message: res.error,
          });
          return {
            ok: false,
            stopped: false,
            completedSteps: i,
            totalSteps: plan.actions.length,
            displayText: latestDisplayText,
            error: res.error || `Step "${action.label}" failed.`,
            stepResults,
          };
        }

        stepResults.push({ label: action.label, ok: true, method: res.method });
        emitEvent({
          planId: plan.id,
          targetProcess: plan.targetProcess,
          targetTitle: plan.targetTitle,
          stepIndex: i + 1,
          totalSteps: plan.actions.length,
          label: action.label,
          status: 'completed',
          displayText: latestDisplayText,
        });
      }

      return {
        ok: true,
        stopped: false,
        completedSteps: plan.actions.length,
        totalSteps: plan.actions.length,
        displayText: latestDisplayText,
        stepResults,
      };
    } catch (err) {
      const isStopped = controller.signal.aborted;
      return {
        ok: false,
        stopped: isStopped,
        completedSteps: stepResults.filter((s) => s.ok).length,
        totalSteps: plan.actions.length,
        displayText: latestDisplayText,
        error: isStopped ? 'Stopped by user.' : err instanceof Error ? err.message : String(err),
        stepResults,
      };
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }
}
