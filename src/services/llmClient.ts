import type {
  ApiErrorInfo,
  AppSettings,
  LlmModel,
  GeneratedImage,
  RoutingMetadata,
  SearchCitation,
  SearchResultItem,
  ToolCallRequest,
  UsageInfo,
} from '../types/openchat';
import { formatNetworkError, parseApiError } from '../utils/errors';
import { type OpenAIChatMessagePayload } from '../utils/messages';
import { mergeModelsLists, parseModelsPayload } from '../utils/models';
import { extractRoutingMetadata } from '../utils/routing';
import {
  extractCitationsFromChatPayload,
  mergeCitations,
  parseSearchEndpointResponse,
} from '../utils/search';
import { createSseBufferProcessor, createToolCallAccumulator } from '../utils/sse';
import type { OpenAIToolDefinition } from '../utils/sandboxTools';
import { buildApiUrl } from '../utils/url';

export class LlmApiError extends Error {
  info: ApiErrorInfo;

  constructor(info: ApiErrorInfo) {
    super(info.message);
    this.name = 'LlmApiError';
    this.info = info;
  }
}

function createAuthHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const trimmedKey = apiKey.trim();
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  return headers;
}

export interface FetchModelsResult {
  models: LlmModel[];
  allCount: number;
  availableCount: number;
}

export async function fetchModels(
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<FetchModelsResult> {
  const allUrl = buildApiUrl(baseUrl, '/v1/models');
  const availUrl = buildApiUrl(baseUrl, '/v1/models?available=true');
  const headers = createAuthHeaders(apiKey);

  try {
    const [allRes, availRes] = await Promise.allSettled([
      fetch(allUrl, { method: 'GET', headers, signal }),
      fetch(availUrl, { method: 'GET', headers, signal }),
    ]);

    let allModels: LlmModel[] = [];
    let availableModels: LlmModel[] = [];

    if (allRes.status === 'fulfilled') {
      if (!allRes.value.ok) {
        const text = await allRes.value.text();
        throw new LlmApiError(parseApiError(allRes.value.status, text, allRes.value.headers));
      }
      const json = await allRes.value.json();
      allModels = parseModelsPayload(json);
    } else if (availRes.status === 'rejected') {
      throw new LlmApiError(formatNetworkError(allRes.reason));
    }

    if (availRes.status === 'fulfilled') {
      if (availRes.value.ok) {
        const json = await availRes.value.json();
        availableModels = parseModelsPayload(json);
      } else if (allRes.status === 'rejected') {
        const text = await availRes.value.text();
        throw new LlmApiError(parseApiError(availRes.value.status, text, availRes.value.headers));
      }
    }

    const merged = mergeModelsLists(allModels, availableModels);
    return {
      models: merged,
      allCount: allModels.length,
      availableCount: availableModels.length,
    };
  } catch (err) {
    if (err instanceof LlmApiError) throw err;
    throw new LlmApiError(formatNetworkError(err));
  }
}

export interface ChatCompletionCallbacks {
  onHeaders?: (routing: RoutingMetadata) => void;
  onToken?: (contentDelta: string, reasoningDelta?: string) => void;
  onToolCallsUpdate?: (toolCalls: ToolCallRequest[]) => void;
  onCitationsUpdate?: (citations: SearchCitation[]) => void;
  onComplete: (result: {
    content: string;
    reasoning: string;
    toolCalls?: ToolCallRequest[];
    citations?: SearchCitation[];
    finishReason?: string | null;
    model?: string;
    usage?: UsageInfo;
    routing: RoutingMetadata;
  }) => void;
}

export interface ChatCompletionParams {
  model: string;
  messages: OpenAIChatMessagePayload[];
  tools?: OpenAIToolDefinition[];
  toolChoice?: 'auto' | 'none' | 'required';
}

function normalizeMessageToolCalls(rawList: unknown): ToolCallRequest[] | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) return undefined;
  const out: ToolCallRequest[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fn = (obj.function || {}) as Record<string, unknown>;
    const name = typeof fn.name === 'string' ? fn.name : '';
    if (!name) continue;
    out.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `call_${i}_${Date.now()}`,
      type: 'function',
      function: {
        name,
        arguments:
          typeof fn.arguments === 'string'
            ? fn.arguments
            : fn.arguments && typeof fn.arguments === 'object'
              ? JSON.stringify(fn.arguments)
              : '{}',
      },
    });
  }
  return out.length > 0 ? out : undefined;
}

