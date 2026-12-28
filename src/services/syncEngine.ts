import type {
  AuthSession,
  ChatMessage,
  Conversation,
  ConversationSummary,
  MemoryItem,
  SandboxExecutionRecord,
  SandboxRecord,
  SyncOutboxItem,
} from '../types/openchat';
import { createId } from '../utils/messages';
import { indexedDbStore } from './indexedDbStore';
import {
  deleteConversationRemote,
  deleteMemoryRemote,
  deleteSandboxRemote,
  fetchRemoteSnapshot,
  upsertConversationRemote,
  upsertMemoryRemote,
  upsertMessageRemote,
  upsertSandboxExecutionRemote,
  upsertSandboxRemote,
  upsertSummaryRemote,
} from './postgrestClient';

export function mergeConversationsWithoutDuplicates(
  remoteConversations: Conversation[],
  localConversations: Conversation[],
  pendingOutbox: SyncOutboxItem[]
): Conversation[] {
  const pendingConvDeletes = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'conversation' && o.operation === 'delete')
      .map((o) => o.entityId)
  );
  const pendingConvUpserts = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'conversation' && o.operation === 'upsert')
      .map((o) => o.entityId)
  );

  const byId = new Map<string, Conversation>();

  for (const r of remoteConversations) {
    if (!pendingConvDeletes.has(r.id)) {
      byId.set(r.id, r);
    }
  }

  for (const local of localConversations) {
    if (pendingConvDeletes.has(local.id)) continue;
    const remote = byId.get(local.id);
    if (!remote) {
      if (pendingConvUpserts.has(local.id) || pendingOutbox.some((o) => o.conversationId === local.id)) {
        byId.set(local.id, local);
      }
      continue;
    }

    // Merge messages deduplicating by message UUID
    const msgMap = new Map<string, ChatMessage>();
    for (const m of remote.messages) msgMap.set(m.id, m);
    for (const m of local.messages) {
      if (!msgMap.has(m.id)) {
        msgMap.set(m.id, m);
      }
    }
    const mergedMessages = Array.from(msgMap.values()).sort(
      (a, b) => a.createdAt - b.createdAt
    );

    const preferLocalMeta = pendingConvUpserts.has(local.id) && local.updatedAt >= remote.updatedAt;

    byId.set(local.id, {
      ...(preferLocalMeta ? local : remote),
      summary:
        local.summary && (!remote.summary || local.summary.createdAt > remote.summary.createdAt)
          ? local.summary
          : remote.summary ?? local.summary ?? null,
      messages: mergedMessages,
    });
  }

  return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function mergeMemoriesWithoutDuplicates(
  remoteMemories: MemoryItem[],
  localMemories: MemoryItem[],
  pendingOutbox: SyncOutboxItem[]
): MemoryItem[] {
  const pendingDeletes = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'memory' && o.operation === 'delete')
      .map((o) => o.entityId)
  );
  const pendingUpserts = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'memory' && o.operation === 'upsert')
      .map((o) => o.entityId)
  );

  const byId = new Map<string, MemoryItem>();
  for (const m of remoteMemories) {
    if (!pendingDeletes.has(m.id)) byId.set(m.id, m);
  }
  for (const local of localMemories) {
    if (pendingDeletes.has(local.id)) continue;
    const remote = byId.get(local.id);
    if (!remote && pendingUpserts.has(local.id)) {
      byId.set(local.id, local);
    } else if (remote && pendingUpserts.has(local.id) && local.updatedAt >= remote.updatedAt) {
      byId.set(local.id, local);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function mergeSandboxesWithoutDuplicates(
  remoteSandboxes: SandboxRecord[],
  localSandboxes: SandboxRecord[],
  pendingOutbox: SyncOutboxItem[]
): SandboxRecord[] {
  const pendingDeletes = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'sandbox' && o.operation === 'delete')
      .map((o) => o.entityId)
  );
  const pendingUpserts = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'sandbox' && o.operation === 'upsert')
      .map((o) => o.entityId)
  );

  const byId = new Map<string, SandboxRecord>();
  for (const s of remoteSandboxes) {
    if (!pendingDeletes.has(s.id)) byId.set(s.id, s);
  }
  for (const local of localSandboxes) {
    if (pendingDeletes.has(local.id)) continue;
    const remote = byId.get(local.id);
    if (!remote && pendingUpserts.has(local.id)) {
      byId.set(local.id, local);
    } else if (remote && pendingUpserts.has(local.id) && local.updatedAt >= remote.updatedAt) {
      byId.set(local.id, local);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function mergeSandboxExecutionsWithoutDuplicates(
  remoteExecutions: SandboxExecutionRecord[],
  localExecutions: SandboxExecutionRecord[],
  pendingOutbox: SyncOutboxItem[]
): SandboxExecutionRecord[] {
  const pendingUpserts = new Set(
    pendingOutbox
      .filter((o) => o.entityType === 'sandbox_execution' && o.operation === 'upsert')
      .map((o) => o.entityId)
  );

  const byId = new Map<string, SandboxExecutionRecord>();
  for (const ex of remoteExecutions) {
    byId.set(ex.id, ex);
  }
  for (const local of localExecutions) {
    if (!byId.has(local.id) && pendingUpserts.has(local.id)) {
      byId.set(local.id, local);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 300);
}

async function dispatchOutboxItem(
  postgrestUrl: string,
  session: AuthSession,
  item: SyncOutboxItem
): Promise<void> {
  switch (item.entityType) {
    case 'conversation':
      if (item.operation === 'delete') {
        await deleteConversationRemote(postgrestUrl, session, item.entityId);
      } else {
        await upsertConversationRemote(postgrestUrl, session, item.payload as Conversation);
      }
      return;
    case 'message':
      if (item.operation === 'upsert' && item.conversationId) {
        await upsertMessageRemote(
          postgrestUrl,
          session,
          item.conversationId,
          item.payload as ChatMessage
        );
      }
      return;
    case 'summary':
      if (item.operation === 'upsert') {
        await upsertSummaryRemote(postgrestUrl, session, item.payload as ConversationSummary);
      }
      return;
    case 'memory':
      if (item.operation === 'delete') {
        await deleteMemoryRemote(postgrestUrl, session, item.entityId);
      } else {
        await upsertMemoryRemote(postgrestUrl, session, item.payload as MemoryItem);
      }
      return;
    case 'sandbox':
      if (item.operation === 'delete') {
        await deleteSandboxRemote(postgrestUrl, session, item.entityId);
      } else {
        await upsertSandboxRemote(postgrestUrl, session, item.payload as SandboxRecord);
      }
      return;
    case 'sandbox_execution':
      if (item.operation === 'upsert') {
        await upsertSandboxExecutionRemote(
          postgrestUrl,
          session,
          item.payload as SandboxExecutionRecord
        );
      }
      return;
  }
}

export const syncEngine = {
  async enqueueAndSync(
    itemInput: Omit<SyncOutboxItem, 'id' | 'createdAt' | 'retryCount'>,
    postgrestUrl: string,
    session: AuthSession | null
  ): Promise<{ pendingCount: number; error?: string }> {
    const outboxItem: SyncOutboxItem = {
      ...itemInput,
      id: `${itemInput.entityType}:${itemInput.entityId}:${itemInput.operation}`,
      createdAt: Date.now(),
      retryCount: 0,
    };

    await indexedDbStore.enqueueOutbox(outboxItem);

    if (!postgrestUrl.trim() || !session) {
      const remaining = await indexedDbStore.getOutboxItems();
      return { pendingCount: remaining.length };
    }

    return this.flushOutbox(postgrestUrl, session);
  },

  async flushOutbox(
    postgrestUrl: string,
    session: AuthSession
  ): Promise<{ pendingCount: number; error?: string }> {
    const items = await indexedDbStore.getOutboxItems();
    let lastError: string | undefined;

    for (const item of items) {
      try {
        await dispatchOutboxItem(postgrestUrl, session, item);
        await indexedDbStore.removeOutboxItem(item.id);
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Erro de sincronização.';
        await indexedDbStore.enqueueOutbox({
          ...item,
          retryCount: item.retryCount + 1,
          lastError,
        });
        break; // Preserve causal ordering (e.g. conversation before message, sandbox before execution)
      }
    }

    const remaining = await indexedDbStore.getOutboxItems();
    return { pendingCount: remaining.length, error: lastError };
  },

  async syncWithPostgreSQL(
    postgrestUrl: string,
    session: AuthSession
  ): Promise<{
    conversations: Conversation[];
    memories: MemoryItem[];
    sandboxes: SandboxRecord[];
    sandboxExecutions: SandboxExecutionRecord[];
    pendingCount: number;
    error?: string;
  }> {
    const flushRes = await this.flushOutbox(postgrestUrl, session);
    const localConvs = await indexedDbStore.getAllConversations();
    const localMems = await indexedDbStore.getAllMemories();
    const localSandboxes = await indexedDbStore.getAllSandboxes();
    const localExecutions = await indexedDbStore.getAllSandboxExecutions();
    const outbox = await indexedDbStore.getOutboxItems();

    const remote = await fetchRemoteSnapshot(postgrestUrl, session.token);

    const mergedConvs = mergeConversationsWithoutDuplicates(
      remote.conversations,
      localConvs,
      outbox
    );
    const mergedMems = mergeMemoriesWithoutDuplicates(
      remote.memories,
      localMems,
      outbox
    );
    const mergedSandboxes = mergeSandboxesWithoutDuplicates(
      remote.sandboxes,
      localSandboxes,
      outbox
    );
    const mergedExecutions = mergeSandboxExecutionsWithoutDuplicates(
      remote.sandboxExecutions,
      localExecutions,
      outbox
    );

    await indexedDbStore.putConversationsBulk(mergedConvs);
    await indexedDbStore.putMemoriesBulk(mergedMems);
    await indexedDbStore.putSandboxesBulk(mergedSandboxes);
    await indexedDbStore.putSandboxExecutionsBulk(mergedExecutions);

    return {
      conversations: mergedConvs,
      memories: mergedMems,
      sandboxes: mergedSandboxes,
      sandboxExecutions: mergedExecutions,
      pendingCount: flushRes.pendingCount,
      error: flushRes.error,
    };
  },

  async pushAllLocalBackupToOutbox(
    conversations: Conversation[],
    memories: MemoryItem[],
    postgrestUrl: string,
    session: AuthSession | null,
    sandboxes: SandboxRecord[] = [],
    sandboxExecutions: SandboxExecutionRecord[] = []
  ): Promise<{ pendingCount: number; error?: string }> {
    for (const conv of conversations) {
      await indexedDbStore.putConversation(conv);
      await indexedDbStore.enqueueOutbox({
        id: `conversation:${conv.id}:upsert:${createId()}`,
        entityType: 'conversation',
        operation: 'upsert',
        entityId: conv.id,
        payload: conv,
        createdAt: Date.now(),
        retryCount: 0,
      });
      for (const msg of conv.messages) {
        await indexedDbStore.enqueueOutbox({
          id: `message:${msg.id}:upsert`,
          entityType: 'message',
          operation: 'upsert',
          entityId: msg.id,
          conversationId: conv.id,
          payload: msg,
          createdAt: Date.now(),
          retryCount: 0,
        });
      }
      if (conv.summary) {
        await indexedDbStore.enqueueOutbox({
          id: `summary:${conv.summary.id}:upsert`,
          entityType: 'summary',
          operation: 'upsert',
          entityId: conv.summary.id,
          conversationId: conv.id,
          payload: conv.summary,
          createdAt: Date.now(),
          retryCount: 0,
        });
      }
    }

    for (const mem of memories) {
      await indexedDbStore.putMemory(mem);
      await indexedDbStore.enqueueOutbox({
        id: `memory:${mem.id}:upsert`,
        entityType: 'memory',
        operation: 'upsert',
        entityId: mem.id,
        payload: mem,
        createdAt: Date.now(),
        retryCount: 0,
      });
    }

    for (const sbx of sandboxes) {
      await indexedDbStore.putSandbox(sbx);
      await indexedDbStore.enqueueOutbox({
        id: `sandbox:${sbx.id}:upsert`,
        entityType: 'sandbox',
        operation: 'upsert',
        entityId: sbx.id,
        conversationId: sbx.conversationId ?? undefined,
        payload: sbx,
        createdAt: Date.now(),
        retryCount: 0,
      });
    }

    for (const exec of sandboxExecutions) {
      await indexedDbStore.putSandboxExecution(exec);
      await indexedDbStore.enqueueOutbox({
        id: `sandbox_execution:${exec.id}:upsert`,
        entityType: 'sandbox_execution',
        operation: 'upsert',
        entityId: exec.id,
        conversationId: exec.conversationId ?? undefined,
        payload: exec,
        createdAt: Date.now(),
        retryCount: 0,
      });
    }

    if (postgrestUrl.trim() && session) {
      return this.flushOutbox(postgrestUrl, session);
    }
    const remaining = await indexedDbStore.getOutboxItems();
    return { pendingCount: remaining.length };
  },
};
