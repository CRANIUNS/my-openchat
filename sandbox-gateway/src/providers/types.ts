export type SandboxProviderId = 'daytona' | 'e2b' | 'modal';

export type SandboxLifecycleState =
  | 'creating'
  | 'running'
  | 'stopped'
  | 'paused'
  | 'error'
  | 'deleted';

export type CodeLanguage = 'python' | 'javascript' | 'typescript';
export type PackageManager = 'npm' | 'pip' | 'pnpm' | 'yarn';
export type GitOperationType = 'clone' | 'status' | 'diff' | 'commit' | 'checkout';

export interface SandboxResourceLimits {
  cpu: number;
  memoryMb: number;
  storageGb: number;
  timeoutMs: number;
  idleTimeoutMs: number;
  restrictNetwork: boolean;
}

export interface CreateSandboxOptions {
  language?: CodeLanguage;
  restrictNetwork?: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  cpu?: number;
  memoryMb?: number;
  storageGb?: number;
}

export interface SandboxInstanceInfo {
  provider: SandboxProviderId;
  sandboxId: string;
  state: SandboxLifecycleState;
  workdir: string;
  allowedRoots: string[];
  resources: SandboxResourceLimits;
  previewUrl?: string;
}

export interface SandboxCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface SandboxFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes?: number;
  modifiedAt?: string;
}

export interface SandboxFileReadResult {
  path: string;
  content: string;
  sizeBytes: number;
}

export interface SandboxPreviewResult {
  url: string;
  port: number;
}

export interface SandboxProviderAdapter {
  readonly id: SandboxProviderId;
  readonly label: string;
  readonly priority: number;
  isConfigured(): boolean;
  createSandbox(options: CreateSandboxOptions): Promise<SandboxInstanceInfo>;
  getStatus(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }>;
  startSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }>;
  stopSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }>;
  restartSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }>;
  deleteSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }>;
  executeCommand(
    sandboxId: string,
    command: string,
    cwd?: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult>;
  executeCode(
    sandboxId: string,
    language: CodeLanguage,
    code: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult>;
  readFile(sandboxId: string, filePath: string): Promise<SandboxFileReadResult>;
  writeFile(
    sandboxId: string,
    filePath: string,
    content: string
  ): Promise<{ path: string; bytesWritten: number }>;
  listFiles(sandboxId: string, dirPath?: string): Promise<SandboxFileEntry[]>;
  deleteFile(sandboxId: string, filePath: string): Promise<{ path: string; deleted: boolean }>;
  installPackage(
    sandboxId: string,
    manager: PackageManager,
    packages: string[],
    cwd?: string,
    timeoutMs?: number
  ): Promise<SandboxCommandResult>;
  gitOperation(
    sandboxId: string,
    operation: GitOperationType,
    params: {
      repoUrl?: string;
      targetPath?: string;
      message?: string;
      branch?: string;
      cwd?: string;
    }
  ): Promise<SandboxCommandResult>;
  startPreview(
    sandboxId: string,
    port: number,
    startCommand?: string,
    cwd?: string
  ): Promise<SandboxPreviewResult>;
}
