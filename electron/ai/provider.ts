import crypto from 'node:crypto';
import type {
  AssistantRunResponse,
  AssistantStreamEvent,
  EmailDraft,
  ToolActivityEvent,
  ToolName,
} from '../../shared/types';
import type { SettingsStore } from '../config/store';
import type { AbortManager } from '../security/abortManager';
import { CORE_SECURITY_SYSTEM_PROMPT } from '../security/promptDefense';
import type { SecretVault } from '../security/vault';
import {
  buildSearchResultsUrl,
  detectSearchOrNavCommand,
} from '../tools/browserNavigate';
import type { ToolDefinition, ToolExecutor } from '../tools/registry';

const MAX_TOOL_ROUNDS = 6;
const REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

interface NormalizedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

interface ProviderReply {
  text: string;
  toolCalls: NormalizedToolCall[];
}

class RequestTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

/**
 * Combines the user Stop AbortSignal with a hard 30-second timeout so no AI
 * request or stalled SSE stream can hang indefinitely.
 */
function createTimedSignal(
  parentSignal: AbortSignal,
  timeoutMs: number,
  label: string,
): { signal: AbortSignal; didTimeout: () => boolean; dispose: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal.reason ?? new Error('Stopped by user'));
  };

  if (parentSignal.aborted) {
    onParentAbort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(
      new RequestTimeoutError(
        `${label} timed out after ${Math.round(timeoutMs / 1000)} seconds. Check your internet connection or try a faster model (such as ${DEFAULT_GEMINI_MODEL}) in Settings.`,
      ),
    );
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Detects requests that clearly ask to open and/or control an app's UI controls
 * (for example "open Calculator and add 2+2") so AmBala deterministically routes
 * them to the dedicated Windows UI Automation tool instead of only Open Application.
 */
export function detectDirectUiAutomationCommand(
  userText: string,
): { appName: string; command: string; openIfNeeded: boolean } | null {
  const clean = userText.trim();
  const lower = clean.toLowerCase();

  // "open Calculator and add 2+2" / "launch calc and calculate 12 * 4" / "open calculator then clear"
  const calcCombined = clean.match(
    /^(?:please\s+)?(?:open|launch|start|use)\s+(?:the\s+|windows\s+)?(calculator|calc)\s+(?:and|then|to|,)\s+(.+)$/i,
  );
  if (calcCombined) {
    return {
      appName: 'Calculator',
      command: calcCombined[2].trim(),
      openIfNeeded: true,
    };
  }

  // "calculate 2 + 2 in Calculator" / "add 2+2 using Calculator" / "in Calculator add 2+2"
  const calcIn =
    clean.match(/^(?:please\s+)?(?:in|on|using)\s+(?:the\s+|windows\s+)?(calculator|calc)\s*[,:]?\s+(.+)$/i) ??
    clean.match(/^(?:please\s+)?(.+?)\s+(?:in|on|using)\s+(?:the\s+|windows\s+)?(calculator|calc)[.!?]*$/i);
  if (calcIn) {
    const firstIsCalc = /^(calculator|calc)$/i.test(calcIn[1]);
    return {
      appName: 'Calculator',
      command: (firstIsCalc ? calcIn[2] : calcIn[1]).trim(),
      openIfNeeded: true,
    };
  }

  // "open <app> and click/press/type/select/toggle ..."
  const generalCombined = clean.match(
    /^(?:please\s+)?(?:open|launch|start)\s+(?:the\s+)?([a-z0-9 ._'-]{2,40}?)\s+(?:and|then)\s+((?:click|press|tap|activate|select|toggle|type|enter|write|fill|open\s+menu|clear|add|subtract|multiply|divide|calculate).+)$/i,
  );
  if (generalCombined && !/\b(website|browser\s+tab|url|email|file|folder)\b/i.test(lower)) {
    return {
      appName: generalCombined[1].trim(),
      command: generalCombined[2].trim(),
      openIfNeeded: true,
    };
  }

  return null;
}

/**
 * Selects only the tools relevant to the user's message.
 * Simple conversational chat messages ("Who are you?", "Explain X", etc.)
 * send ZERO tools, keeping responses fast and preventing unnecessary tool hangs.
 */
export function selectRelevantTools(
  userText: string,
  enabledTools: ToolDefinition[],
): ToolDefinition[] {
  const text = userText.toLowerCase().trim();
  if (!text || enabledTools.length === 0) return [];

  const wants = new Set<ToolName>();

  const searchOrNav = detectSearchOrNavCommand(userText);
  if (searchOrNav?.mode === 'browser_navigate') {
    // Route any "open Edge and search X" / "open the search for X" strictly to browser_navigate
    wants.add('browser_navigate');
  } else if (searchOrNav?.mode === 'web_search') {
    wants.add('web_search');
  }

  const hasWebIntent =
    /\b(search|google|bing|duckduckgo|look\s*up|lookup|web|online|internet|website|latest|recent|news|weather|stock|price|score|release\s*notes|today'?s|current\s+(date|time|news|price|version)|browse|find\s+out\s+online)\b/i.test(
      text,
    ) || /https?:\/\//i.test(text);
  if (hasWebIntent && !wants.has('browser_navigate')) wants.add('web_search');

  const hasUiActionIntent =
    !wants.has('browser_navigate') &&
    !wants.has('web_search') &&
    (Boolean(detectDirectUiAutomationCommand(userText)) ||
      /\b(ui\s*automation|accessible\s+controls?|click\s+(?:the\s+)?button|press\s+(?:the\s+)?(?:button|plus|minus|equals|two|three|clear)|open\s+menu|type\s+.+\s+into)\b/i.test(
        text,
      ));

  if (hasUiActionIntent) {
    // Route combined "open app + interact with controls" strictly to app_control
    // so the model cannot mistakenly stop after calling only open_app.
    wants.add('app_control');
  } else if (!wants.has('browser_navigate') && !wants.has('web_search')) {
    const hasOpenAppIntent =
      /\b(open|launch|start|run)\s+(the\s+|my\s+)?(app|application|program|notepad|calc|calculator|paint|explorer|file\s*explorer|chrome|edge|browser|vscode|vs\s*code|code|word|excel|powerpoint|outlook|spotify|discord|slack|teams|settings|task\s*manager|snipping\s*tool)\b/i.test(
        text,
      ) || /\b(open|launch)\s+[a-z0-9._-]{2,30}(\s+[a-z0-9._-]{2,30})?\s*(for\s+me|please|app)?\s*[.!?]*$/i.test(text);
    if (hasOpenAppIntent) wants.add('open_app');
  }

  const hasEmailIntent =
    /\b(email|e-mail|mail|gmail|outlook|inbox|draft|compose|send\s+(an?\s+)?(email|mail|message)|reply\s+to)\b/i.test(
      text,
    ) || /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i.test(text);
  if (hasEmailIntent) {
    wants.add('draft_email');
    if (/\b(send|dispatch|deliver|mail\s+to)\b/i.test(text)) {
      wants.add('send_email');
    }
  }

  const hasFileIntent =
    /\b(file|files|folder|folders|directory|directories|document|documents|readme|txt|pdf|json|csv|md|list\s+files|read\s+(the\s+|my\s+)?file|write\s+(a\s+|to\s+)?file|create\s+(a\s+)?file|overwrite|delete\s+(the\s+|my\s+)?file|remove\s+(the\s+|my\s+)?file|allowed\s+folder)\b/i.test(
      text,
    ) || /[a-z]:\\/i.test(userText);
  if (hasFileIntent) {
    wants.add('list_files');
    wants.add('read_file');
    if (/\b(write|create|save|edit|update|overwrite|append)\b/i.test(text)) {
      wants.add('write_file');
    }
    if (/\b(delete|remove|erase|unlink)\b/i.test(text)) {
      wants.add('delete_file');
    }
  }

  if (wants.size === 0) {
    return [];
  }

  return enabledTools.filter((tool) => wants.has(tool.name));
}

function toGeminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);

  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(src)) {
    if (key === 'type' && typeof value === 'string') {
      out.type = value.toUpperCase();
    } else if (key === 'properties' && value && typeof value === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(value as Record<string, unknown>)) {
        props[pk] = toGeminiSchema(pv);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = toGeminiSchema(value);
    } else if (key === 'description' || key === 'required' || key === 'enum') {
      out[key] = value;
    }
  }

  return out;
}

