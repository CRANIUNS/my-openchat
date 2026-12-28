import type {
  SearchCitation,
  SearchResultItem,
  UsageInfo,
} from '../types/openchat';

export function isSafeCitationUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeMarkdownHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

export function isSafeMediaSrc(rawSrc: string): boolean {
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('blob:')) return true;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function extractDomainLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl;
  }
}

function normalizeCitationEntry(item: unknown): SearchCitation | null {
  if (typeof item === 'string') {
    const url = item.trim();
    if (!isSafeCitationUrl(url)) return null;
    return {
      url,
      domain: extractDomainLabel(url),
    };
  }

  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;

  // OpenAI Chat Completions annotation format: { type: 'url_citation', url_citation: { url, title, start_index, end_index } }
  const nested =
    obj.url_citation && typeof obj.url_citation === 'object'
      ? (obj.url_citation as Record<string, unknown>)
      : obj;

  const rawUrl =
    typeof nested.url === 'string'
      ? nested.url
      : typeof obj.url === 'string'
        ? obj.url
        : typeof obj.link === 'string'
          ? obj.link
          : '';
  const url = rawUrl.trim();
  if (!isSafeCitationUrl(url)) return null;

  const title =
    typeof nested.title === 'string' && nested.title.trim()
      ? nested.title.trim()
      : typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : undefined;

  const snippet =
    typeof nested.snippet === 'string' && nested.snippet.trim()
      ? nested.snippet.trim()
      : typeof obj.snippet === 'string' && obj.snippet.trim()
        ? obj.snippet.trim()
        : typeof obj.content === 'string' && obj.content.trim()
          ? obj.content.trim()
          : undefined;

  const date =
    typeof obj.date === 'string' && obj.date.trim()
      ? obj.date.trim()
      : typeof obj.published_date === 'string' && obj.published_date.trim()
        ? obj.published_date.trim()
        : undefined;

  return {
    url,
    title,
    snippet,
    date,
    domain: extractDomainLabel(url),
    startIndex: typeof nested.start_index === 'number' ? nested.start_index : undefined,
    endIndex: typeof nested.end_index === 'number' ? nested.end_index : undefined,
  };
}

export function mergeCitations(
  existing: SearchCitation[] = [],
  incoming: SearchCitation[] = []
): SearchCitation[] {
  const byUrl = new Map<string, SearchCitation>();

  for (const item of [...existing, ...incoming]) {
    if (!item.url || !isSafeCitationUrl(item.url)) continue;
    const key = item.url.trim();
    const prev = byUrl.get(key);
    if (!prev) {
      byUrl.set(key, {
        ...item,
        url: key,
        domain: item.domain || extractDomainLabel(key),
      });
    } else {
      byUrl.set(key, {
        url: key,
        domain: prev.domain || item.domain || extractDomainLabel(key),
        title: prev.title || item.title,
        snippet: prev.snippet || item.snippet,
        date: prev.date || item.date,
        startIndex: prev.startIndex ?? item.startIndex,
        endIndex: prev.endIndex ?? item.endIndex,
      });
    }
  }

  return Array.from(byUrl.values());
}

export function extractCitationsFromChatPayload(payload: unknown): SearchCitation[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const collected: SearchCitation[] = [];

  if (Array.isArray(obj.search_results)) {
    for (const item of obj.search_results) {
      const normalized = normalizeCitationEntry(item);
      if (normalized) collected.push(normalized);
    }
  }

  if (Array.isArray(obj.citations)) {
    for (const item of obj.citations) {
      const normalized = normalizeCitationEntry(item);
      if (normalized) collected.push(normalized);
    }
  }

  if (Array.isArray(obj.choices)) {
    for (const choice of obj.choices) {
      if (!choice || typeof choice !== 'object') continue;
      const choiceObj = choice as Record<string, unknown>;
      const sources = [choiceObj.message, choiceObj.delta];
      for (const src of sources) {
        if (!src || typeof src !== 'object') continue;
        const srcObj = src as Record<string, unknown>;
        if (Array.isArray(srcObj.annotations)) {
          for (const ann of srcObj.annotations) {
            const normalized = normalizeCitationEntry(ann);
            if (normalized) collected.push(normalized);
          }
        }
        if (Array.isArray(srcObj.citations)) {
          for (const cit of srcObj.citations) {
            const normalized = normalizeCitationEntry(cit);
            if (normalized) collected.push(normalized);
          }
        }
      }
    }
  }

  return mergeCitations([], collected);
}

function normalizeSearchResultItem(item: unknown): SearchResultItem | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;

  const rawUrl =
    typeof obj.url === 'string'
      ? obj.url
      : typeof obj.link === 'string'
        ? obj.link
        : '';
  const url = rawUrl.trim();
  if (!isSafeCitationUrl(url)) return null;

  const domain = extractDomainLabel(url);
  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : domain;
  const snippet =
    typeof obj.snippet === 'string' && obj.snippet.trim()
      ? obj.snippet.trim()
      : typeof obj.content === 'string' && obj.content.trim()
        ? obj.content.trim()
        : typeof obj.description === 'string' && obj.description.trim()
          ? obj.description.trim()
          : undefined;
  const date =
    typeof obj.date === 'string' && obj.date.trim()
      ? obj.date.trim()
      : typeof obj.published_date === 'string' && obj.published_date.trim()
        ? obj.published_date.trim()
        : undefined;
  const source =
    typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : domain;
  const score = typeof obj.score === 'number' ? obj.score : undefined;

  return { title, url, snippet, date, source, score };
}

export interface ParsedSearchEndpointResponse {
  answer: string;
  results: SearchResultItem[];
  citations: SearchCitation[];
  model?: string;
  usage?: UsageInfo;
}

export function parseSearchEndpointResponse(payload: unknown): ParsedSearchEndpointResponse {
  if (!payload || typeof payload !== 'object') {
    return { answer: '', results: [], citations: [] };
  }

  const obj = payload as Record<string, unknown>;
  const model = typeof obj.model === 'string' ? obj.model : undefined;
  const usage =
    obj.usage && typeof obj.usage === 'object' ? (obj.usage as UsageInfo) : undefined;

  const rawResultsList = Array.isArray(obj.results)
    ? obj.results
    : Array.isArray(obj.data)
      ? obj.data
      : Array.isArray(obj.search_results)
        ? obj.search_results
        : [];

  const seenUrls = new Set<string>();
  const results: SearchResultItem[] = [];
  for (const item of rawResultsList) {
    const normalized = normalizeSearchResultItem(item);
    if (!normalized || seenUrls.has(normalized.url)) continue;
    seenUrls.add(normalized.url);
    results.push(normalized);
  }

  let answer = '';
  if (typeof obj.answer === 'string' && obj.answer.trim()) {
    answer = obj.answer.trim();
  } else if (typeof obj.summary === 'string' && obj.summary.trim()) {
    answer = obj.summary.trim();
  } else if (typeof obj.content === 'string' && obj.content.trim()) {
    answer = obj.content.trim();
  } else if (typeof obj.response === 'string' && obj.response.trim()) {
    answer = obj.response.trim();
  } else if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown>;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === 'string' && msg.content.trim()) {
      answer = msg.content.trim();
    }
  }

  const chatCitations = extractCitationsFromChatPayload(obj);
  const resultCitations: SearchCitation[] = results.map((r) => ({
    url: r.url,
    title: r.title,
    snippet: r.snippet,
    date: r.date,
    domain: extractDomainLabel(r.url),
  }));

  const citations = mergeCitations(resultCitations, chatCitations);

  return {
    answer,
    results,
    citations,
    model,
    usage,
  };
}
