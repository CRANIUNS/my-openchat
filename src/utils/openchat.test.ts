import test from 'node:test';
import assert from 'node:assert/strict';

import { buildApiUrl, isSafeImageUrl, isValidHttpUrl, normalizeBaseUrl } from './url';
import { groupModelsByCategory, mergeModelsLists, parseModelsPayload } from './models';
import { extractRoutingMetadata, parseFallbackTrail } from './routing';
import { createSseBufferProcessor, parseSseLine } from './sse';
import { buildChatCompletionMessages, deriveConversationTitle, validateImageFile } from './messages';
import { parseApiError } from './errors';
import { MessageRole, type ChatMessage } from '../types/openchat';

test('URL normalization strips trailing slash and /v1 suffix', () => {
  assert.equal(normalizeBaseUrl('https://api.example.com/'), 'https://api.example.com');
  assert.equal(normalizeBaseUrl('https://api.example.com/v1/'), 'https://api.example.com');
  assert.equal(buildApiUrl('https://api.example.com/v1', '/v1/models'), 'https://api.example.com/v1/models');
  assert.equal(isValidHttpUrl('https://api.example.com'), true);
  assert.equal(isValidHttpUrl('ftp://api.example.com'), false);
  assert.equal(isSafeImageUrl('data:image/png;base64,AAAA'), true);
  assert.equal(isSafeImageUrl('javascript:alert(1)'), false);
});

test('Dynamic models parser classifies strategies, custom profiles, and individual models', () => {
  const allPayload = {
    data: [
      { id: 'auto', owned_by: 'openchat' },
      { id: 'auto:fast', owned_by: 'openchat' },
      { id: 'profile:coding-pro', type: 'profile' },
      { id: 'gpt-4o', owned_by: 'openai', capabilities: ['vision'] },
      { id: 'llama-3.3-70b', owned_by: 'groq' },
      { id: 'flux-schnell', owned_by: 'together' },
    ],
  };
  const availPayload = {
    data: [
      { id: 'auto' },
      { id: 'auto:fast' },
      { id: 'gpt-4o' },
    ],
  };

  const all = parseModelsPayload(allPayload);
  const avail = parseModelsPayload(availPayload);
  const merged = mergeModelsLists(all, avail);

  const groupedOnlyAvail = groupModelsByCategory(merged, true);
  assert.equal(groupedOnlyAvail.strategies.length, 2);
  assert.equal(groupedOnlyAvail.profiles.length, 0);
  assert.equal(groupedOnlyAvail.individuals.length, 1);
  assert.equal(groupedOnlyAvail.individuals[0].id, 'gpt-4o');
  assert.equal(groupedOnlyAvail.individuals[0].capabilities?.vision, true);

  const groupedAll = groupModelsByCategory(merged, false);
  assert.equal(groupedAll.profiles.length, 1);
  assert.equal(groupedAll.individuals.length, 3);
  assert.equal(
    groupedAll.individuals.find((m) => m.id === 'flux-schnell')?.capabilities?.imageGen,
    true
  );
});

test('Routing metadata parser reads X-Routed-Via, X-Fallback-Attempts, and X-Fallback-Trail', () => {
  const headers = new Headers({
    'x-routed-via': 'groq/llama-3.3-70b-versatile',
    'x-fallback-attempts': '2',
    'x-fallback-trail': 'openai/gpt-4o -> anthropic/claude-3.5 -> groq/llama-3.3-70b-versatile',
  });

  const meta = extractRoutingMetadata(headers, 'llama-3.3-70b-versatile', 340);
  assert.equal(meta.routedVia, 'groq/llama-3.3-70b-versatile');
  assert.equal(meta.fallbackAttempts, 2);
  assert.deepEqual(meta.fallbackTrail, [
    'openai/gpt-4o',
    'anthropic/claude-3.5',
    'groq/llama-3.3-70b-versatile',
  ]);
  assert.equal(meta.exposedHeadersPresent, true);
  assert.equal(meta.latencyMs, 340);

  assert.deepEqual(
    parseFallbackTrail('["provider-a (429)", "provider-b (200)"]'),
    ['provider-a (429)', 'provider-b (200)']
  );
});

test('SSE parser handles split chunks, deltas, usage, and [DONE]', () => {
  const tokens: string[] = [];
  let seenDone = false;
  let seenModel = '';
  let seenTokens = 0;

  const processor = createSseBufferProcessor((delta) => {
    if (delta.done) seenDone = true;
    if (delta.content) tokens.push(delta.content);
    if (delta.model) seenModel = delta.model;
    if (delta.usage?.total_tokens) seenTokens = delta.usage.total_tokens;
  });

  processor.push('data: {"model":"groq/llama","choices":[{"delta":{"content":"Olá"}}]}\n');
  processor.push('data: {"choices":[{"delta":{"content":" mundo"}}]}\n');
  processor.push('data: {"usage":{"total_tokens":42},"choices":[]}\n');
  processor.push('data: [DONE]\n');
  processor.flush();

  assert.equal(tokens.join(''), 'Olá mundo');
  assert.equal(seenModel, 'groq/llama');
  assert.equal(seenTokens, 42);
  assert.equal(seenDone, true);

  const errDelta = parseSseLine('data: {"error":{"message":"Rate limit exceeded"}}');
  assert.equal(errDelta?.errorMessage, 'Rate limit exceeded');
});

test('Multimodal chat payload builder constructs OpenAI image_url blocks and system message', () => {
  const messages: ChatMessage[] = [
    {
      id: 'm1',
      role: MessageRole.USER,
      content: 'O que há nesta foto?',
      createdAt: 1,
      attachments: [
        {
          id: 'a1',
          name: 'foto.png',
          mimeType: 'image/png',
          source: 'upload',
          url: 'data:image/png;base64,ABC123',
        },
      ],
    },
    {
      id: 'm2',
      role: MessageRole.ASSISTANT,
      content: 'É um diagrama técnico.',
      createdAt: 2,
    },
  ];

  const payload = buildChatCompletionMessages(messages, 'Seja conciso.');
  assert.equal(payload.length, 3);
  assert.equal(payload[0].role, 'system');
  assert.equal(payload[0].content, 'Seja conciso.');
  assert.equal(payload[1].role, 'user');
  assert.ok(Array.isArray(payload[1].content));
  assert.deepEqual(payload[1].content, [
    { type: 'text', text: 'O que há nesta foto?' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,ABC123' } },
  ]);

  assert.equal(validateImageFile({ type: 'image/gif', size: 100, name: 'x.gif' }) !== null, true);
  assert.equal(validateImageFile({ type: 'image/webp', size: 1024, name: 'x.webp' }), null);
  assert.equal(deriveConversationTitle('   Analisar   arquivo   '), 'Analisar arquivo');
});

test('Error parser handles 401 and 429 rate limits with Retry-After', () => {
  const headers = new Headers({ 'Retry-After': '30s' });
  const rateErr = parseApiError(429, JSON.stringify({ error: { message: 'Too many requests' } }), headers);
  assert.equal(rateErr.isRateLimit, true);
  assert.equal(rateErr.retryAfter, '30s');

  const authErr = parseApiError(401, '');
  assert.equal(authErr.status, 401);
  assert.equal(authErr.code, 'unauthorized');
});
