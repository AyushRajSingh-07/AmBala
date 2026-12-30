import React, { useState } from 'react';
import { KeyRound, Lock, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import type { AppSettings, VaultStatus } from '@shared/types';

interface Props {
  settings: AppSettings;
  vault: VaultStatus;
  configPath: string;
  onRevokeAll: () => Promise<void>;
  onClearAllSecrets: () => Promise<void>;
}

export const PrivacyView: React.FC<Props> = ({
  settings,
  vault,
  configPath,
  onRevokeAll,
  onClearAllSecrets,
}) => {
  const [notice, setNotice] = useState<string | null>(null);

  const handleRevoke = async () => {
    await onRevokeAll();
    setNotice('All folder permissions, tool permissions, and email OAuth tokens have been revoked.');
  };

  const handleClearSecrets = async () => {
    await onClearAllSecrets();
    setNotice('All stored API keys and OAuth secrets were permanently deleted from the encrypted vault.');
  };

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="section-card">
          <div className="section-head">
            <div>
              <h3>Privacy & Security Model</h3>
              <p>How AmBala protects your credentials, files, email account, and prompts.</p>
            </div>
            <span className={`chip ${vault.encryptionAvailable ? 'success' : 'danger'}`}>
              <Lock size={11} />
              {vault.encryptionBackend}
            </span>
          </div>

          {notice ? <div className="banner success">{notice}</div> : null}

          <div className="form-grid">
            <div className="perm-item" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <KeyRound size={14} color="#818cf8" /> Secret Storage (No Hard-Coded Keys)
              </strong>
              <span>
                API keys, OAuth client secrets, and OAuth tokens are encrypted at rest with OS-backed encryption (Windows DPAPI via Electron safeStorage). Decrypted keys stay strictly inside the main process and are never sent to the UI renderer.
              </span>
            </div>

            <div className="perm-item" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={14} color="#34d399" /> Explicit Folder Containment
              </strong>
              <span>
                AmBala starts with access to zero folders. File tools only work inside folders you explicitly pick via the native Windows folder dialog. Paths are verified with realpath resolution to block traversal and symlink escapes.
              </span>
            </div>

            <div className="perm-item" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlert size={14} color="#fbbf24" /> Untrusted Content Isolation
              </strong>
              <span>
                Text returned from web searches or read from local documents is treated as untrusted data. AmBala strips control tokens, flags prompt-injection phrasing, and encloses it inside strict boundary tags that cannot change assistant instructions or permissions.
              </span>
            </div>

            <div className="perm-item" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Lock size={14} color="#38bdf8" /> No Arbitrary Shell Execution
              </strong>
              <span>
                AmBala does not provide a bash, cmd, or PowerShell execution tool. Opening apps uses Windows Start Menu shortcut discovery + Windows Shell API with explicit confirmation, and blocks command interpreters.
              </span>
            </div>
          </div>
        </div>

        <div className="section-card">
          <div className="section-head">
            <div>
              <h3>What Data Leaves Your PC?</h3>
              <p>AmBala has no telemetry, no analytics, and no AmBala backend server.</p>
            </div>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, color: '#cbd5e1', display: 'grid', gap: 6, fontSize: 13 }}>
            <li>
              <strong>Your configured AI provider ({settings.aiProvider}):</strong> receives your chat messages, tool schemas, and any tool outputs needed to answer your request (with untrusted web/file text wrapped in safety boundaries).
            </li>
            <li>
              <strong>Web search ({settings.searchProvider}):</strong> only receives the search query when you or the assistant invoke the Web Search tool.
            </li>
            <li>
              <strong>Voice input:</strong> when using Whisper transcription, recorded push-to-talk audio is sent directly to your configured OpenAI/Custom endpoint using your stored API key. Recognized transcripts are always shown for your review before running.
            </li>
            <li>
              <strong>Email OAuth ({settings.emailOAuth.provider}):</strong> uses OAuth 2.0 PKCE directly between your PC and Google/Microsoft. AmBala never sees or stores your email password, and never sends an email without your explicit approval showing recipient, subject, and full body.
            </li>
          </ul>
          <div style={{ fontSize: 11, color: '#64748b', fontFamily: 'var(--mono)' }}>
            Local settings file: {configPath}
          </div>
        </div>

        <div className="section-card">
          <div className="section-head">
            <div>
              <h3>Emergency Permission Controls</h3>
              <p>Instantly revoke access granted to AmBala or wipe all encrypted secrets.</p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-danger" onClick={handleRevoke}>
              <ShieldAlert size={15} />
              Revoke All Permissions & Disconnect OAuth
            </button>
            <button type="button" className="btn btn-danger" onClick={handleClearSecrets}>
              <Trash2 size={15} />
              Delete All Stored Secrets
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
