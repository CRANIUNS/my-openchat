import React, { useCallback, useEffect, useMemo, useState } from 'react';
import hljs from 'highlight.js';
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  FileCode,
  FilePlus,
  Folder,
  FolderUp,
  GitBranch,
  History,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Save,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  PendingToolApproval,
  SandboxExecutionRecord,
  SandboxFileEntry,
  SandboxGatewayLogEntry,
  SandboxProviderId,
  SandboxProviderOption,
  SandboxRecord,
} from '../types/openchat';
import {
  executeSandboxCode,
  executeSandboxCommand,
  exportSandboxWorkspace,
  fetchSandboxLogs,
  getRemoteSandboxStatus,
  gitSandboxOperation,
  listSandboxFiles,
  readSandboxFile,
  startSandboxPreview,
  writeSandboxFile,
  deleteSandboxFile,
} from '../services/sandboxClient';
import { getToolDisplayLabel } from '../utils/sandboxTools';
import { isSafeCitationUrl } from '../utils/search';

interface SandboxWorkspaceProps {
  settings: AppSettings;
  authToken?: string;
  conversationTitle?: string;
  activeSandbox: SandboxRecord | null;
  executions: SandboxExecutionRecord[];
  providers: SandboxProviderOption[];
  selectedProvider: SandboxProviderId;
  pendingToolApproval: PendingToolApproval | null;
  isAgentGenerating: boolean;
  onSelectProvider: (provider: SandboxProviderId) => void;
  onCreateSandbox: (provider: SandboxProviderId) => Promise<SandboxRecord | null>;
  onStartSandbox: () => Promise<void>;
  onStopSandbox: () => Promise<void>;
  onRestartSandbox: () => Promise<void>;
  onDeleteSandbox: () => Promise<void>;
  onAbortExecution: () => Promise<void>;
  onUpdateSandboxRecord: (updated: SandboxRecord) => void;
  onRecordExecution: (exec: Omit<SandboxExecutionRecord, 'id' | 'createdAt'>) => void;
  onOpenSettings: () => void;
}

type WorkspaceTab = 'files' | 'terminal' | 'history' | 'preview';

const DEFAULT_PROVIDERS: SandboxProviderOption[] = [
  { id: 'daytona', label: 'Daytona', priority: 1, configured: false },
  { id: 'e2b', label: 'E2B', priority: 2, configured: false },
  { id: 'modal', label: 'Modal', priority: 3, configured: false },
];

const STATUS_BADGE: Record<
  SandboxRecord['status'],
  { label: string; dotClass: string; badgeClass: string }
