import { shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SearchProviderId } from '../../shared/types';

export interface SearchOrNavIntent {
  mode: 'web_search' | 'browser_navigate';
  browser: 'edge' | 'default';
  siteName: string;
  url?: string;
  query?: string;
}

/**
 * Legacy type alias kept for callers checking browser navigation directly.
 */
export interface BrowserNavIntent {
  browser: 'edge' | 'default';
  siteName: string;
  url: string;
  query?: string;
}

interface SiteSearchRule {
  aliases: string[];
  displayName: string;
  homeUrl: string;
  searchUrl: (query: string) => string;
}

// Optional site-specific search templates ONLY when the user explicitly asks
// to search inside a named site WITH a query ("search YouTube for lo-fi music").
// General queries like "search Wikipedia" or "search weather in Delhi" ALWAYS
// use the user's configured search provider from Settings.
const EXPLICIT_SITE_SEARCH_RULES: SiteSearchRule[] = [
  {
    aliases: ['youtube', 'you tube', 'yt'],
    displayName: 'YouTube',
    homeUrl: 'https://www.youtube.com',
    searchUrl: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['google'],
    displayName: 'Google',
    homeUrl: 'https://www.google.com',
    searchUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['bing'],
    displayName: 'Bing',
    homeUrl: 'https://www.bing.com',
    searchUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['duckduckgo', 'ddg'],
    displayName: 'DuckDuckGo',
    homeUrl: 'https://duckduckgo.com',
    searchUrl: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['brave'],
    displayName: 'Brave Search',
    homeUrl: 'https://search.brave.com',
    searchUrl: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['github'],
    displayName: 'GitHub',
    homeUrl: 'https://github.com',
    searchUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['reddit'],
    displayName: 'Reddit',
    homeUrl: 'https://www.reddit.com',
    searchUrl: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['amazon'],
    displayName: 'Amazon',
    homeUrl: 'https://www.amazon.com',
    searchUrl: (q) => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['stackoverflow', 'stack overflow'],
    displayName: 'Stack Overflow',
    homeUrl: 'https://stackoverflow.com',
    searchUrl: (q) => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    aliases: ['maps', 'google maps'],
    displayName: 'Google Maps',
    homeUrl: 'https://maps.google.com',
    searchUrl: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  },
];

function findSiteRule(name: string): SiteSearchRule | undefined {
  const norm = name.trim().toLowerCase().replace(/[.!?]+$/, '');
  return EXPLICIT_SITE_SEARCH_RULES.find((s) => s.aliases.includes(norm));
}

function cleanQuery(raw: string): string {
  return raw
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

function looksLikeDomain(value: string): boolean {
  const clean = value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(clean);
}

/**
 * Validates that a URL is a normal http:// or https:// web URL.
 * Rejects file:, javascript:, edge:, chrome:, data:, and invalid hosts.
 */
export function validateSafeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty.');
  }
  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (schemeMatch && schemeMatch[1].toLowerCase() !== 'http' && schemeMatch[1].toLowerCase() !== 'https') {
    throw new Error(
      `Blocked URL protocol "${schemeMatch[1]}:". Only http:// and https:// websites are allowed.`,
    );
  }
  const withScheme = schemeMatch ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Blocked URL protocol "${parsed.protocol}". Only http:// and https:// websites are allowed.`);
  }
  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    throw new Error(`Invalid website host: "${parsed.hostname}".`);
  }
  const s = parsed.toString();
  if (/^https?:\/\/[^/]+\/$/.test(s) && !withScheme.endsWith('/')) {
    return s.slice(0, -1);
  }
  return s;
}

/**
 * Builds a safely URL-encoded search results page URL using the user's
 * configured search provider from Settings.
 */
export function buildSearchResultsUrl(
  provider: SearchProviderId,
  query: string,
): { siteName: string; url: string } {
  const q = cleanQuery(query);
  if (!q) {
    throw new Error('Search query cannot be empty.');
  }
  const encoded = encodeURIComponent(q);
  switch (provider) {
    case 'brave':
      return {
        siteName: 'Brave Search',
        url: validateSafeHttpUrl(`https://search.brave.com/search?q=${encoded}`),
      };
    case 'tavily':
      // Tavily is an API-only engine; DuckDuckGo provides the user-facing browser results page
      return {
        siteName: 'Web Search (DuckDuckGo)',
        url: validateSafeHttpUrl(`https://duckduckgo.com/?q=${encoded}`),
      };
    case 'duckduckgo':
    default:
      return {
        siteName: 'DuckDuckGo Search',
        url: validateSafeHttpUrl(`https://duckduckgo.com/?q=${encoded}`),
      };
  }
}

/**
 * Returns true if the phrase refers to local files/folders/emails rather than web search.
 */
