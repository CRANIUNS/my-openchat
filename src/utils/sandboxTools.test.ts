import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SANDBOX_OPENAI_TOOLS,
  SANDBOX_TOOL_NAMES,
  classifyToolRisk,
  getToolDisplayLabel,
  safeParseToolArgs,
} from './sandboxTools';
import { checkModelToolSupport, parseModelsPayload } from './models';
import { createSseBufferProcessor, createToolCallAccumulator, parseSseLine } from './sse';
import { buildChatCompletionMessages } from './messages';
import { buildSmartContext } from './contextManager';
import { MessageRole, type ChatMessage } from '../types/openchat';
import {
  resolveSandboxPath,
  validateGitUrl,
  validatePackageNames,
} from '../../sandbox-gateway/src/security';

test('SANDBOX_OPENAI_TOOLS defines all 12 expected tools with valid schemas', () => {
  const expectedNames = [
    'create_sandbox',
    'execute_command',
    'execute_code',
    'read_file',
    'write_file',
    'list_files',
    'delete_file',
    'install_package',
    'git_operation',
    'start_preview',
    'get_execution_logs',
    'stop_sandbox',
  ];

  assert.equal(SANDBOX_OPENAI_TOOLS.length, expectedNames.length);
  for (const name of expectedNames) {
    assert.equal(SANDBOX_TOOL_NAMES.has(name), true, `Missing tool ${name}`);
    assert.ok(getToolDisplayLabel(name).length > 0);
  }
});

test('safeParseToolArgs handles valid JSON, empty string, arrays, and malformed JSON', () => {
  assert.deepEqual(safeParseToolArgs('{"path":"src/index.ts"}'), { path: 'src/index.ts' });
  assert.deepEqual(safeParseToolArgs(''), {});
  assert.deepEqual(safeParseToolArgs('[1,2,3]'), {});
  assert.deepEqual(safeParseToolArgs('{bad json'), {});
});

test('classifyToolRisk gates destructive, git write, and network shell operations when approval is enabled', () => {
  assert.equal(classifyToolRisk('delete_file', { path: 'app.py' }, true).requiresApproval, true);
  assert.equal(classifyToolRisk('delete_file', { path: 'app.py' }, false).requiresApproval, false);
  assert.equal(classifyToolRisk('stop_sandbox', {}, true).requiresApproval, true);

  assert.equal(
    classifyToolRisk('git_operation', { operation: 'clone', repoUrl: 'https://github.com/org/repo' }, true)
      .requiresApproval,
    true
  );
  assert.equal(
    classifyToolRisk('git_operation', { operation: 'commit', message: 'feat: init' }, true).requiresApproval,
    true
  );
  assert.equal(
    classifyToolRisk('git_operation', { operation: 'status' }, true).requiresApproval,
    false
  );

  assert.equal(
    classifyToolRisk('execute_command', { command: 'rm -rf ./dist' }, true).requiresApproval,
    true
  );
  assert.equal(
    classifyToolRisk('execute_command', { command: 'curl https://example.com' }, true, true)
      .requiresApproval,
    true
  );
  assert.equal(
    classifyToolRisk('execute_command', { command: 'curl https://example.com' }, true, false)
      .requiresApproval,
    false
  );

  assert.equal(classifyToolRisk('read_file', { path: 'README.md' }, true).requiresApproval, false);
  assert.equal(classifyToolRisk('list_files', {}, true).requiresApproval, false);
  assert.equal(
    classifyToolRisk('execute_code', { language: 'python', code: 'print(1)' }, true).requiresApproval,
    false
  );
});

test('checkModelToolSupport detects explicit capabilities, supported_parameters, routing strategies, and model families', () => {
  const models = parseModelsPayload({
    data: [
      { id: 'auto' },
      { id: 'auto:smart' },
      { id: 'custom-agent', supported_parameters: ['tools', 'temperature'] },
      { id: 'whisper-large-v3' },
      { id: 'flux-schnell' },
      { id: 'gpt-4o-mini' },
      { id: 'obscure-local-7b' },
    ],
  });

  assert.equal(checkModelToolSupport('auto', models), 'supported');
  assert.equal(checkModelToolSupport('auto:smart', models), 'supported');
  assert.equal(checkModelToolSupport('custom-agent', models), 'supported');
  assert.equal(checkModelToolSupport('gpt-4o-mini', models), 'supported');
  assert.equal(checkModelToolSupport('whisper-large-v3', models), 'unsupported');
  assert.equal(checkModelToolSupport('flux-schnell', models), 'unsupported');
  assert.equal(checkModelToolSupport('obscure-local-7b', models), 'unknown');
});

