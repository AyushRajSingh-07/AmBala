import React, { useState } from 'react';
import { Mail, Send, Trash2 } from 'lucide-react';
import type { EmailDraft } from '@shared/types';

interface Props {
  drafts: EmailDraft[];
  oauthConnected: boolean;
  sendPermissionEnabled: boolean;
  onRefresh: () => void;
  onGoSettings: () => void;
}

export const DraftsView: React.FC<Props> = ({
  drafts,
  oauthConnected,
  sendPermissionEnabled,
  onRefresh,
  onGoSettings,
}) => {
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSend = async (draftId: string) => {
    setNotice(null);
    setBusyId(draftId);
    try {
      const res = await window.ambala.sendDraft(draftId);
      if (res.ok) {
        setNotice({ kind: 'success', text: 'Email approved and sent via OAuth.' });
      } else {
        setNotice({ kind: 'error', text: res.error || 'Email was not sent.' });
      }
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (draftId: string) => {
    await window.ambala.deleteDraft(draftId);
    onRefresh();
  };

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="section-card">
          <div className="section-head">
            <div>
              <h3>Email Drafts</h3>
              <p>
                Drafts created by AmBala are saved locally and never sent automatically. Clicking Send opens the full approval dialog.
              </p>
            </div>
            {!oauthConnected || !sendPermissionEnabled ? (
              <button type="button" className="btn btn-sm" onClick={onGoSettings}>
                Configure OAuth / Send Permission
              </button>
            ) : null}
          </div>

          {!oauthConnected ? (
            <div className="banner info">
              <span>
                Email OAuth is not connected yet. You can still inspect drafts here, then connect Gmail or Outlook in Settings to send.
              </span>
            </div>
          ) : null}

          {notice ? <div className={`banner ${notice.kind}`}>{notice.text}</div> : null}
        </div>

        {drafts.length === 0 ? (
          <div className="section-card" style={{ textAlign: 'center', padding: 36, color: '#94a3b8' }}>
            <Mail size={28} style={{ margin: '0 auto 10px', opacity: 0.6 }} />
            <div>No email drafts yet. Ask AmBala in Chat to draft an email.</div>
          </div>
        ) : (
          drafts.map((draft) => (
            <div className="draft-card" key={draft.id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <strong>{draft.subject}</strong>
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    To: {draft.to.join(', ')}
                    {draft.cc.length > 0 ? ` · CC: ${draft.cc.join(', ')}` : ''}
                  </div>
                </div>
                <span className={`chip ${draft.status === 'sent' ? 'success' : 'accent'}`}>
                  {draft.status === 'sent' ? 'Sent' : 'Draft'}
                </span>
              </div>

              <div className="draft-body-preview">{draft.body}</div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: '#64748b' }}>
                  {new Date(draft.createdAt).toLocaleString()}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => handleDelete(draft.id)}
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                  {draft.status === 'draft' ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busyId === draft.id}
                      onClick={() => handleSend(draft.id)}
                    >
                      <Send size={13} />
                      Review & Send
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
