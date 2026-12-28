import type { ApiErrorInfo } from '../types/openchat';

export function parseApiError(
  status: number | undefined,
  bodyText: string,
  headers?: Headers
): ApiErrorInfo {
  let parsedMessage = '';
  let parsedCode: string | undefined;

  if (bodyText) {
    try {
      const json = JSON.parse(bodyText) as Record<string, unknown>;
      if (json.error && typeof json.error === 'object') {
        const err = json.error as Record<string, unknown>;
        if (typeof err.message === 'string') parsedMessage = err.message;
        if (typeof err.code === 'string') parsedCode = err.code;
        else if (typeof err.type === 'string') parsedCode = err.type;
      } else if (typeof json.message === 'string') {
        parsedMessage = json.message;
      } else if (typeof json.detail === 'string') {
        parsedMessage = json.detail;
      }
    } catch {
      parsedMessage = bodyText.slice(0, 300);
    }
  }

  const retryAfter = headers?.get('Retry-After') || headers?.get('x-ratelimit-reset') || undefined;
  const isRateLimit = status === 429;

  if (status === 401) {
    return {
      status,
      code: parsedCode || 'unauthorized',
      message: 'Falha de autenticação (401). Verifique sua API Key.',
      details: parsedMessage || undefined,
    };
  }

  if (status === 403) {
    return {
      status,
      code: parsedCode || 'forbidden',
      message: 'Acesso negado (403). Sua chave não possui permissão para este recurso ou modelo.',
      details: parsedMessage || undefined,
    };
  }

  if (status === 404) {
    return {
      status,
      code: parsedCode || 'not_found',
      message: 'Endpoint ou modelo não encontrado (404). Confira a Base URL e o modelo selecionado.',
      details: parsedMessage || undefined,
    };
  }

  if (isRateLimit) {
    return {
      status,
      code: parsedCode || 'rate_limit',
      message: retryAfter
        ? `Limite de utilização atingido (429). Tente novamente após ${retryAfter}.`
        : 'Limite de utilização ou cota do provedor atingido (429). Aguarde alguns instantes ou troque o modelo/estratégia.',
      details: parsedMessage || undefined,
      retryAfter,
      isRateLimit: true,
    };
  }

  if (status && status >= 500) {
    return {
      status,
      code: parsedCode || 'server_error',
      message: `Erro no servidor da API (${status}). O provedor pode estar temporariamente indisponível.`,
      details: parsedMessage || undefined,
    };
  }

  return {
    status,
    code: parsedCode,
    message: parsedMessage || `Erro na requisição${status ? ` (${status})` : ''}.`,
  };
}

export function formatNetworkError(err: unknown): ApiErrorInfo {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return {
      code: 'aborted',
      message: 'Geração interrompida pelo usuário.',
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  const isFetchTypeError =
    err instanceof TypeError ||
    /failed to fetch|networkerror|load failed|cors/i.test(msg);

  if (isFetchTypeError) {
    return {
      code: 'network_or_cors',
      isCorsOrNetwork: true,
      message:
        'Não foi possível conectar diretamente à API configurada. Verifique se a URL está acessível e se o CORS do servidor permite esta origem.',
      details: msg,
    };
  }

  return {
    message: msg || 'Erro inesperado na comunicação com a API.',
  };
}
