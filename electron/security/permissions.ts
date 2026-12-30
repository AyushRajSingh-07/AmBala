import fs from 'node:fs';
import path from 'node:path';
import type { ToolName } from '../../shared/types';
import type { SettingsStore } from '../config/store';

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getRealPathSafe(targetPath: string): string {
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(targetPath) : fs.realpathSync(targetPath);
  } catch {
    // If file does not yet exist (e.g., creating a new file), resolve the closest existing parent
    const parent = path.dirname(targetPath);
    if (parent === targetPath) {
      return path.resolve(targetPath);
    }
    return path.join(getRealPathSafe(parent), path.basename(targetPath));
  }
}

export class PermissionManager {
  constructor(private readonly store: SettingsStore) {}

  isToolEnabled(tool: ToolName): boolean {
    const settings = this.store.get();
    return Boolean(settings.toolPermissions[tool]);
  }

  assertToolEnabled(tool: ToolName): void {
    if (!this.isToolEnabled(tool)) {
      throw new Error(
        `Permission denied: the "${tool}" tool is currently disabled. Enable it in Settings → Permissions to allow this action.`,
      );
    }
  }

  getAllowedFolders(): string[] {
    return this.store.get().allowedFolders;
  }

  /**
   * Verifies that targetPath is inside one of the explicitly selected folders,
   * using realpath resolution to defend against symlink/junction traversal and `..` escapes.
   */
  resolveAllowedPath(targetPath: string): string {
    const allowed = this.getAllowedFolders();
    if (allowed.length === 0) {
      throw new Error(
        'No folders have been granted access yet. Add an allowed folder in Settings → Allowed Folders first.',
      );
    }
    if (!targetPath || typeof targetPath !== 'string') {
      throw new Error('A valid file or folder path is required.');
    }

    const candidateResolved = path.resolve(targetPath);
    const candidateReal = normalizeForComparison(getRealPathSafe(candidateResolved));

    for (const folder of allowed) {
      if (!fs.existsSync(folder)) {
        continue;
      }
      const folderReal = normalizeForComparison(getRealPathSafe(folder));
      const relative = path.relative(folderReal, candidateReal);
      const isInside =
        relative === '' ||
        (!relative.startsWith('..') && !path.isAbsolute(relative));
      if (isInside) {
        return getRealPathSafe(candidateResolved);
      }
    }

    throw new Error(
      `Access denied: "${targetPath}" is outside your explicitly allowed folders.`,
    );
  }
}
