import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  Mic,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  UIAExecutionEvent,
  UIAInspectResult,
  UIAPlan,
  UIAWindowInfo,
  VaultStatus,
} from '@shared/types';
import { VoiceButton } from './VoiceButton';

interface Props {
  settings: AppSettings;
  vault: VaultStatus;
  onSettingsChanged: (next: AppSettings) => void;
  onGoSettings: () => void;
}

export const AppControlView: React.FC<Props> = ({
  settings,
  vault,
  onSettingsChanged,
  onGoSettings,
}) => {
  const [windows, setWindows] = useState<UIAWindowInfo[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<{
    processName: string;
    hwnd?: number;
    title?: string;
  } | null>(null);
  const [inspectResult, setInspectResult] = useState<UIAInspectResult | null>(null);
  const [showControls, setShowControls] = useState(false);

  const [commandInput, setCommandInput] = useState('');
  const [pendingVoice, setPendingVoice] = useState<{ text: string; source: string } | null>(null);
  const [voiceError, setVoiceError] = useState('');

  const [plan, setPlan] = useState<UIAPlan | null>(null);
  const [approvedRisk, setApprovedRisk] = useState(false);
  const [approvedFallback, setApprovedFallback] = useState(false);

  const [busy, setBusy] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [activeEvent, setActiveEvent] = useState<UIAExecutionEvent | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [lastDisplay, setLastDisplay] = useState<string | null>(null);

  const refreshWindows = useCallback(async () => {
    const res = await window.ambala.uiaListWindows();
    if (res.ok) {
      setWindows(res.windows);
    } else if (res.error) {
      setNotice({ kind: 'error', text: res.error });
    }
  }, []);

  useEffect(() => {
    refreshWindows();
    const off = window.ambala.onUiaEvent((ev) => {
      setActiveEvent(ev);
      if (ev.displayText) {
        setLastDisplay(ev.displayText);
      }
    });
    return () => off();
  }, [refreshWindows]);

  const isAllowed = (processName: string) =>
    settings.allowedUiApps.includes(processName.trim().toLowerCase());

  const handleAllow = async (processName: string, title?: string, hwnd?: number) => {
    const next = await window.ambala.uiaAllowApp(processName);
    onSettingsChanged(next);
    setSelectedTarget({ processName, title: title || processName, hwnd });
    setNotice({
      kind: 'success',
      text: `Allowed "${processName}" for UI Automation control. You can revoke access anytime.`,
    });
  };

  const handleRevoke = async (processName: string) => {
    const next = await window.ambala.uiaRevokeApp(processName);
    onSettingsChanged(next);
    if (selectedTarget?.processName.toLowerCase() === processName.toLowerCase()) {
      setPlan(null);
      setInspectResult(null);
    }
    setNotice({ kind: 'info', text: `Revoked UI Automation access for "${processName}".` });
  };

  const handleInspect = async (processName: string, hwnd?: number, title?: string) => {
    setBusy(true);
    setNotice(null);
    setPlan(null);
    try {
      const res = await window.ambala.uiaInspectApp({ processName, hwnd });
      setInspectResult(res);
      setSelectedTarget({
        processName: res.window?.processName || processName,
        hwnd: res.window?.hwnd || hwnd,
        title: res.window?.title || title || processName,
      });
      if (res.displayText) setLastDisplay(res.displayText);
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error || 'Could not inspect app.' });
      } else if (!res.accessibilityAvailable) {
        setNotice({
          kind: 'info',
          text: res.fallbackExplanation || 'App does not expose controls to Windows UI Automation.',
        });
      } else {
        setNotice({
          kind: 'success',
          text: `Inspected ${res.window?.title}: found ${res.interactiveCount} accessible control(s).`,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartCalculatorDemo = async (demoCommand?: string) => {
    setBusy(true);
    setNotice(null);
    setPlan(null);
    try {
      if (!settings.toolPermissions.app_control) {
        setNotice({
          kind: 'error',
          text: 'The "App Control" permission is disabled. Enable it in Settings → Tool Permissions.',
        });
        return;
      }
      if (!isAllowed('CalculatorApp')) {
        const next = await window.ambala.uiaAllowApp('CalculatorApp');
        onSettingsChanged(next);
      }
      const openRes = await window.ambala.uiaOpenCalculator();
      if (!openRes.ok) {
        setNotice({ kind: 'error', text: openRes.error || 'Could not open Calculator.' });
        return;
      }
      await refreshWindows();
      const cmd = demoCommand || 'Calculate 2 + 3';
      setCommandInput(cmd);
      const res = await window.ambala.uiaPlanCommand({
        processName: 'CalculatorApp',
        command: cmd,
        viaVoice: false,
      });
      if (res.inspect) {
        setInspectResult(res.inspect);
        if (res.inspect.displayText) setLastDisplay(res.inspect.displayText);
        if (res.inspect.window) {
          setSelectedTarget({
            processName: res.inspect.window.processName,
            hwnd: res.inspect.window.hwnd,
            title: res.inspect.window.title,
          });
        }
      }
      if (res.ok && res.plan) {
        setPlan(res.plan);
        setApprovedRisk(false);
        setApprovedFallback(false);
        setNotice({
          kind: 'info',
          text: 'Calculator demo ready! Review the proposed button presses below, then click Approve & Run.',
        });
      } else {
        setNotice({ kind: 'error', text: res.error || 'Could not build Calculator plan.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewPlan = async (cmdText: string, viaVoice = false) => {
    const clean = cmdText.trim();
    if (!clean) return;
    if (!selectedTarget) {
      setNotice({ kind: 'error', text: 'Select and allow a target app first (or click Calculator Demo).' });
      return;
    }
    setBusy(true);
    setNotice(null);
    setPlan(null);
    setPendingVoice(null);
    setApprovedRisk(false);
    setApprovedFallback(false);
    try {
      const res = await window.ambala.uiaPlanCommand({
        processName: selectedTarget.processName,
        hwnd: selectedTarget.hwnd,
        command: clean,
        viaVoice,
      });
      if (res.inspect) {
        setInspectResult(res.inspect);
        if (res.inspect.displayText) setLastDisplay(res.inspect.displayText);
      }
      if (res.ok && res.plan) {
        setPlan(res.plan);
      } else {
        setNotice({ kind: 'error', text: res.error || 'Could not map that command to a control.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExecutePlan = async () => {
    if (!plan) return;
    const needsFallback = plan.mode === 'screen_click_fallback';
    const needsHighRisk = plan.actions.some((a) => a.risk === 'high');
    if (needsFallback && !approvedFallback) return;
    if (needsHighRisk && !approvedRisk) return;

    setExecuting(true);
    setNotice(null);
    try {
      const res = await window.ambala.uiaExecutePlan({
        plan,
        approvedScreenClickFallback: approvedFallback,
        approvedHighRisk: approvedRisk,
      });
      if (res.displayText) setLastDisplay(res.displayText);
      if (res.stopped) {
        setNotice({ kind: 'info', text: `Stopped after ${res.completedSteps}/${res.totalSteps} step(s).` });
      } else if (res.ok) {
        setNotice({
          kind: 'success',
          text: `Completed ${res.completedSteps}/${res.totalSteps} step(s) in ${plan.targetTitle}${res.displayText ? ` — ${res.displayText}` : ''}.`,
        });
        setPlan(null);
      } else {
        setNotice({ kind: 'error', text: res.error || 'Action execution failed.' });
      }
    } finally {
      setExecuting(false);
    }
  };

  const handleStop = async () => {
    await window.ambala.uiaStop();
  };

  const needsHighRisk = Boolean(plan?.actions.some((a) => a.risk === 'high'));
  const needsFallback = plan?.mode === 'screen_click_fallback';

  return (
    <div className="page-scroll">
      <div className="page-container">
        {!settings.toolPermissions.app_control ? (
          <div className="banner error">
            <ShieldAlert size={15} />
            <span>
              App Control is disabled.{' '}
              <button type="button" className="safe-link" onClick={onGoSettings}>
                Enable it in Settings
              </button>{' '}
              to use Windows UI Automation.
            </span>
          </div>
        ) : null}

        {executing && activeEvent ? (
          <div className="uia-active-banner">
            <div style={{ minWidth: 0 }}>
              <strong>
                Controlling: {activeEvent.targetTitle} ({activeEvent.targetProcess})
              </strong>
              <div style={{ fontSize: 11, color: '#bae6fd' }}>
                Step {activeEvent.stepIndex}/{activeEvent.totalSteps}: {activeEvent.label}
              </div>
            </div>
            <button type="button" className="btn btn-xs btn-stop active" onClick={handleStop}>
              <Square size={10} fill="currentColor" />
              Stop
            </button>
          </div>
        ) : null}

        {notice ? <div className={`banner ${notice.kind}`}>{notice.text}</div> : null}

        {/* Safe Calculator Demo */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Calculator size={16} color="#818cf8" />
                Calculator Safe Demo
              </h3>
              <p>
                Opens Windows Calculator, inspects its live UI Automation buttons, and previews steps before pressing anything.
              </p>
            </div>
            {lastDisplay ? <span className="chip success">{lastDisplay}</span> : null}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy || executing}
              onClick={() => handleStartCalculatorDemo('Calculate 2 + 3')}
            >
              <Play size={13} />
              Demo: 2 + 3
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || executing}
              onClick={() => handleStartCalculatorDemo('Calculate 12 times 4')}
            >
              Demo: 12 × 4
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || executing}
              onClick={() => handleStartCalculatorDemo('Clear calculator')}
            >
              Clear
            </button>
          </div>
        </section>

        {/* Voice & Command Input */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3>Voice / Text App Command</h3>
              <p>
                Target:{' '}
                <strong>
                  {selectedTarget
                    ? `${selectedTarget.title || selectedTarget.processName} (${selectedTarget.processName})`
                    : 'None selected yet'}
                </strong>
              </p>
            </div>
            {selectedTarget && isAllowed(selectedTarget.processName) ? (
              <span className="chip success">
                <ShieldCheck size={11} /> Allowed
              </span>
            ) : null}
          </div>

          {voiceError ? <div className="voice-notice">{voiceError}</div> : null}

          {pendingVoice ? (
            <div className="transcript-review">
              <div className="transcript-header">
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Mic size={13} /> Recognized Command ({pendingVoice.source})
                </span>
              </div>
              <textarea
                className="transcript-textarea"
                value={pendingVoice.text}
                onChange={(e) => setPendingVoice({ ...pendingVoice, text: e.target.value })}
              />
              <div className="transcript-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setPendingVoice(null)}
                >
                  <Trash2 size={13} /> Discard
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!pendingVoice.text.trim() || busy || executing}
                  onClick={() => {
                    setCommandInput(pendingVoice.text);
                    handlePreviewPlan(pendingVoice.text, true);
                  }}
                >
                  <Eye size={13} /> Preview Actions
                </button>
              </div>
            </div>
          ) : null}

          <div className="composer-box compact">
            <textarea
              className="composer-input"
              rows={2}
              placeholder='Try: "Calculate 7 + 8", "Press Plus", or "Click Open Navigation"'
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handlePreviewPlan(commandInput, false);
                }
              }}
            />
            <div className="composer-buttons">
              <VoiceButton
                voiceMode={settings.voiceMode}
                language={settings.voiceLanguage}
                aiProvider={settings.aiProvider}
                hasApiKey={vault.secrets.aiApiKey.configured}
                disabled={busy || executing}
                onTranscriptReady={(text, source) => {
                  setVoiceError('');
                  setPendingVoice({ text, source });
                }}
                onError={setVoiceError}
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!commandInput.trim() || busy || executing}
                onClick={() => handlePreviewPlan(commandInput, false)}
              >
                <Eye size={13} />
                Preview Actions
              </button>
            </div>
          </div>
        </section>

        {/* Proposed Actions Approval Card */}
        {plan ? (
          <section className="section-card uia-plan-card">
            <div className="section-head">
              <div>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {needsFallback || needsHighRisk ? (
                    <AlertTriangle size={16} color="#fbbf24" />
                  ) : (
                    <CheckCircle2 size={16} color="#34d399" />
                  )}
                  Review Proposed Actions
                </h3>
                <p>
                  Controlling: <strong>{plan.targetTitle}</strong> ({plan.targetProcess}) · Command:{' '}
                  <strong>“{plan.command}”</strong>
                  {plan.viaVoice ? ' (via Voice)' : ''}
                </p>
              </div>
              <span className={`chip ${needsFallback ? 'warning' : 'accent'}`}>
                {needsFallback ? 'Screen-Click Fallback' : 'Windows UI Automation'}
              </span>
            </div>

            {plan.note ? <div className="banner info">{plan.note}</div> : null}
            {plan.highRiskReason ? (
              <div className="banner error">
                <AlertTriangle size={15} />
                <span>{plan.highRiskReason}</span>
              </div>
            ) : null}

            <ol className="uia-step-list">
              {plan.actions.map((step, i) => (
                <li key={step.id} className="uia-step-item">
                  <span className="uia-step-num">{i + 1}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{step.label}</strong>
                    {step.riskReason ? (
                      <div style={{ fontSize: 11, color: '#fbbf24' }}>{step.riskReason}</div>
                    ) : null}
                  </div>
                  <span
                    className={`chip ${step.risk === 'high' ? 'danger' : step.risk === 'medium' ? 'warning' : 'success'}`}
                  >
                    {step.risk}
                  </span>
                </li>
              ))}
            </ol>

            {needsFallback ? (
              <label className="uia-consent">
                <input
                  type="checkbox"
                  checked={approvedFallback}
                  onChange={(e) => setApprovedFallback(e.target.checked)}
                />
                <span>
                  I understand UI Automation controls are unavailable and approve screen-based clicking for this action.
                </span>
              </label>
            ) : null}

            {needsHighRisk ? (
              <label className="uia-consent danger">
                <input
                  type="checkbox"
                  checked={approvedRisk}
                  onChange={(e) => setApprovedRisk(e.target.checked)}
                />
                <span>
                  I confirm I want AmBala to perform this potentially sensitive action (sending, deleting/overwriting, or purchase).
                </span>
              </label>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={executing}
                onClick={() => setPlan(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`btn btn-sm ${needsHighRisk ? 'btn-danger' : 'btn-primary'}`}
                disabled={
                  executing ||
                  (needsFallback && !approvedFallback) ||
                  (needsHighRisk && !approvedRisk)
                }
                onClick={handleExecutePlan}
              >
                <Play size={13} />
                {executing ? 'Running...' : 'Approve & Run Actions'}
              </button>
            </div>
          </section>
        ) : null}

        {/* Inspected Controls */}
        {inspectResult?.ok ? (
          <section className="section-card">
            <button
              type="button"
              className="tool-card-header"
              style={{ padding: 0 }}
              onClick={() => setShowControls((v) => !v)}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                {showControls ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                Accessible Controls ({inspectResult.interactiveCount})
              </span>
              <span className="chip" style={{ marginLeft: 'auto' }}>
                {inspectResult.accessibilityAvailable ? 'UIA Ready' : 'No UIA Controls'}
              </span>
            </button>

            {showControls ? (
              <div className="uia-controls-list">
                {inspectResult.controls
                  .filter((c) => c.controlType !== 'Text')
                  .slice(0, 60)
                  .map((c, idx) => (
                    <div className="uia-control-row" key={`${c.automationId}-${idx}`}>
                      <span className="uia-ctrl-type">{c.controlType}</span>
                      <strong className="uia-ctrl-name">{c.name || c.automationId}</strong>
                      <span className="uia-ctrl-id">{c.patterns.join(', ')}</span>
                    </div>
                  ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Open Windows & Allowlist */}
        <section className="section-card">
          <div className="section-head">
            <div>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <AppWindow size={15} />
                Open Windows & Allowed Apps
              </h3>
              <p>AmBala can only inspect or control apps you explicitly allow.</p>
            </div>
            <button type="button" className="btn btn-xs" onClick={refreshWindows}>
              <RefreshCw size={12} /> Refresh
            </button>
          </div>

          <div className="folder-list">
            {windows.length === 0 ? (
              <div className="banner info">No visible desktop apps detected. Click Refresh.</div>
            ) : (
              windows.map((win) => {
                const allowed = isAllowed(win.processName);
                const selected = selectedTarget?.hwnd === win.hwnd || selectedTarget?.processName.toLowerCase() === win.processName.toLowerCase();
                return (
                  <div
                    className={`uia-win-item ${selected ? 'selected' : ''}`}
                    key={`${win.hwnd}-${win.processName}`}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {win.title}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b', fontFamily: 'var(--mono)' }}>
                        {win.processName}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                      {allowed ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            disabled={busy || executing}
                            onClick={() => handleInspect(win.processName, win.hwnd, win.title)}
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => handleRevoke(win.processName)}
                          >
                            Revoke
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => handleAllow(win.processName, win.title, win.hwnd)}
                        >
                          Allow
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