function formatApiError(providerLabel: string, status: number, rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string; status?: string };
      message?: string;
    };
    const msg = parsed.error?.message || parsed.message;
    if (msg) {
      return `${providerLabel} API error (HTTP ${status}): ${msg.slice(0, 320)}`;
    }
  } catch {
    // Plain text fallback below
  }
  return `${providerLabel} API error (HTTP ${status}): ${rawBody.slice(0, 280)}`;
}

function buildSystemPrompt(store: SettingsStore, hasTools: boolean): string {
  const settings = store.get();
  if (!hasTools) {
    return [
      'You are AmBala, a helpful, concise, privacy-first Windows desktop AI assistant.',
      'Answer conversational questions directly and concisely without claiming to have run tools or shell commands.',
      settings.systemPromptExtra.trim()
        ? `\nUSER PREFERENCES:\n${settings.systemPromptExtra.trim()}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const folderList =
    settings.allowedFolders.length > 0
      ? settings.allowedFolders.map((f) => `- ${f}`).join('\n')
      : '(none selected yet — ask the user to add one in Settings → Allowed Folders)';
  const oauthStatus = settings.emailOAuth.connectedEmail
    ? `Connected (${settings.emailOAuth.provider}: ${settings.emailOAuth.connectedEmail})`
    : 'Not connected (you can still draft emails; sending requires OAuth connection in Settings)';

  return [
    CORE_SECURITY_SYSTEM_PROMPT,
    '',
    'CURRENT WORKSPACE PERMISSIONS:',
    `- Allowed folders:\n${folderList}`,
    `- Email OAuth status: ${oauthStatus}`,
    settings.systemPromptExtra.trim()
      ? `\nUSER PREFERENCES:\n${settings.systemPromptExtra.trim()}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

async function runOpenAICompatible(payload: {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  systemPrompt: string;
  messages: Array<Record<string, unknown>>;
  tools: ToolDefinition[];
  signal: AbortSignal;
}): Promise<{ reply: ProviderReply; assistantRawMessage: Record<string, unknown> }> {
  const endpoint = `${payload.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (payload.apiKey) {
    headers.Authorization = `Bearer ${payload.apiKey}`;
  }

  const body: Record<string, unknown> = {
    model: payload.model,
    messages: [{ role: 'system', content: payload.systemPrompt }, ...payload.messages],
  };

  if (payload.tools.length > 0) {
    body.tools = payload.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const timed = createTimedSignal(
    payload.signal,
    REQUEST_TIMEOUT_MS,
    `AI provider request (${payload.model})`,
  );

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timed.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(formatApiError('AI provider', res.status, errText));
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;
    if (!msg) {
      throw new Error('AI provider returned an empty response.');
    }

    const toolCalls: NormalizedToolCall[] = (msg.tool_calls ?? []).map((tc) => ({
      id: tc.id || crypto.randomUUID(),
      name: tc.function?.name || '',
      args: safeParseArgs(tc.function?.arguments),
    }));

    return {
      reply: {
        text: msg.content ?? '',
        toolCalls,
      },
      assistantRawMessage: {
        role: 'assistant',
        content: msg.content ?? null,
        ...(msg.tool_calls && msg.tool_calls.length > 0 ? { tool_calls: msg.tool_calls } : {}),
      },
    };
  } catch (err) {
    if (timed.didTimeout()) {
      throw new RequestTimeoutError(
        `AI provider request (${payload.model}) timed out after 30 seconds. Check your internet connection or try a faster model in Settings.`,
      );
    }
    throw err;
  } finally {
    timed.dispose();
  }
}

async function runAnthropic(payload: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: Array<Record<string, unknown>>;
  tools: ToolDefinition[];
  signal: AbortSignal;
}): Promise<{ reply: ProviderReply; assistantContentBlocks: Array<Record<string, unknown>> }> {
  const body: Record<string, unknown> = {
    model: payload.model,
    max_tokens: 2048,
    system: payload.systemPrompt,
    messages: payload.messages,
  };
  if (payload.tools.length > 0) {
    body.tools = payload.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const timed = createTimedSignal(
    payload.signal,
    REQUEST_TIMEOUT_MS,
    `Anthropic request (${payload.model})`,
  );

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': payload.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: timed.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(formatApiError('Anthropic', res.status, errText));
    }

    const data = (await res.json()) as {
      content?: Array<Record<string, unknown>>;
    };
    const blocks = data.content ?? [];
    const textParts: string[] = [];
    const toolCalls: NormalizedToolCall[] = [];

    for (const block of blocks) {
      if (block.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text);
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: String(block.id ?? crypto.randomUUID()),
          name: String(block.name ?? ''),
          args: safeParseArgs(block.input),
        });
      }
    }

    return {
      reply: { text: textParts.join('\n').trim(), toolCalls },
      assistantContentBlocks: blocks,
    };
  } catch (err) {
    if (timed.didTimeout()) {
      throw new RequestTimeoutError(
        `Anthropic request (${payload.model}) timed out after 30 seconds. Check your internet connection or try again.`,
      );
    }
    throw err;
  } finally {
    timed.dispose();
  }
}

async function runGeminiStream(payload: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  contents: Array<Record<string, unknown>>;
  tools: ToolDefinition[];
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
}): Promise<{ reply: ProviderReply; modelParts: Array<Record<string, unknown>> }> {
  // Use x-goog-api-key header (never put API key in the URL query string).
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(payload.model)}:streamGenerateContent?alt=sse`;
  const body: Record<string, unknown> = {
    system_instruction: { parts: [{ text: payload.systemPrompt }] },
    contents: payload.contents,
  };

  if (payload.tools.length > 0) {
    body.tools = [
      {
        function_declarations: payload.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: toGeminiSchema(t.parameters),
        })),
      },
    ];
  }

  const timed = createTimedSignal(
    payload.signal,
    REQUEST_TIMEOUT_MS,
    `Gemini request (${payload.model})`,
  );

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': payload.apiKey,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal: timed.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(formatApiError('Gemini', res.status, errText));
    }

    if (!res.body) {
      throw new Error('Gemini returned an empty response stream.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const textParts: string[] = [];
    const modelParts: Array<Record<string, unknown>> = [];
    const toolCalls: NormalizedToolCall[] = [];

    const processSseLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') return;

      let chunk: {
        error?: { message?: string };
        candidates?: Array<{
          content?: { parts?: Array<Record<string, unknown>> };
          finishReason?: string;
        }>;
      };
      try {
        chunk = JSON.parse(jsonStr);
      } catch {
        return;
      }

      if (chunk.error?.message) {
        throw new Error(`Gemini stream error: ${chunk.error.message}`);
      }

      const parts = chunk.candidates?.[0]?.content?.parts ?? [];
      for (const part of parts) {
        modelParts.push(part);

        if (typeof part.text === 'string' && !part.thought) {
          if (part.text.length > 0) {
            textParts.push(part.text);
            payload.onTextDelta(part.text);
          }
        } else if (part.functionCall && typeof part.functionCall === 'object') {
          const fc = part.functionCall as { name?: string; args?: Record<string, unknown> };
          toolCalls.push({
            id: crypto.randomUUID(),
            name: fc.name ?? '',
            args: safeParseArgs(fc.args),
          });
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processSseLine(line);
      }
    }

    if (buffer.trim()) {
      processSseLine(buffer);
    }

    return {
      reply: {
        text: textParts.join(''),
        toolCalls,
      },
      modelParts,
    };
  } catch (err) {
    if (timed.didTimeout()) {
      throw new RequestTimeoutError(
        `Gemini request (${payload.model}) timed out after 30 seconds. Check your internet connection or try switching to "${DEFAULT_GEMINI_MODEL}" in Settings.`,
      );
    }
    throw err;
  } finally {
    timed.dispose();
  }
}