export async function runChatCompletion(
  settings: AppSettings,
  params: ChatCompletionParams,
  callbacks: ChatCompletionCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const url = buildApiUrl(settings.baseUrl, '/v1/chat/completions');
  const startTime = performance.now();

  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    stream: settings.stream,
    temperature: settings.temperature,
    top_p: settings.topP,
    frequency_penalty: settings.frequencyPenalty,
    presence_penalty: settings.presencePenalty,
  };

  if (settings.maxTokens && settings.maxTokens > 0) {
    body.max_tokens = settings.maxTokens;
  }

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = params.toolChoice || 'auto';
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: createAuthHeaders(settings.apiKey, {
        'Content-Type': 'application/json',
        Accept: settings.stream ? 'text/event-stream, application/json' : 'application/json',
      }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new LlmApiError(formatNetworkError(err));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmApiError(parseApiError(response.status, errText, response.headers));
  }

  let routing = extractRoutingMetadata(
    response.headers,
    undefined,
    Math.round(performance.now() - startTime)
  );
  callbacks.onHeaders?.(routing);

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isEventStream =
    settings.stream &&
    (contentType.includes('text/event-stream') || (!contentType.includes('application/json') && response.body !== null));

  if (!isEventStream || !response.body) {
    const data = (await response.json()) as Record<string, unknown>;
    const choices = Array.isArray(data.choices) ? (data.choices as Record<string, unknown>[]) : [];
    const firstChoice = choices[0] || {};
    const messageObj = (firstChoice.message || {}) as Record<string, unknown>;
    const content = typeof messageObj.content === 'string' ? messageObj.content : '';
    const reasoning =
      typeof messageObj.reasoning_content === 'string'
        ? messageObj.reasoning_content
        : typeof messageObj.reasoning === 'string'
          ? messageObj.reasoning
          : '';
    const toolCalls = normalizeMessageToolCalls(messageObj.tool_calls);
    const finishReason =
      typeof firstChoice.finish_reason === 'string' || firstChoice.finish_reason === null
        ? (firstChoice.finish_reason as string | null)
        : undefined;
    const responseModel = typeof data.model === 'string' ? data.model : undefined;
    const usage =
      data.usage && typeof data.usage === 'object' ? (data.usage as UsageInfo) : undefined;
    const citations = extractCitationsFromChatPayload(data);

    routing = extractRoutingMetadata(
      response.headers,
      responseModel,
      Math.round(performance.now() - startTime)
    );

    callbacks.onComplete({
      content,
      reasoning,
      toolCalls,
      citations: citations.length > 0 ? citations : undefined,
      finishReason,
      model: responseModel,
      usage,
      routing,
    });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');

  let fullContent = '';
  let fullReasoning = '';
  let responseModel: string | undefined;
  let usage: UsageInfo | undefined;
  let finishReason: string | null | undefined;
  let streamError: string | undefined;
  let collectedCitations: SearchCitation[] = [];
  const toolAcc = createToolCallAccumulator();

  const processor = createSseBufferProcessor((delta) => {
    if (delta.errorMessage) {
      streamError = delta.errorMessage;
      return;
    }
    if (delta.model && !responseModel) {
      responseModel = delta.model;
    }
    if (delta.usage) {
      usage = delta.usage;
    }
    if (delta.finishReason !== undefined && delta.finishReason !== null) {
      finishReason = delta.finishReason;
    }
    if (delta.toolCallsComplete) {
      toolAcc.setComplete(delta.toolCallsComplete);
      callbacks.onToolCallsUpdate?.(toolAcc.getToolCalls());
    } else if (delta.toolCallsDelta && delta.toolCallsDelta.length > 0) {
      toolAcc.pushDeltas(delta.toolCallsDelta);
      callbacks.onToolCallsUpdate?.(toolAcc.getToolCalls());
    }
    if (delta.citations && delta.citations.length > 0) {
      collectedCitations = mergeCitations(collectedCitations, delta.citations);
      callbacks.onCitationsUpdate?.(collectedCitations);
    }
    if (delta.content || delta.reasoning) {
      if (delta.content) fullContent += delta.content;
      if (delta.reasoning) fullReasoning += delta.reasoning;
      callbacks.onToken?.(delta.content || '', delta.reasoning || '');
    }
  });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const textChunk = decoder.decode(value, { stream: true });
        processor.push(textChunk);
      }
      if (streamError) {
        throw new LlmApiError({ message: streamError });
      }
    }
    const tail = decoder.decode();
    if (tail) processor.push(tail);
    processor.flush();
  } catch (err) {
    if (err instanceof LlmApiError) throw err;
    throw new LlmApiError(formatNetworkError(err));
  }

  if (streamError) {
    throw new LlmApiError({ message: streamError });
  }

  routing = extractRoutingMetadata(
    response.headers,
    responseModel,
    Math.round(performance.now() - startTime)
  );

  const accumulatedTools = toolAcc.getToolCalls();

  callbacks.onComplete({
    content: fullContent,
    reasoning: fullReasoning,
    toolCalls: accumulatedTools.length > 0 ? accumulatedTools : undefined,
    citations: collectedCitations.length > 0 ? collectedCitations : undefined,
    finishReason,
    model: responseModel,
    usage,
    routing,
  });
}

