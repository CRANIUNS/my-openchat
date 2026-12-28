import {
  MemoryCategory,
  type MemoryItem,
  type MemorySuggestion,
} from '../types/openchat';
import { createId } from './messages';

const STOPWORDS = new Set([
  'a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'uns', 'umas', 'para', 'por', 'com', 'sem', 'sob', 'sobre', 'que',
  'como', 'quando', 'onde', 'qual', 'quais', 'quem', 'isso', 'isto', 'aquilo',
  'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'seus', 'suas', 'eu', 'voce',
  'ele', 'ela', 'nos', 'eles', 'elas', 'ser', 'estar', 'ter', 'fazer', 'pode',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'how', 'are',
  'was', 'were', 'have', 'has', 'had', 'not', 'but', 'you', 'your',
]);

export function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeQuery(text: string): string[] {
  const normalized = normalizeSearchText(text);
  if (!normalized) return [];
  const tokens = normalized.split(' ').filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return Array.from(new Set(tokens));
}

export function parseKeywordsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,;\n]/)
        .map((k) => k.trim())
        .filter(Boolean)
    )
  );
}

export function scoreMemoryRelevance(memory: MemoryItem, queryTokens: string[]): number {
  if (!memory.isActive) return -1;

  const titleNorm = normalizeSearchText(memory.title);
  const contentNorm = normalizeSearchText(memory.content);
  const keywordsNorm = memory.keywords.map((k) => normalizeSearchText(k));

  let score = 0;

  if (queryTokens.length === 0) {
    // When starting a broad/generic prompt, slightly prioritize core preferences
    return memory.category === MemoryCategory.PREFERENCE ? 1.5 : 0;
  }

  for (const token of queryTokens) {
    if (keywordsNorm.some((k) => k === token || k.includes(token))) {
      score += 4;
    }
    if (titleNorm.includes(token)) {
      score += 3;
    }
    if (contentNorm.includes(token)) {
      score += 1.5;
    }
  }

  // Slight boost for user preferences when there is at least one match
  if (score > 0 && memory.category === MemoryCategory.PREFERENCE) {
    score += 1;
  }

  return score;
}

export function retrieveRelevantMemories(
  memories: MemoryItem[],
  queryText: string,
  options?: {
    maxItems?: number;
    maxCharsBudget?: number;
  }
): MemoryItem[] {
  const maxItems = options?.maxItems ?? 5;
  const maxCharsBudget = options?.maxCharsBudget ?? 1800;

  const active = memories.filter((m) => m.isActive);
  if (active.length === 0) return [];

  const queryTokens = tokenizeQuery(queryText);

  const scored = active
    .map((memory) => ({
      memory,
      score: scoreMemoryRelevance(memory, queryTokens),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.memory.updatedAt - a.memory.updatedAt;
    });

  const selected: MemoryItem[] = [];
  let charCount = 0;

  for (const entry of scored) {
    if (selected.length >= maxItems) break;
    const entryLen = entry.memory.title.length + entry.memory.content.length + 40;
    if (selected.length > 0 && charCount + entryLen > maxCharsBudget) break;
    selected.push(entry.memory);
    charCount += entryLen;
  }

  return selected;
}

export function formatMemoriesSystemBlock(memories: MemoryItem[]): string {
  if (memories.length === 0) return '';
  const lines = memories.map(
    (m) => `- [${m.category}] ${m.title}: ${m.content}`
  );
  return [
    'Memórias relevantes do usuário (use apenas quando pertinente, sem inventar fatos):',
    ...lines,
  ].join('\n');
}

export function parseMemorySuggestionsJson(
  rawText: string,
  sourceConversationId?: string
): MemorySuggestion[] {
  const cleaned = rawText
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();

  const jsonStart = cleaned.indexOf('[');
  const jsonEnd = cleaned.lastIndexOf(']');
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
    return [];
  }

  try {
    const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1));
    if (!Array.isArray(parsed)) return [];

    const suggestions: MemorySuggestion[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const title = typeof obj.title === 'string' ? obj.title.trim() : '';
      const content = typeof obj.content === 'string' ? obj.content.trim() : '';
      if (!title || !content) continue;

      const rawCategory = String(obj.category || 'knowledge').toLowerCase();
      const category = Object.values(MemoryCategory).includes(rawCategory as MemoryCategory)
        ? (rawCategory as MemoryCategory)
        : MemoryCategory.KNOWLEDGE;

      const keywords = Array.isArray(obj.keywords)
        ? obj.keywords.map((k) => String(k).trim()).filter(Boolean)
        : [];

      suggestions.push({
        id: createId('sug'),
        category,
        title,
        content,
        keywords,
        sourceConversationId,
      });
    }
    return suggestions.slice(0, 4);
  } catch {
    return [];
  }
}