export class AssistantOrchestrator {
  constructor(
    private readonly store: SettingsStore,
    private readonly vault: SecretVault,
    private readonly toolExecutor: ToolExecutor,
    private readonly abortManager: AbortManager,
    private readonly emitToolEvent: (event: ToolActivityEvent) => void,
    private readonly emitStream: (event: AssistantStreamEvent) => void,
  ) {}

  async run(payload: {
    text: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  }): Promise<AssistantRunResponse> {
    const runId = crypto.randomUUID();
    const signal = this.abortManager.startRun(runId);
    const settings = this.store.get();
    const apiKey = this.vault.getSecret('aiApiKey');
    const toolEvents: ToolActivityEvent[] = [];
    const drafts: EmailDraft[] = [];

    const recordToolEvent = (ev: ToolActivityEvent) => {
      const idx = toolEvents.findIndex((t) => t.id === ev.id);
      if (idx >= 0) {
        toolEvents[idx] = ev;
      } else {
        toolEvents.push(ev);
      }
      this.emitToolEvent(ev);
    };

    const recordDraft = (draft: EmailDraft) => {
      drafts.push(draft);
    };

    try {
      const enabledTools = this.toolExecutor.getEnabledTools();
      const searchOrNav = detectSearchOrNavCommand(payload.text, settings.searchProvider);

      // Route generic browser navigation & search requests using the user's
      // configured search provider from Settings (never hard-coded to one site,
      // and never stopping at open_app alone).
      if (searchOrNav?.mode === 'browser_navigate' && searchOrNav.url) {
        const navEnabled = enabledTools.some((t) => t.name === 'browser_navigate');
        if (!navEnabled) {
          return {
            runId,
            assistantText:
              'The **Browser Navigation (`browser_navigate`)** permission is currently disabled. Enable it in **Settings → Tool Permissions** to open search results or websites directly.',
            stopped: false,
            toolEvents,
            drafts,
            error: 'browser_navigate disabled',
          };
        }

        const res = await this.toolExecutor.execute(
          'browser_navigate',
          {
            url: searchOrNav.url,
            siteName: searchOrNav.siteName,
            browser: searchOrNav.browser,
            query: searchOrNav.query,
          },
          {
            runId,
            signal,
            emitToolEvent: recordToolEvent,
            recordDraft,
          },
        );

        let parsed: {
          ok?: boolean;
          approved?: boolean;
          browser?: string;
          siteName?: string;
          url?: string;
          query?: string;
          error?: string;
          reason?: string;
        } = {};
        try {
          parsed = JSON.parse(res.output);
        } catch {
          parsed = { ok: false, error: res.output };
        }

        if (signal.aborted) {
          return {
            runId,
            assistantText: 'Stopped by user before opening the browser.',
            stopped: true,
            toolEvents,
            drafts,
          };
        }

        if (parsed.approved === false) {
          return {
            runId,
            assistantText: `Cancelled — I did not open **${searchOrNav.siteName}** (${searchOrNav.url}).`,
            stopped: false,
            toolEvents,
            drafts,
          };
        }

        if (parsed.ok && parsed.url) {
          const browserUsed = parsed.browser || 'Microsoft Edge';
          const reply = parsed.query
            ? `Opened **${browserUsed}** directly to **${parsed.siteName || searchOrNav.siteName}** results for **"${parsed.query}"**:\n${parsed.url}\n\nNo forms or messages were submitted.`
            : `Opened **${browserUsed}** directly to **${parsed.siteName || searchOrNav.siteName}**:\n${parsed.url}\n\nNo forms or messages were submitted.`;
          this.emitStream({ runId, delta: reply, phase: 'streaming' });
          return {
            runId,
            assistantText: reply,
            stopped: false,
            toolEvents,
            drafts,
          };
        }

        const failMsg =
          parsed.error || parsed.reason || `Could not open ${searchOrNav.url} in the browser.`;
        return {
          runId,
          assistantText: `Search navigation failed: ${failMsg}\n\nFallback URL: ${searchOrNav.url}`,
          stopped: false,
          toolEvents,
          drafts,
          error: failMsg,
        };
      }

      // Route generic "search for X" / "look up X" / "find X" directly to the
      // configured web_search tool from Settings and show useful results.
      if (searchOrNav?.mode === 'web_search' && searchOrNav.query) {
        const searchEnabled = enabledTools.some((t) => t.name === 'web_search');
        if (!searchEnabled) {
          return {
            runId,
            assistantText:
              'The **Web Search (`web_search`)** permission is currently disabled. Enable it in **Settings → Tool Permissions** to run web searches.',
            stopped: false,
            toolEvents,
            drafts,
            error: 'web_search disabled',
          };
        }

        const fallback = buildSearchResultsUrl(settings.searchProvider, searchOrNav.query);
        const res = await this.toolExecutor.execute(
          'web_search',
          { query: searchOrNav.query, maxResults: 5 },
          {
            runId,
            signal,
            emitToolEvent: recordToolEvent,
            recordDraft,
          },
        );

        let parsed: {
          ok?: boolean;
          provider?: string;
          query?: string;
          resultCount?: number;
          markdown?: string;
          fallbackUrl?: string;
          fallbackSite?: string;
          error?: string;
        } = {};
        try {
          parsed = JSON.parse(res.output);
        } catch {
          parsed = { ok: false, error: res.output };
        }

        if (signal.aborted) {
          return {
            runId,
            assistantText: 'Stopped by user during web search.',
            stopped: true,
            toolEvents,
            drafts,
          };
        }

        if (parsed.error) {
          const msg = `Web search failed for **"${searchOrNav.query}"** (configured provider: **${settings.searchProvider}**): ${parsed.error}\n\nYou can try opening the results directly: ${fallback.url}\n(Or say **"open Edge and search ${searchOrNav.query}"**.)`;
          return {
            runId,
            assistantText: msg,
            stopped: false,
            toolEvents,
            drafts,
            error: parsed.error,
          };
        }

        if (parsed.resultCount && parsed.resultCount > 0 && parsed.markdown) {
          const reply = `${parsed.markdown}\n\nOpen full results in browser: ${parsed.fallbackUrl || fallback.url}\n*(Tip: say **"open Edge and search ${searchOrNav.query}"** to launch the results page directly in Edge.)*`;
          this.emitStream({ runId, delta: reply, phase: 'streaming' });
          return {
            runId,
            assistantText: reply,
            stopped: false,
            toolEvents,
            drafts,
          };
        }

        const emptyMsg = `No web search results were returned for **"${searchOrNav.query}"** via **${parsed.provider || settings.searchProvider}**.\n\nFallback results link: ${parsed.fallbackUrl || fallback.url}`;
        return {
          runId,
          assistantText: emptyMsg,
          stopped: false,
          toolEvents,
          drafts,
          error: 'No search results returned',
        };
      }

      const directUi = detectDirectUiAutomationCommand(payload.text);

      // Route explicit UI Automation requests (e.g., "open Calculator and add 2+2")
      // directly to the Windows UI Automation tool so they never stop at open_app
      // and never hang on provider tool-calling.
      if (directUi) {
        const appControlEnabled = enabledTools.some((t) => t.name === 'app_control');
        if (!appControlEnabled) {
          return {
            runId,
            assistantText:
              'The **Windows UI Automation (`app_control`)** tool is currently disabled. Enable it in **Settings → Tool Permissions** so I can interact with app controls.',
            stopped: false,
            toolEvents,
            drafts,
            error: 'app_control disabled',
          };
        }

        const res = await this.toolExecutor.execute('app_control', directUi, {
          runId,
          signal,
          emitToolEvent: recordToolEvent,
          recordDraft,
        });

        let parsed: {
          ok?: boolean;
          verified?: boolean;
          approved?: boolean;
          stopped?: boolean;
          app?: string;
          displayText?: string;
          stepsExecuted?: string[];
          completedSteps?: number;
          totalSteps?: number;
          error?: string;
          reason?: string;
        } = {};
        try {
          parsed = JSON.parse(res.output);
        } catch {
          parsed = { ok: false, verified: false, error: res.output };
        }

        if (parsed.stopped || signal.aborted) {
          return {
            runId,
            assistantText: 'Stopped by user during Windows UI Automation.',
            stopped: true,
            toolEvents,
            drafts,
          };
        }

        if (parsed.approved === false) {
          return {
            runId,
            assistantText: `Cancelled — I did not run the UI Automation actions on **${directUi.appName}**.`,
            stopped: false,
            toolEvents,
            drafts,
          };
        }

        if (parsed.ok && parsed.verified) {
          const stepsText =
            parsed.stepsExecuted && parsed.stepsExecuted.length > 0
              ? parsed.stepsExecuted.map((s) => `- ${s}`).join('\n')
              : '';
          const reply = parsed.displayText
            ? `Done! I controlled **${parsed.app || directUi.appName}** using **Windows UI Automation** (no keyboard) and verified the displayed result: **${parsed.displayText}**.${stepsText ? `\n\nSteps executed:\n${stepsText}` : ''}`
            : `Done! Completed ${parsed.completedSteps ?? 0}/${parsed.totalSteps ?? 0} UI Automation step(s) in **${parsed.app || directUi.appName}** (no keyboard).`;
          this.emitStream({ runId, delta: reply, phase: 'streaming' });
          return {
            runId,
            assistantText: reply,
            stopped: false,
            toolEvents,
            drafts,
          };
        }

        const failMsg =
          parsed.error ||
          parsed.reason ||
          `I could not verify the result in **${directUi.appName}**, so I cannot confirm the task completed.`;
        return {
          runId,
          assistantText: failMsg,
          stopped: false,
          toolEvents,
          drafts,
          error: failMsg,
        };
      }

      if (settings.aiProvider !== 'custom' && !apiKey) {
        return {
          runId,
          assistantText:
            `No API key is configured for **${settings.aiProvider}**. Open **Settings → AI Provider** to securely store your API key using OS encryption (Windows DPAPI).`,
          stopped: false,
          toolEvents,
          drafts,
          error: 'API key not configured',
        };
      }

      const tools = selectRelevantTools(payload.text, enabledTools);
      const systemPrompt = buildSystemPrompt(this.store, tools.length > 0);
      const model =
        settings.aiModel ||
        (settings.aiProvider === 'anthropic'
          ? 'claude-sonnet-4-20250514'
          : settings.aiProvider === 'gemini'
            ? DEFAULT_GEMINI_MODEL
            : 'gpt-4.1-mini');

      const trimmedHistory = payload.history.slice(-12);

      if (settings.aiProvider === 'openai' || settings.aiProvider === 'custom') {
        const baseUrl =
          settings.aiProvider === 'custom'
            ? settings.aiBaseUrl || 'http://127.0.0.1:11434/v1'
            : 'https://api.openai.com/v1';

        const messages: Array<Record<string, unknown>> = [
          ...trimmedHistory.map((m) => ({ role: m.role, content: m.content })),
          { role: 'user', content: payload.text },
        ];

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          if (signal.aborted) break;
          const { reply, assistantRawMessage } = await runOpenAICompatible({
            baseUrl,
            apiKey,
            model,
            systemPrompt,
            messages,
            tools,
            signal,
          });
          messages.push(assistantRawMessage);

          if (reply.toolCalls.length === 0) {
            return {
              runId,
              assistantText: reply.text || 'Done.',
              stopped: false,
              toolEvents,
              drafts,
            };
          }

          for (const call of reply.toolCalls) {
            if (signal.aborted) break;
            const res = await this.toolExecutor.execute(call.name, call.args, {
              runId,
              signal,
              emitToolEvent: recordToolEvent,
              recordDraft,
            });
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: res.output,
            });
          }
        }
      } else if (settings.aiProvider === 'anthropic') {
        const messages: Array<Record<string, unknown>> = [
          ...trimmedHistory.map((m) => ({ role: m.role, content: m.content })),
          { role: 'user', content: payload.text },
        ];

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          if (signal.aborted) break;
          const { reply, assistantContentBlocks } = await runAnthropic({
            apiKey: apiKey!,
            model,
            systemPrompt,
            messages,
            tools,
            signal,
          });
          messages.push({ role: 'assistant', content: assistantContentBlocks });

          if (reply.toolCalls.length === 0) {
            return {
              runId,
              assistantText: reply.text || 'Done.',
              stopped: false,
              toolEvents,
              drafts,
            };
          }

          const toolResults: Array<Record<string, unknown>> = [];
          for (const call of reply.toolCalls) {
            if (signal.aborted) break;
            const res = await this.toolExecutor.execute(call.name, call.args, {
              runId,
              signal,
              emitToolEvent: recordToolEvent,
              recordDraft,
            });
            toolResults.push({
              type: 'tool_result',
              tool_use_id: call.id,
              content: res.output,
            });
          }
          messages.push({ role: 'user', content: toolResults });
        }
      } else if (settings.aiProvider === 'gemini') {
        const contents: Array<Record<string, unknown>> = [
          ...trimmedHistory.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          { role: 'user', parts: [{ text: payload.text }] },
        ];

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          if (signal.aborted) break;
          if (round > 0) {
            this.emitStream({ runId, reset: true });
          }

          const { reply, modelParts } = await runGeminiStream({
            apiKey: apiKey!,
            model,
            systemPrompt,
            contents,
            tools,
            signal,
            onTextDelta: (delta) => {
              this.emitStream({ runId, delta, phase: 'streaming' });
            },
          });

          if (modelParts.length > 0) {
            contents.push({ role: 'model', parts: modelParts });
          }

          if (reply.toolCalls.length === 0) {
            return {
              runId,
              assistantText: reply.text || 'Done.',
              stopped: false,
              toolEvents,
              drafts,
            };
          }

          const responseParts: Array<Record<string, unknown>> = [];
          for (const call of reply.toolCalls) {
            if (signal.aborted) break;
            const res = await this.toolExecutor.execute(call.name, call.args, {
              runId,
              signal,
              emitToolEvent: recordToolEvent,
              recordDraft,
            });
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: { result: res.output },
              },
            });
          }
          contents.push({ role: 'user', parts: responseParts });
        }
      }

      if (signal.aborted) {
        return {
          runId,
          assistantText: 'Stopped by user.',
          stopped: true,
          toolEvents,
          drafts,
        };
      }

      return {
        runId,
        assistantText: 'Reached the maximum number of tool steps for a single request. Ask me to continue if needed.',
        stopped: false,
        toolEvents,
        drafts,
      };
    } catch (err) {
      if (err instanceof RequestTimeoutError) {
        return {
          runId,
          assistantText: `Error: ${err.message}`,
          stopped: false,
          toolEvents,
          drafts,
          error: err.message,
        };
      }
      const isAbort = signal.aborted || (err instanceof Error && err.name === 'AbortError');
      if (isAbort) {
        return {
          runId,
          assistantText: 'Stopped by user.',
          stopped: true,
          toolEvents,
          drafts,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        runId,
        assistantText: `Error: ${message}`,
        stopped: false,
        toolEvents,
        drafts,
        error: message,
      };
    } finally {
      this.abortManager.finishRun(runId);
    }
  }
}
