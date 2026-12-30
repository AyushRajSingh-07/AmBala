import React, { useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  Mail,
  ShieldAlert,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { ToolActivityEvent, ToolName } from '@shared/types';

interface Props {
  event: ToolActivityEvent;
}

const TOOL_ICON: Record<ToolName, React.ReactNode> = {
  web_search: <Globe size={14} />,
  open_app: <AppWindow size={14} />,
  draft_email: <Mail size={14} />,
  send_email: <Mail size={14} />,
  list_files: <FolderOpen size={14} />,
  read_file: <FileText size={14} />,
  write_file: <FileText size={14} />,
  delete_file: <Trash2 size={14} />,
  app_control: <AppWindow size={14} />,
  browser_navigate: <Globe size={14} />,
};

export const ToolActivityCard: React.FC<Props> = ({ event }) => {
  const [expanded, setExpanded] = useState(false);

  const statusBadge = () => {
    switch (event.status) {
      case 'running':
        return (
          <span className="chip accent">
            <Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} />
            Running
          </span>
        );
      case 'awaiting_approval':
        return (
          <span className="chip warning">
            <AlertTriangle size={11} />
            Needs Approval
          </span>
        );
      case 'completed':
        return (
          <span className="chip success">
            <CheckCircle2 size={11} />
            Done
          </span>
        );
      case 'denied':
        return (
          <span className="chip danger">
            <XCircle size={11} />
            Denied
          </span>
        );
      case 'stopped':
        return (
          <span className="chip warning">
            <Square size={10} />
            Stopped
          </span>
        );
      case 'error':
        return (
          <span className="chip danger">
            <XCircle size={11} />
            Error
          </span>
        );
    }
  };

  return (
    <div className="tool-card">
      <button
        type="button"
        className="tool-card-header"
        onClick={() => setExpanded((v) => !v)}
      >
        <span style={{ color: '#94a3b8', display: 'flex' }}>{TOOL_ICON[event.toolName]}</span>
        <span className="tool-card-title">{event.title}</span>
        <span className="tool-card-summary">{event.summary}</span>
        {event.untrustedSource ? (
          <span className="chip" title="External/document text isolated as untrusted data">
            <ShieldAlert size={11} />
            Untrusted Data
          </span>
        ) : null}
        {statusBadge()}
        <span style={{ color: '#64748b', display: 'flex' }}>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>

      {expanded && event.details ? (
        <div className="tool-card-body">
          {Object.entries(event.details).map(([k, v]) => (
            <div key={k}>
              <strong style={{ color: '#cbd5e1' }}>{k}:</strong>{' '}
              {Array.isArray(v) ? v.join(', ') : String(v)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};
