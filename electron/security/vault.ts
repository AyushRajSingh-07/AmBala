import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { SecretKeyName, VaultStatus } from '../../shared/types';

interface EncryptedSecretFile {
  version: 1;
  encrypted: boolean;
  entries: Partial<Record<SecretKeyName, string>>;
  hints: Partial<Record<SecretKeyName, string>>;
}

const SECRET_KEYS: SecretKeyName[] = [
  'aiApiKey',
  'searchApiKey',
  'oauthClientSecret',
  'oauthAccessToken',
  'oauthRefreshToken',
];

export class SecretVault {
  private filePath: string;
  private cache: EncryptedSecretFile;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'ambala-secrets.json');
    this.cache = this.loadFromDisk();
  }

  private loadFromDisk(): EncryptedSecretFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { version: 1, encrypted: true, entries: {}, hints: {} };
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<EncryptedSecretFile>;
      return {
        version: 1,
        encrypted: Boolean(parsed.encrypted),
        entries: parsed.entries ?? {},
        hints: parsed.hints ?? {},
      };
    } catch {
      return { version: 1, encrypted: true, entries: {}, hints: {} };
    }
  }

  private saveToDisk(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  private isEncryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private makeHint(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length <= 4) {
      return '••••';
    }
    return `••••${trimmed.slice(-4)}`;
  }

  setSecret(key: SecretKeyName, value: string): VaultStatus {
    const clean = value.trim();
    if (!clean) {
      return this.clearSecret(key);
    }

    if (!this.isEncryptionAvailable()) {
      throw new Error(
        'OS credential encryption (Electron safeStorage / Windows DPAPI) is unavailable. Refusing to store secrets in plaintext.',
      );
    }

    const buf = safeStorage.encryptString(clean);
    this.cache.encrypted = true;
    this.cache.entries[key] = buf.toString('base64');
    this.cache.hints[key] = this.makeHint(clean);
    this.saveToDisk();
    return this.getStatus();
  }

  getSecret(key: SecretKeyName): string | null {
    const stored = this.cache.entries[key];
    if (!stored) return null;
    if (!this.isEncryptionAvailable()) {
      return null;
    }
    try {
      const buf = Buffer.from(stored, 'base64');
      return safeStorage.decryptString(buf);
    } catch {
      return null;
    }
  }

  clearSecret(key: SecretKeyName): VaultStatus {
    delete this.cache.entries[key];
    delete this.cache.hints[key];
    this.saveToDisk();
    return this.getStatus();
  }

  clearAll(): VaultStatus {
    this.cache = { version: 1, encrypted: true, entries: {}, hints: {} };
    this.saveToDisk();
    return this.getStatus();
  }

  getStatus(): VaultStatus {
    const available = this.isEncryptionAvailable();
    const secrets = {} as VaultStatus['secrets'];
    for (const key of SECRET_KEYS) {
      const configured = Boolean(this.cache.entries[key]);
      secrets[key] = configured
        ? { configured: true, hint: this.cache.hints[key] ?? '••••' }
        : { configured: false };
    }

    let backend = 'Unavailable';
    if (available) {
      if (process.platform === 'win32') {
        backend = 'Windows DPAPI (safeStorage)';
      } else if (process.platform === 'darwin') {
        backend = 'macOS Keychain (safeStorage)';
      } else {
        try {
          backend = safeStorage.getSelectedStorageBackend?.() ?? 'OS Keyring (safeStorage)';
        } catch {
          backend = 'OS Keyring (safeStorage)';
        }
      }
    }

    return {
      encryptionAvailable: available,
      encryptionBackend: backend,
      secrets,
    };
  }
}
