import {
  MessageRole,
  type ChatMessage,
  type ContextWindowStats,
  type ConversationSummary,
  type MemoryItem,
} from '../types/openchat';
import {
  buildChatCompletionMessages,
  type OpenAIChatMessagePayload,
} from './messages';
import {
  formatMemoriesSystemBlock,
  retrieveRelevantMemories,
} from './memoryMatcher';

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.8);
}

export function estimateMessageTokens(msg: ChatMessage): number {
  let tokens = 6; // role + framing overhead
  tokens += estimateTextTokens(msg.content);
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    tokens += estimateTextTokens(JSON.stringify(msg.toolCalls));
  }
  if (msg.attachments && msg.attachments.length > 0) {
    tokens += msg.attachments.length * 768;
  }
  return tokens;
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

export interface SmartContextInput {
  messages: ChatMessage[];
  existingSummary?: ConversationSummary | null;
  globalMemories: MemoryItem[];
  globalMemoryEnabled: boolean;
  systemPrompt?: string;
  maxContextTokens: number;
  recentMessagesToKeep: number;
}

export interface SmartContextResult {
  payloadMessages: OpenAIChatMessagePayload[];
  stats: ContextWindowStats;
  messagesToSummarize: ChatMessage[];
}

export function buildSmartContext(input: SmartContextInput): SmartContextResult {
  const {
    messages,
    existingSummary,
    globalMemories,
    globalMemoryEnabled,
    systemPrompt,
    maxContextTokens,
    recentMessagesToKeep,
  } = input;

  // Filter out empty failed assistant placeholders (keep assistant tool_calls and tool results)
  const validMessages = messages.filter(
    (m) =>
      m.role !== MessageRole.SYSTEM &&
      !(
        m.role === MessageRole.ASSISTANT &&
        m.error &&
        !m.content.trim() &&
        !(m.toolCalls && m.toolCalls.length > 0)
      )
  );

  // Use last 2 user messages as relevance query for global memory retrieval
  const queryText = validMessages
    .filter((m) => m.role === MessageRole.USER)
    .slice(-2)
    .map((m) => m.content)
    .join(' ');

  const relevantMemories = globalMemoryEnabled
    ? retrieveRelevantMemories(globalMemories, queryText, {
        maxItems: 5,
        maxCharsBudget: 1600,
      })
    : [];

  const memoryBlock = formatMemoriesSystemBlock(relevantMemories);
  const summaryBlock = existingSummary?.summaryText?.trim()
    ? `Resumo contextual das mensagens anteriores desta conversa:\n${existingSummary.summaryText.trim()}`
    : '';

  const combinedSystemParts = [
    systemPrompt?.trim() || '',
    memoryBlock,
    summaryBlock,
  ].filter(Boolean);

  const combinedSystemPrompt = combinedSystemParts.join('\n\n');
  const systemTokens = estimateTextTokens(combinedSystemPrompt);
  const budgetForMessages = Math.max(800, maxContextTokens - systemTokens);

  // Determine index after last summarized message, if summary exists
  let unsummarizedStartIndex = 0;
  if (existingSummary?.summarizedUpToMessageId) {
    const idx = validMessages.findIndex(
      (m) => m.id === existingSummary.summarizedUpToMessageId
    );
    if (idx !== -1) {
      unsummarizedStartIndex = idx + 1;
    }
  }

  const candidateMessages = validMessages.slice(unsummarizedStartIndex);

  // Walk backwards from most recent message while respecting token budget,
  // always keeping at least the most recent user prompt or active tool group.
  const selectedReversed: ChatMessage[] = [];
  let accumulatedTokens = 0;

  for (let i = candidateMessages.length - 1; i >= 0; i--) {
    const msg = candidateMessages[i];
    const msgTokens = estimateMessageTokens(msg);
    const mustKeepLatest = selectedReversed.length === 0;
    const prevWasTool =
      selectedReversed.length > 0 &&
      selectedReversed[selectedReversed.length - 1].role === MessageRole.TOOL;
    if (!mustKeepLatest && !prevWasTool && accumulatedTokens + msgTokens > budgetForMessages) {
      break;
    }
    selectedReversed.push(msg);
    accumulatedTokens += msgTokens;
  }

  const selectedMessages = selectedReversed.reverse();
  // Ensure we never start the window with an orphaned `role: 'tool'` message
  while (selectedMessages.length > 0 && selectedMessages[0].role === MessageRole.TOOL) {
    selectedMessages.shift();
  }

  const omittedCount = validMessages.length - selectedMessages.length;

  // Identify older unsummarized messages when unsummarized history exceeds budget or count
  const keepCount = Math.max(2, recentMessagesToKeep);
  const unsummarizedOlderCount = Math.max(0, candidateMessages.length - keepCount);
  const totalCandidateTokens = estimateMessagesTokens(candidateMessages);

  const needsSummarization =
    candidateMessages.length > keepCount + 2 &&
    (totalCandidateTokens > budgetForMessages || unsummarizedOlderCount >= 6);

  const messagesToSummarize = needsSummarization
    ? candidateMessages.slice(0, candidateMessages.length - keepCount)
    : [];

  const payloadMessages = buildChatCompletionMessages(
    selectedMessages,
    combinedSystemPrompt
  );

  return {
    payloadMessages,
    messagesToSummarize,
    stats: {
      totalMessages: validMessages.length,
      sentMessages: selectedMessages.length,
      omittedOlderCount: Math.max(0, omittedCount),
      usedSummary: Boolean(summaryBlock),
      injectedMemoriesCount: relevantMemories.length,
      estimatedTokens: systemTokens + accumulatedTokens,
      needsSummarization,
    },
  };
}

