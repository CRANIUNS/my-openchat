import type {
  AppSettings,
  SandboxFileEntry,
  SandboxGatewayLogEntry,
  SandboxLifecycleState,
  SandboxProviderId,
  SandboxProviderOption,
  SandboxResourceLimits,
} from '../types/openchat';
import { buildApiUrl, isSecureEndpointUrl } from '../utils/url';

export class SandboxGatewayError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'SandboxGatewayError';
    this.status = status;
  }
}

export interface RemoteSandboxInfo {
  provider: SandboxProviderId;
  sandboxId: string;
  status: SandboxLifecycleState;
  workdir: string;
  previewUrl?: string;
  resources: SandboxResourceLimits;
}

export interface SandboxExecutionResponse {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  timedOut?: boolean;
  aborted?: boolean;
}

export interface SandboxPreviewResponse {
  url: string;
  port: number;
  token?: string;
}

function ensureGatewayBaseUrl(settings: Pick<AppSettings, 'sandboxGatewayUrl'>): string {
  const raw = settings.sandboxGatewayUrl.trim().replace(/\/+$/, '');
  if (!raw || !isSecureEndpointUrl(raw)) {
    throw new SandboxGatewayError(
      'Configure a URL HTTPS do Sandbox Gateway (ou http://localhost em desenvolvimento).'
    );
  }
  return raw;
}

function buildGatewayHeaders(
  settings: Pick<AppSettings, 'sandboxGatewayToken'>,
  authToken?: string,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extra || {}),
  };
  const token = settings.sandboxGatewayToken.trim() || authToken?.trim() || '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function requestGateway<T>(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const base = ensureGatewayBaseUrl(settings);
  let res: Response;
  try {
    res = await fetch(buildApiUrl(base, path), {
      ...init,
      headers: {
        ...buildGatewayHeaders(settings, authToken),
        ...((init.headers as Record<string, string>) || {}),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new SandboxGatewayError('Execução interrompida pelo usuário.');
    }
    throw new SandboxGatewayError(
      'Não foi possível conectar ao Sandbox Gateway. Verifique a URL e a política CORS.'
    );
  }

  if (!res.ok) {
    let msg = `Erro no Sandbox Gateway (${res.status})`;
    try {
      const json = (await res.json()) as { error?: string; message?: string };
      msg = json.error || json.message || msg;
    } catch {
      // ignore non-json
    }
    throw new SandboxGatewayError(msg, res.status);
  }

  return (await res.json()) as T;
}

export async function fetchSandboxProviders(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken?: string,
  signal?: AbortSignal
): Promise<SandboxProviderOption[]> {
  const res = await requestGateway<{ providers: SandboxProviderOption[] }>(
    settings,
    authToken,
    '/api/sandbox/providers',
    { method: 'GET', signal }
  );
  return Array.isArray(res.providers) ? res.providers : [];
}

export async function createRemoteSandbox(
  settings: Pick<
    AppSettings,
    | 'sandboxGatewayUrl'
    | 'sandboxGatewayToken'
    | 'sandboxRestrictNetwork'
    | 'sandboxTimeoutSec'
    | 'sandboxIdleTimeoutMin'
  >,
  authToken: string | undefined,
  params: {
    provider: SandboxProviderId;
    language?: 'python' | 'javascript' | 'typescript';
    cpu?: number;
    memoryMb?: number;
    storageGb?: number;
  },
  signal?: AbortSignal
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(params.provider)}/create`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify({
        language: params.language || 'typescript',
        restrictNetwork: settings.sandboxRestrictNetwork,
        timeoutMs: Math.max(10, settings.sandboxTimeoutSec) * 1000,
        idleTimeoutMs: Math.max(1, settings.sandboxIdleTimeoutMin) * 60_000,
        cpu: params.cpu,
        memoryMb: params.memoryMb,
        storageGb: params.storageGb,
      }),
    }
  );
}

export async function getRemoteSandboxStatus(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  signal?: AbortSignal
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/status`,
    { method: 'GET', signal }
  );
}

export async function startRemoteSandbox(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/start`,
    { method: 'POST' }
  );
}

export async function stopRemoteSandbox(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/stop`,
    { method: 'POST' }
  );
}

export async function restartRemoteSandbox(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/restart`,
    { method: 'POST' }
  );
}

export async function deleteRemoteSandbox(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string
): Promise<RemoteSandboxInfo> {
  return requestGateway<RemoteSandboxInfo>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}`,
    { method: 'DELETE' }
  );
}