> = {
  creating: {
    label: 'Criando...',
    dotClass: 'bg-amber-500 animate-pulse',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
  },
  running: {
    label: 'Em execução',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
  },
  paused: {
    label: 'Pausado',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  stopped: {
    label: 'Encerrado',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  error: {
    label: 'Erro',
    dotClass: 'bg-red-500',
    badgeClass: 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
  },
  deleted: {
    label: 'Excluído',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
  },
};

function detectHighlightLang(filePath: string): string | undefined {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'xml';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'bash';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  return undefined;
}

function getRunnableLangFromPath(
  filePath: string
): 'python' | 'javascript' | 'typescript' | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'javascript';
  if (lower.endsWith('.ts')) return 'typescript';
  return null;
}

export const SandboxWorkspace: React.FC<SandboxWorkspaceProps> = ({
  settings,
  authToken,
  conversationTitle,
  activeSandbox,
  executions,
  providers,
  selectedProvider,
  pendingToolApproval,
  isAgentGenerating,
  onSelectProvider,
  onCreateSandbox,
  onStartSandbox,
  onStopSandbox,
  onRestartSandbox,
  onDeleteSandbox,
  onAbortExecution,
  onUpdateSandboxRecord,
  onRecordExecution,
  onOpenSettings,
}) => {
  const [tab, setTab] = useState<WorkspaceTab>('files');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Files & code editor state
  const [currentDir, setCurrentDir] = useState<string>('');
  const [files, setFiles] = useState<SandboxFileEntry[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [isEditingFile, setIsEditingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [showNewFileInput, setShowNewFileInput] = useState(false);
  const [fileSavedToast, setFileSavedToast] = useState(false);

  // Terminal & code runner state
  const [commandInput, setCommandInput] = useState('');
  const [codeLang, setCodeLang] = useState<'python' | 'javascript' | 'typescript'>('python');
  const [codeInput, setCodeInput] = useState('print("Sandbox pronto!")');
  const [terminalOutput, setTerminalOutput] = useState<
    Array<{ id: string; title: string; stdout: string; stderr: string; exitCode: number; durationMs: number }>
  >([]);
  const [gatewayLogs, setGatewayLogs] = useState<SandboxGatewayLogEntry[]>([]);

  // Git quick bar
  const [gitRepoUrl, setGitRepoUrl] = useState('');

  // Preview state
  const [previewPort, setPreviewPort] = useState<number>(activeSandbox?.previewPort || 3000);
  const [previewStartCmd, setPreviewStartCmd] = useState('');
  const [previewRefreshNonce, setPreviewRefreshNonce] = useState(0);

  const hasGateway = Boolean(settings.sandboxGatewayUrl.trim());
  const effectiveProviders = providers.length > 0 ? providers : DEFAULT_PROVIDERS;

  const refreshFiles = useCallback(
    async (dir?: string) => {
      if (!activeSandbox || !hasGateway) return;
      setBusyAction('files');
      setErrorBanner(null);
      try {
        const targetDir = dir !== undefined ? dir : currentDir || activeSandbox.workdir;
        const entries = await listSandboxFiles(
          settings,
          authToken,
          activeSandbox.provider,
          activeSandbox.externalSandboxId,
          targetDir
        );
        setFiles(entries);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Falha ao listar arquivos.');
      } finally {
        setBusyAction(null);
      }
    },
    [activeSandbox, authToken, currentDir, hasGateway, settings]
  );

  const refreshLogsAndStatus = useCallback(async () => {
    if (!activeSandbox || !hasGateway) return;
    try {
      const [statusInfo, logs] = await Promise.all([
        getRemoteSandboxStatus(
          settings,
          authToken,
          activeSandbox.provider,
          activeSandbox.externalSandboxId
        ),
        fetchSandboxLogs(
          settings,
          authToken,
          activeSandbox.provider,
          activeSandbox.externalSandboxId
        ),
      ]);
      setGatewayLogs(logs);
      if (statusInfo.status !== activeSandbox.status || statusInfo.previewUrl !== activeSandbox.previewUrl) {
        onUpdateSandboxRecord({
          ...activeSandbox,
          status: statusInfo.status,
          previewUrl: statusInfo.previewUrl ?? activeSandbox.previewUrl ?? null,
          updatedAt: Date.now(),
        });
      }
    } catch {
      // Non-blocking status sync
    }
  }, [activeSandbox, authToken, hasGateway, onUpdateSandboxRecord, settings]);

  useEffect(() => {
    setFiles([]);
    setSelectedFilePath(null);
    setFileContent('');
    setIsEditingFile(false);
    setCurrentDir(activeSandbox?.workdir || '/workspace');
    setConfirmDelete(false);
    if (activeSandbox && hasGateway && activeSandbox.status === 'running') {
      void refreshFiles(activeSandbox.workdir);
      void refreshLogsAndStatus();
    }
  }, [activeSandbox?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleOpenFile = async (entry: SandboxFileEntry) => {
    if (!activeSandbox) return;
    if (entry.isDir) {
      setCurrentDir(entry.path);
      await refreshFiles(entry.path);
      return;
    }
    setBusyAction('read_file');
    setErrorBanner(null);
    try {
      const res = await readSandboxFile(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        entry.path
      );
      setSelectedFilePath(res.path);
      setFileContent(res.content);
      setIsEditingFile(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao abrir arquivo.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleNavigateParent = async () => {
    if (!activeSandbox) return;
    const base = activeSandbox.workdir || '/workspace';
    if (!currentDir || currentDir === base || currentDir === '/') return;
    const parts = currentDir.split('/').filter(Boolean);
    parts.pop();
    const parent = '/' + parts.join('/');
    const next = parent.startsWith(base) ? parent : base;
    setCurrentDir(next);
    await refreshFiles(next);
  };

  const handleSaveFile = async () => {
    if (!activeSandbox || !selectedFilePath) return;
    setBusyAction('write_file');
    setErrorBanner(null);
    const started = performance.now();
    try {
      await writeSandboxFile(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        selectedFilePath,
        fileContent
      );
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'write_file',
        inputSummary: { path: selectedFilePath, bytes: fileContent.length },
        status: 'success',
        exitCode: 0,
        stdout: `Arquivo salvo: ${selectedFilePath}`,
        durationMs: Math.round(performance.now() - started),
      });
      setFileSavedToast(true);
      window.setTimeout(() => setFileSavedToast(false), 1800);
      await refreshFiles();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao salvar arquivo.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateNewFile = async () => {
    if (!activeSandbox || !newFileName.trim()) return;
    const base = currentDir || activeSandbox.workdir || '/workspace';
    const targetPath = newFileName.trim().startsWith('/')
      ? newFileName.trim()
      : `${base.replace(/\/+$/, '')}/${newFileName.trim()}`;

    setBusyAction('write_file');
    setErrorBanner(null);
    try {
      await writeSandboxFile(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        targetPath,
        ''
      );
      setNewFileName('');
      setShowNewFileInput(false);
      setSelectedFilePath(targetPath);
      setFileContent('');
      setIsEditingFile(true);
      await refreshFiles();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao criar arquivo.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteFile = async (targetPath: string) => {
    if (!activeSandbox) return;
    setBusyAction('delete_file');
    setErrorBanner(null);
    try {
      await deleteSandboxFile(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        targetPath
      );
      if (selectedFilePath === targetPath) {
        setSelectedFilePath(null);
        setFileContent('');
      }
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'delete_file',
        inputSummary: { path: targetPath },
        status: 'success',
        exitCode: 0,
        stdout: `Removido: ${targetPath}`,
      });
      await refreshFiles();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao excluir arquivo.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunCommand = async (cmdOverride?: string) => {
    const cmd = (cmdOverride ?? commandInput).trim();
    if (!activeSandbox || !cmd) return;
    setBusyAction('command');
    setErrorBanner(null);
    try {
      const res = await executeSandboxCommand(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        { command: cmd, cwd: currentDir || activeSandbox.workdir }
      );
      setTerminalOutput((prev) => [
        {
          id: `${Date.now()}`,
          title: `$ ${cmd}`,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
        },
        ...prev.slice(0, 29),
      ]);
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'execute_command',
        inputSummary: { command: cmd },
        status: res.exitCode === 0 ? 'success' : 'error',
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        durationMs: res.durationMs,
      });
      if (!cmdOverride) setCommandInput('');
      void refreshFiles();
      void refreshLogsAndStatus();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao executar comando.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunCode = async (
    langOverride?: 'python' | 'javascript' | 'typescript',
    codeOverride?: string
  ) => {
    const targetLang = langOverride || codeLang;
    const targetCode = codeOverride !== undefined ? codeOverride : codeInput;
    if (!activeSandbox || !targetCode.trim()) return;
    setBusyAction('code');
    setErrorBanner(null);
    setTab('terminal');
    try {
      const res = await executeSandboxCode(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        { language: targetLang, code: targetCode }
      );
      setTerminalOutput((prev) => [
        {
          id: `${Date.now()}`,
          title: `Execução ${targetLang}`,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
        },
        ...prev.slice(0, 29),
      ]);
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'execute_code',
        inputSummary: { language: targetLang, chars: targetCode.length },
        status: res.exitCode === 0 ? 'success' : 'error',
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        durationMs: res.durationMs,
      });
      void refreshLogsAndStatus();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao executar código.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGitAction = async (operation: 'status' | 'diff' | 'clone') => {
    if (!activeSandbox) return;
    if (operation === 'clone' && !gitRepoUrl.trim()) {
      setErrorBanner('Informe uma URL HTTPS válida de repositório Git para clonar.');
      return;
    }
    setBusyAction('git');
    setErrorBanner(null);
    try {
      const res = await gitSandboxOperation(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        {
          operation,
          repoUrl: operation === 'clone' ? gitRepoUrl.trim() : undefined,
          cwd: currentDir || activeSandbox.workdir,
        }
      );
      setTerminalOutput((prev) => [
        {
          id: `${Date.now()}`,
          title: `git ${operation}`,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
        },
        ...prev.slice(0, 29),
      ]);
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'git_operation',
        inputSummary: { operation, repoUrl: gitRepoUrl.trim() || undefined },
        status: res.exitCode === 0 ? 'success' : 'error',
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        durationMs: res.durationMs,
      });
      if (operation === 'clone') {
        setGitRepoUrl('');
        await refreshFiles();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Erro na operação Git.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartPreview = async () => {
    if (!activeSandbox) return;
    setBusyAction('preview');
    setErrorBanner(null);
    try {
      const res = await startSandboxPreview(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId,
        {
          port: previewPort,
          startCommand: previewStartCmd.trim() || undefined,
          cwd: currentDir || activeSandbox.workdir,
        }
      );
      onUpdateSandboxRecord({
        ...activeSandbox,
        previewUrl: res.url,
        previewPort: res.port,
        lastUsedAt: Date.now(),
        updatedAt: Date.now(),
      });
      onRecordExecution({
        sandboxRecordId: activeSandbox.id,
        conversationId: activeSandbox.conversationId,
        toolName: 'start_preview',
        inputSummary: { port: res.port, startCommand: previewStartCmd.trim() || undefined },
        status: 'success',
        exitCode: 0,
        stdout: `Preview URL: ${res.url}`,
      });
      setPreviewRefreshNonce((n) => n + 1);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao iniciar pré-visualização.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportWorkspace = async () => {
    if (!activeSandbox) return;
    setBusyAction('export');
    setErrorBanner(null);
    try {
      const exported = await exportSandboxWorkspace(
        settings,
        authToken,
        activeSandbox.provider,
        activeSandbox.externalSandboxId
      );
      const blob = new Blob([JSON.stringify(exported, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sandbox-workspace-${activeSandbox.provider}-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Falha ao exportar workspace.');
    } finally {
      setBusyAction(null);
    }
  };

  const highlightedHtml = useMemo(() => {
    if (!selectedFilePath || !fileContent || fileContent.length > 200_000) return '';
    try {
      const lang = detectHighlightLang(selectedFilePath);
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(fileContent, { language: lang }).value;
      }
      return hljs.highlightAuto(fileContent).value;
    } catch {
      return '';
    }
  }, [fileContent, selectedFilePath]);

  const safePreviewUrl =
    activeSandbox?.previewUrl && isSafeCitationUrl(activeSandbox.previewUrl)
      ? activeSandbox.previewUrl
      : null;

  const statusMeta = activeSandbox ? STATUS_BADGE[activeSandbox.status] : null;
  const runnableLang = selectedFilePath ? getRunnableLangFromPath(selectedFilePath) : null;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-slate-50/50 dark:bg-slate-950">
      {/* Sandbox Top Toolbar */}
      <div className="shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Ambiente Sandbox · {conversationTitle || 'Nova conversa'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Execução isolada e ferramentas do agente de IA separadas do servidor de modelos.
              </p>
            </div>

            {statusMeta && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusMeta.badgeClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`} />
                <span>{statusMeta.label}</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Provider Selector */}
            <label htmlFor="sandbox-provider-select" className="sr-only">
              Provedor de Sandbox
            </label>
            <select
              id="sandbox-provider-select"
              value={activeSandbox?.provider || selectedProvider}
              disabled={Boolean(activeSandbox && activeSandbox.status !== 'deleted') || busyAction !== null}
              onChange={(e) => onSelectProvider(e.target.value as SandboxProviderId)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 disabled:opacity-60"
            >
              {effectiveProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.priority === 1 ? ' (Principal)' : ''}
                  {providers.length > 0 ? (p.configured ? ' · Ativo' : ' · Não config.') : ''}
                </option>
              ))}
            </select>

            {!activeSandbox || activeSandbox.status === 'deleted' ? (
              <button
                type="button"
                disabled={!hasGateway || busyAction !== null}
                onClick={() => void onCreateSandbox(selectedProvider)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-semibold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Criar sandbox</span>
              </button>
            ) : (
              <>
                {activeSandbox.status === 'stopped' || activeSandbox.status === 'paused' ? (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void onStartSandbox()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Iniciar</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void onStopSandbox()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                  >
                    <Pause className="h-3.5 w-3.5 text-amber-600" />
                    <span>Parar</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void onRestartSandbox()}
                  title="Reiniciar sandbox"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Reiniciar</span>
                </button>

                {(busyAction === 'command' || busyAction === 'code' || isAgentGenerating) && (
                  <button
                    type="button"
                    onClick={() => void onAbortExecution()}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 text-white px-2.5 py-1.5 text-xs font-semibold hover:bg-red-700 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Interromper</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleExportWorkspace()}
                  title="Exportar arquivos do workspace"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Exportar</span>
                </button>

                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    title="Excluir sandbox"
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/70 px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDelete(false);
                        void onDeleteSandbox();
                      }}
                      className="rounded-lg bg-red-600 text-white px-2.5 py-1 text-xs font-semibold hover:bg-red-700 cursor-pointer"
                    >
                      Confirmar exclusão
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Pending Approval Banner */}
        {pendingToolApproval && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-200"
          >
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Confirmação necessária para ferramenta: {getToolDisplayLabel(pendingToolApproval.toolName)}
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
        )}

        {/* Gateway / Sandbox info strip + Workspace tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto max-w-full pb-0.5">
            {(
              [
                { id: 'files', label: 'Arquivos e Código', icon: FileCode },
                { id: 'terminal', label: 'Terminal e Logs', icon: Terminal },
                { id: 'history', label: `Histórico (${executions.length})`, icon: History },
                { id: 'preview', label: 'Pré-visualização', icon: MonitorPlay },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    tab === t.id
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {activeSandbox && (
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
              <span>ID: {activeSandbox.externalSandboxId.slice(0, 14)}</span>
              <span>·</span>
              <span>{activeSandbox.workdir}</span>
              <span>·</span>
              <span>
                Timeout: {settings.sandboxTimeoutSec}s · Idle: {settings.sandboxIdleTimeoutMin}m
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Main Content */}
      {!hasGateway ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3 text-left">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Configure o Sandbox Gateway para executar código
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              O frontend estático se comunica via HTTPS com o serviço independente <span className="font-mono">sandbox-gateway</span> (Daytona, E2B ou Modal), mantendo todas as chaves de provedores protegidas no servidor.
            </p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-xl bg-teal-700 text-white px-4 py-2 text-xs font-semibold hover:bg-teal-800 cursor-pointer"
            >
              Configurar Sandbox Gateway
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {errorBanner && (
            <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-900 dark:text-red-200">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                <span>{errorBanner}</span>
              </span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="text-xs underline cursor-pointer shrink-0"
              >
                Fechar
              </button>
            </div>
          )}

          {!activeSandbox ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="max-w-md w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3 text-center">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Nenhum sandbox ativo para esta conversa
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Crie um ambiente isolado manualmente com o provedor selecionado ou peça uma tarefa computacional ao agente de IA no chat.
                </p>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void onCreateSandbox(selectedProvider)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 text-white px-4 py-2 text-xs font-semibold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Criar sandbox ({selectedProvider})</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-hidden p-4">
              {/* TAB 1: Files & Code Viewer/Editor */}
              {tab === 'files' && (
                <div className="h-full grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
                  {/* File Explorer */}
                  <div className="lg:col-span-4 flex flex-col min-h-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                      <span className="text-xs font-mono truncate text-slate-700 dark:text-slate-300">
                        {currentDir || activeSandbox.workdir}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleNavigateParent()}
                          title="Diretório pai"
                          className="p-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <FolderUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowNewFileInput((p) => !p)}
                          title="Novo arquivo"
                          className="p-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <FilePlus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void refreshFiles()}
                          title="Atualizar arquivos"
                          className="p-1.5 rounded-md text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${busyAction === 'files' ? 'animate-spin' : ''}`}
                          />
                        </button>
                      </div>
                    </div>

                    {showNewFileInput && (
                      <div className="flex items-center gap-1.5 p-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950">
                        <input
                          type="text"
                          value={newFileName}
                          onChange={(e) => setNewFileName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleCreateNewFile();
                            }
                          }}
                          placeholder="ex: src/app.py"
                          className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-slate-100"
                        />
                        <button
                          type="button"
                          onClick={() => void handleCreateNewFile()}
                          className="rounded-lg bg-teal-700 text-white px-2.5 py-1 text-xs font-semibold cursor-pointer"
                        >
                          Criar
                        </button>
                      </div>
                    )}

                    <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
                      {files.length === 0 ? (
                        <div className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                          Nenhum arquivo listado. Clique em atualizar ou crie um arquivo.
                        </div>
                      ) : (
                        files.map((entry) => (
                          <div
                            key={entry.path}
                            className={`group flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                              selectedFilePath === entry.path
                                ? 'bg-teal-50/80 dark:bg-teal-950/30 text-teal-900 dark:text-teal-200 font-medium'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => void handleOpenFile(entry)}
                              className="flex-1 flex items-center gap-2 min-w-0 text-left cursor-pointer"
                            >
                              {entry.isDir ? (
                                <Folder className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                              ) : (
                                <FileCode className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              )}
                              <span className="truncate font-mono">{entry.name}</span>
                            </button>
                            {!entry.isDir && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteFile(entry.path)}
                                aria-label={`Excluir ${entry.name}`}
                                className="opacity-0 group-hover:opacity-100 p-1 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Code Viewer & Editor */}
                  <div className="lg:col-span-8 flex flex-col min-h-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    {!selectedFilePath ? (
                      <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500 dark:text-slate-400">
                        Selecione um arquivo no explorador à esquerda para visualizar ou editar.
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                          <span className="text-xs font-mono text-slate-800 dark:text-slate-200 truncate">
                            {selectedFilePath}
                          </span>
                          <div className="flex items-center gap-2">
                            {runnableLang && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void handleRunCode(runnableLang, fileContent)}
                                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-2.5 py-1 text-xs font-semibold hover:opacity-90 cursor-pointer"
                              >
                                <Play className="h-3 w-3" />
                                <span>Executar</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setIsEditingFile((p) => !p)}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {isEditingFile ? 'Visualizar' : 'Editar'}
                            </button>
                            {isEditingFile && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void handleSaveFile()}
                                className="inline-flex items-center gap-1 rounded-lg bg-teal-700 text-white px-2.5 py-1 text-xs font-semibold hover:bg-teal-800 cursor-pointer"
                              >
                                <Save className="h-3 w-3" />
                                <span>{fileSavedToast ? 'Salvo' : 'Salvar'}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex-1 min-h-0 overflow-auto">
                          {isEditingFile ? (
                            <textarea
                              value={fileContent}
                              onChange={(e) => setFileContent(e.target.value)}
                              spellCheck={false}
                              aria-label="Editor de código do arquivo"
                              className="w-full h-full min-h-[320px] p-4 font-mono text-xs leading-relaxed bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none resize-none"
                            />
                          ) : highlightedHtml ? (
                            <pre className="p-4 font-mono text-xs leading-relaxed overflow-auto">
                              <code
                                className="hljs"
                                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
                              />
                            </pre>
                          ) : (
                            <pre className="p-4 font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                              {fileContent}
                            </pre>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: Terminal, Code Runner, Git & Logs */}
              {tab === 'terminal' && (
                <div className="h-full grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
                  <div className="lg:col-span-7 flex flex-col min-h-0 space-y-3 overflow-y-auto pr-1">
                    {/* Command Bar */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleRunCommand();
                      }}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2"
                    >
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Terminal interativo ({currentDir || activeSandbox.workdir})
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-slate-400">$</span>
                        <input
                          type="text"
                          value={commandInput}
                          onChange={(e) => setCommandInput(e.target.value)}
                          placeholder="npm test, python3 main.py, ls -la..."
                          className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                        />
                        <button
                          type="submit"
                          disabled={busyAction !== null || !commandInput.trim()}
                          className="rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-semibold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                        >
                          Executar
                        </button>
                      </div>
                    </form>

                    {/* Quick Code Runner */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Executar código isolado
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            value={codeLang}
                            onChange={(e) =>
                              setCodeLang(e.target.value as 'python' | 'javascript' | 'typescript')
                            }
                            aria-label="Linguagem de execução"
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-800 dark:text-slate-200"
                          >
                            <option value="python">Python</option>
                            <option value="javascript">JavaScript</option>
                            <option value="typescript">TypeScript</option>
                          </select>
                          <button
                            type="button"
                            disabled={busyAction !== null || !codeInput.trim()}
                            onClick={() => void handleRunCode()}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-3 py-1 text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          >
                            <Play className="h-3 w-3" />
                            <span>Rodar</span>
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={4}
                        value={codeInput}
                        onChange={(e) => setCodeInput(e.target.value)}
                        spellCheck={false}
                        aria-label="Código para executar"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-2.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                      />
                    </div>

                    {/* Git Quick Bar */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                          <GitBranch className="h-3.5 w-3.5" />
                          <span>Operações Git</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleGitAction('status')}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            git status
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleGitAction('diff')}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            git diff
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="url"
                          value={gitRepoUrl}
                          onChange={(e) => setGitRepoUrl(e.target.value)}
                          placeholder="https://github.com/usuario/repositorio.git"
                          className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                        />
                        <button
                          type="button"
                          disabled={busyAction !== null || !gitRepoUrl.trim()}
                          onClick={() => void handleGitAction('clone')}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                        >
                          Clonar HTTPS
                        </button>
                      </div>
                    </div>

                    {/* Terminal Output */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 p-3 space-y-3 min-h-[180px]">
                      <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                        Saída de execução (stdout / stderr)
                      </div>
                      {terminalOutput.length === 0 ? (
                        <div className="text-xs font-mono text-slate-500">
                          Aguardando comandos ou código...
                        </div>
                      ) : (
                        terminalOutput.map((item) => (
                          <div
                            key={item.id}
                            className="border-t border-slate-800 pt-2.5 space-y-1 font-mono text-xs"
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-teal-400">{item.title}</span>
                              <span className="text-slate-400">
                                exit {item.exitCode} · {item.durationMs} ms
                              </span>
                            </div>
                            {item.stdout && (
                              <pre className="whitespace-pre-wrap text-slate-100 break-words">
                                {item.stdout}
                              </pre>
                            )}
                            {item.stderr && (
                              <pre className="whitespace-pre-wrap text-red-400 break-words">
                                {item.stderr}
                              </pre>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Live Gateway Logs */}
                  <div className="lg:col-span-5 flex flex-col min-h-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Logs em tempo real do Gateway
                      </span>
                      <button
                        type="button"
                        onClick={() => void refreshLogsAndStatus()}
                        className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                        aria-label="Atualizar logs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex-1 overflow-y-auto p-3 space-y-2 font-mono text-[11px]">
                      {gatewayLogs.length === 0 ? (
                        <div className="text-slate-500 dark:text-slate-400">
                          Nenhum log registrado ainda.
                        </div>
                      ) : (
                        [...gatewayLogs].reverse().map((log, idx) => (
                          <div
                            key={log.id || `${log.timestamp}-${idx}`}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2 space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={
                                  log.level === 'error'
                                    ? 'text-red-600 dark:text-red-400 font-semibold'
                                    : 'text-teal-700 dark:text-teal-400 font-semibold'
                                }
                              >
                                {log.action || log.level}
                              </span>
                              <span className="text-slate-400">
                                {new Date(log.timestamp).toLocaleTimeString()}
                              </span>
                            </div>
                            <div className="text-slate-700 dark:text-slate-300 break-words">
                              {log.summary}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: Execution History */}
              {tab === 'history' && (
                <div className="h-full overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                  {executions.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      Nenhuma execução registrada para este sandbox.
                    </div>
                  ) : (
                    executions.map((ex) => (
                      <div key={ex.id} className="p-3.5 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {getToolDisplayLabel(ex.toolName)}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                                ex.status === 'success'
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                  : ex.status === 'rejected' || ex.status === 'aborted'
                                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                                    : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                              }`}
                            >
                              {ex.status}
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {ex.exitCode !== null && ex.exitCode !== undefined
                              ? `exit ${ex.exitCode} · `
                              : ''}
                            {ex.durationMs !== null && ex.durationMs !== undefined
                              ? `${ex.durationMs} ms · `
                              : ''}
                            {new Date(ex.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        {Object.keys(ex.inputSummary || {}).length > 0 && (
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {JSON.stringify(ex.inputSummary)}
                          </div>
                        )}
                        {ex.stdout && (
                          <pre className="rounded-lg bg-slate-50 dark:bg-slate-950 p-2 font-mono text-[11px] text-slate-700 dark:text-slate-300 max-h-28 overflow-auto whitespace-pre-wrap">
                            {ex.stdout}
                          </pre>
                        )}
                        {ex.stderr && (
                          <pre className="rounded-lg bg-red-50/60 dark:bg-red-950/30 p-2 font-mono text-[11px] text-red-700 dark:text-red-300 max-h-24 overflow-auto whitespace-pre-wrap">
                            {ex.stderr}
                          </pre>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* TAB 4: Preview Panel */}
              {tab === 'preview' && (
                <div className="h-full flex flex-col min-h-0 space-y-3">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap items-end gap-3">
                    <div>
                      <label
                        htmlFor="preview-port-input"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Porta do servidor
                      </label>
                      <input
                        id="preview-port-input"
                        type="number"
                        min={1024}
                        max={65535}
                        value={previewPort}
                        onChange={(e) => setPreviewPort(Number.parseInt(e.target.value, 10) || 3000)}
                        className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="flex-1 min-w-[200px]">
                      <label
                        htmlFor="preview-cmd-input"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Comando de inicialização (opcional)
                      </label>
                      <input
                        id="preview-cmd-input"
                        type="text"
                        value={previewStartCmd}
                        onChange={(e) => setPreviewStartCmd(e.target.value)}
                        placeholder="ex: python3 -m http.server 3000"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleStartPreview()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 text-white px-3.5 py-1.5 text-xs font-semibold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                    >
                      <MonitorPlay className="h-3.5 w-3.5" />
                      <span>Iniciar pré-visualização</span>
                    </button>
                  </div>

                  {safePreviewUrl ? (
                    <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs">
                        <span className="font-mono text-teal-700 dark:text-teal-400 truncate">
                          {safePreviewUrl}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setPreviewRefreshNonce((n) => n + 1)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>Recarregar</span>
                          </button>
                          <a
                            href={safePreviewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] text-teal-700 dark:text-teal-400 hover:underline"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Abrir</span>
                          </a>
                        </div>
                      </div>
                      <iframe
                        key={`${safePreviewUrl}-${previewRefreshNonce}`}
                        src={safePreviewUrl}
                        title="Pré-visualização do Sandbox"
                        referrerPolicy="no-referrer"
                        sandbox="allow-scripts allow-same-origin allow-forms"
                        className="flex-1 w-full bg-white"
                      />
                    </div>
                  ) : (
                    <div className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-slate-300 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 p-6 text-center">
                      {activeSandbox.previewUrl
                        ? 'URL de pré-visualização bloqueada por usar esquema inseguro (somente HTTP/HTTPS são permitidos).'
                        : 'Nenhuma URL de pré-visualização ativa. Informe a porta de um servidor rodando no sandbox e clique em "Iniciar pré-visualização".'}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
