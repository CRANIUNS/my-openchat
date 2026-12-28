import type { RoutingMetadata } from '../types/openchat';

type HeaderSource = Headers | Record<string, string | undefined>;

function getHeaderCaseInsensitive(source: HeaderSource, name: string): string | undefined {
  if (typeof (source as Headers).get === 'function') {
    const val = (source as Headers).get(name);
    return val ?? undefined;
  }
  const target = name.toLowerCase();
  const record = source as Record<string, string | undefined>;
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === target && typeof v === 'string') {
      return v;
    }
  }
  return undefined;
}

export function parseFallbackTrail(rawTrail: string | undefined): string[] | undefined {
  if (!rawTrail) return undefined;
  const trimmed = rawTrail.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const cleaned = parsed.map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const provider = obj.provider ?? obj.via ?? '';
            const model = obj.model ?? obj.target ?? '';
            const status = obj.status ?? obj.error ?? obj.reason ?? '';
            const base = [provider, model].filter(Boolean).join('/');
            return status ? `${base} (${status})` : base || JSON.stringify(item);
          }
          return String(item);
        }).filter(Boolean);
        return cleaned.length > 0 ? cleaned : undefined;
      }
    } catch {
      // Fallback to delimiter split
    }
  }

  const separator = trimmed.includes('->') ? '->' : trimmed.includes('>') ? '>' : ',';
  const items = trimmed
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean);

  return items.length > 0 ? items : undefined;
}

export function extractRoutingMetadata(
  headers: HeaderSource,
  responseModel?: string,
  latencyMs?: number
): RoutingMetadata {
  const routedVia = getHeaderCaseInsensitive(headers, 'X-Routed-Via')?.trim() || undefined;
  const rawAttempts = getHeaderCaseInsensitive(headers, 'X-Fallback-Attempts');
  const rawTrail = getHeaderCaseInsensitive(headers, 'X-Fallback-Trail');

  let fallbackAttempts: number | undefined;
  if (rawAttempts !== undefined && rawAttempts.trim() !== '') {
    const parsed = Number.parseInt(rawAttempts.trim(), 10);
    if (!Number.isNaN(parsed)) {
      fallbackAttempts = parsed;
    }
  }

  const fallbackTrail = parseFallbackTrail(rawTrail);
  const exposedHeadersPresent = Boolean(
    routedVia || fallbackAttempts !== undefined || (fallbackTrail && fallbackTrail.length > 0)
  );

  return {
    routedVia,
    fallbackAttempts,
    fallbackTrail,
    responseModel: responseModel?.trim() || undefined,
    latencyMs,
    exposedHeadersPresent,
  };
}
