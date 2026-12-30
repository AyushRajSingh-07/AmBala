import React, { useEffect, useState } from 'react';
import { AlertTriangle, AppWindow, FileWarning, Globe, Mail, ShieldCheck, Trash2 } from 'lucide-react';
import type { ConfirmationDecision, ConfirmationRequest } from '@shared/types';

interface Props {
  request: ConfirmationRequest;
  onRespond: (decision: ConfirmationDecision) => void;
}

export const ConfirmationModal: React.FC<Props> = ({ request, onRespond }) => {
  const [toText, setToText] = useState(request.email?.to.join(', ') ?? '');
  const [ccText, setCcText] = useState(request.email?.cc.join(', ') ?? '');
  const [subject, setSubject] = useState(request.email?.subject ?? '');
  const [body, setBody] = useState(request.email?.body ?? '');

  useEffect(() => {
    setToText(request.email?.to.join(', ') ?? '');
    setCcText(request.email?.cc.join(', ') ?? '');
    setSubject(request.email?.subject ?? '');
    setBody(request.email?.body ?? '');
  }, [request]);

  const handleApprove = () => {
    if (request.kind === 'send_email') {
      const to = toText
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const cc = ccText
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean);
      onRespond({
        id: request.id,
        approved: true,
        emailOverride: { to, cc, subject, body },
      });
      return;
    }
    onRespond({ id: request.id, approved: true });
  };

  const renderIcon = () => {
    switch (request.kind) {
      case 'send_email':
        return <Mail size={20} color="#fb7185" />;
      case 'open_app':
        return <AppWindow size={20} color="#fbbf24" />;
      case 'ui_automation':
        return <AppWindow size={20} color="#38bdf8" />;
      case 'browser_navigate':
        return <Globe size={20} color="#38bdf8" />;
      case 'delete_file':
        return <Trash2 size={20} color="#fb7185" />;
      case 'write_file':
        return <FileWarning size={20} color="#fbbf24" />;
    }
  };

  const approveLabel = () => {
    switch (request.kind) {
      case 'send_email':
        return 'Approve & Send Email';
      case 'open_app':
        return 'Approve & Open App';
      case 'ui_automation':
        return request.uia?.needsAllowApp
          ? 'Allow App & Run Actions'
          : 'Approve & Run Actions';
      case 'browser_navigate':
        return `Open in ${request.browser?.browserName || 'Browser'}`;
      case 'delete_file':
        return 'Approve & Delete File';
      case 'write_file':
        return request.file?.action === 'overwrite'
          ? 'Approve & Overwrite File'
          : 'Approve & Create File';
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="modal-card">
        <div className={`modal-header ${request.riskLevel}`}>
          <div style={{ marginTop: 2 }}>{renderIcon()}</div>
          <div>
            <h3 id="confirm-title">{request.title}</h3>
            <p>{request.description}</p>
          </div>
        </div>

        <div className="modal-body">
          {request.kind === 'send_email' && request.email ? (
            <>
              <div className="banner info">
                <ShieldCheck size={15} />
                <span>
                  Review and optionally edit the recipient, subject, and complete message before sending via OAuth.
                </span>
              </div>
              <div className="field">
                <label>To (comma-separated)</label>
                <input
                  className="input"
                  value={toText}
                  onChange={(e) => setToText(e.target.value)}
                  placeholder="recipient@example.com"
                />
              </div>
              <div className="field">
                <label>CC (optional)</label>
                <input
                  className="input"
                  value={ccText}
                  onChange={(e) => setCcText(e.target.value)}
                  placeholder="cc@example.com"
                />
              </div>
              <div className="field">
                <label>Subject</label>
                <input
                  className="input"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Full Message Body</label>
                <textarea
                  className="textarea"
                  rows={8}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </div>
            </>
          ) : null}

          {request.kind === 'open_app' && request.app ? (
            <div className="preview-box">
              Requested name : {request.app.requestedName}
              {'\n'}Resolved app   : {request.app.resolvedName}
              {'\n'}Target path    : {request.app.targetPath}
            </div>
          ) : null}

          {request.kind === 'browser_navigate' && request.browser ? (
            <>
              <div className="banner info">
                <ShieldCheck size={15} />
                <span>
                  Read-only navigation. AmBala opens this exact URL directly and never submits forms or messages.
                </span>
              </div>
              <div className="preview-box">
                Browser : {request.browser.browserName}
                {'\n'}Website : {request.browser.siteName}
                {'\n'}URL     : {request.browser.url}
                {request.browser.query ? `\nSearch  : ${request.browser.query}` : ''}
              </div>
            </>
          ) : null}

          {request.kind === 'ui_automation' && request.uia ? (
            <>
              <div className="banner info">
                <ShieldCheck size={15} />
                <span>
                  {request.uia.mode === 'screen_click_fallback'
                    ? 'Fallback: screen-based clicking (UI Automation unavailable).'
                    : 'Windows UI Automation · Controls activated by accessible name (no keyboard simulation).'}
                </span>
              </div>
              <div className="preview-box">
                Target app : {request.uia.targetTitle} ({request.uia.targetProcess})
                {'\n'}Command    : {request.uia.command}
                {request.uia.needsAllowApp ? '\nPermission : Will add app to Allowed UI Apps' : ''}
              </div>
              {request.uia.note ? (
                <div className="banner error">
                  <AlertTriangle size={15} />
                  <span>{request.uia.note}</span>
                </div>
              ) : null}
              <ol className="uia-step-list">
                {request.uia.steps.map((step, i) => (
                  <li key={`${step.label}-${i}`} className="uia-step-item">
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
            </>
          ) : null}

          {(request.kind === 'write_file' || request.kind === 'delete_file') && request.file ? (
            <>
              <div className="preview-box">
                Action        : {request.file.action.toUpperCase()}
                {'\n'}Path          : {request.file.path}
                {typeof request.file.existingBytes === 'number'
                  ? `\nExisting size : ${request.file.existingBytes} bytes`
                  : ''}
                {typeof request.file.bytes === 'number'
                  ? `\nNew size      : ${request.file.bytes} bytes`
                  : ''}
              </div>
              {request.file.preview ? (
                <div className="field">
                  <label>Content preview (first 1,200 characters)</label>
                  <div className="preview-box">{request.file.preview}</div>
                </div>
              ) : null}
              {request.file.action === 'delete' || request.file.action === 'overwrite' ? (
                <div className="banner error">
                  <AlertTriangle size={15} />
                  <span>
                    {request.file.action === 'delete'
                      ? 'Deleting a file removes it from disk and cannot be undone by AmBala.'
                      : 'Overwriting replaces the existing file contents.'}
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            onClick={() => onRespond({ id: request.id, approved: false })}
          >
            Cancel
          </button>
          <button
            type="button"
            className={request.riskLevel === 'high' ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={handleApprove}
            disabled={request.kind === 'send_email' && !toText.trim()}
          >
            {approveLabel()}
          </button>
        </div>
      </div>
    </div>
  );
};
