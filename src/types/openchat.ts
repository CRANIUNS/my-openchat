export enum MessageRole {
  SYSTEM = 'system',
  USER = 'user',
  ASSISTANT = 'assistant',
  TOOL = 'tool',
}

export enum ComposerMode {
  CHAT = 'chat',
  IMAGE = 'image',
  SEARCH = 'search',
}

export type AppWorkspaceView = 'chat' | 'sandbox';
export type SandboxProviderId = 'daytona' | 'e2b' | 'modal';
export type SandboxLifecycleState =
  | 'creating'
  | 'running'
  | 'stopped'
  | 'paused'
  | 'error'
  | 'deleted';

export enum VoiceEngineMode {
  API = 'api',
  BROWSER = 'browser',
}

export enum ThemePreference {
  LIGHT = 'light',
  DARK = 'dark',
  SYSTEM = 'system',
}

export enum MemoryCategory {
  PREFERENCE = 'preference',
  PROJECT = 'project',
  KNOWLEDGE = 'knowledge',
  CONTEXT = 'context',
}

export enum SyncState {
  LOCAL_ONLY = 'local_only',
  SYNCED = 'synced',
  SYNCING = 'syncing',
  PENDING = 'pending',
  ERROR = 'error',
}

export type AttachmentStorageProvider = 's3_presigned' | 'object_url' | 'inline_data_url';

export type ModelCategory = 'strategy' | 'profile' | 'model';

export interface ModelCapabilities {
  vision?: boolean;
  imageGen?: boolean;
  audio?: boolean;
  stt?: boolean;
  tts?: boolean;
  tools?: boolean;
  search?: boolean;
}

export interface LlmModel {
  id: string;
  object?: string;
  owned_by?: string;
  available?: boolean;
  category: ModelCategory;
  capabilities?: ModelCapabilities;
  description?: string;
  raw?: Record<string, unknown>;
}

export interface ImageAttachment {
  id: string;
  url: string; // HTTPS object storage URL or Base64 data URL fallback
  name: string;
  mimeType: string;
  source: 'upload' | 'url';
  storageProvider?: AttachmentStorageProvider;
  objectKey?: string;
  sizeBytes?: number;
}

export interface GeneratedImage {
  url?: string;
  b64_json?: string;
  revised_prompt?: string;
  objectKey?: string;
  storageProvider?: AttachmentStorageProvider;
}

export interface RoutingMetadata {
  routedVia?: string;
  fallbackAttempts?: number;
  fallbackTrail?: string[];
  responseModel?: string;
  latencyMs?: number;
  exposedHeadersPresent: boolean;
}

