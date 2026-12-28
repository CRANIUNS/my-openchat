import {
  MessageRole,
  type ChatMessage,
  type ImageAttachment,
  type ToolCallRequest,
} from '../types/openchat';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export function validateImageFile(file: { type: string; size: number; name: string }): string | null {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return `Formato não suportado (${file.type || 'desconhecido'}). Use PNG, JPEG ou WebP.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `A imagem "${file.name}" excede o limite de 10 MB.`;
  }
  return null;
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao converter imagem para Base64.'));
      }
    };
    reader.onerror = () => reject(new Error('Erro ao ler arquivo de imagem.'));
    reader.readAsDataURL(file);
  });
}

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type OpenAIChatMessagePayload =
  | {
      role: 'system' | 'user';
      content: string | OpenAIContentPart[];
    }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: ToolCallRequest[];
    }
  | {
      role: 'tool';
      tool_call_id: string;
      content: string;
    };

export function buildChatCompletionMessages(
  messages: ChatMessage[],
  systemPrompt?: string
): OpenAIChatMessagePayload[] {
  const payload: OpenAIChatMessagePayload[] = [];
  const trimmedSystem = systemPrompt?.trim();

  if (trimmedSystem) {
    payload.push({
      role: 'system',
      content: trimmedSystem,
    });
  }

  for (const msg of messages) {
    if (msg.role === MessageRole.SYSTEM) continue;
    // Skip failed empty assistant placeholders (unless it requested tool calls)
    if (
      msg.role === MessageRole.ASSISTANT &&
      msg.error &&
      !msg.content.trim() &&
      !(msg.toolCalls && msg.toolCalls.length > 0)
    ) {
      continue;
    }

    if (msg.role === MessageRole.TOOL) {
      if (!msg.toolCallId) continue;
      payload.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content || '',
      });
      continue;
    }

    const attachments = msg.attachments ?? [];
    if (msg.role === MessageRole.USER && attachments.length > 0) {
      const parts: OpenAIContentPart[] = [];
      if (msg.content.trim()) {
        parts.push({ type: 'text', text: msg.content });
      } else {
        parts.push({ type: 'text', text: 'Analise as imagens enviadas.' });
      }
      for (const img of attachments) {
        parts.push({
          type: 'image_url',
          image_url: { url: img.url },
        });
      }
      payload.push({
        role: 'user',
        content: parts,
      });
      continue;
    }

    if (msg.role === MessageRole.ASSISTANT) {
      const hasToolCalls = Boolean(msg.toolCalls && msg.toolCalls.length > 0);
      const textContent =
        msg.content.trim() ||
        (msg.generatedImages && msg.generatedImages.length > 0
          ? `[Imagem gerada${msg.generatedImages[0]?.revised_prompt ? `: ${msg.generatedImages[0].revised_prompt}` : ''}]`
          : '');

      if (!textContent && !hasToolCalls) continue;

      payload.push({
        role: 'assistant',
        content: textContent || null,
        ...(hasToolCalls ? { tool_calls: msg.toolCalls } : {}),
      });
      continue;
    }

    if (msg.content.trim()) {
      payload.push({
        role: 'user',
        content: msg.content,
      });
    }
  }

  return payload;
}

export function deriveConversationTitle(firstPrompt: string, attachments?: ImageAttachment[]): string {
  const cleaned = firstPrompt.replace(/\s+/g, ' ').trim();
  if (cleaned) {
    return cleaned.length > 48 ? `${cleaned.slice(0, 48).trim()}...` : cleaned;
  }
  if (attachments && attachments.length > 0) {
    return `Análise de imagem (${attachments.length})`;
  }
  return 'Nova conversa';
}

export function createId(_prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback RFC-4122 UUIDv4 generator
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
