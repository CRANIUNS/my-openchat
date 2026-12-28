import {
  MemoryCategory,
  MessageRole,
  type AuthSession,
  type ChatMessage,
  type Conversation,
  type ConversationSummary,
  type GeneratedImage,
  type ImageAttachment,
  type MemoryItem,
  type SandboxExecutionRecord,
  type SandboxLifecycleState,
  type SandboxProviderId,
  type SandboxRecord,
  type SandboxResourceLimits,
  type ToolCallRequest,
} from '../types/openchat';
import { buildApiUrl, isSecureEndpointUrl } from '../utils/url';
import { createId } from '../utils/messages';

export class PostgrestError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'PostgrestError';
    this.status = status;
  }
}

function ensureSecureUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed || !isSecureEndpointUrl(trimmed)) {
    throw new PostgrestError(
      'A URL do PostgREST deve utilizar HTTPS (ou http://localhost em desenvolvimento).'
    );
  }
  return trimmed;
}

function authHeaders(token?: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extra || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function parsePostgrestError(res: Response): Promise<PostgrestError> {
  let msg = `Erro PostgREST (${res.status})`;
  try {
    const json = (await res.json()) as { message?: string; details?: string; hint?: string };
    msg = json.message || json.details || msg;
  } catch {
    // ignore non-json
  }
  return new PostgrestError(msg, res.status);
}

export async function loginWithPostgrest(
  postgrestUrl: string,
  email: string,
  password: string
): Promise<AuthSession> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/rpc/login_user'), {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ p_email: email.trim(), p_password: password }),
  });

  if (!res.ok) {
    throw await parsePostgrestError(res);
  }

  const data = (await res.json()) as {
    token?: string;
    user?: { id: string; email: string; display_name?: string | null };
  };

  if (!data.token || !data.user?.id) {
    throw new PostgrestError('Resposta de autenticação inválida do PostgREST.');
  }

  return {
    token: data.token,
    user: {
      id: data.user.id,
      email: data.user.email,
      displayName: data.user.display_name ?? null,
    },
  };
}

export async function registerWithPostgrest(
  postgrestUrl: string,
  email: string,
  password: string,
  displayName?: string
): Promise<AuthSession> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/rpc/register_user'), {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      p_email: email.trim(),
      p_password: password,
      p_display_name: displayName?.trim() || null,
    }),
  });

  if (!res.ok) {
    throw await parsePostgrestError(res);
  }

  const data = (await res.json()) as {
    token?: string;
    user?: { id: string; email: string; display_name?: string | null };
  };

  if (!data.token || !data.user?.id) {
    throw new PostgrestError('Resposta de cadastro inválida do PostgREST.');
  }

  return {
    token: data.token,
    user: {
      id: data.user.id,
      email: data.user.email,
      displayName: data.user.display_name ?? null,
    },
  };
}

export async function verifyJwtSession(
  postgrestUrl: string,
  token: string
): Promise<AuthSession> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(
    buildApiUrl(base, '/users?select=id,email,display_name&limit=1'),
    {
      method: 'GET',
      headers: authHeaders(token),
    }
  );

  if (!res.ok) {
    throw await parsePostgrestError(res);
  }

  const rows = (await res.json()) as Array<{
    id: string;
    email: string;
    display_name?: string | null;
  }>;

  if (!Array.isArray(rows) || rows.length === 0) {
    // Fallback decode JWT sub claim if user row hasn't been queried yet
    const parts = token.split('.');
    if (parts.length === 3) {
      try {
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload.sub) {
          return {
            token,
            user: {
              id: String(payload.sub),
              email: String(payload.email || 'usuario@autenticado'),
            },
          };
        }
      } catch {
        // ignore
      }
    }
    throw new PostgrestError('Token JWT válido, mas perfil de usuário não encontrado em public.users.');
  }

  return {
    token,
    user: {
      id: rows[0].id,
      email: rows[0].email,
      displayName: rows[0].display_name ?? null,
    },
  };
}

interface RawAttachmentRow {
  id: string;
  kind: string;
  storage_provider?: string;
  object_key?: string | null;
  object_url: string;
  mime_type?: string | null;
  file_name?: string | null;
  size_bytes?: number | null;
  metadata?: Record<string, unknown>;
}

