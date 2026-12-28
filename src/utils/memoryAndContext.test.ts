import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MemoryCategory,
  MessageRole,
  type ChatMessage,
  type Conversation,
  type MemoryItem,
  type SyncOutboxItem,
} from '../types/openchat';
import {
  parseMemorySuggestionsJson,
  retrieveRelevantMemories,
} from './memoryMatcher';
import {
  buildSmartContext,
  buildSummarizationPrompt,
} from './contextManager';
import { createBackupPayload, parseAndValidateBackup } from './backup';
import { isSecureEndpointUrl } from './url';
import {
  mergeConversationsWithoutDuplicates,
  mergeMemoriesWithoutDuplicates,
} from '../services/syncEngine';

test('retrieveRelevantMemories selects only relevant active memories and avoids dumping unrelated ones', () => {
  const memories: MemoryItem[] = [
    {
      id: 'm1',
      category: MemoryCategory.PROJECT,
      title: 'Projeto Northflank',
      content: 'Usamos PostgreSQL e PostgREST no Northflank com RLS ativo.',
      keywords: ['northflank', 'postgres', 'postgrest'],
      isActive: true,
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'm2',
      category: MemoryCategory.PREFERENCE,
      title: 'Receita de bolo',
      content: 'Gosta de bolo de cenoura com cobertura de chocolate.',
      keywords: ['culinaria', 'bolo'],
      isActive: true,
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'm3',
      category: MemoryCategory.KNOWLEDGE,
      title: 'PostgREST desativado',
      content: 'Memória desativada sobre PostgREST.',
      keywords: ['postgrest'],
      isActive: false,
      createdAt: 100,
      updatedAt: 100,
    },
  ];

  const matched = retrieveRelevantMemories(memories, 'Como configurar o PostgREST no Northflank?');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'm1');
});

test('parseMemorySuggestionsJson parses markdown-fenced JSON arrays safely', () => {
  const raw = '```json\n[{"category":"project","title":"Frontend Vercel","content":"SPA estático React + Vite","keywords":["vercel","vite"]}]\n```';
  const parsed = parseMemorySuggestionsJson(raw, 'conv-1');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].category, MemoryCategory.PROJECT);
  assert.equal(parsed[0].title, 'Frontend Vercel');
  assert.equal(parsed[0].sourceConversationId, 'conv-1');
  assert.deepEqual(parseMemorySuggestionsJson('sem json'), []);
});

test('buildSmartContext enforces token budget, uses summary, and marks older messages for summarization', () => {
  const longText = 'A'.repeat(600); // ~158 tokens each
  const messages: ChatMessage[] = Array.from({ length: 14 }, (_, idx) => ({
    id: `msg-${idx + 1}`,
    role: idx % 2 === 0 ? MessageRole.USER : MessageRole.ASSISTANT,
    content: `Mensagem ${idx + 1}: ${longText}`,
    createdAt: idx + 1,
  }));

  const memories: MemoryItem[] = [
    {
      id: 'mem-1',
      category: MemoryCategory.PROJECT,
      title: 'Mensagem',
      content: 'Contexto de teste.',
      keywords: ['mensagem'],
      isActive: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  const result = buildSmartContext({
    messages,
    existingSummary: {
      id: 'sum-1',
      conversationId: 'c1',
      summaryText: 'Usuário iniciou projeto de chat com PostgreSQL.',
      summarizedUpToMessageId: 'msg-4',
      summarizedMessageCount: 4,
      tokenEstimate: 15,
      createdAt: 10,
    },
    globalMemories: memories,
    globalMemoryEnabled: true,
    systemPrompt: 'Seja objetivo.',
    maxContextTokens: 1200,
    recentMessagesToKeep: 4,
  });

  assert.equal(result.stats.usedSummary, true);
  assert.equal(result.stats.injectedMemoriesCount, 1);
  assert.ok(result.stats.sentMessages < messages.length);
  assert.equal(result.stats.needsSummarization, true);
  // msg-1..msg-4 were already summarized, and recent 4 (msg-11..msg-14) are preserved -> msg-5..msg-10 to summarize
  assert.equal(result.messagesToSummarize[0].id, 'msg-5');
  assert.equal(result.messagesToSummarize[result.messagesToSummarize.length - 1].id, 'msg-10');

  const sumPrompt = buildSummarizationPrompt(result.messagesToSummarize);
  assert.equal(sumPrompt[0].role, 'system');
  assert.ok(String(sumPrompt[1].content).includes('Mensagem 5'));
});

test('Backup export and import validates payload and rejects invalid JSON', () => {
  const convs: Conversation[] = [
    {
      id: 'c1',
      title: 'Teste',
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    },
  ];
  const mems: MemoryItem[] = [];
  const json = JSON.stringify(createBackupPayload(convs, mems));
  const imported = parseAndValidateBackup(json);
  assert.equal(imported.conversations.length, 1);
  assert.equal(imported.conversations[0].id, 'c1');

  assert.throws(() => parseAndValidateBackup('{bad json'), /JSON malformado/);
  assert.throws(() => parseAndValidateBackup('{}'), /lista de conversas ausente/);
});

test('Sync reconciliation deduplicates messages and respects pending outbox deletes', () => {
  const remote: Conversation[] = [
    {
      id: 'c1',
      title: 'Remota',
      createdAt: 1,
      updatedAt: 10,
      messages: [
        { id: 'm1', role: MessageRole.USER, content: 'Oi', createdAt: 1 },
      ],
    },
    {
      id: 'c2',
      title: 'Para deletar',
      createdAt: 1,
      updatedAt: 10,
      messages: [],
    },
  ];

  const local: Conversation[] = [
    {
      id: 'c1',
      title: 'Remota',
      createdAt: 1,
      updatedAt: 20,
      messages: [
        { id: 'm1', role: MessageRole.USER, content: 'Oi', createdAt: 1 },
        { id: 'm2', role: MessageRole.ASSISTANT, content: 'Olá local', createdAt: 2 },
      ],
    },
  ];

  const outbox: SyncOutboxItem[] = [
    {
      id: 'conversation:c2:delete',
      entityType: 'conversation',
      operation: 'delete',
      entityId: 'c2',
      payload: null,
      createdAt: 15,
      retryCount: 0,
    },
  ];

  const merged = mergeConversationsWithoutDuplicates(remote, local, outbox);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'c1');
  assert.equal(merged[0].messages.length, 2);

  const mergedMems = mergeMemoriesWithoutDuplicates([], [], []);
  assert.equal(mergedMems.length, 0);
});

test('isSecureEndpointUrl requires HTTPS for remote URLs and allows localhost for dev', () => {
  assert.equal(isSecureEndpointUrl('https://postgrest.northflank.app'), true);
  assert.equal(isSecureEndpointUrl('http://localhost:3001'), true);
  assert.equal(isSecureEndpointUrl('http://127.0.0.1:3001'), true);
  assert.equal(isSecureEndpointUrl('http://insecure.example.com'), false);
});
