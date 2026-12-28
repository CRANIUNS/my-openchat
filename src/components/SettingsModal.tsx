import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ThemePreference,
  VoiceEngineMode,
  type AppSettings,
  type AuthSession,
  type LlmModel,
  type SandboxProviderId,
  type SandboxProviderOption,
} from '../types/openchat';
import { isSecureEndpointUrl, isValidHttpUrl, normalizeBaseUrl } from '../utils/url';
import { fetchModels } from '../services/llmClient';
import {
  loginWithPostgrest,
  registerWithPostgrest,
  verifyJwtSession,
} from '../services/postgrestClient';
import { fetchSandboxProviders } from '../services/sandboxClient';
import { getBrowserVoices } from '../services/voiceService';

interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  models: LlmModel[];
  authSession: AuthSession | null;
  pendingSyncCount: number;
  onClose: () => void;
  onSaveSettings: (next: AppSettings) => void;
  onModelsLoaded: (models: LlmModel[]) => void;
  onSandboxProvidersLoaded?: (providers: SandboxProviderOption[]) => void;
  onAuthenticated: (session: AuthSession, postgrestUrl: string) => Promise<void>;
  onSignOut: () => void;
  onSyncNow: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (jsonText: string) => Promise<void>;
  onClearAllConversations: () => void;
}