function isLocalResourceQuery(text: string): boolean {
  return /\b(my\s+files?|allowed\s+folder|local\s+file|in\s+my\s+folder|in\s+folder|my\s+emails?|my\s+drafts?|inbox|calculator|notepad)\b/i.test(
    text,
  );
}

/**
 * Generic search & browser navigation parser that works for ANY query X
 * without hard-coding specific sites like Wikipedia or YouTube.
 *
 * Rules:
 * - Direct URL/domain navigation ("open Edge and go to github.com") -> browser_navigate
 * - Explicit "search <site> for <query>" ("open Edge and search YouTube for cats") -> browser_navigate to site's search page
 * - Any generic search mentioning Edge / browser / "open the search":
 *     "open Edge and search weather in Delhi" -> browser_navigate using configured Settings searchProvider
 *     "search for Wikipedia and open in Edge" -> browser_navigate using configured Settings searchProvider
 * - Any generic search without Edge:
 *     "search for Wikipedia", "look up weather in Delhi", "find Node.js docs" -> web_search tool
 */
export function detectSearchOrNavCommand(
  userText: string,
  configuredProvider: SearchProviderId = 'duckduckgo',
): SearchOrNavIntent | null {
  const raw = userText.trim();
  if (!raw || isLocalResourceQuery(raw)) return null;

  const mentionsEdge = /\b(microsoft\s+edge|edge)\b/i.test(raw);
  const mentionsOpenBrowser =
    mentionsEdge ||
    /\b(open\s+(?:the\s+|this\s+)?search|open\s+it\s+in|open\s+in\s+(?:the\s+)?browser|in\s+(?:my\s+|the\s+)?browser)\b/i.test(
      raw,
    );
  const browser: 'edge' | 'default' = mentionsEdge ? 'edge' : 'default';

  // 1. Explicit "open Edge and go to <URL/domain>"
  const edgeDirectUrl = raw.match(
    /^(?:please\s+)?(?:open|launch|start|use)\s+(?:microsoft\s+)?edge\s+(?:and|then|to|,)\s+(?:go\s+to|navigate\s+to|visit|open|browse|load)\s+(.+)$/i,
  );
  if (edgeDirectUrl) {
    const target = cleanQuery(edgeDirectUrl[1]);
    if (/^https?:\/\//i.test(target) || looksLikeDomain(target)) {
      const safe = validateSafeHttpUrl(target);
      const hostname = new URL(safe).hostname.replace(/^www\./i, '');
      return {
        mode: 'browser_navigate',
        browser: 'edge',
        siteName: hostname,
        url: safe,
      };
    }
  }

  // 2. Explicit site-specific search WITH query ("open Edge and search YouTube for lo-fi music")
  const explicitSiteSearch =
    raw.match(
      /^(?:please\s+)?(?:(?:open|launch|start|use)\s+(?:microsoft\s+)?edge\s+(?:and|then|to|,)\s+)?(?:search|look\s*up|find)\s+(?:on\s+)?([a-z0-9 ._-]+?)\s+(?:for|about)\s+(.+?)(?:\s+(?:in|on|using)\s+(?:microsoft\s+)?edge)?[.!?]*$/i,
    );
  if (explicitSiteSearch) {
    const site = findSiteRule(explicitSiteSearch[1]);
    const query = cleanQuery(explicitSiteSearch[2]);
    if (site && query) {
      return {
        mode: 'browser_navigate',
        browser,
        siteName: site.displayName,
        url: validateSafeHttpUrl(site.searchUrl(query)),
        query,
      };
    }
  }

  // 3. Explicit "open Edge and search <query> on <site>"
  const queryOnSite = raw.match(
    /^(?:please\s+)?(?:(?:open|launch|start|use)\s+(?:microsoft\s+)?edge\s+(?:and|then|to|,)\s+)?(?:search|look\s*up|find)\s+(?:for\s+)?(.+?)\s+(?:on|in)\s+([a-z0-9 ._-]+?)(?:\s+(?:in|on|using)\s+(?:microsoft\s+)?edge)?[.!?]*$/i,
  );
  if (queryOnSite) {
    const site = findSiteRule(queryOnSite[2]);
    const query = cleanQuery(queryOnSite[1]);
    if (site && query) {
      return {
        mode: 'browser_navigate',
        browser,
        siteName: site.displayName,
        url: validateSafeHttpUrl(site.searchUrl(query)),
        query,
      };
    }
  }

  // 4. Generic "open Edge and (search|look up|find) [for] <X>" -> ALWAYS uses Settings search provider!
  const edgeGenericSearch = raw.match(
    /^(?:please\s+)?(?:open|launch|start|use)\s+(?:microsoft\s+)?edge\s+(?:and|then|to|,)\s+(?:search|look\s*up|lookup|find|google|bing)(?:\s+the\s+web)?(?:\s+for|\s+about)?\s+(.+)$/i,
  );
  if (edgeGenericSearch) {
    const query = cleanQuery(edgeGenericSearch[1]);
    if (query) {
      // If user literally passed a full URL or bare domain after "open Edge and search"
      if (/^https?:\/\//i.test(query) || looksLikeDomain(query)) {
        const safe = validateSafeHttpUrl(query);
        return {
          mode: 'browser_navigate',
          browser: 'edge',
          siteName: new URL(safe).hostname.replace(/^www\./i, ''),
          url: safe,
        };
      }
      const results = buildSearchResultsUrl(configuredProvider, query);
      return {
        mode: 'browser_navigate',
        browser: 'edge',
        siteName: results.siteName,
        url: results.url,
        query,
      };
    }
  }

  // 5. Generic direct URL/domain ("open https://example.com" / "go to github.com")
  const directUrlOnly = raw.match(
    /^(?:please\s+)?(?:open|go\s+to|navigate\s+to|visit)\s+(https?:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\s+(?:in|on|using)\s+(?:microsoft\s+)?edge)?[.!?]*$/i,
  );
  if (directUrlOnly) {
    const safe = validateSafeHttpUrl(cleanQuery(directUrlOnly[1]));
    return {
      mode: 'browser_navigate',
      browser,
      siteName: new URL(safe).hostname.replace(/^www\./i, ''),
      url: safe,
    };
  }

  // 6. Generic search phrasing for ANY query X:
  //    "search for X", "search X", "look up X", "lookup X", "find X",
  //    "open the search for X", "search for X in Edge", "search X and open in browser"
  const genericSearch =
    raw.match(
      /^(?:please\s+)?(?:open\s+(?:the\s+)?search(?:\s+results)?\s+for|show\s+(?:me\s+)?search\s+results\s+for)\s+(.+?)(?:\s+(?:and\s+open(?:\s+it)?\s+(?:in\s+(?:microsoft\s+)?edge|in\s+(?:the\s+)?browser))|\s+(?:in|on|using)\s+(?:microsoft\s+)?edge|\s+in\s+(?:the\s+)?browser)?[.!?]*$/i,
    ) ??
    raw.match(
      /^(?:please\s+)?(?:search(?:\s+the\s+web)?(?:\s+for|\s+about)?|look\s*up|lookup|find(?:\s+out\s+about)?|google|bing)\s+(.+?)(?:\s+(?:and\s+open(?:\s+it)?\s+(?:in\s+(?:microsoft\s+)?edge|in\s+(?:the\s+)?browser))|\s+(?:in|on|using)\s+(?:microsoft\s+)?edge|\s+in\s+(?:the\s+)?browser)?[.!?]*$/i,
    );
  if (genericSearch) {
    const query = cleanQuery(
      genericSearch[1].replace(/\s+(?:and\s+open(?:\s+it)?\s+.*|in\s+(?:microsoft\s+)?edge|in\s+(?:the\s+)?browser)$/i, ''),
    );
    if (query) {
      if (mentionsOpenBrowser) {
        const results = buildSearchResultsUrl(configuredProvider, query);
        return {
          mode: 'browser_navigate',
          browser,
          siteName: results.siteName,
          url: results.url,
          query,
        };
      }
      return {
        mode: 'web_search',
        browser,
        siteName: configuredProvider,
        query,
      };
    }
  }

  return null;
}

