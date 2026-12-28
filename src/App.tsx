import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Lock,
  MessageSquare,
  Moon,
  PanelLeft,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {
  MemoryCategory,
  MessageRole,
  SyncState,
  ThemePreference,
  VoiceEngineMode,
  type AppSettings,
  type AppWorkspaceView,
  type AuthSession,
  type ChatMessage,
  type Conversation,
  type ConversationSummary,
  type LlmModel,
  type ImageAttachment,
  type MemoryItem,
  type MemorySuggestion,
  type PendingToolApproval,
  type SandboxExecutionRecord,
  type SandboxProviderId,
  type SandboxProviderOption,
  type SandboxRecord,
  type SearchCitation,
  type ToolCallRequest,
} from './types/openchat';
import {
  applyThemePreference,
  clearLegacyLocalStorageConversations,
  loadLegacyLocalStorageConversations,
  loadSettings,
  resolveEffectiveTheme,
  saveSettings,
} from './utils/storage';
import {
  createId,
  deriveConversationTitle,
} from './utils/messages';
import {
  buildMemoryExtractionPrompt,
  buildSmartContext,
  buildSummarizationPrompt,
  estimateTextTokens,
} from './utils/contextManager';
import { parseMemorySuggestionsJson } from './utils/memoryMatcher';
import { checkModelToolSupport } from './utils/models';
import {
  classifyToolRisk,
  getToolDisplayLabel,
  SANDBOX_OPENAI_TOOLS,
  safeParseToolArgs,
} from './utils/sandboxTools';
import { createBackupPayload, parseAndValidateBackup } from './utils/backup';
import {
  fetchModels,
  LlmApiError,
  generateImages,
  runChatCompletion,
  runWebSearch,
  synthesizeSpeechApi,
} from './services/llmClient';
import { indexedDbStore } from './services/indexedDbStore';
import { base64ToBlob, uploadBlobToObjectStorage } from './services/objectStorageClient';
import {
  abortRemoteSandbox,
  createRemoteSandbox,
  deleteRemoteSandbox,
  deleteSandboxFile,
  executeSandboxCode,
  executeSandboxCommand,
  fetchSandboxLogs,
  fetchSandboxProviders,
  gitSandboxOperation,
  installSandboxPackages,
  listSandboxFiles,
  readSandboxFile,
  restartRemoteSandbox,
  startRemoteSandbox,
  startSandboxPreview,
  stopRemoteSandbox,
  writeSandboxFile,
} from './services/sandboxClient';
import { syncEngine } from './services/syncEngine';
import {
  isBrowserSpeechSynthesisSupported,
  stripMarkdownForSpeech,
} from './services/voiceService';
import { Sidebar } from './components/Sidebar';
import { ModelSelector } from './components/ModelSelector';
import { MessageItem } from './components/MessageItem';
import { Composer } from './components/Composer';
import { TtsPlayerBar } from './components/TtsPlayerBar';
import { SettingsModal } from './components/SettingsModal';
import { SystemPromptModal } from './components/SystemPromptModal';
import { MemoryModal } from './components/MemoryModal';
import { ImageLightbox } from './components/ImageLightbox';
import { SandboxWorkspace } from './components/SandboxWorkspace';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AccessGate } from './components/AccessGate';
import {
  logoutAccessSession,
  verifyAccessSession,
  type OwnerAuthSession,
} from './services/pqcAuthClient';

