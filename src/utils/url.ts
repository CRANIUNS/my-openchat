export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let normalized = trimmed.replace(/\/+$/, '');
  if (normalized.endsWith('/v1')) {
    normalized = normalized.slice(0, -3).replace(/\/+$/, '');
  }
  return normalized;
}

export function buildApiUrl(baseUrl: string, endpointPath: string): string {
  const base = normalizeBaseUrl(baseUrl);
  const path = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  if (!base) {
    throw new Error('Base URL não configurada.');
  }
  return `${base}${path}`;
}

export function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSecureEndpointUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') return true;
    // Allow plain HTTP only on loopback for local development
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('data:image/')) {
    return /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