interface RawMessageRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  reasoning?: string | null;
  tool_calls?: ToolCallRequest[] | null;
  tool_call_id?: string | null;
  tool_name?: string | null;
  model_used?: string | null;
  routed_via?: string | null;
  fallback_attempts?: number | null;
  fallback_trail?: string[] | null;
  usage?: ChatMessage['usage'] | null;
  error?: ChatMessage['error'] | null;
  latency_ms?: number | null;
  generated_images?: GeneratedImage[] | null;
  created_at: string;
  attachments?: RawAttachmentRow[];
}

interface RawSummaryRow {
  id: string;
  conversation_id: string;
  summary_text: string;
  summarized_up_to_message_id?: string | null;
  summarized_message_count?: number;
  token_estimate?: number;
  model_used?: string | null;
  created_at: string;
}

interface RawConversationRow {
  id: string;
  title: string;
  model?: string | null;
  system_prompt?: string | null;
  is_archived?: boolean;
  created_at: string;
  updated_at: string;
  messages?: RawMessageRow[];
  summaries?: RawSummaryRow[];
}

interface RawMemoryRow {
  id: string;
  category: string;
  title: string;
  content: string;
  keywords?: string[];
  is_active: boolean;
  source_conversation_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSandboxRow {
  id: string;
  conversation_id?: string | null;
  provider: string;
  external_sandbox_id: string;
  status: string;
  workdir: string;
  preview_url?: string | null;
  preview_port?: number | null;
  resource_limits?: SandboxResourceLimits | null;
  created_at: string;
  last_used_at: string;
  updated_at: string;
}

interface RawSandboxExecutionRow {
  id: string;
  sandbox_record_id: string;
  conversation_id?: string | null;
  tool_name: string;
  input_summary?: Record<string, unknown> | null;
  status: string;
  exit_code?: number | null;
  stdout?: string | null;
  stderr?: string | null;
  duration_ms?: number | null;
  created_at: string;
}

export function mapRemoteConversationRow(row: RawConversationRow): Conversation {
  const sortedMsgs = [...(row.messages || [])].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  const messages: ChatMessage[] = sortedMsgs.map((m) => {
    const inputAttachments: ImageAttachment[] = [];
    const generatedFromAttachments: GeneratedImage[] = [];

    for (const att of m.attachments || []) {
      if (att.kind === 'generated_image') {
        generatedFromAttachments.push({
          url: att.object_url,
          objectKey: att.object_key || undefined,
          storageProvider: att.storage_provider as ImageAttachment['storageProvider'],
          revised_prompt:
            typeof att.metadata?.revised_prompt === 'string'
              ? att.metadata.revised_prompt
              : undefined,
        });
      } else {
        inputAttachments.push({
          id: att.id,
          url: att.object_url,
          name: att.file_name || 'imagem',
          mimeType: att.mime_type || 'image/png',
          source: att.storage_provider === 'inline_data_url' ? 'upload' : 'url',
          storageProvider: att.storage_provider as ImageAttachment['storageProvider'],
          objectKey: att.object_key || undefined,
          sizeBytes: att.size_bytes ?? undefined,
        });
      }
    }

    const generatedImages =
      m.generated_images && m.generated_images.length > 0
        ? m.generated_images
        : generatedFromAttachments.length > 0
          ? generatedFromAttachments
          : undefined;

    const hasRouting = Boolean(
      m.routed_via ||
        (m.fallback_attempts !== null && m.fallback_attempts !== undefined) ||
        (m.fallback_trail && m.fallback_trail.length > 0) ||
        (m.latency_ms !== null && m.latency_ms !== undefined)
    );

    return {
      id: m.id,
      role: (m.role as MessageRole) || MessageRole.ASSISTANT,
      content: m.content || '',
      reasoning: m.reasoning || undefined,
      toolCalls: Array.isArray(m.tool_calls) && m.tool_calls.length > 0 ? m.tool_calls : undefined,
      toolCallId: m.tool_call_id || undefined,
      toolName: m.tool_name || undefined,
      attachments: inputAttachments.length > 0 ? inputAttachments : undefined,
      generatedImages,
      createdAt: new Date(m.created_at).getTime(),
      modelUsed: m.model_used || undefined,
      usage: m.usage || undefined,
      error: m.error || undefined,
      routing: hasRouting
        ? {
            routedVia: m.routed_via || undefined,
            fallbackAttempts: m.fallback_attempts ?? undefined,
            fallbackTrail: m.fallback_trail || undefined,
            responseModel: m.model_used || undefined,
            latencyMs: m.latency_ms ?? undefined,
            exposedHeadersPresent: Boolean(m.routed_via),
          }
        : undefined,
    };
  });

  const sortedSummaries = [...(row.summaries || [])].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  const latestSummary: ConversationSummary | null = sortedSummaries[0]
    ? {
        id: sortedSummaries[0].id,
        conversationId: sortedSummaries[0].conversation_id,
        summaryText: sortedSummaries[0].summary_text,
        summarizedUpToMessageId: sortedSummaries[0].summarized_up_to_message_id ?? null,
        summarizedMessageCount: sortedSummaries[0].summarized_message_count ?? 0,
        tokenEstimate: sortedSummaries[0].token_estimate ?? 0,
        modelUsed: sortedSummaries[0].model_used || undefined,
        createdAt: new Date(sortedSummaries[0].created_at).getTime(),
      }
    : null;

  return {
    id: row.id,
    title: row.title,
    model: row.model || undefined,
    systemPrompt: row.system_prompt ?? undefined,
    isArchived: Boolean(row.is_archived),
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
    summary: latestSummary,
    messages,
  };
}

export function mapRemoteMemoryRow(row: RawMemoryRow): MemoryItem {
  return {
    id: row.id,
    category: Object.values(MemoryCategory).includes(row.category as MemoryCategory)
      ? (row.category as MemoryCategory)
      : MemoryCategory.KNOWLEDGE,
    title: row.title,
    content: row.content,
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    isActive: row.is_active,
    sourceConversationId: row.source_conversation_id ?? null,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

export function mapRemoteSandboxRow(row: RawSandboxRow): SandboxRecord {
  const provider: SandboxProviderId =
    row.provider === 'e2b' || row.provider === 'modal' ? row.provider : 'daytona';
  const status: SandboxLifecycleState =
    row.status === 'creating' ||
    row.status === 'running' ||
    row.status === 'stopped' ||
    row.status === 'paused' ||
    row.status === 'error' ||
    row.status === 'deleted'
      ? row.status
      : 'stopped';

  return {
    id: row.id,
    conversationId: row.conversation_id ?? null,
    provider,
    externalSandboxId: row.external_sandbox_id,
    status,
    workdir: row.workdir || '/workspace',
    previewUrl: row.preview_url ?? null,
    previewPort: row.preview_port ?? null,
    resourceLimits: row.resource_limits || undefined,
    createdAt: new Date(row.created_at).getTime(),
    lastUsedAt: new Date(row.last_used_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

export function mapRemoteSandboxExecutionRow(
  row: RawSandboxExecutionRow
): SandboxExecutionRecord {
  const status: SandboxExecutionRecord['status'] =
    row.status === 'pending_approval' ||
    row.status === 'running' ||
    row.status === 'success' ||
    row.status === 'error' ||
    row.status === 'aborted' ||
    row.status === 'rejected'
      ? row.status
      : 'error';

  return {
    id: row.id,
    sandboxRecordId: row.sandbox_record_id,
    conversationId: row.conversation_id ?? null,
    toolName: row.tool_name,
    inputSummary:
      row.input_summary && typeof row.input_summary === 'object' ? row.input_summary : {},
    status,
    exitCode: row.exit_code ?? null,
    stdout: row.stdout ?? null,
    stderr: row.stderr ?? null,
    durationMs: row.duration_ms ?? null,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function fetchRemoteSnapshot(
  postgrestUrl: string,
  token: string
): Promise<{
  conversations: Conversation[];
  memories: MemoryItem[];
  sandboxes: SandboxRecord[];
  sandboxExecutions: SandboxExecutionRecord[];
}> {
  const base = ensureSecureUrl(postgrestUrl);
  const [convRes, memRes, sbxRes, execRes] = await Promise.all([
    fetch(
      buildApiUrl(
        base,
        '/conversations?select=*,messages(*,attachments(*)),summaries(*)&order=updated_at.desc'
      ),
      { method: 'GET', headers: authHeaders(token) }
    ),
    fetch(buildApiUrl(base, '/memories?select=*&order=updated_at.desc'), {
      method: 'GET',
      headers: authHeaders(token),
    }),
    fetch(buildApiUrl(base, '/sandboxes?select=*&order=updated_at.desc'), {
      method: 'GET',
      headers: authHeaders(token),
    }),
    fetch(buildApiUrl(base, '/sandbox_executions?select=*&order=created_at.desc&limit=200'), {
      method: 'GET',
      headers: authHeaders(token),
    }),
  ]);

  if (!convRes.ok) throw await parsePostgrestError(convRes);
  if (!memRes.ok) throw await parsePostgrestError(memRes);

  const convRows = (await convRes.json()) as RawConversationRow[];
  const memRows = (await memRes.json()) as RawMemoryRow[];

  let sbxRows: RawSandboxRow[] = [];
  if (sbxRes.ok) {
    sbxRows = (await sbxRes.json()) as RawSandboxRow[];
  } else if (sbxRes.status !== 404) {
    throw await parsePostgrestError(sbxRes);
  }

  let execRows: RawSandboxExecutionRow[] = [];
  if (execRes.ok) {
    execRows = (await execRes.json()) as RawSandboxExecutionRow[];
  } else if (execRes.status !== 404) {
    throw await parsePostgrestError(execRes);
  }

  return {
    conversations: Array.isArray(convRows) ? convRows.map(mapRemoteConversationRow) : [],
    memories: Array.isArray(memRows) ? memRows.map(mapRemoteMemoryRow) : [],
    sandboxes: Array.isArray(sbxRows) ? sbxRows.map(mapRemoteSandboxRow) : [],
    sandboxExecutions: Array.isArray(execRows)
      ? execRows.map(mapRemoteSandboxExecutionRow)
      : [],
  };
}

export async function upsertConversationRemote(
  postgrestUrl: string,
  session: AuthSession,
  conv: Conversation
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/conversations?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: conv.id,
      user_id: session.user.id,
      title: conv.title,
      model: conv.model || null,
      system_prompt: conv.systemPrompt ?? null,
      is_archived: Boolean(conv.isArchived),
      created_at: new Date(conv.createdAt).toISOString(),
      updated_at: new Date(conv.updatedAt).toISOString(),
    }),
  });
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function deleteConversationRemote(
  postgrestUrl: string,
  session: AuthSession,
  conversationId: string
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(
    buildApiUrl(base, `/conversations?id=eq.${encodeURIComponent(conversationId)}`),
    {
      method: 'DELETE',
      headers: authHeaders(session.token),
    }
  );
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function upsertMessageRemote(
  postgrestUrl: string,
  session: AuthSession,
  conversationId: string,
  msg: ChatMessage
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const msgRes = await fetch(buildApiUrl(base, '/messages?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: msg.id,
      conversation_id: conversationId,
      user_id: session.user.id,
      role: msg.role,
      content: msg.content,
      reasoning: msg.reasoning || null,
      tool_calls: msg.toolCalls && msg.toolCalls.length > 0 ? msg.toolCalls : null,
      tool_call_id: msg.toolCallId || null,
      tool_name: msg.toolName || null,
      model_used: msg.modelUsed || msg.routing?.responseModel || null,
      routed_via: msg.routing?.routedVia || null,
      fallback_attempts: msg.routing?.fallbackAttempts ?? null,
      fallback_trail: msg.routing?.fallbackTrail ?? null,
      usage: msg.usage ?? null,
      error: msg.error ?? null,
      latency_ms: msg.routing?.latencyMs ?? null,
      generated_images: msg.generatedImages ?? null,
      created_at: new Date(msg.createdAt).toISOString(),
    }),
  });
  if (!msgRes.ok) throw await parsePostgrestError(msgRes);

  const attachmentRows: Array<Record<string, unknown>> = [];
  for (const att of msg.attachments || []) {
    attachmentRows.push({
      id: att.id,
      message_id: msg.id,
      conversation_id: conversationId,
      user_id: session.user.id,
      kind: 'input_image',
      storage_provider:
        att.storageProvider || (att.url.startsWith('data:') ? 'inline_data_url' : 'object_url'),
      object_key: att.objectKey || null,
      object_url: att.url,
      mime_type: att.mimeType || null,
      file_name: att.name || null,
      size_bytes: att.sizeBytes ?? null,
      created_at: new Date(msg.createdAt).toISOString(),
    });
  }

  for (const gen of msg.generatedImages || []) {
    const resolvedUrl =
      gen.url ||
      (gen.b64_json
        ? gen.b64_json.startsWith('data:')
          ? gen.b64_json
          : `data:image/png;base64,${gen.b64_json}`
        : '');
    if (!resolvedUrl) continue;
    attachmentRows.push({
      id: createId('att'),
      message_id: msg.id,
      conversation_id: conversationId,
      user_id: session.user.id,
      kind: 'generated_image',
      storage_provider:
        gen.storageProvider || (resolvedUrl.startsWith('data:') ? 'inline_data_url' : 'object_url'),
      object_key: gen.objectKey || null,
      object_url: resolvedUrl,
      mime_type: 'image/png',
      metadata: gen.revised_prompt ? { revised_prompt: gen.revised_prompt } : {},
      created_at: new Date(msg.createdAt).toISOString(),
    });
  }

  if (attachmentRows.length > 0) {
    const attRes = await fetch(buildApiUrl(base, '/attachments?on_conflict=id'), {
      method: 'POST',
      headers: authHeaders(session.token, {
        Prefer: 'resolution=merge-duplicates,return=minimal',
      }),
      body: JSON.stringify(attachmentRows),
    });
    if (!attRes.ok) throw await parsePostgrestError(attRes);
  }
}

export async function upsertSummaryRemote(
  postgrestUrl: string,
  session: AuthSession,
  summary: ConversationSummary
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/summaries?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: summary.id,
      conversation_id: summary.conversationId,
      user_id: session.user.id,
      summary_text: summary.summaryText,
      summarized_up_to_message_id: summary.summarizedUpToMessageId,
      summarized_message_count: summary.summarizedMessageCount,
      token_estimate: summary.tokenEstimate,
      model_used: summary.modelUsed || null,
      created_at: new Date(summary.createdAt).toISOString(),
    }),
  });
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function upsertMemoryRemote(
  postgrestUrl: string,
  session: AuthSession,
  mem: MemoryItem
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/memories?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: mem.id,
      user_id: session.user.id,
      category: mem.category,
      title: mem.title,
      content: mem.content,
      keywords: mem.keywords,
      is_active: mem.isActive,
      source_conversation_id: mem.sourceConversationId ?? null,
      created_at: new Date(mem.createdAt).toISOString(),
      updated_at: new Date(mem.updatedAt).toISOString(),
    }),
  });
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function deleteMemoryRemote(
  postgrestUrl: string,
  session: AuthSession,
  memoryId: string
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(
    buildApiUrl(base, `/memories?id=eq.${encodeURIComponent(memoryId)}`),
    {
      method: 'DELETE',
      headers: authHeaders(session.token),
    }
  );
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function upsertSandboxRemote(
  postgrestUrl: string,
  session: AuthSession,
  sandbox: SandboxRecord
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/sandboxes?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: sandbox.id,
      user_id: session.user.id,
      conversation_id: sandbox.conversationId ?? null,
      provider: sandbox.provider,
      external_sandbox_id: sandbox.externalSandboxId,
      status: sandbox.status,
      workdir: sandbox.workdir || '/workspace',
      preview_url: sandbox.previewUrl ?? null,
      preview_port: sandbox.previewPort ?? null,
      resource_limits: sandbox.resourceLimits ?? {},
      created_at: new Date(sandbox.createdAt).toISOString(),
      last_used_at: new Date(sandbox.lastUsedAt).toISOString(),
      updated_at: new Date(sandbox.updatedAt).toISOString(),
    }),
  });
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function deleteSandboxRemote(
  postgrestUrl: string,
  session: AuthSession,
  sandboxId: string
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(
    buildApiUrl(base, `/sandboxes?id=eq.${encodeURIComponent(sandboxId)}`),
    {
      method: 'DELETE',
      headers: authHeaders(session.token),
    }
  );
  if (!res.ok) throw await parsePostgrestError(res);
}

export async function upsertSandboxExecutionRemote(
  postgrestUrl: string,
  session: AuthSession,
  execution: SandboxExecutionRecord
): Promise<void> {
  const base = ensureSecureUrl(postgrestUrl);
  const res = await fetch(buildApiUrl(base, '/sandbox_executions?on_conflict=id'), {
    method: 'POST',
    headers: authHeaders(session.token, {
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }),
    body: JSON.stringify({
      id: execution.id,
      sandbox_record_id: execution.sandboxRecordId,
      conversation_id: execution.conversationId ?? null,
      user_id: session.user.id,
      tool_name: execution.toolName,
      input_summary: execution.inputSummary ?? {},
      status: execution.status,
      exit_code: execution.exitCode ?? null,
      stdout: execution.stdout ?? null,
      stderr: execution.stderr ?? null,
      duration_ms: execution.durationMs ?? null,
      created_at: new Date(execution.createdAt).toISOString(),
    }),
  });
  if (!res.ok) throw await parsePostgrestError(res);
}
