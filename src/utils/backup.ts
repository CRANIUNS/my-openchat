import type {
  Conversation,
  MemoryItem,
  SandboxExecutionRecord,
  SandboxRecord,
} from '../types/openchat';

export interface BackupPayloadV1 {
  version: 1;
  exportedAt: string;
  conversations: Conversation[];
  memories: MemoryItem[];
  sandboxes?: SandboxRecord[];
  sandboxExecutions?: SandboxExecutionRecord[];
}

export function createBackupPayload(
  conversations: Conversation[],
  memories: MemoryItem[],
  sandboxes: SandboxRecord[] = [],
  sandboxExecutions: SandboxExecutionRecord[] = []
): BackupPayloadV1 {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    conversations,
    memories,
    sandboxes,
    sandboxExecutions,
  };
}

export function parseAndValidateBackup(rawJson: string): BackupPayloadV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Arquivo de backup inválido: JSON malformado.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Estrutura de backup inválida.');
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.conversations)) {
    throw new Error('Backup inválido: lista de conversas ausente.');
  }

  const MAX_BACKUP_ITEMS = 2000;

  const conversations: Conversation[] = obj.conversations
    .slice(0, MAX_BACKUP_ITEMS)
    .filter(
      (c): c is Conversation =>
        Boolean(
          c &&
            typeof c === 'object' &&
            typeof (c as Conversation).id === 'string' &&
            typeof (c as Conversation).title === 'string' &&
            Array.isArray((c as Conversation).messages)
        )
    );

  const memories: MemoryItem[] = Array.isArray(obj.memories)
    ? obj.memories
        .slice(0, MAX_BACKUP_ITEMS)
        .filter(
          (m): m is MemoryItem =>
            Boolean(
              m &&
                typeof m === 'object' &&
                typeof (m as MemoryItem).id === 'string' &&
                typeof (m as MemoryItem).title === 'string' &&
                typeof (m as MemoryItem).content === 'string'
            )
        )
    : [];

  const sandboxes: SandboxRecord[] = Array.isArray(obj.sandboxes)
    ? obj.sandboxes
        .slice(0, MAX_BACKUP_ITEMS)
        .filter(
          (s): s is SandboxRecord =>
            Boolean(
              s &&
                typeof s === 'object' &&
                typeof (s as SandboxRecord).id === 'string' &&
                typeof (s as SandboxRecord).provider === 'string' &&
                typeof (s as SandboxRecord).externalSandboxId === 'string'
            )
        )
    : [];

  const sandboxExecutions: SandboxExecutionRecord[] = Array.isArray(obj.sandboxExecutions)
    ? obj.sandboxExecutions
        .slice(0, MAX_BACKUP_ITEMS)
        .filter(
          (e): e is SandboxExecutionRecord =>
            Boolean(
              e &&
                typeof e === 'object' &&
                typeof (e as SandboxExecutionRecord).id === 'string' &&
                typeof (e as SandboxExecutionRecord).sandboxRecordId === 'string' &&
                typeof (e as SandboxExecutionRecord).toolName === 'string'
            )
        )
    : [];

  return {
    version: 1,
    exportedAt:
      typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    conversations,
    memories,
    sandboxes,
    sandboxExecutions,
  };
}