/**
 * Convenience wrapper returning only browser navigation intents.
 */
export function detectBrowserNavigationCommand(
  userText: string,
  configuredProvider: SearchProviderId = 'duckduckgo',
): BrowserNavIntent | null {
  const res = detectSearchOrNavCommand(userText, configuredProvider);
  if (!res || res.mode !== 'browser_navigate' || !res.url) return null;
  return {
    browser: res.browser,
    siteName: res.siteName,
    url: res.url,
    query: res.query,
  };
}

export function findEdgeExecutable(): string | null {
  if (process.platform !== 'win32') return null;
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

/**
 * Safely opens an http/https URL in Microsoft Edge (or default browser).
 * Uses spawn with an argument array (shell: false) — never arbitrary shell strings.
 */
export async function openUrlInBrowser(
  rawUrl: string,
  browser: 'edge' | 'default' = 'edge',
): Promise<{ ok: boolean; browserUsed: string; url: string; error?: string }> {
  const safeUrl = validateSafeHttpUrl(rawUrl);

  if (browser === 'edge') {
    const edgeExe = findEdgeExecutable();
    if (edgeExe) {
      try {
        const child = spawn(edgeExe, [safeUrl], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          shell: false,
        });
        child.unref();
        return { ok: true, browserUsed: 'Microsoft Edge', url: safeUrl };
      } catch (err) {
        return {
          ok: false,
          browserUsed: 'Microsoft Edge',
          url: safeUrl,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  await shell.openExternal(safeUrl);
  return { ok: true, browserUsed: 'Default browser', url: safeUrl };
}