type TabId = 'connection' | 'postgres' | 'sandbox' | 'generation' | 'voice_media' | 'storage_theme';

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  settings,
  models,
  authSession,
  pendingSyncCount,
  onClose,
  onSaveSettings,
  onModelsLoaded,
  onSandboxProvidersLoaded,
  onAuthenticated,
  onSignOut,
  onSyncNow,
  onExportBackup,
  onImportBackup,
  onClearAllConversations,
}) => {
  const [tab, setTab] = useState<TabId>('connection');
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [showSandboxToken, setShowSandboxToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);

  // PostgREST Auth form state (in-memory only, never persisted in localStorage)
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'jwt'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [manualJwt, setManualJwt] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState<{ ok: boolean; message: string } | null>(null);

  const [backupStatus, setBackupStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingSandbox, setTestingSandbox] = useState(false);
  const [sandboxTestResult, setSandboxTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setDraft(settings);
      setTestResult(null);
      setAuthStatus(null);
      setBackupStatus(null);
      setSandboxTestResult(null);
      setConfirmClearHistory(false);
      setBrowserVoices(getBrowserVoices());
    }
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleTestConnection = async () => {
    const normalized = normalizeBaseUrl(draft.baseUrl);
    if (!normalized || !isValidHttpUrl(normalized)) {
      setTestResult({
        ok: false,
        message: 'Informe uma Base URL válida iniciando com http:// ou https://.',
      });
      return;
    }

    setTesting(true);
    setTestResult(null);
    try {
      const result = await fetchModels(normalized, draft.apiKey);
      onModelsLoaded(result.models);
      setDraft((prev) => ({ ...prev, baseUrl: normalized }));
      setTestResult({
        ok: true,
        message: `Conectado. ${result.models.length} itens carregados (${result.availableCount} disponíveis).`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao conectar com a API informada.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handlePostgrestAuth = async () => {
    const pgUrl = draft.postgrestUrl.trim().replace(/\/+$/, '');
    if (!pgUrl || !isSecureEndpointUrl(pgUrl)) {
      setAuthStatus({
        ok: false,
        message: 'Informe uma URL PostgREST HTTPS válida (ou http://localhost em desenvolvimento).',
      });
      return;
    }

    setAuthBusy(true);
    setAuthStatus(null);
    try {
      let session: AuthSession;
      if (authMode === 'login') {
        session = await loginWithPostgrest(pgUrl, email, password);
      } else if (authMode === 'register') {
        session = await registerWithPostgrest(pgUrl, email, password, displayName);
      } else {
        if (!manualJwt.trim()) {
          throw new Error('Cole um token JWT válido.');
        }
        session = await verifyJwtSession(pgUrl, manualJwt.trim());
      }

      const nextSettings: AppSettings = { ...draft, postgrestUrl: pgUrl };
      setDraft(nextSettings);
      onSaveSettings(nextSettings);
      await onAuthenticated(session, pgUrl);

      setPassword('');
      setManualJwt('');
      setAuthStatus({
        ok: true,
        message: `Autenticado como ${session.user.email}. Dados sincronizados com PostgreSQL.`,
      });
    } catch (err) {
      setAuthStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'Falha na autenticação PostgREST.',
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      await onImportBackup(text);
      setBackupStatus({
        ok: true,
        message: 'Backup importado e adicionado ao armazenamento com sucesso.',
      });
    } catch (err) {
      setBackupStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'Falha ao importar backup.',
      });
    }
  };

  const handleTestSandbox = async () => {
    const gwUrl = draft.sandboxGatewayUrl.trim().replace(/\/+$/, '');
    if (!gwUrl || !isSecureEndpointUrl(gwUrl)) {
      setSandboxTestResult({
        ok: false,
        message: 'Informe uma URL HTTPS válida do Sandbox Gateway (ou http://localhost em desenvolvimento).',
      });
      return;
    }

    setTestingSandbox(true);
    setSandboxTestResult(null);
    try {
      const list = await fetchSandboxProviders(
        {
          sandboxGatewayUrl: gwUrl,
          sandboxGatewayToken: draft.sandboxGatewayToken,
        },
        authSession?.token
      );
      onSandboxProvidersLoaded?.(list);
      const configuredNames = list
        .filter((p) => p.configured)
        .map((p) => p.label)
        .join(', ');
      setDraft((prev) => ({ ...prev, sandboxGatewayUrl: gwUrl }));
      setSandboxTestResult({
        ok: true,
        message: configuredNames
          ? `Sandbox Gateway conectado. Provedores ativos: ${configuredNames}.`
          : 'Sandbox Gateway conectado, mas nenhum provedor (DAYTONA_API_KEY, E2B_API_KEY ou MODAL_TOKEN_ID) está configurado no servidor.',
      });
    } catch (err) {
      setSandboxTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Falha ao conectar ao Sandbox Gateway.',
      });
    } finally {
      setTestingSandbox(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned: AppSettings = {
      ...draft,
      baseUrl: normalizeBaseUrl(draft.baseUrl),
      postgrestUrl: draft.postgrestUrl.trim().replace(/\/+$/, ''),
      sandboxGatewayUrl: draft.sandboxGatewayUrl.trim().replace(/\/+$/, ''),
      sandboxGatewayToken: draft.sandboxGatewayToken.trim(),
      objectStorageUploadEndpoint: draft.objectStorageUploadEndpoint.trim(),
      objectStoragePublicBaseUrl: draft.objectStoragePublicBaseUrl.trim().replace(/\/+$/, ''),
      defaultModel: draft.defaultModel.trim() || 'auto',
      maxContextTokens: Math.max(1500, Number(draft.maxContextTokens) || 8000),
      recentMessagesToKeep: Math.max(2, Number(draft.recentMessagesToKeep) || 8),
      sandboxTimeoutSec: Math.min(600, Math.max(10, Number(draft.sandboxTimeoutSec) || 60)),
      sandboxIdleTimeoutMin: Math.min(120, Math.max(1, Number(draft.sandboxIdleTimeoutMin) || 15)),
    };
    onSaveSettings(cleaned);
    onClose();
  };

  const tabs: { id: TabId; label: string }[] = [
    { id: 'connection', label: 'API e Conexão' },
    { id: 'postgres', label: 'PostgreSQL e Conta' },
    { id: 'sandbox', label: 'Sandbox / Agente' },
    { id: 'generation', label: 'Contexto e Parâmetros' },
    { id: 'voice_media', label: 'Voz e Imagens' },
    { id: 'storage_theme', label: 'Backup e Tema' },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Configurações do OpenChat"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            Configurações
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Seções de configuração"
          className="flex items-center gap-1 overflow-x-auto px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                tab === t.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {tab === 'connection' && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="settings-base-url"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Base URL da API (compatível com OpenAI)
                </label>
                <input
                  id="settings-base-url"
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  placeholder="https://api.openai.com ou https://sua-api.com"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Informe a URL base do provedor ou gateway (sem <span className="font-mono">/v1</span> no final, caso aplicável).
                </p>
              </div>

              <div>
                <label
                  htmlFor="settings-api-key"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  API Key (Bearer Token)
                </label>
                <div className="relative">
                  <input
                    id="settings-api-key"
                    type={showKey ? 'text' : 'password'}
                    value={draft.apiKey}
                    onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                    placeholder="sk-..."
                    autoComplete="off"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-3.5 pr-10 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((prev) => !prev)}
                    aria-label={showKey ? 'Ocultar chave' : 'Mostrar chave'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                <label className="mt-2.5 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.persistApiKey}
                    onChange={(e) => setDraft({ ...draft, persistApiKey: e.target.checked })}
                    className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                  />
                  <span>Salvar API Key localmente no navegador (desmarque para manter apenas nesta sessão)</span>
                </label>
              </div>

              <div className="pt-1 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 disabled:opacity-50 cursor-pointer"
                >
                  {testing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Testar conexão e carregar modelos</span>
                </button>
              </div>

              {testResult && (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    testResult.ok
                      ? 'border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                      : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400 mt-0.5" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400 mt-0.5" />
                  )}
                  <span>{testResult.message}</span>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Comunicação direta e cabeçalhos opcionais de roteamento
                </div>
                <p>
                  Funciona com qualquer API compatível com OpenAI (OpenAI, OpenRouter, LiteLLM, Ollama, vLLM, etc.). Em gateways com roteamento, exponha <span className="font-mono">X-Routed-Via, X-Fallback-Attempts, X-Fallback-Trail</span> em <span className="font-mono">Access-Control-Expose-Headers</span> para exibir metadados extras.
                </p>
              </div>
            </div>
          )}

          {tab === 'postgres' && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="settings-postgrest-url"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  URL da API PostgREST (PostgreSQL)
                </label>
                <input
                  id="settings-postgrest-url"
                  type="url"
                  value={draft.postgrestUrl}
                  onChange={(e) => setDraft({ ...draft, postgrestUrl: e.target.value })}
                  placeholder="https://postgrest.seudominio.com"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  O navegador comunica-se exclusivamente via HTTPS com o PostgREST usando políticas de Row Level Security (RLS). Nunca informe senhas de administrador do PostgreSQL aqui.
                </p>
              </div>

              {authSession ? (
                <div className="rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/50 dark:bg-teal-950/30 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-teal-900 dark:text-teal-200">
                        Sessão autenticada (token mantido apenas em memória)
                      </div>
                      <div className="text-xs text-slate-700 dark:text-slate-300 mt-0.5">
                        {authSession.user.email} · <span className="font-mono">{authSession.user.id}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Sair</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-teal-200/60 dark:border-teal-900/60">
                    <span className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                      Alterações pendentes na fila IndexedDB: {pendingSyncCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => void onSyncNow()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-semibold hover:bg-teal-800 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Sincronizar agora</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Autenticação para sincronizar com PostgreSQL
                    </div>
                    <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 p-0.5">
                      {(
                        [
                          { id: 'login', label: 'Entrar' },
                          { id: 'register', label: 'Criar conta' },
                          { id: 'jwt', label: 'Token JWT' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setAuthMode(m.id)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                            authMode === m.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {authMode === 'jwt' ? (
                    <div>
                      <label
                        htmlFor="postgrest-jwt"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Token JWT do usuário (com claim sub e role app_user)
                      </label>
                      <input
                        id="postgrest-jwt"
                        type="password"
                        value={manualJwt}
                        onChange={(e) => setManualJwt(e.target.value)}
                        placeholder="eyJhbGciOi..."
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {authMode === 'register' && (
                        <div className="sm:col-span-2">
                          <label
                            htmlFor="auth-display-name"
                            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                          >
                            Nome (opcional)
                          </label>
                          <input
                            id="auth-display-name"
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder="Seu nome"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                          />
                        </div>
                      )}
                      <div>
                        <label
                          htmlFor="auth-email"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                        >
                          E-mail
                        </label>
                        <input
                          id="auth-email"
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="voce@exemplo.com"
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="auth-password"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                        >
                          Senha
                        </label>
                        <input
                          id="auth-password"
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Mínimo 8 caracteres"
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handlePostgrestAuth}
                      disabled={authBusy}
                      className="inline-flex items-center gap-2 rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {authBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>
                        {authMode === 'login'
                          ? 'Entrar e sincronizar'
                          : authMode === 'register'
                            ? 'Cadastrar e sincronizar'
                            : 'Validar token e sincronizar'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {authStatus && (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    authStatus.ok
                      ? 'border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                      : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                  }`}
                >
                  {authStatus.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400 mt-0.5" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400 mt-0.5" />
                  )}
                  <span>{authStatus.message}</span>
                </div>
              )}
            </div>
          )}

          {tab === 'sandbox' && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="settings-sandbox-url"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  URL do serviço Sandbox Gateway (servidor isolado)
                </label>
                <input
                  id="settings-sandbox-url"
                  type="url"
                  value={draft.sandboxGatewayUrl}
                  onChange={(e) => setDraft({ ...draft, sandboxGatewayUrl: e.target.value })}
                  placeholder="https://sandbox-gateway.seudominio.com"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  As chaves dos provedores (Daytona, E2B e Modal) ficam exclusivamente no servidor do Sandbox Gateway, nunca no navegador ou no banco de dados.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="settings-sandbox-token"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    Token de acesso do Gateway (opcional se usar JWT PostgREST)
                  </label>
                  <div className="relative">
                    <input
                      id="settings-sandbox-token"
                      type={showSandboxToken ? 'text' : 'password'}
                      value={draft.sandboxGatewayToken}
                      onChange={(e) => setDraft({ ...draft, sandboxGatewayToken: e.target.value })}
                      placeholder="Bearer token..."
                      autoComplete="off"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-3 pr-10 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSandboxToken((prev) => !prev)}
                      aria-label={showSandboxToken ? 'Ocultar token do Gateway' : 'Mostrar token do Gateway'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showSandboxToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="settings-sandbox-provider"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    Provedor padrão de Sandbox
                  </label>
                  <select
                    id="settings-sandbox-provider"
                    value={draft.sandboxDefaultProvider}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        sandboxDefaultProvider: e.target.value as SandboxProviderId,
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="daytona">Daytona (Prioridade 1)</option>
                    <option value="e2b">E2B (Alternativo)</option>
                    <option value="modal">Modal (Alternativo)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleTestSandbox}
                  disabled={testingSandbox}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 disabled:opacity-50 cursor-pointer"
                >
                  {testingSandbox ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Testar Sandbox Gateway e listar provedores</span>
                </button>
              </div>

              {sandboxTestResult && (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    sandboxTestResult.ok
                      ? 'border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                      : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                  }`}
                >
                  {sandboxTestResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400 mt-0.5" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400 mt-0.5" />
                  )}
                  <span>{sandboxTestResult.message}</span>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-3">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Políticas de execução e segurança do Agente
                </div>

                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.sandboxAgentEnabled}
                      onChange={(e) =>
                        setDraft({ ...draft, sandboxAgentEnabled: e.target.checked })
                      }
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Habilitar ferramentas de Sandbox (tool calling) no chat</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.sandboxRequireApproval}
                      onChange={(e) =>
                        setDraft({ ...draft, sandboxRequireApproval: e.target.checked })
                      }
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Exigir confirmação do usuário antes de exclusões, comandos destrutivos ou rede</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.sandboxRestrictNetwork}
                      onChange={(e) =>
                        setDraft({ ...draft, sandboxRestrictNetwork: e.target.checked })
                      }
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Restringir acesso de rede externo ao criar novos sandboxes</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label
                      htmlFor="sandbox-timeout-sec"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Timeout máximo por execução (segundos)
                    </label>
                    <input
                      id="sandbox-timeout-sec"
                      type="number"
                      min={10}
                      max={600}
                      value={draft.sandboxTimeoutSec}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          sandboxTimeoutSec: Number.parseInt(e.target.value, 10) || 60,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sandbox-idle-min"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Auto-encerramento por ociosidade (minutos)
                    </label>
                    <input
                      id="sandbox-idle-min"
                      type="number"
                      min={1}
                      max={120}
                      value={draft.sandboxIdleTimeoutMin}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          sandboxIdleTimeoutMin: Number.parseInt(e.target.value, 10) || 15,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'generation' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="settings-default-model"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    Modelo ou estratégia padrão
                  </label>
                  <input
                    id="settings-default-model"
                    list="openchat-models-datalist"
                    value={draft.defaultModel}
                    onChange={(e) => setDraft({ ...draft, defaultModel: e.target.value })}
                    placeholder="auto"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                  />
                  <datalist id="openchat-models-datalist">
                    {models.map((m) => (
                      <option key={m.id} value={m.id} />
                    ))}
                  </datalist>
                </div>

                <div className="flex flex-col justify-end gap-2 pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.onlyAvailableModels}
                      onChange={(e) =>
                        setDraft({ ...draft, onlyAvailableModels: e.target.checked })
                      }
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Exibir somente modelos disponíveis (?available=true)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.stream}
                      onChange={(e) => setDraft({ ...draft, stream: e.target.checked })}
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Streaming de respostas em tempo real (SSE)</span>
                  </label>
                </div>
              </div>

              {/* Context Window & Auto Summarization */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Gerenciamento inteligente de contexto e sumarização
                  </span>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.autoSummarize}
                      onChange={(e) => setDraft({ ...draft, autoSummarize: e.target.checked })}
                      className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Resumir conversas extensas automaticamente</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="ctx-max-tokens"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Limite de tokens de contexto
                    </label>
                    <input
                      id="ctx-max-tokens"
                      type="number"
                      min={1500}
                      step={500}
                      value={draft.maxContextTokens}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          maxContextTokens: Number.parseInt(e.target.value, 10) || 8000,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ctx-recent-msgs"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Mensagens recentes preservadas
                    </label>
                    <input
                      id="ctx-recent-msgs"
                      type="number"
                      min={2}
                      max={40}
                      value={draft.recentMessagesToKeep}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          recentMessagesToKeep: Number.parseInt(e.target.value, 10) || 8,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ctx-sum-model"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Modelo para resumos (opcional)
                    </label>
                    <input
                      id="ctx-sum-model"
                      list="openchat-models-datalist"
                      value={draft.summarizationModel}
                      onChange={(e) =>
                        setDraft({ ...draft, summarizationModel: e.target.value })
                      }
                      placeholder="auto:fast ou ativo"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-system-prompt"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Mensagem de sistema padrão (System Prompt)
                </label>
                <textarea
                  id="settings-system-prompt"
                  rows={3}
                  value={draft.systemPrompt}
                  onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                  placeholder="Instruções globais enviadas no início de novas conversas..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <label htmlFor="param-temp" className="font-medium text-slate-700 dark:text-slate-200">
                      Temperature
                    </label>
                    <span className="font-mono tabular-nums text-slate-500">{draft.temperature}</span>
                  </div>
                  <input
                    id="param-temp"
                    type="range"
                    min={0}
                    max={2}
                    step={0.1}
                    value={draft.temperature}
                    onChange={(e) =>
                      setDraft({ ...draft, temperature: Number.parseFloat(e.target.value) })
                    }
                    className="w-full accent-teal-600 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <label htmlFor="param-top-p" className="font-medium text-slate-700 dark:text-slate-200">
                      Top P
                    </label>
                    <span className="font-mono tabular-nums text-slate-500">{draft.topP}</span>
                  </div>
                  <input
                    id="param-top-p"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={draft.topP}
                    onChange={(e) =>
                      setDraft({ ...draft, topP: Number.parseFloat(e.target.value) })
                    }
                    className="w-full accent-teal-600 cursor-pointer"
                  />
                </div>

                <div>
                  <label
                    htmlFor="param-max-tokens"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                  >
                    Max Tokens de saída
                  </label>
                  <input
                    id="param-max-tokens"
                    type="number"
                    min={1}
                    step={1}
                    value={draft.maxTokens ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setDraft({
                        ...draft,
                        maxTokens: val ? Number.parseInt(val, 10) : null,
                      });
                    }}
                    placeholder="Padrão do provedor"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="param-freq"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Freq. Penalty
                    </label>
                    <input
                      id="param-freq"
                      type="number"
                      min={-2}
                      max={2}
                      step={0.1}
                      value={draft.frequencyPenalty}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          frequencyPenalty: Number.parseFloat(e.target.value) || 0,
                        })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="param-pres"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Pres. Penalty
                    </label>
                    <input
                      id="param-pres"
                      type="number"
                      min={-2}
                      max={2}
                      step={0.1}
                      value={draft.presencePenalty}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          presencePenalty: Number.parseFloat(e.target.value) || 0,
                        })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'voice_media' && (
            <div className="space-y-5">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Armazenamento de Objetos para Anexos (Opcional)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Quando configurado, imagens são enviadas ao seu Object Storage (S3/R2/MinIO via endpoint presigner) e apenas a URL e metadados são salvos no PostgreSQL.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="settings-obj-upload"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Endpoint de URL pré-assinada (HTTPS)
                    </label>
                    <input
                      id="settings-obj-upload"
                      type="url"
                      value={draft.objectStorageUploadEndpoint}
                      onChange={(e) =>
                        setDraft({ ...draft, objectStorageUploadEndpoint: e.target.value })
                      }
                      placeholder="https://storage.seudominio.com/presign"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-obj-public"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      URL pública base dos arquivos (opcional)
                    </label>
                    <input
                      id="settings-obj-public"
                      type="url"
                      value={draft.objectStoragePublicBaseUrl}
                      onChange={(e) =>
                        setDraft({ ...draft, objectStoragePublicBaseUrl: e.target.value })
                      }
                      placeholder="https://cdn.seudominio.com"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>

              <hr className="border-slate-200 dark:border-slate-800" />

              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Geração de imagens (/v1/images/generations)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="settings-img-model"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Modelo padrão de imagem (opcional)
                    </label>
                    <input
                      id="settings-img-model"
                      list="openchat-models-datalist"
                      value={draft.imageModel}
                      onChange={(e) => setDraft({ ...draft, imageModel: e.target.value })}
                      placeholder="Deixe vazio para padrão da API"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-img-size"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Resolução padrão
                    </label>
                    <select
                      id="settings-img-size"
                      value={draft.imageSize}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          imageSize: e.target.value as AppSettings['imageSize'],
                        })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm font-mono text-slate-900 dark:text-slate-100"
                    >
                      <option value="1024x1024">1024x1024</option>
                      <option value="1792x1024">1792x1024</option>
                      <option value="1024x1792">1024x1792</option>
                      <option value="512x512">512x512</option>
                    </select>
                  </div>
                </div>
              </div>

              <hr className="border-slate-200 dark:border-slate-800" />

              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Voz para texto — STT (/v1/audio/transcriptions)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="settings-stt-mode"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Motor STT
                    </label>
                    <select
                      id="settings-stt-mode"
                      value={draft.sttMode}
                      onChange={(e) =>
                        setDraft({ ...draft, sttMode: e.target.value as VoiceEngineMode })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    >
                      <option value={VoiceEngineMode.API}>API configurada (/v1/audio/transcriptions)</option>
                      <option value={VoiceEngineMode.BROWSER}>Navegador (SpeechRecognition)</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="settings-stt-model"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Modelo STT (opcional)
                    </label>
                    <input
                      id="settings-stt-model"
                      value={draft.sttModel}
                      onChange={(e) => setDraft({ ...draft, sttModel: e.target.value })}
                      placeholder="Ex: whisper-1"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-stt-lang"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Idioma (ISO)
                    </label>
                    <input
                      id="settings-stt-lang"
                      value={draft.sttLanguage}
                      onChange={(e) => setDraft({ ...draft, sttLanguage: e.target.value })}
                      placeholder="pt"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm font-mono text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>

              <hr className="border-slate-200 dark:border-slate-800" />

              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Texto para voz — TTS (/v1/audio/speech)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="settings-tts-mode"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Motor TTS
                    </label>
                    <select
                      id="settings-tts-mode"
                      value={draft.ttsMode}
                      onChange={(e) =>
                        setDraft({ ...draft, ttsMode: e.target.value as VoiceEngineMode })
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    >
                      <option value={VoiceEngineMode.API}>API configurada (/v1/audio/speech)</option>
                      <option value={VoiceEngineMode.BROWSER}>Navegador (SpeechSynthesis)</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="settings-tts-model"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Modelo TTS (opcional)
                    </label>
                    <input
                      id="settings-tts-model"
                      value={draft.ttsModel}
                      onChange={(e) => setDraft({ ...draft, ttsModel: e.target.value })}
                      placeholder="Ex: tts-1"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-tts-voice"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Voz
                    </label>
                    {draft.ttsMode === VoiceEngineMode.BROWSER && browserVoices.length > 0 ? (
                      <select
                        id="settings-tts-voice"
                        value={draft.ttsVoice}
                        onChange={(e) => setDraft({ ...draft, ttsVoice: e.target.value })}
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                      >
                        <option value="">Padrão do navegador</option>
                        {browserVoices.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name} ({v.lang})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="settings-tts-voice"
                        value={draft.ttsVoice}
                        onChange={(e) => setDraft({ ...draft, ttsVoice: e.target.value })}
                        placeholder="alloy"
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                      />
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label htmlFor="tts-speed" className="font-medium text-slate-700 dark:text-slate-200">
                        Velocidade de reprodução
                      </label>
                      <span className="font-mono tabular-nums text-slate-500">{draft.ttsSpeed}x</span>
                    </div>
                    <input
                      id="tts-speed"
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.1}
                      value={draft.ttsSpeed}
                      onChange={(e) =>
                        setDraft({ ...draft, ttsSpeed: Number.parseFloat(e.target.value) })
                      }
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label htmlFor="tts-volume" className="font-medium text-slate-700 dark:text-slate-200">
                        Volume
                      </label>
                      <span className="font-mono tabular-nums text-slate-500">
                        {Math.round(draft.ttsVolume * 100)}%
                      </span>
                    </div>
                    <input
                      id="tts-volume"
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={draft.ttsVolume}
                      onChange={(e) =>
                        setDraft({ ...draft, ttsVolume: Number.parseFloat(e.target.value) })
                      }
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={draft.ttsAutoRead}
                    onChange={(e) => setDraft({ ...draft, ttsAutoRead: e.target.checked })}
                    className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                  />
                  <span>Ler automaticamente novas respostas da IA em voz alta</span>
                </label>
              </div>
            </div>
          )}

          {tab === 'storage_theme' && (
            <div className="space-y-5">
              <div>
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">
                  Tema da interface
                </div>
                <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                  {(
                    [
                      { value: ThemePreference.LIGHT, label: 'Claro' },
                      { value: ThemePreference.DARK, label: 'Escuro' },
                      { value: ThemePreference.SYSTEM, label: 'Sistema' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setDraft({ ...draft, theme: item.value })}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        draft.theme === item.value
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <hr className="border-slate-200 dark:border-slate-800" />

              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Backup completo (exportação e importação JSON)
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Exporte conversas, mensagens, referências de anexos, resumos e memórias globais para arquivo JSON ou restaure um backup anterior.
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onExportBackup}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Exportar backup (.json)</span>
                  </button>
                  <input
                    ref={backupInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={handleImportFile}
                  />
                  <button
                    type="button"
                    onClick={() => backupInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Importar backup (.json)</span>
                  </button>
                </div>

                {backupStatus && (
                  <div
                    role="status"
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                      backupStatus.ok
                        ? 'border-teal-200 dark:border-teal-900 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                        : 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                    }`}
                  >
                    <span>{backupStatus.message}</span>
                  </div>
                )}
              </div>

              <hr className="border-slate-200 dark:border-slate-800" />

              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Cache IndexedDB e limpeza local
                </div>
                <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.persistHistory}
                    onChange={(e) => setDraft({ ...draft, persistHistory: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                  />
                  <span>
                    Manter cache local no <span className="font-mono">IndexedDB</span> como contingência offline. Quando conectado ao PostgreSQL via PostgREST, o banco remoto permanece como fonte principal.
                  </span>
                </label>

                <div className="pt-2">
                  {!confirmClearHistory ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearHistory(true)}
                      className="inline-flex items-center gap-2 rounded-xl border border-red-200 dark:border-red-900/70 px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Limpar cache local de conversas</span>
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs">
                      <span className="text-red-900 dark:text-red-200 font-medium">
                        Limpar todas as conversas do cache local?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          onClearAllConversations();
                          setConfirmClearHistory(false);
                        }}
                        className="px-3 py-1 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 cursor-pointer"
                      >
                        Sim, limpar
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearHistory(false)}
                        className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 cursor-pointer"
          >
            Salvar configurações
          </button>
        </div>
      </form>
    </div>
  );
};
