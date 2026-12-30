import { shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface DiscoveredApp {
  name: string;
  targetPath: string;
  source: 'start-menu' | 'builtin';
}

const BLOCKED_SHELL_NAMES = new Set([
  'cmd',
  'cmd.exe',
  'command prompt',
  'powershell',
  'powershell.exe',
  'windows powershell',
  'pwsh',
  'pwsh.exe',
  'wt',
  'windows terminal',
  'terminal',
  'bash',
  'wsl',
  'wscript',
  'cscript',
  'mshta',
  'rundll32',
  'regedit',
  'registry editor',
  'taskkill',
]);

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/\.(lnk|exe|url)$/i, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function walkShortcuts(dir: string, depth: number, out: DiscoveredApp[]): void {
  if (depth > 4 || !fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkShortcuts(full, depth + 1, out);
    } else if (entry.isFile() && /\.lnk$/i.test(entry.name)) {
      const displayName = entry.name.replace(/\.lnk$/i, '');
      const norm = normalizeName(displayName);
      if (
        norm.includes('uninstall') ||
        norm.includes('readme') ||
        norm.includes('help') ||
        norm.includes('license')
      ) {
        continue;
      }
      out.push({
        name: displayName,
        targetPath: full,
        source: 'start-menu',
      });
    }
  }
}

function getWindowsBuiltinApps(): DiscoveredApp[] {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const sys32 = path.join(sysRoot, 'System32');
  const candidates: Array<{ name: string; targetPath: string }> = [
    { name: 'Notepad', targetPath: path.join(sys32, 'notepad.exe') },
    { name: 'Calculator', targetPath: path.join(sys32, 'calc.exe') },
    { name: 'Paint', targetPath: path.join(sys32, 'mspaint.exe') },
    { name: 'File Explorer', targetPath: path.join(sysRoot, 'explorer.exe') },
    { name: 'Task Manager', targetPath: path.join(sys32, 'Taskmgr.exe') },
    { name: 'Snipping Tool', targetPath: path.join(sys32, 'SnippingTool.exe') },
    { name: 'Settings', targetPath: 'ms-settings:' },
  ];

  return candidates
    .filter((item) => item.targetPath.startsWith('ms-') || fs.existsSync(item.targetPath))
    .map((item) => ({ ...item, source: 'builtin' as const }));
}

export function discoverInstalledApps(): DiscoveredApp[] {
  if (process.platform !== 'win32') {
    return [];
  }

  const apps: DiscoveredApp[] = [...getWindowsBuiltinApps()];
  const startMenuDirs = [
    process.env.ProgramData
      ? path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : '',
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : '',
  ].filter(Boolean);

  for (const dir of startMenuDirs) {
    walkShortcuts(dir, 0, apps);
  }

  // Deduplicate by normalized name, preferring builtin for standard names
  const seen = new Set<string>();
  const unique: DiscoveredApp[] = [];
  for (const item of apps) {
    const key = normalizeName(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

const APP_ALIASES: Record<string, string[]> = {
  chrome: ['google chrome'],
  edge: ['microsoft edge'],
  vscode: ['visual studio code'],
  'vs code': ['visual studio code'],
  code: ['visual studio code'],
  word: ['microsoft word', 'word'],
  excel: ['microsoft excel', 'excel'],
  powerpoint: ['microsoft powerpoint', 'powerpoint'],
  outlook: ['microsoft outlook', 'outlook'],
  explorer: ['file explorer'],
  calc: ['calculator'],
  photos: ['microsoft photos', 'photos'],
};

export function resolveInstalledApp(requestedName: string): DiscoveredApp {
  const clean = requestedName.trim();
  if (!clean) {
    throw new Error('Application name cannot be empty.');
  }

  const norm = normalizeName(clean);
  if (BLOCKED_SHELL_NAMES.has(norm) || BLOCKED_SHELL_NAMES.has(clean.toLowerCase())) {
    throw new Error(
      `Security policy: "${clean}" is a command interpreter or privileged system tool and cannot be launched by AmBala.`,
    );
  }

  // Never allow path arguments or command flags
  if (/[\\/:*?"><|;&]/.test(clean) && !clean.toLowerCase().startsWith('ms-')) {
    throw new Error(
      `Invalid application name "${clean}". Provide only the installed app's display name (no paths or shell arguments).`,
    );
  }

  const installed = discoverInstalledApps();
  if (installed.length === 0) {
    throw new Error('Installed Windows application lookup is only available on Windows.');
  }

  const searchTerms = [norm, ...(APP_ALIASES[norm] ?? [])];

  // Exact normalized match
  for (const term of searchTerms) {
    const exact = installed.find((a) => normalizeName(a.name) === term);
    if (exact) return exact;
  }

  // Prefix / word-boundary match
  for (const term of searchTerms) {
    const partial = installed.find((a) => {
      const an = normalizeName(a.name);
      return an.startsWith(term) || an.split(' ').includes(term);
    });
    if (partial) return partial;
  }

  // Substring match
  for (const term of searchTerms) {
    if (term.length >= 3) {
      const sub = installed.find((a) => normalizeName(a.name).includes(term));
      if (sub) return sub;
    }
  }

  throw new Error(
    `Could not find an installed Windows application matching "${clean}". Check the exact Start Menu name.`,
  );
}

/**
 * Safely opens a pre-resolved Start Menu shortcut (.lnk), Windows built-in app,
 * or ms-settings: URI via Electron's shell API. Never invokes cmd/powershell.
 */
export async function launchResolvedApp(appEntry: DiscoveredApp): Promise<void> {
  if (appEntry.targetPath === 'ms-settings:') {
    await shell.openExternal('ms-settings:');
    return;
  }
  const errorMessage = await shell.openPath(appEntry.targetPath);
  if (errorMessage) {
    throw new Error(`Windows could not open "${appEntry.name}": ${errorMessage}`);
  }
}