export interface WebSearchParams {
  query: string;
  model?: string;
  maxResults?: number;
}

export interface WebSearchResult {
  answer: string;
  results: SearchResultItem[];
  citations: SearchCitation[];
  model?: string;
  usage?: UsageInfo;
  routing: RoutingMetadata;
}

export async function runWebSearch(
  settings: AppSettings,
  params: WebSearchParams,
  signal?: AbortSignal
): Promise<WebSearchResult> {
  const url = buildApiUrl(settings.baseUrl, '/v1/search');
  const startTime = performance.now();

  const chosenModel = params.model?.trim() || settings.searchModel.trim();
  const maxResults = params.maxResults || settings.searchMaxResults || 5;

  const body: Record<string, unknown> = {
    query: params.query,
    max_results: maxResults,
  };
  if (chosenModel) {
    body.model = chosenModel;
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: createAuthHeaders(settings.apiKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new LlmApiError(formatNetworkError(err));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmApiError(parseApiError(response.status, errText, response.headers));
  }

  const json = await response.json();
  const parsed = parseSearchEndpointResponse(json);
  const routing = extractRoutingMetadata(
    response.headers,
    parsed.model || chosenModel || undefined,
    Math.round(performance.now() - startTime)
  );

  return {
    answer: parsed.answer,
    results: parsed.results,
    citations: parsed.citations,
    model: parsed.model || chosenModel || undefined,
    usage: parsed.usage,
    routing,
  };
}

export interface GenerateImagesParams {
  prompt: string;
  model?: string;
  size?: string;
  n?: number;
}

export interface GenerateImagesResult {
  images: GeneratedImage[];
  routing: RoutingMetadata;
}

export async function generateImages(
  settings: AppSettings,
  params: GenerateImagesParams,
  signal?: AbortSignal
): Promise<GenerateImagesResult> {
  const url = buildApiUrl(settings.baseUrl, '/v1/images/generations');
  const startTime = performance.now();

  const body: Record<string, unknown> = {
    prompt: params.prompt,
    n: params.n ?? 1,
    size: params.size || settings.imageSize || '1024x1024',
  };

  const chosenModel = params.model?.trim() || settings.imageModel.trim();
  if (chosenModel) {
    body.model = chosenModel;
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: createAuthHeaders(settings.apiKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new LlmApiError(formatNetworkError(err));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmApiError(parseApiError(response.status, errText, response.headers));
  }

  const json = (await response.json()) as {
    data?: GeneratedImage[];
    model?: string;
  };

  const images = Array.isArray(json.data) ? json.data : [];
  const routing = extractRoutingMetadata(
    response.headers,
    json.model || chosenModel || undefined,
    Math.round(performance.now() - startTime)
  );

  return { images, routing };
}

export async function transcribeAudioApi(
  settings: AppSettings,
  file: Blob,
  filename = 'audio.webm',
  signal?: AbortSignal
): Promise<{ text: string; routing: RoutingMetadata }> {
  const url = buildApiUrl(settings.baseUrl, '/v1/audio/transcriptions');
  const startTime = performance.now();

  const formData = new FormData();
  formData.append('file', file, filename);
  if (settings.sttModel.trim()) {
    formData.append('model', settings.sttModel.trim());
  }
  if (settings.sttLanguage.trim()) {
    formData.append('language', settings.sttLanguage.trim());
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: createAuthHeaders(settings.apiKey),
      body: formData,
      signal,
    });
  } catch (err) {
    throw new LlmApiError(formatNetworkError(err));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmApiError(parseApiError(response.status, errText, response.headers));
  }

  const json = (await response.json()) as { text?: string; model?: string };
  const routing = extractRoutingMetadata(
    response.headers,
    json.model || settings.sttModel || undefined,
    Math.round(performance.now() - startTime)
  );

  return {
    text: typeof json.text === 'string' ? json.text : '',
    routing,
  };
}

export async function synthesizeSpeechApi(
  settings: AppSettings,
  text: string,
  signal?: AbortSignal
): Promise<{ blob: Blob; routing: RoutingMetadata }> {
  const url = buildApiUrl(settings.baseUrl, '/v1/audio/speech');
  const startTime = performance.now();

  const body: Record<string, unknown> = {
    input: text,
    voice: settings.ttsVoice.trim() || 'alloy',
    speed: settings.ttsSpeed || 1,
  };
  if (settings.ttsModel.trim()) {
    body.model = settings.ttsModel.trim();
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: createAuthHeaders(settings.apiKey, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new LlmApiError(formatNetworkError(err));
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new LlmApiError(parseApiError(response.status, errText, response.headers));
  }

  const blob = await response.blob();
  const routing = extractRoutingMetadata(
    response.headers,
    settings.ttsModel || undefined,
    Math.round(performance.now() - startTime)
  );

  return { blob, routing };
}