test('SSE tool call accumulator assembles split delta.tool_calls and complete choice.message.tool_calls', () => {
  const acc = createToolCallAccumulator();
  let finishReason: string | null | undefined;

  const processor = createSseBufferProcessor((delta) => {
    if (delta.toolCallsDelta) {
      acc.pushDeltas(delta.toolCallsDelta);
    }
    if (delta.toolCallsComplete) {
      acc.setComplete(delta.toolCallsComplete);
    }
    if (delta.finishReason !== undefined) {
      finishReason = delta.finishReason;
    }
  });

  processor.push(
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":\\""}}]}}]}\n'
  );
  processor.push(
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"main.py\\",\\"content\\":\\"print(1)\\"}"}}]}}]}\n'
  );
  processor.push(
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n'
  );
  processor.push('data: [DONE]\n');
  processor.flush();

  const assembled = acc.getToolCalls();
  assert.equal(finishReason, 'tool_calls');
  assert.equal(assembled.length, 1);
  assert.equal(assembled[0].id, 'call_1');
  assert.equal(assembled[0].function.name, 'write_file');
  assert.deepEqual(JSON.parse(assembled[0].function.arguments), {
    path: 'main.py',
    content: 'print(1)',
  });

  const completeParsed = parseSseLine(
    'data: {"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_99","type":"function","function":{"name":"list_files","arguments":{}}}]},"finish_reason":"tool_calls"}]}'
  );
  assert.equal(completeParsed?.toolCallsComplete?.length, 1);
  assert.equal(completeParsed?.toolCallsComplete?.[0].function.name, 'list_files');
  assert.equal(completeParsed?.toolCallsComplete?.[0].function.arguments, '{}');
});

test('buildChatCompletionMessages and buildSmartContext preserve assistant tool_calls paired with tool results', () => {
  const messages: ChatMessage[] = [
    {
      id: 'm1',
      role: MessageRole.USER,
      content: 'Primeiro turno antigo ' + 'X'.repeat(800),
      createdAt: 1,
    },
    {
      id: 'm2',
      role: MessageRole.ASSISTANT,
      content: 'Resposta antiga ' + 'Y'.repeat(800),
      createdAt: 2,
    },
    {
      id: 'm3',
      role: MessageRole.USER,
      content: 'Crie um arquivo hello.py',
      createdAt: 3,
    },
    {
      id: 'm4',
      role: MessageRole.ASSISTANT,
      content: '',
      createdAt: 4,
      toolCalls: [
        {
          id: 'call_write_1',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: '{"path":"hello.py","content":"print(42)"}',
          },
        },
      ],
    },
    {
      id: 'm5',
      role: MessageRole.TOOL,
      toolCallId: 'call_write_1',
      toolName: 'write_file',
      content: '{"ok":true}',
      createdAt: 5,
    },
  ];

  const payload = buildChatCompletionMessages(messages.slice(2));
  assert.equal(payload[0].role, 'user');
  assert.equal(payload[1].role, 'assistant');
  assert.equal((payload[1] as { content: string | null }).content, null);
  assert.equal((payload[1] as { tool_calls?: unknown[] }).tool_calls?.length, 1);
  assert.equal(payload[2].role, 'tool');
  assert.equal((payload[2] as { tool_call_id: string }).tool_call_id, 'call_write_1');

  const smart = buildSmartContext({
    messages,
    globalMemories: [],
    globalMemoryEnabled: false,
    maxContextTokens: 900,
    recentMessagesToKeep: 3,
  });

  // Never start with an orphaned role: 'tool' message
  const firstNonSystem = smart.payloadMessages.find((m) => m.role !== 'system');
  assert.ok(firstNonSystem && firstNonSystem.role !== 'tool');
  const hasToolResult = smart.payloadMessages.some((m) => m.role === 'tool');
  const hasAssistantToolCall = smart.payloadMessages.some(
    (m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0
  );
  assert.equal(hasToolResult, true);
  assert.equal(hasAssistantToolCall, true);
});

test('Sandbox gateway security helpers enforce path confinement, HTTPS-only non-private Git URLs, and safe packages', () => {
  const allowedRoots = ['/workspace', '/tmp'];
  assert.equal(resolveSandboxPath('src/app.py', allowedRoots, '/workspace'), '/workspace/src/app.py');
  assert.equal(resolveSandboxPath('/tmp/out.log', allowedRoots, '/workspace'), '/tmp/out.log');
  assert.throws(() => resolveSandboxPath('../../etc/passwd', allowedRoots, '/workspace'), /Acesso negado/);
  assert.throws(() => resolveSandboxPath('/etc/shadow', allowedRoots, '/workspace'), /Acesso negado/);
  assert.throws(() => resolveSandboxPath('bad\0path', allowedRoots, '/workspace'), /inválido/);

  assert.equal(
    validateGitUrl('https://github.com/vercel/next.js.git'),
    'https://github.com/vercel/next.js.git'
  );
  assert.throws(() => validateGitUrl('http://github.com/vercel/next.js.git'), /HTTPS/);
  assert.throws(() => validateGitUrl('https://127.0.0.1/repo.git'), /bloqueado/);
  assert.throws(() => validateGitUrl('https://169.254.169.254/latest/meta-data'), /bloqueado/);
  assert.throws(() => validateGitUrl('https://192.168.1.10/repo.git'), /bloqueado/);

  assert.deepEqual(validatePackageNames(['express', '@types/node', 'pydantic==2.9.0']), [
    'express',
    '@types/node',
    'pydantic==2.9.0',
  ]);
  assert.throws(() => validatePackageNames(['--global']), /Flags/);
  assert.throws(() => validatePackageNames(['express; rm -rf /']), /inválido/);
});