export async function abortRemoteSandbox(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string
): Promise<{ aborted: number }> {
  return requestGateway<{ aborted: number }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/abort`,
    { method: 'POST' }
  );
}

export async function executeSandboxCommand(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken' | 'sandboxTimeoutSec'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  params: { command: string; cwd?: string; timeoutMs?: number },
  signal?: AbortSignal
): Promise<SandboxExecutionResponse> {
  return requestGateway<SandboxExecutionResponse>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/command`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify({
        command: params.command,
        cwd: params.cwd,
        timeoutMs: params.timeoutMs ?? Math.max(10, settings.sandboxTimeoutSec) * 1000,
      }),
    }
  );
}

export async function executeSandboxCode(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken' | 'sandboxTimeoutSec'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  params: { language: 'python' | 'javascript' | 'typescript'; code: string; timeoutMs?: number },
  signal?: AbortSignal
): Promise<SandboxExecutionResponse> {
  return requestGateway<SandboxExecutionResponse>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/code`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify({
        language: params.language,
        code: params.code,
        timeoutMs: params.timeoutMs ?? Math.max(10, settings.sandboxTimeoutSec) * 1000,
      }),
    }
  );
}

export async function installSandboxPackages(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  params: {
    manager: 'npm' | 'pip' | 'pnpm' | 'yarn';
    packages: string[];
    cwd?: string;
    timeoutMs?: number;
  },
  signal?: AbortSignal
): Promise<SandboxExecutionResponse> {
  return requestGateway<SandboxExecutionResponse>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/install`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify(params),
    }
  );
}

export async function gitSandboxOperation(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  params: {
    operation: 'clone' | 'status' | 'diff' | 'commit' | 'checkout';
    repoUrl?: string;
    targetPath?: string;
    message?: string;
    branch?: string;
    cwd?: string;
  },
  signal?: AbortSignal
): Promise<SandboxExecutionResponse> {
  return requestGateway<SandboxExecutionResponse>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/git`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify(params),
    }
  );
}

export async function startSandboxPreview(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  params: { port: number; startCommand?: string; cwd?: string },
  signal?: AbortSignal
): Promise<SandboxPreviewResponse> {
  return requestGateway<SandboxPreviewResponse>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/preview`,
    {
      method: 'POST',
      signal,
      body: JSON.stringify(params),
    }
  );
}

export async function listSandboxFiles(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  dirPath?: string,
  signal?: AbortSignal
): Promise<SandboxFileEntry[]> {
  const qs = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
  const res = await requestGateway<{ files: SandboxFileEntry[] }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/files${qs}`,
    { method: 'GET', signal }
  );
  return Array.isArray(res.files) ? res.files : [];
}

export async function readSandboxFile(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  filePath: string,
  signal?: AbortSignal
): Promise<{ path: string; content: string; sizeBytes: number }> {
  return requestGateway<{ path: string; content: string; sizeBytes: number }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/file?path=${encodeURIComponent(filePath)}`,
    { method: 'GET', signal }
  );
}

export async function writeSandboxFile(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  filePath: string,
  content: string,
  signal?: AbortSignal
): Promise<{ path: string; bytesWritten: number }> {
  return requestGateway<{ path: string; bytesWritten: number }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/file`,
    {
      method: 'PUT',
      signal,
      body: JSON.stringify({ path: filePath, content }),
    }
  );
}

export async function deleteSandboxFile(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  filePath: string,
  signal?: AbortSignal
): Promise<{ path: string; deleted: boolean }> {
  return requestGateway<{ path: string; deleted: boolean }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/file?path=${encodeURIComponent(filePath)}`,
    { method: 'DELETE', signal }
  );
}

export async function fetchSandboxLogs(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  signal?: AbortSignal
): Promise<SandboxGatewayLogEntry[]> {
  const res = await requestGateway<{ logs: SandboxGatewayLogEntry[] }>(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/logs`,
    { method: 'GET', signal }
  );
  return Array.isArray(res.logs) ? res.logs : [];
}

export async function exportSandboxWorkspace(
  settings: Pick<AppSettings, 'sandboxGatewayUrl' | 'sandboxGatewayToken'>,
  authToken: string | undefined,
  provider: SandboxProviderId,
  sandboxId: string,
  dirPath?: string,
  signal?: AbortSignal
): Promise<{
  provider: SandboxProviderId;
  sandboxId: string;
  exportedAt: string;
  files: Array<{ path: string; content: string; sizeBytes: number }>;
}> {
  const qs = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
  return requestGateway(
    settings,
    authToken,
    `/api/sandbox/${encodeURIComponent(provider)}/${encodeURIComponent(sandboxId)}/export${qs}`,
    { method: 'GET', signal }
  );
}
