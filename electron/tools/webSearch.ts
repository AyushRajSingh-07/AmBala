import type { SettingsStore } from '../config/store';
import type { SecretVault } from '../security/vault';
import { wrapUntrustedContent } from '../security/promptDefense';

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  provider: string;
  query: string;
  results: WebSearchResultItem[];
  wrappedForModel: string;
  injectionFlagged: boolean;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function extractActualUrl(rawHref: string): string {
  const decoded = decodeHtmlEntities(rawHref);
  try {
    if (decoded.startsWith('//')) {
      const u = new URL(`https:${decoded}`);
      const uddg = u.searchParams.get('uddg');
      if (uddg) return uddg;
      return u.toString();
    }
    const u = new URL(decoded);
    const uddg = u.searchParams.get('uddg');
    if (uddg) return uddg;
    return u.toString();
  } catch {
    return decoded;
  }
}

async function searchDuckDuckGo(
  query: string,
  maxResults: number,
  signal: AbortSignal,
): Promise<WebSearchResultItem[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AmBalaDesktop/1.0',
      Accept: 'text/html',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`DuckDuckGo search failed with status ${res.status}`);
  }
  const html = await res.text();
  const results: WebSearchResultItem[] = [];

  // Parse result links & snippets cleanly without executing anything
  const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;

  const links: Array<{ url: string; title: string; index: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null && links.length < maxResults) {
    links.push({
      url: extractActualUrl(match[1]),
      title: stripTags(match[2]),
      index: match.index,
    });
  }

  const snippets: Array<{ text: string; index: number }> = [];
  while ((match = snippetRegex.exec(html)) !== null) {
    snippets.push({
      text: stripTags(match[1] ?? match[2] ?? ''),
      index: match.index,
    });
  }

  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const nextIndex = i + 1 < links.length ? links[i + 1].index : Infinity;
    const matchedSnippet = snippets.find((s) => s.index > link.index && s.index < nextIndex);
    if (link.title && /^https?:\/\//i.test(link.url)) {
      results.push({
        title: link.title,
        url: link.url,
        snippet: matchedSnippet?.text ?? '',
      });
    }
  }

  return results;
}

async function searchBrave(
  query: string,
  maxResults: number,
  apiKey: string,
  signal: AbortSignal,
): Promise<WebSearchResultItem[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`Brave Search API returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? []).slice(0, maxResults).map((item) => ({
    title: item.title ?? '',
    url: item.url ?? '',
    snippet: stripTags(item.description ?? ''),
  }));
}

async function searchTavily(
  query: string,
  maxResults: number,
  apiKey: string,
  signal: AbortSignal,
): Promise<WebSearchResultItem[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      include_answer: false,
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Tavily Search API returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? []).slice(0, maxResults).map((item) => ({
    title: item.title ?? '',
    url: item.url ?? '',
    snippet: item.content ?? '',
  }));
}

export function formatSearchResultsMarkdown(res: WebSearchResponse): string {
  if (res.results.length === 0) {
    return `No web results found for **"${res.query}"** using **${res.provider}**.`;
  }
  const lines = res.results.map((r, i) => {
    const snippet = r.snippet ? `\n${r.snippet}` : '';
    return `**${i + 1}. ${r.title}**\n${r.url}${snippet}`;
  });
  return `Search results for **"${res.query}"** (via **${res.provider}**):\n\n${lines.join('\n\n')}`;
}

export async function runWebSearch(
  query: string,
  maxResults: number,
  store: SettingsStore,
  vault: SecretVault,
  signal: AbortSignal,
): Promise<WebSearchResponse> {
  const cleanQuery = query.trim().slice(0, 400);
  if (!cleanQuery) {
    throw new Error('Search query cannot be empty.');
  }
  const capped = Math.max(1, Math.min(8, Number.isFinite(maxResults) ? Math.floor(maxResults) : 5));
  const settings = store.get();
  const searchKey = vault.getSecret('searchApiKey');

  let provider = settings.searchProvider;
  let results: WebSearchResultItem[] = [];

  if (provider === 'brave' && searchKey) {
    results = await searchBrave(cleanQuery, capped, searchKey, signal);
  } else if (provider === 'tavily' && searchKey) {
    results = await searchTavily(cleanQuery, capped, searchKey, signal);
  } else {
    provider = 'duckduckgo';
    results = await searchDuckDuckGo(cleanQuery, capped, signal);
  }

  const rawText =
    results.length === 0
      ? `No web results found for "${cleanQuery}".`
      : results
          .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`)
          .join('\n\n');

  const { wrapped, flagged } = wrapUntrustedContent(`web_search:${provider}:${cleanQuery}`, rawText, 12000);

  return {
    provider,
    query: cleanQuery,
    results,
    wrappedForModel: wrapped,
    injectionFlagged: flagged,
  };
}
