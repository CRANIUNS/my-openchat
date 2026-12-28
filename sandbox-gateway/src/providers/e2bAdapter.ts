import { Sandbox } from '@e2b/code-interpreter';
import {
  quotePosixArg,
  resolveSandboxPath,
  validateGitUrl,
  validatePackageNames,
} from '../security.js';
import type {
  CodeLanguage,
  CreateSandboxOptions,
  GitOperationType,
  PackageManager,
  SandboxCommandResult,
  SandboxFileEntry,
  SandboxFileReadResult,
  SandboxInstanceInfo,
  SandboxLifecycleState,
  SandboxPreviewResult,
  SandboxProviderAdapter,
  SandboxResourceLimits,
} from './types.js';

const DEFAULT_WORKDIR = '/home/user';
const ALLOWED_ROOTS = ['/home/user', '/workspace', '/tmp'];

function getLimits(options: CreateSandboxOptions): SandboxResourceLimits {
  const maxTimeout = Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000;
  const defaultIdle = Number(process.env.SANDBOX_DEFAULT_IDLE_TIMEOUT_MS) || 900_000;
  return {
    cpu: Math.min(Math.max(1, options.cpu || Number(process.env.SANDBOX_CPU_LIMIT) || 2), 8),
    memoryMb: Math.min(
      Math.max(512, options.memoryMb || Number(process.env.SANDBOX_MEMORY_LIMIT_MB) || 2048),
      16384
    ),
    storageGb: Math.min(
      Math.max(1, options.storageGb || Number(process.env.SANDBOX_STORAGE_LIMIT_GB) || 10),
      50
    ),
    timeoutMs: Math.min(Math.max(5_000, options.timeoutMs || 60_000), maxTimeout),
    idleTimeoutMs: Math.min(Math.max(60_000, options.idleTimeoutMs || defaultIdle), 3_600_000),
    restrictNetwork: Boolean(options.restrictNetwork),
  };
}

function getE2BApiKey(): string {
  const key = (process.env.E2B_API_KEY || '').trim();
  if (!key) {
    throw new Error('E2B_API_KEY não configurada no servidor Sandbox Gateway.');
  }
  return key;
}

export class E2BAdapter implements SandboxProviderAdapter {
  readonly id = 'e2b' as const;
  readonly label = 'E2B';
  readonly priority = 2;

  isConfigured(): boolean {
    return Boolean((process.env.E2B_API_KEY || '').trim());
  }

  private async connectSandbox(sandboxId: string): Promise<Sandbox> {
    const apiKey = getE2BApiKey();
    return Sandbox.connect(sandboxId, { apiKey });
  }

  async createSandbox(options: CreateSandboxOptions): Promise<SandboxInstanceInfo> {
    const apiKey = getE2BApiKey();
    const resources = getLimits(options);
    const sandbox = await Sandbox.create({
      apiKey,
      timeoutMs: resources.idleTimeoutMs,
      allowInternetAccess: !resources.restrictNetwork,
    });

    return {
      provider: this.id,
      sandboxId: sandbox.sandboxId,
      state: 'running',
      workdir: DEFAULT_WORKDIR,
      allowedRoots: ALLOWED_ROOTS,
      resources,
    };
  }

  async getStatus(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.connectSandbox(sandboxId);
    const running = await sandbox.isRunning();
    return {
      sandboxId: sandbox.sandboxId,
      state: running ? 'running' : 'paused',
    };
  }

