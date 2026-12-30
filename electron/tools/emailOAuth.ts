import { app, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { EmailDraft, EmailOAuthProvider, OAuthConnectResult } from '../../shared/types';
import type { SettingsStore } from '../config/store';
import type { SecretVault } from '../security/vault';

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/userinfo.email',
];

const MICROSOFT_SCOPES = [
  'offline_access',
  'User.Read',
  'Mail.Send',
  'Mail.ReadWrite',
];

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePKCE(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildMimeMessage(to: string[], cc: string[], subject: string, body: string): string {
  const lines = [
    `To: ${to.join(', ')}`,
    ...(cc.length > 0 ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(body, 'utf8').toString('base64'),
  ];
  return lines.join('\r\n');
}

export class EmailManager {
  private draftsPath: string;
  private drafts: EmailDraft[];
  private activeOAuthServer: http.Server | null = null;

  constructor(
    private readonly store: SettingsStore,
    private readonly vault: SecretVault,
  ) {
    this.draftsPath = path.join(app.getPath('userData'), 'ambala-drafts.json');
    this.drafts = this.loadDrafts();
  }

  private loadDrafts(): EmailDraft[] {
    try {
      if (!fs.existsSync(this.draftsPath)) return [];
      const raw = fs.readFileSync(this.draftsPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as EmailDraft[]) : [];
    } catch {
      return [];
    }
  }

  private saveDrafts(): void {
    fs.mkdirSync(path.dirname(this.draftsPath), { recursive: true });
    fs.writeFileSync(this.draftsPath, JSON.stringify(this.drafts, null, 2), 'utf8');
  }

  listDrafts(): EmailDraft[] {
    return [...this.drafts].sort((a, b) => b.createdAt - a.createdAt);
  }

  createDraft(input: {
    to: string[];
    cc?: string[];
    subject: string;
    body: string;
  }): EmailDraft {
    const cleanTo = input.to.map((s) => s.trim()).filter(Boolean);
    const cleanCc = (input.cc ?? []).map((s) => s.trim()).filter(Boolean);
    const draft: EmailDraft = {
      id: crypto.randomUUID(),
      to: cleanTo,
      cc: cleanCc,
      subject: input.subject.trim() || '(No subject)',
      body: input.body,
      createdAt: Date.now(),
      status: 'draft',
    };
    this.drafts.unshift(draft);
    this.saveDrafts();
    return draft;
  }

  getDraft(id: string): EmailDraft | undefined {
    return this.drafts.find((d) => d.id === id);
  }

  markDraftStatus(id: string, status: EmailDraft['status']): EmailDraft | undefined {
    const draft = this.drafts.find((d) => d.id === id);
    if (!draft) return undefined;
    draft.status = status;
    this.saveDrafts();
    return { ...draft };
  }

  updateDraft(
    id: string,
    override: { to: string[]; cc: string[]; subject: string; body: string },
  ): EmailDraft | undefined {
    const draft = this.drafts.find((d) => d.id === id);
    if (!draft) return undefined;
    draft.to = override.to.map((s) => s.trim()).filter(Boolean);
    draft.cc = override.cc.map((s) => s.trim()).filter(Boolean);
    draft.subject = override.subject;
    draft.body = override.body;
    this.saveDrafts();
    return { ...draft };
  }

  deleteDraft(id: string): EmailDraft[] {
    this.drafts = this.drafts.filter((d) => d.id !== id);
    this.saveDrafts();
    return this.listDrafts();
  }

  async connectOAuth(): Promise<OAuthConnectResult> {
    const settings = this.store.get();
    const { provider, clientId, redirectPort } = settings.emailOAuth;

    if (!clientId.trim()) {
      return {
        ok: false,
        error: 'Enter your OAuth Client ID in Settings → Email OAuth before connecting.',
      };
    }

    if (this.activeOAuthServer) {
      try {
        this.activeOAuthServer.close();
      } catch {
        // ignore
      }
      this.activeOAuthServer = null;
    }

    const redirectUri = `http://127.0.0.1:${redirectPort}/oauth/callback`;
    const state = base64Url(crypto.randomBytes(16));
    const pkce = generatePKCE();

    const authUrl = this.buildAuthUrl(provider, clientId.trim(), redirectUri, state, pkce.challenge);

    return new Promise<OAuthConnectResult>((resolve) => {
      let settled = false;
      const finish = (result: OAuthConnectResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (this.activeOAuthServer) {
          this.activeOAuthServer.close();
          this.activeOAuthServer = null;
        }
        resolve(result);
      };

      const server = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url ?? '/', redirectUri);
          if (reqUrl.pathname !== '/oauth/callback') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }

          const returnedError = reqUrl.searchParams.get('error');
          if (returnedError) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>AmBala OAuth Cancelled</h2><p>You can close this window.</p>');
            finish({ ok: false, error: `OAuth error: ${returnedError}` });
            return;
          }

          const code = reqUrl.searchParams.get('code');
          const returnedState = reqUrl.searchParams.get('state');

          if (!code || returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>AmBala OAuth Verification Failed</h2><p>State mismatch. Please retry.</p>');
            finish({ ok: false, error: 'OAuth state verification failed.' });
            return;
          }

          const tokenResult = await this.exchangeCode(
            provider,
            clientId.trim(),
            redirectUri,
            code,
            pkce.verifier,
          );

          this.vault.setSecret('oauthAccessToken', tokenResult.accessToken);
          if (tokenResult.refreshToken) {
            this.vault.setSecret('oauthRefreshToken', tokenResult.refreshToken);
          }

          const email = await this.fetchAccountEmail(provider, tokenResult.accessToken);
          this.store.update({
            emailOAuth: {
              ...this.store.get().emailOAuth,
              connectedEmail: email,
              tokenExpiresAt: Date.now() + tokenResult.expiresIn * 1000,
              scopes: provider === 'google' ? GOOGLE_SCOPES : MICROSOFT_SCOPES,
            },
          });

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body style="font-family:Segoe UI,sans-serif;background:#0f172a;color:#f1f5f9;padding:40px;text-align:center;">' +
              '<h2>AmBala Email Connected</h2>' +
              `<p>Signed in as <strong>${email.replace(/[<>&"]/g, '')}</strong>. You may close this browser tab.</p>` +
              '</body></html>',
          );
          finish({ ok: true, email });
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>AmBala OAuth Error</h2><p>Token exchange failed. Return to AmBala for details.</p>');
          finish({ ok: false, error: err instanceof Error ? err.message : 'OAuth exchange failed.' });
        }
      });

      server.on('error', (err) => {
        finish({
          ok: false,
          error: `Could not listen on 127.0.0.1:${redirectPort}: ${err.message}. Try another redirect port in Settings.`,
        });
      });

      const timer = setTimeout(() => {
        finish({ ok: false, error: 'OAuth sign-in timed out after 3 minutes.' });
      }, 180000);

      server.listen(redirectPort, '127.0.0.1', () => {
        this.activeOAuthServer = server;
        shell.openExternal(authUrl).catch((err) => {
          finish({ ok: false, error: `Could not open browser for OAuth: ${err.message}` });
        });
      });
    });
  }

  private buildAuthUrl(
    provider: EmailOAuthProvider,
    clientId: string,
    redirectUri: string,
    state: string,
    challenge: string,
  ): string {
    if (provider === 'google') {
      const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('scope', GOOGLE_SCOPES.join(' '));
      u.searchParams.set('access_type', 'offline');
      u.searchParams.set('prompt', 'consent');
      u.searchParams.set('state', state);
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      return u.toString();
    }

    const u = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    u.searchParams.set('client_id', clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', MICROSOFT_SCOPES.join(' '));
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  private async exchangeCode(
    provider: EmailOAuthProvider,
    clientId: string,
    redirectUri: string,
    code: string,
    verifier: string,
  ): Promise<{ accessToken: string; refreshToken?: string; expiresIn: number }> {
    const clientSecret = this.vault.getSecret('oauthClientSecret');
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    if (clientSecret) {
      body.set('client_secret', clientSecret);
    }

    const tokenUrl =
      provider === 'google'
        ? 'https://oauth2.googleapis.com/token'
        : 'https://login.microsoftonline.com/common/oauth2/v2.0/token';

    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OAuth token exchange failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new Error('OAuth server did not return an access token.');
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in ?? 3600,
    };
  }

  private async ensureValidAccessToken(): Promise<{ provider: EmailOAuthProvider; accessToken: string }> {
    const settings = this.store.get();
    const { provider, clientId, tokenExpiresAt } = settings.emailOAuth;
    let accessToken = this.vault.getSecret('oauthAccessToken');
    const refreshToken = this.vault.getSecret('oauthRefreshToken');

    const isExpiring = !tokenExpiresAt || Date.now() > tokenExpiresAt - 60_000;
    if ((!accessToken || isExpiring) && refreshToken && clientId) {
      const clientSecret = this.vault.getSecret('oauthClientSecret');
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      if (clientSecret) {
        body.set('client_secret', clientSecret);
      }
      const tokenUrl =
        provider === 'google'
          ? 'https://oauth2.googleapis.com/token'
          : 'https://login.microsoftonline.com/common/oauth2/v2.0/token';

      const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };
        if (data.access_token) {
          accessToken = data.access_token;
          this.vault.setSecret('oauthAccessToken', data.access_token);
          if (data.refresh_token) {
            this.vault.setSecret('oauthRefreshToken', data.refresh_token);
          }
          this.store.update({
            emailOAuth: {
              ...settings.emailOAuth,
              tokenExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
            },
          });
        }
      }
    }

    if (!accessToken) {
      throw new Error(
        'Email account is not connected via OAuth. Go to Settings → Email OAuth and connect Gmail or Outlook first.',
      );
    }

    return { provider, accessToken };
  }

  private async fetchAccountEmail(provider: EmailOAuthProvider, accessToken: string): Promise<string> {
    try {
      if (provider === 'google') {
        const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (res.ok) {
          const data = (await res.json()) as { email?: string };
          if (data.email) return data.email;
        }
      } else {
        const res = await fetch('https://graph.microsoft.com/v1.0/me', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (res.ok) {
          const data = (await res.json()) as { mail?: string; userPrincipalName?: string };
          if (data.mail || data.userPrincipalName) return data.mail || data.userPrincipalName || 'connected';
        }
      }
    } catch {
      // Non-fatal fallback
    }
    return provider === 'google' ? 'Gmail account' : 'Outlook account';
  }

  async sendEmail(input: {
    to: string[];
    cc?: string[];
    subject: string;
    body: string;
  }, signal?: AbortSignal): Promise<{ messageId: string; provider: EmailOAuthProvider }> {
    const cleanTo = input.to.map((s) => s.trim()).filter(Boolean);
    const cleanCc = (input.cc ?? []).map((s) => s.trim()).filter(Boolean);
    if (cleanTo.length === 0) {
      throw new Error('At least one recipient email address is required.');
    }

    const { provider, accessToken } = await this.ensureValidAccessToken();

    if (provider === 'google') {
      const mime = buildMimeMessage(cleanTo, cleanCc, input.subject, input.body);
      const raw = base64Url(Buffer.from(mime, 'utf8'));
      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
        signal,
      });
      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Gmail API send failed (HTTP ${res.status}): ${err.slice(0, 300)}`);
      }
      const data = (await res.json()) as { id?: string };
      return { messageId: data.id ?? 'sent', provider };
    }

    const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          subject: input.subject,
          body: {
            contentType: 'Text',
            content: input.body,
          },
          toRecipients: cleanTo.map((address) => ({ emailAddress: { address } })),
          ccRecipients: cleanCc.map((address) => ({ emailAddress: { address } })),
        },
        saveToSentItems: true,
      }),
      signal,
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Microsoft Graph sendMail failed (HTTP ${res.status}): ${err.slice(0, 300)}`);
    }
    return { messageId: `graph-${Date.now()}`, provider };
  }

  disconnect(): void {
    this.vault.clearSecret('oauthAccessToken');
    this.vault.clearSecret('oauthRefreshToken');
    this.store.update({
      emailOAuth: {
        ...this.store.get().emailOAuth,
        connectedEmail: undefined,
        tokenExpiresAt: undefined,
        scopes: undefined,
      },
    });
  }
}