const ENV_DEFAULTS = {
  baseUrl: (import.meta.env.VITE_LLM_API_BASE_URL as string | undefined) || '',
  postgrestUrl: (import.meta.env.VITE_POSTGREST_URL as string | undefined) || '',
  objectStoragePublicBaseUrl:
    (import.meta.env.VITE_OBJECT_STORAGE_PUBLIC_URL as string | undefined) || '',
  sandboxGatewayUrl:
    (import.meta.env.VITE_SANDBOX_GATEWAY_URL as string | undefined) || '',
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings(ENV_DEFAULTS));
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [memorySuggestions, setMemorySuggestions] = useState<MemorySuggestion[]>([]);
  const [sandboxes, setSandboxes] = useState<SandboxRecord[]>([]);
  const [sandboxExecutions, setSandboxExecutions] = useState<SandboxExecutionRecord[]>([]);
  const [sandboxProviders, setSandboxProviders] = useState<SandboxProviderOption[]>([]);
  const [selectedSandboxProvider, setSelectedSandboxProvider] = useState<SandboxProviderId>(
    () => loadSettings(ENV_DEFAULTS).sandboxDefaultProvider
  );
  const [workspaceView, setWorkspaceView] = useState<AppWorkspaceView>('chat');
  const [pendingToolApproval, setPendingToolApproval] = useState<PendingToolApproval | null>(null);
  const [toolCompatibilityWarning, setToolCompatibilityWarning] = useState<string | null>(null);

  // Owner access PQC session & PostgREST JWT stay strictly in JS memory (never localStorage)
  const [ownerAccessSession, setOwnerAccessSession] = useState<OwnerAuthSession | null>(null);
  const [accessNotice, setAccessNotice] = useState<string | null>(null);
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [syncState, setSyncState] = useState<SyncState>(SyncState.LOCAL_ONLY);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);

  const [models, setModels] = useState<LlmModel[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSystemPromptOpen, setIsSystemPromptOpen] = useState(false);
  const [isMemoriesOpen, setIsMemoriesOpen] = useState(false);
  const [showSummaryDetails, setShowSummaryDetails] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt?: string } | null>(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [isExtractingMemories, setIsExtractingMemories] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // TTS state
  const [ttsActiveMessageId, setTtsActiveMessageId] = useState<string | null>(null);
  const [ttsStatus, setTtsStatus] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [ttsEngineLabel, setTtsEngineLabel] = useState<string>('API (TTS)');
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioObjectUrlRef = useRef<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Apply theme on mount and change
  useEffect(() => {
    applyThemePreference(settings.theme);
  }, [settings.theme]);

  // Hydrate IndexedDB cache + migrate any legacy localStorage conversations once unlocked
  useEffect(() => {
    if (!ownerAccessSession) return;
    let cancelled = false;
    void (async () => {
      const legacyConvs = loadLegacyLocalStorageConversations();
      if (legacyConvs.length > 0 && settings.persistHistory) {
        await indexedDbStore.putConversationsBulk(legacyConvs);
        clearLegacyLocalStorageConversations();
      }

      const [cachedConvs, cachedMemories, cachedSandboxes, cachedExecs, outbox] = await Promise.all([
        settings.persistHistory ? indexedDbStore.getAllConversations() : Promise.resolve([]),
        indexedDbStore.getAllMemories(),
        indexedDbStore.getAllSandboxes(),
        indexedDbStore.getAllSandboxExecutions(),
        indexedDbStore.getOutboxItems(),
      ]);

      if (cancelled) return;
      setConversations(cachedConvs);
      if (cachedConvs.length > 0) {
        setActiveConversationId((prev) => prev ?? cachedConvs[0].id);
      }
      setMemories(cachedMemories);
      setSandboxes(cachedSandboxes);
      setSandboxExecutions(cachedExecs);
      setPendingSyncCount(outbox.length);
      if (outbox.length > 0) {
        setSyncState(SyncState.PENDING);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ownerAccessSession, settings.persistHistory]);

  // Auto-collapse sidebar when crossing below mobile breakpoint
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const handleChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setIsSidebarOpen(false);
      }
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  const activeModel = activeConversation?.model || settings.defaultModel || 'auto';
  const hasBaseUrl = Boolean(settings.baseUrl.trim());
  const hasPostgrest = Boolean(settings.postgrestUrl.trim());

  // Live context stats preview for current conversation
  const activeContextPreview = useMemo(() => {
    if (!activeConversation) return null;
    return buildSmartContext({
      messages: activeConversation.messages,
      existingSummary: activeConversation.summary,
      globalMemories: memories,
      globalMemoryEnabled: settings.globalMemoryEnabled,
      systemPrompt:
        activeConversation.systemPrompt !== undefined
          ? activeConversation.systemPrompt
          : settings.systemPrompt,
      maxContextTokens: settings.maxContextTokens,
      recentMessagesToKeep: settings.recentMessagesToKeep,
    });
  }, [
    activeConversation,
    memories,
    settings.globalMemoryEnabled,
    settings.systemPrompt,
    settings.maxContextTokens,
    settings.recentMessagesToKeep,
  ]);

  const refreshModels = useCallback(async () => {
    if (!settings.baseUrl.trim()) return;
    setIsLoadingModels(true);
    setModelsError(null);
    try {
      const res = await fetchModels(settings.baseUrl, settings.apiKey);
      setModels(res.models);
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'Erro ao consultar modelos.');
    } finally {
      setIsLoadingModels(false);
    }
  }, [settings.baseUrl, settings.apiKey]);

  useEffect(() => {
    if (ownerAccessSession && settings.baseUrl.trim()) {
      void refreshModels();
    }
  }, [ownerAccessSession, refreshModels, settings.baseUrl]);

  useEffect(() => {
    if (!ownerAccessSession || !settings.sandboxGatewayUrl.trim()) {
      setSandboxProviders([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await fetchSandboxProviders(settings, authSession?.token);
        if (!cancelled) setSandboxProviders(list);
      } catch {
        // Non-blocking provider metadata fetch
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ownerAccessSession, settings.sandboxGatewayUrl, settings.sandboxGatewayToken, authSession?.token, settings]);

  const activeSandbox = useMemo(() => {
    if (!activeConversationId) {
      return sandboxes.find((s) => s.conversationId === null && s.status !== 'deleted') || null;
    }
    return (
      sandboxes.find(
        (s) => s.conversationId === activeConversationId && s.status !== 'deleted'
      ) || null
    );
  }, [sandboxes, activeConversationId]);

  const activeSandboxExecutions = useMemo(() => {
    if (activeSandbox) {
      return sandboxExecutions.filter((e) => e.sandboxRecordId === activeSandbox.id);
    }
    if (activeConversationId) {
      return sandboxExecutions.filter((e) => e.conversationId === activeConversationId);
    }
    return [];
  }, [sandboxExecutions, activeSandbox, activeConversationId]);

  const lastMessage = activeConversation?.messages[activeConversation.messages.length - 1];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    activeConversation?.messages.length,
    lastMessage?.isStreaming,
    lastMessage?.generatedImages?.length,
    isGenerating,
  ]);

  // Sync helper
  const runFullSync = useCallback(
    async (sessionOverride?: AuthSession | null, urlOverride?: string) => {
      const targetSession = sessionOverride !== undefined ? sessionOverride : authSession;
      const targetUrl = (urlOverride !== undefined ? urlOverride : settings.postgrestUrl).trim();
      if (!targetSession || !targetUrl) return;

      setSyncState(SyncState.SYNCING);
      try {
        const res = await syncEngine.syncWithPostgreSQL(targetUrl, targetSession);
        setConversations(res.conversations);
        setMemories(res.memories);
        setSandboxes(res.sandboxes);
        setSandboxExecutions(res.sandboxExecutions);
        setPendingSyncCount(res.pendingCount);
        setSyncState(
          res.error
            ? SyncState.ERROR
            : res.pendingCount > 0
              ? SyncState.PENDING
              : SyncState.SYNCED
        );
        if (res.conversations.length > 0) {
          setActiveConversationId((prev) =>
            prev && res.conversations.some((c) => c.id === prev)
              ? prev
              : res.conversations[0].id
          );
        }
      } catch {
        setSyncState(SyncState.ERROR);
      }
    },
    [authSession, settings.postgrestUrl]
  );

  // Retry outbox automatically when browser regains connectivity
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      if (authSession && settings.postgrestUrl.trim()) {
        void runFullSync();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [authSession, settings.postgrestUrl, runFullSync]);

  const enqueueMutation = useCallback(
    async (
      item: Parameters<typeof syncEngine.enqueueAndSync>[0]
    ) => {
      if (settings.postgrestUrl.trim() && authSession) {
        setSyncState(SyncState.SYNCING);
      }
      const res = await syncEngine.enqueueAndSync(
        item,
        settings.postgrestUrl,
        authSession
      );
      setPendingSyncCount(res.pendingCount);
      if (!settings.postgrestUrl.trim() || !authSession) {
        setSyncState(SyncState.LOCAL_ONLY);
      } else if (res.error) {
        setSyncState(SyncState.ERROR);
      } else if (res.pendingCount > 0) {
        setSyncState(SyncState.PENDING);
      } else {
        setSyncState(SyncState.SYNCED);
      }
    },
    [settings.postgrestUrl, authSession]
  );

  const persistConversationCache = useCallback(
    async (conv: Conversation) => {
      if (settings.persistHistory) {
        await indexedDbStore.putConversation(conv);
      }
    },
    [settings.persistHistory]
  );

  // TTS cleanup
  const stopTts = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = '';
      audioElRef.current = null;
    }
    if (audioObjectUrlRef.current) {
      URL.revokeObjectURL(audioObjectUrlRef.current);
      audioObjectUrlRef.current = null;
    }
    if (isBrowserSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
    }
    setTtsActiveMessageId(null);
    setTtsStatus('idle');
  }, []);

  useEffect(() => {
    return () => stopTts();
  }, [stopTts]);

  const speakWithBrowser = useCallback(
    (message: ChatMessage) => {
      if (!isBrowserSpeechSynthesisSupported()) {
        setTtsStatus('idle');
        setTtsActiveMessageId(null);
        return;
      }
      const cleanText = stripMarkdownForSpeech(message.content);
      if (!cleanText) return;

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.rate = settings.ttsSpeed || 1;
      utterance.volume = settings.ttsVolume ?? 1;
      utterance.lang = settings.sttLanguage === 'pt' ? 'pt-BR' : settings.sttLanguage || 'pt-BR';

      if (settings.ttsVoice) {
        const match = window.speechSynthesis
          .getVoices()
          .find((v) => v.name === settings.ttsVoice);
        if (match) utterance.voice = match;
      }

      utterance.onend = () => {
        setTtsStatus('idle');
        setTtsActiveMessageId(null);
      };
      utterance.onerror = () => {
        setTtsStatus('idle');
        setTtsActiveMessageId(null);
      };

      setTtsEngineLabel('Navegador');
      setTtsActiveMessageId(message.id);
      setTtsStatus('playing');
      window.speechSynthesis.speak(utterance);
    },
    [settings.sttLanguage, settings.ttsSpeed, settings.ttsVoice, settings.ttsVolume]
  );

  const handleSpeakMessage = useCallback(
    async (message: ChatMessage) => {
      stopTts();
      if (!message.content.trim()) return;

      const useBrowser =
        settings.ttsMode === VoiceEngineMode.BROWSER || !settings.baseUrl.trim();
      if (useBrowser) {
        speakWithBrowser(message);
        return;
      }

      setTtsActiveMessageId(message.id);
      setTtsStatus('loading');
      setTtsEngineLabel('API (TTS)');

      try {
        const { blob } = await synthesizeSpeechApi(
          settings,
          stripMarkdownForSpeech(message.content)
        );
        const url = URL.createObjectURL(blob);
        audioObjectUrlRef.current = url;

        const audio = new Audio(url);
        audio.volume = settings.ttsVolume ?? 1;
        audio.playbackRate = settings.ttsSpeed || 1;
        audioElRef.current = audio;

        audio.onended = () => stopTts();
        audio.onerror = () => stopTts();

        await audio.play();
        setTtsStatus('playing');
      } catch {
        if (isBrowserSpeechSynthesisSupported()) {
          speakWithBrowser(message);
        } else {
          stopTts();
        }
      }
    },
    [settings, speakWithBrowser, stopTts]
  );

  const handlePauseResumeTts = () => {
    if (audioElRef.current) {
      if (audioElRef.current.paused) {
        void audioElRef.current.play();
        setTtsStatus('playing');
      } else {
        audioElRef.current.pause();
        setTtsStatus('paused');
      }
      return;
    }

    if (isBrowserSpeechSynthesisSupported()) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setTtsStatus('playing');
      } else {
        window.speechSynthesis.pause();
        setTtsStatus('paused');
      }
    }
  };

  const handleVolumeChange = (vol: number) => {
    const next = { ...settings, ttsVolume: vol };
    setSettings(next);
    saveSettings(next);
    if (audioElRef.current) {
      audioElRef.current.volume = vol;
    }
  };

  const handleSaveSettings = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
    setSelectedSandboxProvider(next.sandboxDefaultProvider);
    if (!next.persistHistory) {
      void indexedDbStore.clearConversations();
    }
  };

  const handleToggleTheme = () => {
    const effective = resolveEffectiveTheme(settings.theme);
    const nextTheme =
      effective === 'dark' ? ThemePreference.LIGHT : ThemePreference.DARK;
    const next = { ...settings, theme: nextTheme };
    setSettings(next);
    saveSettings(next);
  };

  const handleNewChat = () => {
    if (isGenerating) {
      abortControllerRef.current?.abort();
    }
    setActiveConversationId(null);
    setShowSummaryDetails(false);
  };

  const handleSelectModel = (modelId: string) => {
    if (activeConversation) {
      const updated = { ...activeConversation, model: modelId, updatedAt: Date.now() };
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      void persistConversationCache(updated);
      void enqueueMutation({
        entityType: 'conversation',
        operation: 'upsert',
        entityId: updated.id,
        payload: updated,
      });
    } else {
      const next = { ...settings, defaultModel: modelId };
      setSettings(next);
      saveSettings(next);
    }
  };

  const handleRenameConversation = (id: string, newTitle: string) => {
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const updated = { ...c, title: newTitle, updatedAt: Date.now() };
        void persistConversationCache(updated);
        void enqueueMutation({
          entityType: 'conversation',
          operation: 'upsert',
          entityId: updated.id,
          payload: updated,
        });
        return updated;
      })
    );
  };

  const handleToggleArchiveConversation = (id: string) => {
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const updated = { ...c, isArchived: !c.isArchived, updatedAt: Date.now() };
        void persistConversationCache(updated);
        void enqueueMutation({
          entityType: 'conversation',
          operation: 'upsert',
          entityId: updated.id,
          payload: updated,
        });
        return updated;
      })
    );
  };

  const handleDeleteConversation = (id: string) => {
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== id);
      if (activeConversationId === id) {
        setActiveConversationId(filtered[0]?.id ?? null);
      }
      return filtered;
    });
    void indexedDbStore.deleteConversation(id);
    void enqueueMutation({
      entityType: 'conversation',
      operation: 'delete',
      entityId: id,
      payload: null,
    });
  };

  const handleClearAllConversations = () => {
    setConversations([]);
    setActiveConversationId(null);
    void indexedDbStore.clearConversations();
    clearLegacyLocalStorageConversations();
  };

  // Context Summarization via OpenAI-compatible API
  const summarizeConversationHistory = useCallback(
    async (
      conv: Conversation,
      messagesToSummarize: ChatMessage[],
      modelIdForSummary: string
    ): Promise<ConversationSummary | null> => {
      if (!settings.baseUrl.trim() || messagesToSummarize.length === 0) return null;

      setIsSummarizing(true);
      try {
        const promptMessages = buildSummarizationPrompt(
          messagesToSummarize,
          conv.summary
        );
        let summaryContent = '';

        await runChatCompletion(
          { ...settings, stream: false, temperature: 0.2, maxTokens: 450 },
          {
            model: settings.summarizationModel.trim() || modelIdForSummary || 'auto:fast',
            messages: promptMessages,
          },
          {
            onComplete: (res) => {
              summaryContent = res.content.trim();
            },
          }
        );

        if (!summaryContent) return null;

        const lastSummarized = messagesToSummarize[messagesToSummarize.length - 1];
        const summaryObj: ConversationSummary = {
          id: createId('sum'),
          conversationId: conv.id,
          summaryText: summaryContent,
          summarizedUpToMessageId: lastSummarized.id,
          summarizedMessageCount:
            (conv.summary?.summarizedMessageCount ?? 0) + messagesToSummarize.length,
          tokenEstimate: estimateTextTokens(summaryContent),
          modelUsed: settings.summarizationModel.trim() || modelIdForSummary,
          createdAt: Date.now(),
        };

        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== conv.id) return c;
            const updated = { ...c, summary: summaryObj, updatedAt: Date.now() };
            void persistConversationCache(updated);
            return updated;
          })
        );

        void enqueueMutation({
          entityType: 'summary',
          operation: 'upsert',
          entityId: summaryObj.id,
          conversationId: conv.id,
          payload: summaryObj,
        });

        return summaryObj;
      } catch {
        return null;
      } finally {
        setIsSummarizing(false);
      }
    },
    [settings, persistConversationCache, enqueueMutation]
  );

  // Extract candidate memories via OpenAI-compatible API (explicit approval only)
  const extractMemorySuggestions = useCallback(
    async (conv: Conversation) => {
      if (!settings.baseUrl.trim() || conv.messages.length < 2) return;
      setIsExtractingMemories(true);
      try {
        const promptMessages = buildMemoryExtractionPrompt(conv.messages, memories);
        let rawJson = '';
        await runChatCompletion(
          { ...settings, stream: false, temperature: 0.2, maxTokens: 500 },
          {
            model: settings.summarizationModel.trim() || conv.model || settings.defaultModel || 'auto:fast',
            messages: promptMessages,
          },
          {
            onComplete: (res) => {
              rawJson = res.content;
            },
          }
        );

        const extracted = parseMemorySuggestionsJson(rawJson, conv.id);
        if (extracted.length > 0) {
          setMemorySuggestions((prev) => [...extracted, ...prev].slice(0, 8));
        }
      } catch {
        // Non-blocking suggestion extraction
      } finally {
        setIsExtractingMemories(false);
      }
    },
    [settings, memories]
  );

  const handleUpdateSandboxRecord = useCallback(
    (updated: SandboxRecord) => {
      setSandboxes((prev) => {
        const exists = prev.some((s) => s.id === updated.id);
        return exists
          ? prev.map((s) => (s.id === updated.id ? updated : s))
          : [updated, ...prev];
      });
      void indexedDbStore.putSandbox(updated);
      void enqueueMutation({
        entityType: 'sandbox',
        operation: 'upsert',
        entityId: updated.id,
        conversationId: updated.conversationId ?? undefined,
        payload: updated,
      });
    },
    [enqueueMutation]
  );

  const handleRecordSandboxExecution = useCallback(
    (execInput: Omit<SandboxExecutionRecord, 'id' | 'createdAt'>): SandboxExecutionRecord => {
      const record: SandboxExecutionRecord = {
        ...execInput,
        id: createId('exec'),
        createdAt: Date.now(),
      };
      setSandboxExecutions((prev) => [record, ...prev].slice(0, 300));
      void indexedDbStore.putSandboxExecution(record);
      void enqueueMutation({
        entityType: 'sandbox_execution',
        operation: 'upsert',
        entityId: record.id,
        conversationId: record.conversationId ?? undefined,
        payload: record,
      });
      return record;
    },
    [enqueueMutation]
  );

  const handleCreateSandboxForConversation = useCallback(
    async (
      provider: SandboxProviderId,
      conversationIdOverride?: string | null,
      language: 'python' | 'javascript' | 'typescript' = 'typescript',
      signal?: AbortSignal
    ): Promise<SandboxRecord | null> => {
      if (!settings.sandboxGatewayUrl.trim()) {
        setIsSettingsOpen(true);
        return null;
      }
      let targetConvId =
        conversationIdOverride !== undefined ? conversationIdOverride : activeConversationId;

      if (!targetConvId) {
        const createdAt = Date.now();
        const newConv: Conversation = {
          id: createId('conv'),
          title: `Sandbox (${provider})`,
          createdAt,
          updatedAt: createdAt,
          messages: [],
        };
        targetConvId = newConv.id;
        setConversations((prev) => [newConv, ...prev]);
        setActiveConversationId(newConv.id);
        void persistConversationCache(newConv);
        void enqueueMutation({
          entityType: 'conversation',
          operation: 'upsert',
          entityId: newConv.id,
          conversationId: newConv.id,
          payload: newConv,
        });
      }

      const info = await createRemoteSandbox(
        settings,
        authSession?.token,
        { provider, language },
        signal
      );
      const now = Date.now();
      const record: SandboxRecord = {
        id: createId('sbx'),
        conversationId: targetConvId,
        provider: info.provider,
        externalSandboxId: info.sandboxId,
        status: info.status,
        workdir: info.workdir,
        previewUrl: info.previewUrl ?? null,
        resourceLimits: info.resources,
        createdAt: now,
        lastUsedAt: now,
        updatedAt: now,
      };
      handleUpdateSandboxRecord(record);
      return record;
    },
    [
      activeConversationId,
      authSession?.token,
      enqueueMutation,
      handleUpdateSandboxRecord,
      persistConversationCache,
      settings,
    ]
  );

  const handleStartActiveSandbox = async () => {
    if (!activeSandbox) return;
    const info = await startRemoteSandbox(
      settings,
      authSession?.token,
      activeSandbox.provider,
      activeSandbox.externalSandboxId
    );
    handleUpdateSandboxRecord({
      ...activeSandbox,
      status: info.status,
      lastUsedAt: Date.now(),
      updatedAt: Date.now(),
    });
  };

  const handleStopActiveSandbox = async () => {
    if (!activeSandbox) return;
    const info = await stopRemoteSandbox(
      settings,
      authSession?.token,
      activeSandbox.provider,
      activeSandbox.externalSandboxId
    );
    handleUpdateSandboxRecord({
      ...activeSandbox,
      status: info.status,
      updatedAt: Date.now(),
    });
  };

  const handleRestartActiveSandbox = async () => {
    if (!activeSandbox) return;
    const info = await restartRemoteSandbox(
      settings,
      authSession?.token,
      activeSandbox.provider,
      activeSandbox.externalSandboxId
    );
    handleUpdateSandboxRecord({
      ...activeSandbox,
      externalSandboxId: info.sandboxId,
      status: info.status,
      workdir: info.workdir,
      lastUsedAt: Date.now(),
      updatedAt: Date.now(),
    });
  };

  const handleDeleteActiveSandbox = async () => {
    if (!activeSandbox) return;
    try {
      await deleteRemoteSandbox(
        settings,
        authSession?.token,
        activeSandbox.provider,
        activeSandbox.externalSandboxId
      );
    } catch {
      // Remove record even if remote sandbox already expired
    }
    setSandboxes((prev) => prev.filter((s) => s.id !== activeSandbox.id));
    void indexedDbStore.deleteSandbox(activeSandbox.id);
    void enqueueMutation({
      entityType: 'sandbox',
      operation: 'delete',
      entityId: activeSandbox.id,
      conversationId: activeSandbox.conversationId ?? undefined,
      payload: null,
    });
  };

  const handleAbortSandboxExecution = async () => {
    abortControllerRef.current?.abort();
    if (activeSandbox && settings.sandboxGatewayUrl.trim()) {
      try {
        await abortRemoteSandbox(
          settings,
          authSession?.token,
          activeSandbox.provider,
          activeSandbox.externalSandboxId
        );
      } catch {
        // Ignore abort errors
      }
    }
  };

  const requestToolApproval = useCallback(
    (
      toolCallId: string,
      toolName: string,
      args: Record<string, unknown>,
      reason: string,
      signal: AbortSignal
    ): Promise<boolean> => {
      return new Promise((resolve) => {
        if (signal.aborted) {
          resolve(false);
          return;
        }
        const onAbort = () => {
          setPendingToolApproval(null);
          resolve(false);
        };
        signal.addEventListener('abort', onAbort, { once: true });

        setPendingToolApproval({
          id: createId('apr'),
          toolCallId,
          toolName,
          args,
          reason,
          resolve: (approved: boolean) => {
            signal.removeEventListener('abort', onAbort);
            setPendingToolApproval(null);
            resolve(approved);
          },
        });
      });
    },
    []
  );

  const executeSandboxToolCall = useCallback(
    async (
      toolCall: ToolCallRequest,
      conversationId: string,
      sandboxRef: { current: SandboxRecord | null },
      signal: AbortSignal
    ): Promise<string> => {
      const toolName = toolCall.function.name;
      const args = safeParseToolArgs(toolCall.function.arguments);
      const startedAt = performance.now();

      const risk = classifyToolRisk(
        toolName,
        args,
        settings.sandboxRequireApproval,
        settings.sandboxRestrictNetwork
      );

      if (risk.requiresApproval) {
        const approved = await requestToolApproval(
          toolCall.id,
          toolName,
          args,
          risk.reason || 'Ação sensível solicitada pelo agente.',
          signal
        );
        if (!approved) {
          if (sandboxRef.current) {
            handleRecordSandboxExecution({
              sandboxRecordId: sandboxRef.current.id,
              conversationId,
              toolName,
              inputSummary: args,
              status: signal.aborted ? 'aborted' : 'rejected',
              stderr: signal.aborted ? 'Interrompido pelo usuário.' : 'Recusado pelo usuário.',
            });
          }
          return JSON.stringify({
            ok: false,
            error: signal.aborted
              ? 'Operação interrompida pelo usuário.'
              : 'O usuário recusou a execução desta ferramenta.',
          });
        }
      }

      const ensureSandbox = async (
        preferredProvider?: SandboxProviderId,
        language?: 'python' | 'javascript' | 'typescript'
      ): Promise<SandboxRecord> => {
        if (sandboxRef.current && sandboxRef.current.status !== 'deleted') {
          if (sandboxRef.current.status === 'stopped' || sandboxRef.current.status === 'paused') {
            const resumed = await startRemoteSandbox(
              settings,
              authSession?.token,
              sandboxRef.current.provider,
              sandboxRef.current.externalSandboxId
            );
            const updated: SandboxRecord = {
              ...sandboxRef.current,
              status: resumed.status,
              lastUsedAt: Date.now(),
              updatedAt: Date.now(),
            };
            sandboxRef.current = updated;
            handleUpdateSandboxRecord(updated);
          }
          return sandboxRef.current;
        }

        const provider = preferredProvider || selectedSandboxProvider || settings.sandboxDefaultProvider;
        const created = await handleCreateSandboxForConversation(
          provider,
          conversationId,
          language || 'typescript',
          signal
        );
        if (!created) {
          throw new Error('Sandbox Gateway não configurado.');
        }
        sandboxRef.current = created;
        return created;
      };

      try {
        if (toolName === 'create_sandbox') {
          const requestedProvider =
            args.provider === 'daytona' || args.provider === 'e2b' || args.provider === 'modal'
              ? args.provider
              : selectedSandboxProvider;
          const lang =
            args.language === 'python' || args.language === 'javascript' || args.language === 'typescript'
              ? args.language
              : 'typescript';
          const sbx = await ensureSandbox(requestedProvider, lang);
          handleRecordSandboxExecution({
            sandboxRecordId: sbx.id,
            conversationId,
            toolName,
            inputSummary: args,
            status: 'success',
            exitCode: 0,
            stdout: `Sandbox ${sbx.provider} (${sbx.externalSandboxId}) em ${sbx.workdir}`,
            durationMs: Math.round(performance.now() - startedAt),
          });
          return JSON.stringify({
            ok: true,
            provider: sbx.provider,
            sandboxId: sbx.externalSandboxId,
            status: sbx.status,
            workdir: sbx.workdir,
          });
        }

        const sbx = await ensureSandbox();
        let outputObj: Record<string, unknown>;

        switch (toolName) {
          case 'execute_command': {
            const res = await executeSandboxCommand(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              {
                command: String(args.command || ''),
                cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
              },
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { command: args.command, cwd: args.cwd },
              status: res.exitCode === 0 ? 'success' : 'error',
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: res.durationMs,
            });
            outputObj = { ok: res.exitCode === 0, ...res };
            break;
          }
          case 'execute_code': {
            const lang =
              args.language === 'python' || args.language === 'javascript' || args.language === 'typescript'
                ? args.language
                : 'python';
            const res = await executeSandboxCode(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              { language: lang, code: String(args.code || '') },
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { language: lang, chars: String(args.code || '').length },
              status: res.exitCode === 0 ? 'success' : 'error',
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: res.durationMs,
            });
            outputObj = { ok: res.exitCode === 0, ...res };
            break;
          }
          case 'read_file': {
            const file = await readSandboxFile(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              String(args.path || ''),
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { path: file.path },
              status: 'success',
              exitCode: 0,
              stdout: `Lido ${file.path} (${file.sizeBytes} bytes)`,
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, ...file };
            break;
          }
          case 'write_file': {
            const res = await writeSandboxFile(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              String(args.path || ''),
              String(args.content ?? ''),
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { path: res.path, bytesWritten: res.bytesWritten },
              status: 'success',
              exitCode: 0,
              stdout: `Gravado ${res.path} (${res.bytesWritten} bytes)`,
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, ...res };
            break;
          }
          case 'list_files': {
            const files = await listSandboxFiles(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              typeof args.path === 'string' ? args.path : undefined,
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { path: args.path || sbx.workdir },
              status: 'success',
              exitCode: 0,
              stdout: `${files.length} entradas listadas`,
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, files };
            break;
          }
          case 'delete_file': {
            const res = await deleteSandboxFile(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              String(args.path || ''),
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { path: res.path },
              status: 'success',
              exitCode: 0,
              stdout: `Removido ${res.path}`,
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, ...res };
            break;
          }
          case 'install_package': {
            const manager =
              args.manager === 'npm' ||
              args.manager === 'pip' ||
              args.manager === 'pnpm' ||
              args.manager === 'yarn'
                ? args.manager
                : 'npm';
            const packages = Array.isArray(args.packages)
              ? args.packages.map((p) => String(p))
              : [];
            const res = await installSandboxPackages(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              {
                manager,
                packages,
                cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
              },
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { manager, packages },
              status: res.exitCode === 0 ? 'success' : 'error',
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: res.durationMs,
            });
            outputObj = { ok: res.exitCode === 0, ...res };
            break;
          }
          case 'git_operation': {
            const op =
              args.operation === 'clone' ||
              args.operation === 'status' ||
              args.operation === 'diff' ||
              args.operation === 'commit' ||
              args.operation === 'checkout'
                ? args.operation
                : 'status';
            const res = await gitSandboxOperation(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              {
                operation: op,
                repoUrl: typeof args.repoUrl === 'string' ? args.repoUrl : undefined,
                targetPath: typeof args.targetPath === 'string' ? args.targetPath : undefined,
                message: typeof args.message === 'string' ? args.message : undefined,
                branch: typeof args.branch === 'string' ? args.branch : undefined,
                cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
              },
              signal
            );
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: args,
              status: res.exitCode === 0 ? 'success' : 'error',
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs: res.durationMs,
            });
            outputObj = { ok: res.exitCode === 0, ...res };
            break;
          }
          case 'start_preview': {
            const port = Number(args.port) || 3000;
            const preview = await startSandboxPreview(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              {
                port,
                startCommand: typeof args.startCommand === 'string' ? args.startCommand : undefined,
                cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
              },
              signal
            );
            const updated: SandboxRecord = {
              ...sbx,
              previewUrl: preview.url,
              previewPort: preview.port,
              lastUsedAt: Date.now(),
              updatedAt: Date.now(),
            };
            sandboxRef.current = updated;
            handleUpdateSandboxRecord(updated);
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: { port: preview.port, startCommand: args.startCommand },
              status: 'success',
              exitCode: 0,
              stdout: `Preview URL: ${preview.url}`,
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, ...preview };
            break;
          }
          case 'get_execution_logs': {
            const logs = await fetchSandboxLogs(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId,
              signal
            );
            outputObj = { ok: true, logs: logs.slice(-25) };
            break;
          }
          case 'stop_sandbox': {
            const stopped = await stopRemoteSandbox(
              settings,
              authSession?.token,
              sbx.provider,
              sbx.externalSandboxId
            );
            const updated: SandboxRecord = {
              ...sbx,
              status: stopped.status,
              updatedAt: Date.now(),
            };
            sandboxRef.current = updated;
            handleUpdateSandboxRecord(updated);
            handleRecordSandboxExecution({
              sandboxRecordId: sbx.id,
              conversationId,
              toolName,
              inputSummary: {},
              status: 'success',
              exitCode: 0,
              stdout: 'Sandbox encerrado/pausado.',
              durationMs: Math.round(performance.now() - startedAt),
            });
            outputObj = { ok: true, status: stopped.status };
            break;
          }
          default:
            outputObj = { ok: false, error: `Ferramenta desconhecida: ${toolName}` };
        }

        handleUpdateSandboxRecord({
          ...sandboxRef.current!,
          lastUsedAt: Date.now(),
          updatedAt: Date.now(),
        });
        return JSON.stringify(outputObj);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Erro ao executar ferramenta no sandbox.';
        if (sandboxRef.current) {
          handleRecordSandboxExecution({
            sandboxRecordId: sandboxRef.current.id,
            conversationId,
            toolName,
            inputSummary: args,
            status: signal.aborted ? 'aborted' : 'error',
            stderr: message,
            durationMs: Math.round(performance.now() - startedAt),
          });
        }
        return JSON.stringify({ ok: false, error: message });
      }
    },
    [
      authSession?.token,
      handleCreateSandboxForConversation,
      handleRecordSandboxExecution,
      handleUpdateSandboxRecord,
      requestToolApproval,
      selectedSandboxProvider,
      settings,
    ]
  );

  const handleStopGeneration = () => {
    void handleAbortSandboxExecution();
  };

  const executeChatRequest = async (
    targetConv: Conversation,
    historyBeforeAssistant: ChatMessage[],
    assistantMessageId: string,
    modelId: string,
    systemPromptText: string
  ) => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);

    let latestContent = '';
    let latestReasoning = '';
    let latestRouting: ChatMessage['routing'] = undefined;
    let latestCitations: SearchCitation[] | undefined = undefined;
    let currentAssistantMsgId = assistantMessageId;
    const existingPlaceholder = targetConv.messages.find(
      (m) => m.id === assistantMessageId
    );
    let baseCreatedAt = existingPlaceholder?.createdAt ?? Date.now();

    const sandboxRef: { current: SandboxRecord | null } = {
      current:
        sandboxes.find(
          (s) => s.conversationId === targetConv.id && s.status !== 'deleted'
        ) || null,
    };

    const agentToolsRequested =
      settings.sandboxAgentEnabled && Boolean(settings.sandboxGatewayUrl.trim());
    const toolSupport = checkModelToolSupport(modelId, models);
    let enableToolsForLoop = agentToolsRequested && toolSupport !== 'unsupported';

    if (agentToolsRequested && toolSupport === 'unsupported') {
      setToolCompatibilityWarning(
        `O modelo "${modelId}" não suporta chamadas de ferramentas; respondendo apenas em modo chat.`
      );
    } else {
      setToolCompatibilityWarning(null);
    }

    try {
      let workingHistory = [...historyBeforeAssistant];
      let finalCompletedContent = '';
      let finalCompletedMsg: ChatMessage | null = null;
      const MAX_AGENT_STEPS = 10;

      for (let step = 0; step < MAX_AGENT_STEPS; step++) {
        if (controller.signal.aborted) break;

        latestContent = '';
        latestReasoning = '';
        latestCitations = undefined;

        const sandboxSystemContext = enableToolsForLoop
          ? sandboxRef.current
            ? `Você possui acesso a ferramentas de Sandbox isolado (${sandboxRef.current.provider}, workdir ${sandboxRef.current.workdir}, status ${sandboxRef.current.status}). Use as ferramentas para criar/editar arquivos, instalar dependências, executar código/testes e iniciar pré-visualizações antes de responder ao usuário.`
            : `Você possui acesso a ferramentas de Sandbox isolado (provedor padrão: ${selectedSandboxProvider}). Quando a tarefa exigir execução de código, terminal ou arquivos, chame create_sandbox ou as ferramentas de workspace diretamente.`
          : '';

        const effectivePromptWithSandbox = [systemPromptText.trim(), sandboxSystemContext]
          .filter(Boolean)
          .join('\n\n');

        let activeSummary = targetConv.summary ?? null;
        let smartCtx = buildSmartContext({
          messages: workingHistory,
          existingSummary: activeSummary,
          globalMemories: memories,
          globalMemoryEnabled: settings.globalMemoryEnabled,
          systemPrompt: effectivePromptWithSandbox,
          maxContextTokens: settings.maxContextTokens,
          recentMessagesToKeep: settings.recentMessagesToKeep,
        });

        if (
          step === 0 &&
          settings.autoSummarize &&
          smartCtx.stats.needsSummarization &&
          smartCtx.messagesToSummarize.length > 0
        ) {
          const createdSummary = await summarizeConversationHistory(
            targetConv,
            smartCtx.messagesToSummarize,
            modelId
          );
          if (createdSummary) {
            activeSummary = createdSummary;
            smartCtx = buildSmartContext({
              messages: workingHistory,
              existingSummary: activeSummary,
              globalMemories: memories,
              globalMemoryEnabled: settings.globalMemoryEnabled,
              systemPrompt: effectivePromptWithSandbox,
              maxContextTokens: settings.maxContextTokens,
              recentMessagesToKeep: settings.recentMessagesToKeep,
            });
          }
        }

        finalCompletedMsg = null;
        const stepHolder: {
          result: {
            content: string;
            reasoning: string;
            toolCalls?: ToolCallRequest[];
            citations?: SearchCitation[];
            model?: string;
            usage?: ChatMessage['usage'];
            routing: ChatMessage['routing'];
          } | null;
        } = { result: null };

        const runTurnOnce = async (withTools: boolean) => {
          await runChatCompletion(
            settings,
            {
              model: modelId,
              messages: smartCtx.payloadMessages,
              tools: withTools ? SANDBOX_OPENAI_TOOLS : undefined,
              toolChoice: withTools ? 'auto' : undefined,
            },
            {
              onHeaders: (routing) => {
                latestRouting = routing;
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConv.id
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === currentAssistantMsgId ? { ...m, routing } : m
                          ),
                        }
                      : c
                  )
                );
              },
              onToken: (contentDelta, reasoningDelta) => {
                latestContent += contentDelta;
                latestReasoning += reasoningDelta || '';
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConv.id
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === currentAssistantMsgId
                              ? {
                                  ...m,
                                  content: m.content + contentDelta,
                                  reasoning: (m.reasoning || '') + (reasoningDelta || ''),
                                }
                              : m
                          ),
                        }
                      : c
                  )
                );
              },
              onToolCallsUpdate: (toolCalls) => {
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConv.id
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === currentAssistantMsgId ? { ...m, toolCalls } : m
                          ),
                        }
                      : c
                  )
                );
              },
              onCitationsUpdate: (citations) => {
                latestCitations = citations;
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConv.id
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === currentAssistantMsgId ? { ...m, citations } : m
                          ),
                        }
                      : c
                  )
                );
              },
              onComplete: (result) => {
                stepHolder.result = result;
                const builtMsg: ChatMessage = {
                  id: currentAssistantMsgId,
                  role: MessageRole.ASSISTANT,
                  content: result.content,
                  reasoning: result.reasoning || undefined,
                  toolCalls: result.toolCalls,
                  citations: result.citations || latestCitations,
                  createdAt: baseCreatedAt,
                  modelUsed: result.model || modelId,
                  routing: result.routing || latestRouting,
                  usage: result.usage,
                  isStreaming: false,
                };
                finalCompletedMsg = builtMsg;

                setConversations((prev) =>
                  prev.map((c) => {
                    if (c.id !== targetConv.id) return c;
                    const updatedMessages = c.messages.map((m) =>
                      m.id === currentAssistantMsgId ? builtMsg : m
                    );
                    const updatedConv = {
                      ...c,
                      updatedAt: Date.now(),
                      messages: updatedMessages,
                    };
                    void persistConversationCache(updatedConv);
                    return updatedConv;
                  })
                );
              },
            },
            controller.signal
          );
        };

        try {
          await runTurnOnce(enableToolsForLoop);
        } catch (turnErr) {
          const isToolUnsupportedErr =
            enableToolsForLoop &&
            step === 0 &&
            turnErr instanceof LlmApiError &&
            turnErr.info.status === 400 &&
            /tool|function/i.test(`${turnErr.info.message} ${turnErr.info.details || ''}`);
          if (isToolUnsupportedErr) {
            enableToolsForLoop = false;
            setToolCompatibilityWarning(
              `O modelo "${modelId}" rejeitou parâmetros de ferramentas; continuando em modo chat padrão.`
            );
            latestContent = '';
            latestReasoning = '';
            await runTurnOnce(false);
          } else {
            throw turnErr;
          }
        }

        if (finalCompletedMsg) {
          await enqueueMutation({
            entityType: 'message',
            operation: 'upsert',
            entityId: currentAssistantMsgId,
            conversationId: targetConv.id,
            payload: finalCompletedMsg,
          });
          workingHistory = [...workingHistory, finalCompletedMsg];
        }

        const requestedTools = stepHolder.result?.toolCalls;
        if (!requestedTools || requestedTools.length === 0 || !enableToolsForLoop) {
          finalCompletedContent = stepHolder.result?.content || '';
          break;
        }

        // Execute requested sandbox tools sequentially and feed results back to model
        for (const tc of requestedTools) {
          if (controller.signal.aborted) break;
          const resultText = await executeSandboxToolCall(
            tc,
            targetConv.id,
            sandboxRef,
            controller.signal
          );
          const toolMsg: ChatMessage = {
            id: createId('msg'),
            role: MessageRole.TOOL,
            content: resultText,
            toolCallId: tc.id,
            toolName: tc.function.name,
            createdAt: Date.now(),
          };
          workingHistory = [...workingHistory, toolMsg];

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== targetConv.id) return c;
              const updatedConv = {
                ...c,
                updatedAt: Date.now(),
                messages: [...c.messages, toolMsg],
              };
              void persistConversationCache(updatedConv);
              return updatedConv;
            })
          );

          await enqueueMutation({
            entityType: 'message',
            operation: 'upsert',
            entityId: toolMsg.id,
            conversationId: targetConv.id,
            payload: toolMsg,
          });
        }

        if (controller.signal.aborted) break;

        // Prepare next assistant turn placeholder
        const nextAssistantId = createId('msg');
        baseCreatedAt = Date.now();
        const nextPlaceholder: ChatMessage = {
          id: nextAssistantId,
          role: MessageRole.ASSISTANT,
          content: '',
          createdAt: baseCreatedAt,
          modelUsed: modelId,
          isStreaming: true,
        };
        currentAssistantMsgId = nextAssistantId;
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetConv.id
              ? { ...c, messages: [...c.messages, nextPlaceholder] }
              : c
          )
        );
      }

      if (settings.ttsAutoRead && finalCompletedContent.trim()) {
        void handleSpeakMessage({
          id: currentAssistantMsgId,
          role: MessageRole.ASSISTANT,
          content: finalCompletedContent,
          createdAt: Date.now(),
        });
      }

      if (settings.autoSuggestMemories && finalCompletedContent.trim()) {
        const updatedConvForMem: Conversation = {
          ...targetConv,
          messages: workingHistory,
        };
        void extractMemorySuggestions(updatedConvForMem);
      }
    } catch (err) {
      const errorInfo =
        err instanceof LlmApiError
          ? err.info
          : {
              message:
                err instanceof Error
                  ? err.message
                  : 'Erro inesperado ao se comunicar com a API.',
            };

      const isAborted = errorInfo.code === 'aborted';
      const hasPartial = Boolean(latestContent.trim());
      const persistedPartialMsg: ChatMessage = {
        id: currentAssistantMsgId,
        role: MessageRole.ASSISTANT,
        content: latestContent,
        reasoning: latestReasoning || undefined,
        citations: latestCitations,
        createdAt: baseCreatedAt,
        modelUsed: modelId,
        routing: latestRouting,
        isStreaming: false,
        error: isAborted && hasPartial ? undefined : errorInfo,
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConv.id) return c;
          const updatedMessages = c.messages.map((m) =>
            m.id === currentAssistantMsgId ? persistedPartialMsg : m
          );
          const updatedConv = {
            ...c,
            updatedAt: Date.now(),
            messages: updatedMessages,
          };
          void persistConversationCache(updatedConv);
          return updatedConv;
        })
      );

      // Preserve partial response even on interruption or error
      if (hasPartial || !isAborted) {
        void enqueueMutation({
          entityType: 'message',
          operation: 'upsert',
          entityId: currentAssistantMsgId,
          conversationId: targetConv.id,
          payload: persistedPartialMsg,
        });
      }
    } finally {
      abortControllerRef.current = null;
      setPendingToolApproval(null);
      setIsGenerating(false);
    }
  };

  const handleSendChat = async (text: string, attachments: ImageAttachment[]) => {
    if (!settings.baseUrl.trim()) {
      setIsSettingsOpen(true);
      return;
    }

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: MessageRole.USER,
      content: text,
      attachments: attachments.length > 0 ? attachments : undefined,
      createdAt: Date.now(),
    };

    const assistantMsgId = createId('msg');
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: MessageRole.ASSISTANT,
      content: '',
      createdAt: Date.now(),
      modelUsed: activeModel,
      isStreaming: true,
    };

    let targetConv: Conversation;
    let historyForApi: ChatMessage[];
    let effectiveSystemPrompt = settings.systemPrompt;

    if (!activeConversationId || !activeConversation) {
      const newConvId = createId('conv');
      targetConv = {
        id: newConvId,
        title: deriveConversationTitle(text, attachments),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model: activeModel,
        isArchived: false,
        messages: [userMsg, assistantPlaceholder],
      };
      historyForApi = [userMsg];
      setConversations((prev) => [targetConv, ...prev]);
      setActiveConversationId(newConvId);
    } else {
      historyForApi = [...activeConversation.messages, userMsg];
      effectiveSystemPrompt =
        activeConversation.systemPrompt !== undefined
          ? activeConversation.systemPrompt
          : settings.systemPrompt;
      targetConv = {
        ...activeConversation,
        updatedAt: Date.now(),
        messages: [...activeConversation.messages, userMsg, assistantPlaceholder],
      };
      setConversations((prev) =>
        prev.map((c) => (c.id === targetConv.id ? targetConv : c))
      );
    }

    await persistConversationCache(targetConv);
    await enqueueMutation({
      entityType: 'conversation',
      operation: 'upsert',
      entityId: targetConv.id,
      payload: targetConv,
    });
    await enqueueMutation({
      entityType: 'message',
      operation: 'upsert',
      entityId: userMsg.id,
      conversationId: targetConv.id,
      payload: userMsg,
    });

    await executeChatRequest(
      targetConv,
      historyForApi,
      assistantMsgId,
      activeModel,
      effectiveSystemPrompt
    );
  };

  const handleRegenerateLast = async () => {
    if (!activeConversation || isGenerating) return;
    const msgs = activeConversation.messages;
    const lastIdx = msgs.length - 1;
    if (lastIdx < 0 || msgs[lastIdx].role !== MessageRole.ASSISTANT) return;

    const historyBefore = msgs.slice(0, lastIdx);
    const assistantMsgId = createId('msg');
    const placeholder: ChatMessage = {
      id: assistantMsgId,
      role: MessageRole.ASSISTANT,
      content: '',
      createdAt: Date.now(),
      modelUsed: activeModel,
      isStreaming: true,
    };

    const updatedConv: Conversation = {
      ...activeConversation,
      updatedAt: Date.now(),
      messages: [...historyBefore, placeholder],
    };

    setConversations((prev) =>
      prev.map((c) => (c.id === activeConversation.id ? updatedConv : c))
    );

    const effectiveSystemPrompt =
      activeConversation.systemPrompt !== undefined
        ? activeConversation.systemPrompt
        : settings.systemPrompt;

    await executeChatRequest(
      updatedConv,
      historyBefore,
      assistantMsgId,
      activeModel,
      effectiveSystemPrompt
    );
  };

  const handleGenerateImage = async (prompt: string, model: string, size: string) => {
    if (!settings.baseUrl.trim()) {
      setIsSettingsOpen(true);
      return;
    }

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: MessageRole.USER,
      content: `Gerar imagem (${size}): ${prompt}`,
      createdAt: Date.now(),
    };

    const assistantMsgId = createId('msg');
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: MessageRole.ASSISTANT,
      content: '',
      createdAt: Date.now(),
      modelUsed: model || 'images/generations',
      isStreaming: true,
    };

    let targetConv: Conversation;
    if (!activeConversationId || !activeConversation) {
      const newConvId = createId('conv');
      targetConv = {
        id: newConvId,
        title: deriveConversationTitle(`Imagem: ${prompt}`),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model: activeModel,
        isArchived: false,
        messages: [userMsg, assistantPlaceholder],
      };
      setConversations((prev) => [targetConv, ...prev]);
      setActiveConversationId(newConvId);
    } else {
      targetConv = {
        ...activeConversation,
        updatedAt: Date.now(),
        messages: [...activeConversation.messages, userMsg, assistantPlaceholder],
      };
      setConversations((prev) =>
        prev.map((c) => (c.id === targetConv.id ? targetConv : c))
      );
    }

    await persistConversationCache(targetConv);
    await enqueueMutation({
      entityType: 'conversation',
      operation: 'upsert',
      entityId: targetConv.id,
      payload: targetConv,
    });
    await enqueueMutation({
      entityType: 'message',
      operation: 'upsert',
      entityId: userMsg.id,
      conversationId: targetConv.id,
      payload: userMsg,
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);

    try {
      const result = await generateImages(
        settings,
        { prompt, model, size, n: 1 },
        controller.signal
      );

      // If Object Storage is configured, upload b64_json images so PostgreSQL stores only references
      const storedImages = await Promise.all(
        result.images.map(async (img, idx) => {
          if (img.b64_json && settings.objectStorageUploadEndpoint.trim()) {
            try {
              const blob = base64ToBlob(img.b64_json, 'image/png');
              const uploaded = await uploadBlobToObjectStorage(
                blob,
                `generated-${idx + 1}.png`,
                'image/png',
                settings,
                authSession?.token
              );
              if (uploaded) {
                return {
                  url: uploaded.url,
                  objectKey: uploaded.objectKey,
                  storageProvider: uploaded.storageProvider,
                  revised_prompt: img.revised_prompt,
                };
              }
            } catch {
              // Fallback to b64_json if upload fails
            }
          }
          return img;
        })
      );

      const completedMsg: ChatMessage = {
        ...assistantPlaceholder,
        content:
          storedImages.length > 0
            ? 'Imagem gerada com sucesso.'
            : 'Nenhuma imagem foi retornada pela API.',
        generatedImages: storedImages,
        routing: result.routing,
        modelUsed: result.routing.responseModel || model || 'images/generations',
        isStreaming: false,
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConv.id) return c;
          const updatedMessages = c.messages.map((m) =>
            m.id === assistantMsgId ? completedMsg : m
          );
          const updatedConv = { ...c, updatedAt: Date.now(), messages: updatedMessages };
          void persistConversationCache(updatedConv);
          return updatedConv;
        })
      );

      await enqueueMutation({
        entityType: 'message',
        operation: 'upsert',
        entityId: assistantMsgId,
        conversationId: targetConv.id,
        payload: completedMsg,
      });
    } catch (err) {
      const errorInfo =
        err instanceof LlmApiError
          ? err.info
          : {
              message:
                err instanceof Error ? err.message : 'Erro ao gerar imagem na API configurada.',
            };

      const failedMsg: ChatMessage = {
        ...assistantPlaceholder,
        isStreaming: false,
        error: errorInfo,
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConv.id) return c;
          const updatedMessages = c.messages.map((m) =>
            m.id === assistantMsgId ? failedMsg : m
          );
          const updatedConv = { ...c, updatedAt: Date.now(), messages: updatedMessages };
          void persistConversationCache(updatedConv);
          return updatedConv;
        })
      );

      void enqueueMutation({
        entityType: 'message',
        operation: 'upsert',
        entityId: assistantMsgId,
        conversationId: targetConv.id,
        payload: failedMsg,
      });
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleRunSearch = async (query: string, model: string, maxResults: number) => {
    if (!settings.baseUrl.trim()) {
      setIsSettingsOpen(true);
      return;
    }

    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: MessageRole.USER,
      content: `Pesquisar na web: ${query}`,
      createdAt: Date.now(),
    };

    const assistantMsgId = createId('msg');
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: MessageRole.ASSISTANT,
      content: '',
      createdAt: Date.now(),
      modelUsed: model || 'v1/search',
      isStreaming: true,
    };

    let targetConv: Conversation;
    if (!activeConversationId || !activeConversation) {
      const newConvId = createId('conv');
      targetConv = {
        id: newConvId,
        title: deriveConversationTitle(`Pesquisa: ${query}`),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model: activeModel,
        isArchived: false,
        messages: [userMsg, assistantPlaceholder],
      };
      setConversations((prev) => [targetConv, ...prev]);
      setActiveConversationId(newConvId);
    } else {
      targetConv = {
        ...activeConversation,
        updatedAt: Date.now(),
        messages: [...activeConversation.messages, userMsg, assistantPlaceholder],
      };
      setConversations((prev) =>
        prev.map((c) => (c.id === targetConv.id ? targetConv : c))
      );
    }

    await persistConversationCache(targetConv);
    await enqueueMutation({
      entityType: 'conversation',
      operation: 'upsert',
      entityId: targetConv.id,
      payload: targetConv,
    });
    await enqueueMutation({
      entityType: 'message',
      operation: 'upsert',
      entityId: userMsg.id,
      conversationId: targetConv.id,
      payload: userMsg,
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);

    try {
      const result = await runWebSearch(
        settings,
        { query, model, maxResults },
        controller.signal
      );

      const content =
        result.answer ||
        (result.results.length > 0
          ? `Foram encontradas ${result.results.length} fontes para "${query}".`
          : 'Nenhum resultado foi retornado pelo endpoint de pesquisa.');

      const completedMsg: ChatMessage = {
        ...assistantPlaceholder,
        content,
        searchResults: result.results.length > 0 ? result.results : undefined,
        citations: result.citations.length > 0 ? result.citations : undefined,
        routing: result.routing,
        usage: result.usage,
        modelUsed: result.model || result.routing.responseModel || model || 'v1/search',
        isStreaming: false,
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConv.id) return c;
          const updatedMessages = c.messages.map((m) =>
            m.id === assistantMsgId ? completedMsg : m
          );
          const updatedConv = { ...c, updatedAt: Date.now(), messages: updatedMessages };
          void persistConversationCache(updatedConv);
          return updatedConv;
        })
      );

      await enqueueMutation({
        entityType: 'message',
        operation: 'upsert',
        entityId: assistantMsgId,
        conversationId: targetConv.id,
        payload: completedMsg,
      });
    } catch (err) {
      const errorInfo =
        err instanceof LlmApiError
          ? err.info
          : {
              message:
                err instanceof Error
                  ? err.message
                  : 'Erro ao consultar o endpoint /v1/search na API configurada.',
            };

      const failedMsg: ChatMessage = {
        ...assistantPlaceholder,
        isStreaming: false,
        error: errorInfo,
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConv.id) return c;
          const updatedMessages = c.messages.map((m) =>
            m.id === assistantMsgId ? failedMsg : m
          );
          const updatedConv = { ...c, updatedAt: Date.now(), messages: updatedMessages };
          void persistConversationCache(updatedConv);
          return updatedConv;
        })
      );

      void enqueueMutation({
        entityType: 'message',
        operation: 'upsert',
        entityId: assistantMsgId,
        conversationId: targetConv.id,
        payload: failedMsg,
      });
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleSaveConversationSystemPrompt = (prompt: string) => {
    if (!activeConversation) {
      const next = { ...settings, systemPrompt: prompt };
      setSettings(next);
      saveSettings(next);
      return;
    }
    const updated = {
      ...activeConversation,
      systemPrompt: prompt,
      updatedAt: Date.now(),
    };
    setConversations((prev) =>
      prev.map((c) => (c.id === activeConversation.id ? updated : c))
    );
    void persistConversationCache(updated);
    void enqueueMutation({
      entityType: 'conversation',
      operation: 'upsert',
      entityId: updated.id,
      payload: updated,
    });
  };

  // Global Memory CRUD
  const handleSaveMemory = (data: {
    id?: string;
    category: MemoryCategory;
    title: string;
    content: string;
    keywords: string[];
    isActive: boolean;
  }) => {
    const now = Date.now();
    const existing = data.id ? memories.find((m) => m.id === data.id) : undefined;
    const item: MemoryItem = {
      id: data.id || createId('mem'),
      category: data.category,
      title: data.title,
      content: data.content,
      keywords: data.keywords,
      isActive: data.isActive,
      sourceConversationId: existing?.sourceConversationId ?? activeConversationId ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    setMemories((prev) =>
      existing
        ? prev.map((m) => (m.id === item.id ? item : m))
        : [item, ...prev]
    );
    void indexedDbStore.putMemory(item);
    void enqueueMutation({
      entityType: 'memory',
      operation: 'upsert',
      entityId: item.id,
      payload: item,
    });
  };

  const handleToggleMemoryActive = (mem: MemoryItem) => {
    const updated: MemoryItem = {
      ...mem,
      isActive: !mem.isActive,
      updatedAt: Date.now(),
    };
    setMemories((prev) => prev.map((m) => (m.id === mem.id ? updated : m)));
    void indexedDbStore.putMemory(updated);
    void enqueueMutation({
      entityType: 'memory',
      operation: 'upsert',
      entityId: updated.id,
      payload: updated,
    });
  };

  const handleDeleteMemory = (id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    void indexedDbStore.deleteMemory(id);
    void enqueueMutation({
      entityType: 'memory',
      operation: 'delete',
      entityId: id,
      payload: null,
    });
  };

  const handleAcceptSuggestion = (sug: MemorySuggestion) => {
    handleSaveMemory({
      category: sug.category,
      title: sug.title,
      content: sug.content,
      keywords: sug.keywords,
      isActive: true,
    });
    setMemorySuggestions((prev) => prev.filter((s) => s.id !== sug.id));
  };

  const handleDismissSuggestion = (id: string) => {
    setMemorySuggestions((prev) => prev.filter((s) => s.id !== id));
  };

  // Backup Export / Import
  const handleExportBackup = () => {
    const payload = createBackupPayload(
      conversations,
      memories,
      sandboxes,
      sandboxExecutions
    );
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openchat-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBackup = async (jsonText: string) => {
    const parsed = parseAndValidateBackup(jsonText);

    // Deduplicate by UUID when merging into current state
    const convMap = new Map<string, Conversation>();
    for (const c of conversations) convMap.set(c.id, c);
    for (const c of parsed.conversations) convMap.set(c.id, c);
    const nextConvs = Array.from(convMap.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );

    const memMap = new Map<string, MemoryItem>();
    for (const m of memories) memMap.set(m.id, m);
    for (const m of parsed.memories) memMap.set(m.id, m);
    const nextMems = Array.from(memMap.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );

    const sbxMap = new Map<string, SandboxRecord>();
    for (const s of sandboxes) sbxMap.set(s.id, s);
    for (const s of parsed.sandboxes || []) sbxMap.set(s.id, s);
    const nextSandboxes = Array.from(sbxMap.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );

    const execMap = new Map<string, SandboxExecutionRecord>();
    for (const ex of sandboxExecutions) execMap.set(ex.id, ex);
    for (const ex of parsed.sandboxExecutions || []) execMap.set(ex.id, ex);
    const nextExecs = Array.from(execMap.values()).sort(
      (a, b) => b.createdAt - a.createdAt
    );

    setConversations(nextConvs);
    setMemories(nextMems);
    setSandboxes(nextSandboxes);
    setSandboxExecutions(nextExecs);
    if (!activeConversationId && nextConvs.length > 0) {
      setActiveConversationId(nextConvs[0].id);
    }

    const syncRes = await syncEngine.pushAllLocalBackupToOutbox(
      parsed.conversations,
      parsed.memories,
      settings.postgrestUrl,
      authSession,
      parsed.sandboxes || [],
      parsed.sandboxExecutions || []
    );
    setPendingSyncCount(syncRes.pendingCount);
    if (settings.postgrestUrl.trim() && authSession) {
      setSyncState(
        syncRes.error
          ? SyncState.ERROR
          : syncRes.pendingCount > 0
            ? SyncState.PENDING
            : SyncState.SYNCED
      );
    }
  };

  const handleAuthenticated = async (session: AuthSession, postgrestUrl: string) => {
    setAuthSession(session);
    await runFullSync(session, postgrestUrl);
  };

  const handleSignOut = () => {
    setAuthSession(null);
    setSyncState(SyncState.LOCAL_ONLY);
  };

  const clearUnlockedWorkspaceState = useCallback(() => {
    if (isGenerating) {
      abortControllerRef.current?.abort();
    }
    setOwnerAccessSession(null);
    setIsSettingsOpen(false);
    setIsMemoriesOpen(false);
    setIsSystemPromptOpen(false);
    setLightboxImage(null);
    setConversations([]);
    setMemories([]);
    setSandboxes([]);
    setSandboxExecutions([]);
    setModels([]);
  }, [isGenerating]);

  const handleLockOwnerAccess = () => {
    if (ownerAccessSession?.token) {
      void logoutAccessSession(ownerAccessSession.token);
    }
    setAccessNotice(null);
    clearUnlockedWorkspaceState();
  };

  // Auto-lock on session expiration and re-verify session when returning to tab
  useEffect(() => {
    if (!ownerAccessSession) return;
    const msUntilExpiry = ownerAccessSession.expiresAt - Date.now();
    if (msUntilExpiry <= 0) {
      setAccessNotice('Sua sessão expirou. Digite sua senha para continuar.');
      clearUnlockedWorkspaceState();
      return;
    }

    const expiryTimer = window.setTimeout(() => {
      setAccessNotice('Sua sessão expirou. Digite sua senha para continuar.');
      clearUnlockedWorkspaceState();
    }, Math.min(msUntilExpiry, 2_147_483_647));

    let active = true;
    const handleFocusVerify = async () => {
      const stillValid = await verifyAccessSession(ownerAccessSession.token);
      if (active && !stillValid) {
        setAccessNotice(
          'Sua sessão não está mais ativa no servidor. Digite sua senha para desbloquear novamente.'
        );
        clearUnlockedWorkspaceState();
      }
    };

    window.addEventListener('focus', handleFocusVerify);
    return () => {
      active = false;
      window.clearTimeout(expiryTimer);
      window.removeEventListener('focus', handleFocusVerify);
    };
  }, [ownerAccessSession, clearUnlockedWorkspaceState]);

  const effectiveTheme = resolveEffectiveTheme(settings.theme);
  const messages = activeConversation?.messages ?? [];
  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === MessageRole.ASSISTANT) return messages[i].id;
    }
    return null;
  }, [messages]);

  if (!ownerAccessSession) {
    return (
      <AccessGate
        effectiveTheme={effectiveTheme}
        notice={accessNotice}
        onToggleTheme={handleToggleTheme}
        onAuthenticated={(session) => {
          setAccessNotice(null);
          setOwnerAccessSession(session);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConversationId}
        isOpen={isSidebarOpen}
        memoriesCount={memories.filter((m) => m.isActive).length}
        pendingSuggestionsCount={memorySuggestions.length}
        syncState={syncState}
        pendingSyncCount={pendingSyncCount}
        authSession={authSession}
        hasPostgrest={hasPostgrest}
        onCloseMobile={() => {
          if (typeof window !== 'undefined' && window.innerWidth < 768) {
            setIsSidebarOpen(false);
          }
        }}
        onNewChat={handleNewChat}
        onSelectConversation={(id) => {
          setActiveConversationId(id);
          setShowSummaryDetails(false);
        }}
        onRenameConversation={handleRenameConversation}
        onToggleArchiveConversation={handleToggleArchiveConversation}
        onDeleteConversation={handleDeleteConversation}
        onOpenMemories={() => setIsMemoriesOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onSyncNow={() => void runFullSync()}
      />

      <div className="flex flex-1 min-w-0 flex-col h-full">
        {/* Top Bar */}
        <header className="h-14 shrink-0 flex items-center justify-between gap-2 px-2.5 sm:px-5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95">
          <div className="flex flex-1 items-center gap-1.5 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setIsSidebarOpen((prev) => !prev)}
              aria-label={isSidebarOpen ? 'Recolher barra lateral' : 'Abrir barra lateral'}
              className="p-2 shrink-0 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <PanelLeft className="h-4 w-4" />
            </button>

            <span className="hidden sm:inline font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              OpenChat
            </span>

            <ModelSelector
              selectedModel={activeModel}
              models={models}
              onlyAvailable={settings.onlyAvailableModels}
              isLoading={isLoadingModels}
              hasBaseUrl={hasBaseUrl}
              onSelectModel={handleSelectModel}
              onToggleOnlyAvailable={(val) =>
                handleSaveSettings({ ...settings, onlyAvailableModels: val })
              }
              onRefreshModels={() => void refreshModels()}
              onOpenSettings={() => setIsSettingsOpen(true)}
            />
            <div
              role="group"
              aria-label="Modo da área de trabalho"
              className="hidden sm:inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 p-0.5 shrink-0"
            >
              <button
                type="button"
                onClick={() => setWorkspaceView('chat')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  workspaceView === 'chat'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Chat</span>
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceView('sandbox')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  workspaceView === 'sandbox'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Box className="h-3.5 w-3.5" />
                <span>Sandbox</span>
                {activeSandbox && activeSandbox.status === 'running' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                setWorkspaceView((prev) => (prev === 'chat' ? 'sandbox' : 'chat'))
              }
              aria-label="Alternar entre Chat e Agente / Sandbox"
              className="sm:hidden inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 px-2 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              {workspaceView === 'chat' ? (
                <Box className="h-3.5 w-3.5" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5" />
              )}
            </button>

            <PWAInstallButton />

            <button
              type="button"
              onClick={() => setIsMemoriesOpen(true)}
              aria-label="Abrir memória global"
              title="Memória global"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Brain className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Memórias</span>
            </button>

            <button
              type="button"
              onClick={() => setIsSystemPromptOpen(true)}
              aria-label="Editar mensagem de sistema"
              title="Mensagem de sistema (System Prompt)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sistema</span>
            </button>

            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={effectiveTheme === 'dark' ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
              title={effectiveTheme === 'dark' ? 'Tema claro' : 'Tema escuro'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {effectiveTheme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Abrir configurações"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Settings className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleLockOwnerAccess}
              aria-label="Bloquear acesso ao OpenChat"
              title="Bloquear acesso"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Bloquear</span>
            </button>
          </div>
        </header>

        <OfflineIndicator />

        {workspaceView === 'sandbox' ? (
          <SandboxWorkspace
            settings={settings}
            authToken={authSession?.token}
            conversationTitle={activeConversation?.title}
            activeSandbox={activeSandbox}
            executions={activeSandboxExecutions}
            providers={sandboxProviders}
            selectedProvider={selectedSandboxProvider}
            pendingToolApproval={pendingToolApproval}
            isAgentGenerating={isGenerating}
            onSelectProvider={setSelectedSandboxProvider}
            onCreateSandbox={(provider) =>
              handleCreateSandboxForConversation(provider, activeConversationId)
            }
            onStartSandbox={handleStartActiveSandbox}
            onStopSandbox={handleStopActiveSandbox}
            onRestartSandbox={handleRestartActiveSandbox}
            onDeleteSandbox={handleDeleteActiveSandbox}
            onAbortExecution={handleAbortSandboxExecution}
            onUpdateSandboxRecord={handleUpdateSandboxRecord}
            onRecordExecution={handleRecordSandboxExecution}
            onOpenSettings={() => setIsSettingsOpen(true)}
          />
        ) : (
          <>
            {/* Main Chat Viewport */}
            <main className="flex-1 overflow-y-auto">
              {modelsError && (
                <div className="max-w-3xl mx-auto px-4 pt-3">
                  <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                    <span>Falha ao listar modelos: {modelsError}</span>
                    <button
                      type="button"
                      onClick={() => void refreshModels()}
                      className="font-semibold underline shrink-0 cursor-pointer"
                    >
                      Tentar novamente
                    </button>
                  </div>
                </div>
              )}

              {toolCompatibilityWarning && (
                <div className="max-w-3xl mx-auto px-4 pt-3">
                  <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                    <span>{toolCompatibilityWarning}</span>
                    <button
                      type="button"
                      onClick={() => setToolCompatibilityWarning(null)}
                      className="font-semibold underline shrink-0 cursor-pointer"
                    >
                      Dispensar
                    </button>
                  </div>
                </div>
              )}

              {/* Context window & summarization bar for active conversations */}
              {activeConversation && activeContextPreview && messages.length > 0 && (
                <div className="max-w-3xl mx-auto px-3 sm:px-4 pt-3">
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3.5 py-2 text-[11px] text-slate-600 dark:text-slate-400 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                        <span>
                          Contexto: {activeContextPreview.stats.sentMessages}/{activeContextPreview.stats.totalMessages} msgs
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>~{activeContextPreview.stats.estimatedTokens} tokens</span>
                        {activeContextPreview.stats.injectedMemoriesCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{activeContextPreview.stats.injectedMemoriesCount} memórias aplicadas</span>
                          </>
                        )}
                        {activeSandbox && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => setWorkspaceView('sandbox')}
                              className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              Sandbox: {activeSandbox.provider} ({activeSandbox.status})
                            </button>
                          </>
                        )}
                        {activeConversation.summary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => setShowSummaryDetails((p) => !p)}
                              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              <span>
                                Resumo ativo ({activeConversation.summary.summarizedMessageCount} msgs)
                              </span>
                              {showSummaryDetails ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                          </>
                        )}
                      </div>

                      {activeContextPreview.messagesToSummarize.length > 0 && hasBaseUrl && (
                        <button
                          type="button"
                          disabled={isSummarizing || isGenerating}
                          onClick={() =>
                            void summarizeConversationHistory(
                              activeConversation,
                              activeContextPreview.messagesToSummarize,
                              activeModel
                            )
                          }
                          className="font-medium text-teal-700 dark:text-teal-400 hover:underline disabled:opacity-40 cursor-pointer"
                        >
                          {isSummarizing ? 'Resumindo...' : 'Resumir contexto'}
                        </button>
                      )}
                    </div>

                    {showSummaryDetails && activeConversation.summary && (
                      <div className="pt-1.5 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                        {activeConversation.summary.summaryText}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center px-4 py-10 text-center">
                  <div className="max-w-xl w-full space-y-6">
                    <div className="space-y-2">
                      <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                        Como posso ajudar hoje?
                      </h1>
                      <p className="text-sm text-slate-600 dark:text-slate-400">
                        Conectado à API configurada · Modelo ativo:{' '}
                        <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                          {activeModel}
                        </span>
                      </p>
                    </div>

                    {!hasBaseUrl ? (
                      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-6 text-left space-y-3">
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Configure sua API para começar
                        </h2>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          Informe a Base URL e a API Key de qualquer servidor compatível com o padrão OpenAI (como OpenAI, OpenRouter, LiteLLM, Ollama ou vLLM) e, opcionalmente, conecte o PostgREST para sincronizar histórico, resumos e memória global com PostgreSQL.
                        </p>
                        <button
                          type="button"
                          onClick={() => setIsSettingsOpen(true)}
                          className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 transition-colors cursor-pointer"
                        >
                          Configurar conexão
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                        {[
                          'Explique a diferença entre streaming SSE e requisições síncronas em APIs LLM.',
                          'Escreva uma função TypeScript para validar esquemas JSON com exemplos.',
                          'Resuma as melhores práticas de arquitetura para microsserviços resilientes.',
                          'Crie um roteiro passo a passo para revisar segurança em aplicações web estáticas.',
                        ].map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            onClick={() => void handleSendChat(suggestion, [])}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors text-left leading-relaxed cursor-pointer"
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="max-w-3xl mx-auto px-3 sm:px-4 py-4 divide-y divide-slate-100 dark:divide-slate-900">
                  {messages.map((msg) => (
                    <MessageItem
                      key={msg.id}
                      message={msg}
                      isLastAssistant={msg.id === lastAssistantId}
                      isGenerating={isGenerating}
                      ttsActiveMessageId={ttsActiveMessageId}
                      ttsStatus={ttsStatus}
                      onRegenerate={handleRegenerateLast}
                      onSpeakMessage={(m) => void handleSpeakMessage(m)}
                      onPauseResumeTts={handlePauseResumeTts}
                      onStopTts={stopTts}
                      onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                    />
                  ))}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </main>

            {/* Pending tool confirmation prompt in Chat view */}
            {pendingToolApproval && (
              <div className="w-full max-w-3xl mx-auto px-3 sm:px-4 pb-2">
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-200"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">
                        Autorizar ação no sandbox: {getToolDisplayLabel(pendingToolApproval.toolName)}
                      </div>
                      <div className="text-amber-800 dark:text-amber-300 mt-0.5">
                        {pendingToolApproval.reason}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => pendingToolApproval.resolve(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-semibold hover:bg-teal-800 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Autorizar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => pendingToolApproval.resolve(false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Recusar</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Pending memory suggestions alert bar */}
            {memorySuggestions.length > 0 && (
              <div className="w-full max-w-3xl mx-auto px-3 sm:px-4 pb-1">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/30 px-3.5 py-2 text-xs text-teal-900 dark:text-teal-200">
                  <span className="inline-flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                    <span>
                      {memorySuggestions.length === 1
                        ? '1 sugestão de memória global pronta para sua aprovação.'
                        : `${memorySuggestions.length} sugestões de memória global prontas para sua aprovação.`}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsMemoriesOpen(true)}
                    className="font-semibold underline underline-offset-2 shrink-0 cursor-pointer"
                  >
                    Revisar
                  </button>
                </div>
              </div>
            )}

            <TtsPlayerBar
              status={ttsStatus}
              engineLabel={ttsEngineLabel}
              volume={settings.ttsVolume}
              speed={settings.ttsSpeed}
              onPauseResume={handlePauseResumeTts}
              onStop={stopTts}
              onVolumeChange={handleVolumeChange}
            />

            <Composer
              settings={settings}
              models={models}
              authToken={authSession?.token}
              isGenerating={isGenerating}
              hasBaseUrl={hasBaseUrl}
              hasActiveMessages={messages.length > 0}
              onSendChat={(text, atts) => void handleSendChat(text, atts)}
              onGenerateImage={(prompt, model, size) =>
                void handleGenerateImage(prompt, model, size)
              }
              onSearch={(query, model, maxResults) =>
                void handleRunSearch(query, model, maxResults)
              }
              onStopGeneration={handleStopGeneration}
              onOpenSettings={() => setIsSettingsOpen(true)}
            />
          </>
        )}
      </div>

      <SettingsModal
        isOpen={isSettingsOpen}
        settings={settings}
        models={models}
        authSession={authSession}
        pendingSyncCount={pendingSyncCount}
        onClose={() => setIsSettingsOpen(false)}
        onSaveSettings={handleSaveSettings}
        onModelsLoaded={(loaded) => setModels(loaded)}
        onSandboxProvidersLoaded={(loaded) => setSandboxProviders(loaded)}
        onAuthenticated={handleAuthenticated}
        onSignOut={handleSignOut}
        onSyncNow={() => runFullSync()}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
        onClearAllConversations={handleClearAllConversations}
      />

      <MemoryModal
        isOpen={isMemoriesOpen}
        memories={memories}
        suggestions={memorySuggestions}
        globalMemoryEnabled={settings.globalMemoryEnabled}
        autoSuggestMemories={settings.autoSuggestMemories}
        hasActiveConversation={Boolean(activeConversation && activeConversation.messages.length >= 2)}
        isExtractingSuggestions={isExtractingMemories}
        onClose={() => setIsMemoriesOpen(false)}
        onToggleGlobalMemory={(val) =>
          handleSaveSettings({ ...settings, globalMemoryEnabled: val })
        }
        onToggleAutoSuggest={(val) =>
          handleSaveSettings({ ...settings, autoSuggestMemories: val })
        }
        onSaveMemory={handleSaveMemory}
        onToggleMemoryActive={handleToggleMemoryActive}
        onDeleteMemory={handleDeleteMemory}
        onAcceptSuggestion={handleAcceptSuggestion}
        onDismissSuggestion={handleDismissSuggestion}
        onExtractFromCurrentConversation={() => {
          if (activeConversation) void extractMemorySuggestions(activeConversation);
        }}
      />

      <SystemPromptModal
        isOpen={isSystemPromptOpen}
        conversationTitle={activeConversation?.title || 'Configuração global'}
        currentSystemPrompt={
          activeConversation?.systemPrompt !== undefined
            ? activeConversation.systemPrompt
            : settings.systemPrompt
        }
        globalSystemPrompt={settings.systemPrompt}
        onClose={() => setIsSystemPromptOpen(false)}
        onSave={handleSaveConversationSystemPrompt}
      />

      <ImageLightbox
        src={lightboxImage?.src ?? null}
        alt={lightboxImage?.alt}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
}