export function buildSummarizationPrompt(
  messagesToSummarize: ChatMessage[],
  previousSummary?: ConversationSummary | null
): OpenAIChatMessagePayload[] {
  const transcript = messagesToSummarize
    .map((m) => {
      const speaker =
        m.role === MessageRole.USER
          ? 'Usuário'
          : m.role === MessageRole.TOOL
            ? `Ferramenta (${m.toolName || 'sandbox'})`
            : 'Assistente';
      const body = m.content.trim() || '[Anexo/Mídia/Chamada de ferramenta]';
      return `${speaker}: ${body}`;
    })
    .join('\n\n');

  const parts: string[] = [];
  if (previousSummary?.summaryText?.trim()) {
    parts.push(`Resumo anterior acumulado:\n${previousSummary.summaryText.trim()}`);
  }
  parts.push(`Novas mensagens para incorporar ao resumo:\n${transcript}`);

  return [
    {
      role: 'system',
      content:
        'Você é um compressor de contexto técnico. Crie um resumo conciso, factual e estruturado em português preservando decisões, preferências do usuário, trechos/nomes de código relevantes, restrições e tarefas pendentes. Não invente informações. Máximo de 220 palavras.',
    },
    {
      role: 'user',
      content: parts.join('\n\n---\n\n'),
    },
  ];
}

export function buildMemoryExtractionPrompt(
  recentMessages: ChatMessage[],
  existingMemories: MemoryItem[]
): OpenAIChatMessagePayload[] {
  const transcript = recentMessages
    .filter((m) => m.role === MessageRole.USER || m.role === MessageRole.ASSISTANT)
    .slice(-10)
    .map((m) => `${m.role === MessageRole.USER ? 'Usuário' : 'Assistente'}: ${m.content.trim()}`)
    .filter(Boolean)
    .join('\n\n');

  const existingTitles = existingMemories.map((m) => `- ${m.title}`).join('\n');

  return [
    {
      role: 'system',
      content:
        'Extraia no máximo 3 fatos duráveis e úteis sobre o usuário (preferências, projetos em andamento, stack ou conhecimentos recorrentes) a partir da conversa. Ignore cumprimentos ou perguntas pontuais. Responda APENAS com um array JSON válido no formato [{"category":"preference|project|knowledge|context","title":"título curto","content":"descrição objetiva","keywords":["palavra1","palavra2"]}]. Se não houver nada relevante a registrar, responda [].',
    },
    {
      role: 'user',
      content: `Memórias já cadastradas (evite duplicar):\n${existingTitles || '(nenhuma)'}\n\nConversa:\n${transcript}`,
    },
  ];
}
