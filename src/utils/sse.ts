import type { SearchCitation, ToolCallRequest, UsageInfo } from '../types/openchat';
import { extractCitationsFromChatPayload } from './search';

export interface SseToolCallDelta {
  index: number;
  id?: string;
  type?: 'function';
  functionNameDelta?: string;
  functionArgumentsDelta?: string;
}

export interface SseDelta {
  content?: string;
  reasoning?: string;
  toolCallsDelta?: SseToolCallDelta[];
  toolCallsComplete?: ToolCallRequest[];
  model?: string;
  usage?: UsageInfo;
  finishReason?: string | null;
  citations?: SearchCitation[];
  done?: boolean;
  errorMessage?: string;
}

function normalizeCompleteToolCalls(rawList: unknown): ToolCallRequest[] | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) return undefined;
  const result: ToolCallRequest[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fn = (obj.function || {}) as Record<string, unknown>;
    const name = typeof fn.name === 'string' ? fn.name : '';
    if (!name) continue;
    result.push({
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
  return result.length > 0 ? result : undefined;
}

export function parseSseLine(line: string): SseDelta | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) {
    return null;
  }

  if (!trimmed.startsWith('data:')) {
    return null;
  }

  const dataStr = trimmed.slice(5).trim();
  if (!dataStr) return null;

  if (dataStr === '[DONE]') {
    return { done: true };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(dataStr) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (parsed.error && typeof parsed.error === 'object') {
    const errObj = parsed.error as Record<string, unknown>;
    return {
      errorMessage:
        typeof errObj.message === 'string'
          ? errObj.message
          : 'Erro retornado no stream da API.',
    };
  }

  const model = typeof parsed.model === 'string' ? parsed.model : undefined;
  const usage =
    parsed.usage && typeof parsed.usage === 'object'
      ? (parsed.usage as UsageInfo)
      : undefined;

  let content: string | undefined;
  let reasoning: string | undefined;
  let toolCallsDelta: SseToolCallDelta[] | undefined;
  let toolCallsComplete: ToolCallRequest[] | undefined;
  let finishReason: string | null | undefined;

  const choices = parsed.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0] as Record<string, unknown>;
    finishReason =
      typeof choice.finish_reason === 'string' || choice.finish_reason === null
        ? (choice.finish_reason as string | null)
        : undefined;

    const delta = choice.delta as Record<string, unknown> | undefined;
    if (delta && typeof delta === 'object') {
      if (typeof delta.content === 'string') {
        content = delta.content;
      }
      if (typeof delta.reasoning_content === 'string') {
        reasoning = delta.reasoning_content;
      } else if (typeof delta.reasoning === 'string') {
        reasoning = delta.reasoning;
      }
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
        const chunks: SseToolCallDelta[] = [];
        for (let i = 0; i < delta.tool_calls.length; i++) {
          const tc = delta.tool_calls[i] as Record<string, unknown>;
          if (!tc || typeof tc !== 'object') continue;
          const idx = typeof tc.index === 'number' ? tc.index : i;
          const fn = (tc.function || {}) as Record<string, unknown>;
          chunks.push({
            index: idx,
            id: typeof tc.id === 'string' ? tc.id : undefined,
            type: 'function',
            functionNameDelta: typeof fn.name === 'string' ? fn.name : undefined,
            functionArgumentsDelta:
              typeof fn.arguments === 'string'
                ? fn.arguments
                : fn.arguments && typeof fn.arguments === 'object'
                  ? JSON.stringify(fn.arguments)
                  : undefined,
          });
        }
        if (chunks.length > 0) {
          toolCallsDelta = chunks;
        }
      }
    } else if (choice.message && typeof choice.message === 'object') {
      const msg = choice.message as Record<string, unknown>;
      if (typeof msg.content === 'string') {
        content = msg.content;
      }
      if (typeof msg.reasoning_content === 'string') {
        reasoning = msg.reasoning_content;
      } else if (typeof msg.reasoning === 'string') {
        reasoning = msg.reasoning;
      }
      toolCallsComplete = normalizeCompleteToolCalls(msg.tool_calls);
    }
  }

  const citations = extractCitationsFromChatPayload(parsed);

  return {
    content,
    reasoning,
    toolCallsDelta,
    toolCallsComplete,
    model,
    usage,
    finishReason,
    citations: citations.length > 0 ? citations : undefined,
  };
}

export function createToolCallAccumulator() {
  const map = new Map<number, ToolCallRequest>();

  return {
    pushDeltas(deltas: SseToolCallDelta[]) {
      for (const d of deltas) {
        const existing = map.get(d.index) || {
          id: d.id || `call_${d.index}`,
          type: 'function' as const,
          function: {
            name: '',
            arguments: '',
          },
        };
        if (d.id) existing.id = d.id;
        if (d.functionNameDelta) {
          existing.function.name += d.functionNameDelta;
        }
        if (d.functionArgumentsDelta) {
          existing.function.arguments += d.functionArgumentsDelta;
        }
        map.set(d.index, existing);
      }
    },
    setComplete(complete: ToolCallRequest[]) {
      map.clear();
      complete.forEach((tc, idx) => {
        map.set(idx, tc);
      });
    },
    getToolCalls(): ToolCallRequest[] {
      return Array.from(map.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => ({
          ...v,
          function: {
            name: v.function.name,
            arguments: v.function.arguments || '{}',
          },
        }))
        .filter((tc) => Boolean(tc.function.name));
    },
  };
}

export function createSseBufferProcessor(onDelta: (delta: SseDelta) => void) {
  let buffer = '';

  return {
    push(chunkText: string) {
      buffer += chunkText;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const delta = parseSseLine(line);
        if (delta) {
          onDelta(delta);
        }
      }
    },
    flush() {
      if (buffer.trim()) {
        const delta = parseSseLine(buffer);
        if (delta) {
          onDelta(delta);
        }
      }
      buffer = '';
    },
  };
}