  async startSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.connectSandbox(sandboxId);
    return { sandboxId: sandbox.sandboxId, state: 'running' };
  }

  async stopSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.connectSandbox(sandboxId);
    await sandbox.pause();
    return { sandboxId: sandbox.sandboxId, state: 'paused' };
  }

  async restartSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.connectSandbox(sandboxId);
    await sandbox.pause().catch(() => undefined);
    const resumed = await this.connectSandbox(sandboxId);
    return { sandboxId: resumed.sandboxId, state: 'running' };
  }

  async deleteSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.connectSandbox(sandboxId);
    await sandbox.kill();
    return { sandboxId: sandbox.sandboxId, state: 'deleted' };
  }

  async executeCommand(
    sandboxId: string,
    command: string,
    cwd?: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult> {
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');
    const sandbox = await this.connectSandbox(sandboxId);
    const resolvedCwd = cwd
      ? resolveSandboxPath(cwd, ALLOWED_ROOTS, DEFAULT_WORKDIR)
      : DEFAULT_WORKDIR;
    const boundedTimeout = Math.min(
      timeoutMs || 60_000,
      Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000
    );

    const started = Date.now();
    const res = await sandbox.commands.run(command, {
      cwd: resolvedCwd,
      timeoutMs: boundedTimeout,
    });
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');

    return {
      exitCode: typeof res.exitCode === 'number' ? res.exitCode : 0,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      durationMs: Date.now() - started,
    };
  }

  async executeCode(
    sandboxId: string,
    language: CodeLanguage,
    code: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult> {
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');
    const sandbox = await this.connectSandbox(sandboxId);
    const boundedTimeout = Math.min(
      timeoutMs || 60_000,
      Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000
    );
    const started = Date.now();

    if (language === 'typescript') {
      const tmpPath = `${DEFAULT_WORKDIR}/.agent_run_${Date.now()}.ts`;
      await sandbox.files.write(tmpPath, code);
      try {
        return await this.executeCommand(
          sandboxId,
          `npx --yes tsx ${quotePosixArg(tmpPath)}`,
          DEFAULT_WORKDIR,
          boundedTimeout,
          signal
        );
      } finally {
        await sandbox.files.remove(tmpPath).catch(() => undefined);
      }
    }

    const exec = await sandbox.runCode(code, {
      language: language === 'javascript' ? 'js' : 'python',
      timeoutMs: boundedTimeout,
    });
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');

    const stdout = [
      ...(exec.logs?.stdout || []),
      ...(exec.results || []).map((r) => r.text).filter(Boolean),
    ].join('\n');
    const stderr = [
      ...(exec.logs?.stderr || []),
      exec.error ? `${exec.error.name}: ${exec.error.value}\n${exec.error.traceback}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      exitCode: exec.error ? 1 : 0,
      stdout,
      stderr,
      durationMs: Date.now() - started,
    };
  }

  async readFile(sandboxId: string, filePath: string): Promise<SandboxFileReadResult> {
    const sandbox = await this.connectSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const content = await sandbox.files.read(resolved);
    return {
      path: resolved,
      content,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    };
  }

  async writeFile(
    sandboxId: string,
    filePath: string,
    content: string
  ): Promise<{ path: string; bytesWritten: number }> {
    const sandbox = await this.connectSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    await sandbox.files.write(resolved, content);
    return {
      path: resolved,
      bytesWritten: Buffer.byteLength(content, 'utf8'),
    };
  }

  async listFiles(sandboxId: string, dirPath?: string): Promise<SandboxFileEntry[]> {
    const sandbox = await this.connectSandbox(sandboxId);
    const resolved = resolveSandboxPath(dirPath || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const entries = await sandbox.files.list(resolved);
    return entries.map((e) => ({
      name: e.name,
      path: e.path || (resolved === '/' ? `/${e.name}` : `${resolved}/${e.name}`),
      isDir: e.type === 'dir',
      sizeBytes: typeof e.size === 'number' ? e.size : undefined,
      modifiedAt: e.modifiedTime ? String(e.modifiedTime) : undefined,
    }));
  }

  async deleteFile(sandboxId: string, filePath: string): Promise<{ path: string; deleted: boolean }> {
    const sandbox = await this.connectSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    await sandbox.files.remove(resolved);
    return { path: resolved, deleted: true };
  }

  async installPackage(
    sandboxId: string,
    manager: PackageManager,
    packages: string[],
    cwd?: string,
    timeoutMs?: number
  ): Promise<SandboxCommandResult> {
    const cleanPkgs = validatePackageNames(packages).map(quotePosixArg).join(' ');
    const cmdMap: Record<PackageManager, string> = {
      npm: `npm install ${cleanPkgs}`,
      pnpm: `pnpm add ${cleanPkgs}`,
      yarn: `yarn add ${cleanPkgs}`,
      pip: `pip install ${cleanPkgs}`,
    };
    return this.executeCommand(sandboxId, cmdMap[manager], cwd, timeoutMs);
  }

  async gitOperation(
    sandboxId: string,
    operation: GitOperationType,
    params: {
      repoUrl?: string;
      targetPath?: string;
      message?: string;
      branch?: string;
      cwd?: string;
    }
  ): Promise<SandboxCommandResult> {
    const resolvedCwd = resolveSandboxPath(
      params.cwd || DEFAULT_WORKDIR,
      ALLOWED_ROOTS,
      DEFAULT_WORKDIR
    );

    if (operation === 'clone') {
      const safeUrl = validateGitUrl(params.repoUrl || '');
      const target = resolveSandboxPath(
        params.targetPath || `${DEFAULT_WORKDIR}/repo`,
        ALLOWED_ROOTS,
        DEFAULT_WORKDIR
      );
      const branchArg =
        params.branch && /^[a-zA-Z0-9._/-]+$/.test(params.branch)
          ? `-b ${quotePosixArg(params.branch)} `
          : '';
      return this.executeCommand(
        sandboxId,
        `git clone ${branchArg}${quotePosixArg(safeUrl)} ${quotePosixArg(target)}`,
        DEFAULT_WORKDIR
      );
    }

    if (operation === 'status') {
      return this.executeCommand(sandboxId, 'git status --short --branch', resolvedCwd);
    }
    if (operation === 'diff') {
      return this.executeCommand(sandboxId, 'git diff', resolvedCwd);
    }
    if (operation === 'checkout') {
      const branch = String(params.branch || '').trim();
      if (!branch || !/^[a-zA-Z0-9._/-]+$/.test(branch)) {
        throw new Error('Nome de branch inválido.');
      }
      return this.executeCommand(sandboxId, `git checkout ${quotePosixArg(branch)}`, resolvedCwd);
    }

    const msg = String(params.message || 'Atualização via agente').trim();
    return this.executeCommand(
      sandboxId,
      `git add -A && git commit -m ${quotePosixArg(msg)}`,
      resolvedCwd
    );
  }

  async startPreview(
    sandboxId: string,
    port: number,
    startCommand?: string,
    cwd?: string
  ): Promise<SandboxPreviewResult> {
    const sandbox = await this.connectSandbox(sandboxId);
    if (startCommand && startCommand.trim()) {
      const resolvedCwd = resolveSandboxPath(cwd || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
      await sandbox.commands.run(startCommand.trim(), {
        cwd: resolvedCwd,
        background: true,
      });
    }
    const host = sandbox.getHost(port);
    return {
      url: `https://${host}`,
      port,
    };
  }
}