export interface UsageInfo {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface ApiErrorInfo {
  status?: number;
  code?: string;
  message: string;
  details?: string;
  retryAfter?: string;
  isCorsOrNetwork?: boolean;
  isRateLimit?: boolean;
}

export interface ToolCallRequest {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface SearchCitation {
  url: string;
  title?: string;
  snippet?: string;
  date?: string;
  domain?: string;
  startIndex?: number;
  endIndex?: number;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet?: string;
  date?: string;
  source?: string;
  score?: number;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallRequest[];
  toolCallId?: string;
  toolName?: string;
  attachments?: ImageAttachment[];
  generatedImages?: GeneratedImage[];
  citations?: SearchCitation[];
  searchResults?: SearchResultItem[];
  createdAt: number;
  modelUsed?: string;
  routing?: RoutingMetadata;
  usage?: UsageInfo;
  error?: ApiErrorInfo;
  isStreaming?: boolean;
}

export interface ConversationSummary {
  id: string;
  conversationId: string;
  summaryText: string;
  summarizedUpToMessageId: string | null;
  summarizedMessageCount: number;
  tokenEstimate: number;
  modelUsed?: string;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model?: string;
  systemPrompt?: string;
  isArchived?: boolean;
  summary?: ConversationSummary | null;
  messages: ChatMessage[];
}

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  keywords: string[];
  isActive: boolean;
  sourceConversationId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemorySuggestion {
  id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  keywords: string[];
  sourceConversationId?: string;
}

export interface ContextWindowStats {
  totalMessages: number;
  sentMessages: number;
  omittedOlderCount: number;
  usedSummary: boolean;
  injectedMemoriesCount: number;
  estimatedTokens: number;
  needsSummarization: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName?: string | null;
}

export interface AuthSession {
  token: string; // Held strictly in JS memory, never in localStorage
  user: AuthUser;
}

export interface SyncOutboxItem {
  id: string;
  entityType: 'conversation' | 'message' | 'memory' | 'summary' | 'sandbox' | 'sandbox_execution';
  operation: 'upsert' | 'delete';
  entityId: string;
  conversationId?: string;
  payload: unknown;
  createdAt: number;
  retryCount: number;
  lastError?: string;
}

export interface SandboxResourceLimits {
  cpu: number;
  memoryMb: number;
  storageGb: number;
  timeoutMs: number;
  idleTimeoutMs: number;
  restrictNetwork: boolean;
}

export interface SandboxRecord {
  id: string; // UUID in PostgreSQL public.sandboxes
  conversationId: string | null;
  provider: SandboxProviderId;
  externalSandboxId: string;
  status: SandboxLifecycleState;
  workdir: string;
  previewUrl?: string | null;
  previewPort?: number | null;
  resourceLimits?: SandboxResourceLimits;
  createdAt: number;
  lastUsedAt: number;
  updatedAt: number;
}

export interface SandboxExecutionRecord {
  id: string; // UUID in PostgreSQL public.sandbox_executions
  sandboxRecordId: string;
  conversationId: string | null;
  toolName: string;
  inputSummary: Record<string, unknown>;
  status: 'pending_approval' | 'running' | 'success' | 'error' | 'aborted' | 'rejected';
  exitCode?: number | null;
  stdout?: string | null;
  stderr?: string | null;
  durationMs?: number | null;
  createdAt: number;
}

export interface SandboxFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes?: number;
  modifiedAt?: string;
}

export interface SandboxGatewayLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'error';
  action: string;
  summary: string;
  durationMs?: number;
  exitCode?: number;
}

export interface SandboxProviderOption {
  id: SandboxProviderId;
  label: string;
  priority: number;
  configured: boolean;
}

export interface PendingToolApproval {
  id: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  resolve: (approved: boolean) => void;
}

export interface AppSettings {
  baseUrl: string;
  apiKey: string;
  persistApiKey: boolean;
  persistHistory: boolean;
  defaultModel: string;
  onlyAvailableModels: boolean;
  systemPrompt: string;
  temperature: number;
  maxTokens: number | null;
  topP: number;
  frequencyPenalty: number;
  presencePenalty: number;
  stream: boolean;
  imageModel: string;
  imageSize: '1024x1024' | '1792x1024' | '1024x1792' | '512x512';
  searchModel: string;
  searchMaxResults: number;
  sttMode: VoiceEngineMode;
  sttModel: string;
  sttLanguage: string;
  ttsMode: VoiceEngineMode;
  ttsModel: string;
  ttsVoice: string;
  ttsSpeed: number;
  ttsVolume: number;
  ttsAutoRead: boolean;
  theme: ThemePreference;
  // PostgreSQL / PostgREST + Object Storage + Context & Memory
  postgrestUrl: string;
  objectStorageUploadEndpoint: string;
  objectStoragePublicBaseUrl: string;
  globalMemoryEnabled: boolean;
  autoSuggestMemories: boolean;
  maxContextTokens: number;
  recentMessagesToKeep: number;
  autoSummarize: boolean;
  summarizationModel: string;
  // Sandbox Gateway & Agent Mode (provider keys never live here)
  sandboxGatewayUrl: string;
  sandboxGatewayToken: string;
  sandboxDefaultProvider: SandboxProviderId;
  sandboxAgentEnabled: boolean;
  sandboxRestrictNetwork: boolean;
  sandboxTimeoutSec: number;
  sandboxIdleTimeoutMin: number;
  sandboxRequireApproval: boolean;
}
