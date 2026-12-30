import fs from 'node:fs';
import path from 'node:path';
import type { PermissionManager } from '../security/permissions';
import { wrapUntrustedContent } from '../security/promptDefense';

const MAX_READ_BYTES = 256 * 1024;
const MAX_LIST_ENTRIES = 120;

export function listAllowedFiles(
  permissions: PermissionManager,
  folderPath?: string,
): { folder: string; entries: Array<{ name: string; path: string; type: 'file' | 'directory'; size?: number }> } {
  const allowed = permissions.getAllowedFolders();
  if (allowed.length === 0) {
    throw new Error('No folders are currently allowed. Add a folder in Settings → Allowed Folders.');
  }

  const target = folderPath ? permissions.resolveAllowedPath(folderPath) : permissions.resolveAllowedPath(allowed[0]);
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) {
    throw new Error(`"${target}" is not a directory.`);
  }

  const dirents = fs.readdirSync(target, { withFileTypes: true }).slice(0, MAX_LIST_ENTRIES);
  const entries = dirents.map((d) => {
    const full = path.join(target, d.name);
    let size: number | undefined;
    if (d.isFile()) {
      try {
        size = fs.statSync(full).size;
      } catch {
        size = undefined;
      }
    }
    return {
      name: d.name,
      path: full,
      type: d.isDirectory() ? ('directory' as const) : ('file' as const),
      size,
    };
  });

  return { folder: target, entries };
}

export function readAllowedFile(
  permissions: PermissionManager,
  filePath: string,
): { path: string; bytes: number; wrappedForModel: string; injectionFlagged: boolean } {
  const resolved = permissions.resolveAllowedPath(filePath);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`"${resolved}" is not a readable file.`);
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(
      `File "${path.basename(resolved)}" is ${(stat.size / 1024).toFixed(1)} KB, exceeding the 256 KB safety read limit.`,
    );
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const { wrapped, flagged } = wrapUntrustedContent(`local_file:${resolved}`, content, 16000);
  return {
    path: resolved,
    bytes: stat.size,
    wrappedForModel: wrapped,
    injectionFlagged: flagged,
  };
}

export function inspectWriteTarget(
  permissions: PermissionManager,
  filePath: string,
  content: string,
): { resolvedPath: string; action: 'create' | 'overwrite'; existingBytes?: number; newBytes: number } {
  const resolvedPath = permissions.resolveAllowedPath(filePath);
  const exists = fs.existsSync(resolvedPath);
  let existingBytes: number | undefined;
  if (exists) {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      throw new Error(`Cannot overwrite directory "${resolvedPath}".`);
    }
    existingBytes = stat.size;
  }
  return {
    resolvedPath,
    action: exists ? 'overwrite' : 'create',
    existingBytes,
    newBytes: Buffer.byteLength(content, 'utf8'),
  };
}

export function writeAllowedFile(resolvedPath: string, content: string): void {
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  fs.writeFileSync(resolvedPath, content, 'utf8');
}

export function inspectDeleteTarget(
  permissions: PermissionManager,
  filePath: string,
): { resolvedPath: string; bytes: number } {
  const resolvedPath = permissions.resolveAllowedPath(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File "${resolvedPath}" does not exist.`);
  }
  const stat = fs.statSync(resolvedPath);
  if (stat.isDirectory()) {
    throw new Error('Deleting entire directories is blocked for safety. Delete individual files instead.');
  }
  return { resolvedPath, bytes: stat.size };
}

export function deleteAllowedFile(resolvedPath: string): void {
  fs.unlinkSync(resolvedPath);
}
