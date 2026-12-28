import { Daytona } from '@daytona/sdk';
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

const DEFAULT_WORKDIR = '/home/daytona';
const ALLOWED_ROOTS = ['/home/daytona', '/workspace', '/tmp'];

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

function createDaytonaClient(): Daytona {
  const apiKey = (process.env.DAYTONA_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('DAYTONA_API_KEY não configurada no servidor Sandbox Gateway.');
  }
  const apiUrl = (process.env.DAYTONA_API_URL || '').trim() || undefined;
  const target = (process.env.DAYTONA_TARGET || '').trim() || undefined;
  return new Daytona({
    apiKey,
    ...(apiUrl ? { apiUrl } : {}),
    ...(target ? { target } : {}),
  });
}

function mapDaytonaState(rawState: unknown): SandboxLifecycleState {
  const s = String(rawState || '').toLowerCase();
  if (s.includes('start') || s.includes('run')) return 'running';
  if (s.includes('stop')) return 'stopped';
  if (s.includes('pause') || s.includes('archiv')) return 'paused';
  if (s.includes('creat') || s.includes('build')) return 'creating';
  if (s.includes('err') || s.includes('fail')) return 'error';
  return 'running';
}

export class DaytonaAdapter implements SandboxProviderAdapter {
  readonly id = 'daytona' as const;
  readonly label = 'Daytona';
  readonly priority = 1;

  isConfigured(): boolean {
    return Boolean((process.env.DAYTONA_API_KEY || '').trim());
  }

  private async getSandbox(sandboxId: string) {
    const daytona = createDaytonaClient();
    return daytona.v0.get(sandboxId);
  }

  async createSandbox(options: CreateSandboxOptions): Promise<SandboxInstanceInfo> {
    const daytona = createDaytonaClient();
    const resources = getLimits(options);
    const autoStopMinutes = Math.max(1, Math.round(resources.idleTimeoutMs / 60_000));

    const customImage = (process.env.DAYTONA_DEFAULT_IMAGE || '').trim();
    const sandbox = customImage
      ? await daytona.v0.create({
          image: customImage,
          language: options.language || 'typescript',
          autoStopInterval: autoStopMinutes,
          networkBlockAll: resources.restrictNetwork,
          resources: {
            cpu: resources.cpu,
            memory: Math.max(1, Math.round(resources.memoryMb / 1024)),
            disk: resources.storageGb,
          },
        })
      : await daytona.v0.create({
          language: options.language || 'typescript',
          autoStopInterval: autoStopMinutes,
          networkBlockAll: resources.restrictNetwork,
        });

    return {
      provider: this.id,
      sandboxId: sandbox.id,
      state: 'running',
      workdir: DEFAULT_WORKDIR,
      allowedRoots: ALLOWED_ROOTS,
      resources,
    };
  }

  async getStatus(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.getSandbox(sandboxId);
    return {
      sandboxId: sandbox.id,
      state: mapDaytonaState((sandbox as unknown as { state?: unknown }).state),
    };
  }

  async startSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.getSandbox(sandboxId);
    await sandbox.start();
    return { sandboxId: sandbox.id, state: 'running' };
  }

  async stopSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.getSandbox(sandboxId);
    await sandbox.stop();
    return { sandboxId: sandbox.id, state: 'stopped' };
  }

  async restartSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.getSandbox(sandboxId);
    await sandbox.stop().catch(() => undefined);
    await sandbox.start();
    return { sandboxId: sandbox.id, state: 'running' };
  }

  async deleteSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sandbox = await this.getSandbox(sandboxId);
    await sandbox.delete();
    return { sandboxId: sandbox.id, state: 'deleted' };
  }

  async executeCommand(
    sandboxId: string,
    command: string,
    cwd?: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult> {
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');
    const sandbox = await this.getSandbox(sandboxId);
    const resolvedCwd = cwd
      ? resolveSandboxPath(cwd, ALLOWED_ROOTS, DEFAULT_WORKDIR)
      : DEFAULT_WORKDIR;
    const timeoutSec = Math.max(
      1,
      Math.round(
        Math.min(timeoutMs || 60_000, Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000) / 1000
      )
    );

    const started = Date.now();
    const res = await sandbox.process.executeCommand(command, resolvedCwd, undefined, timeoutSec);
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');

    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
    const output = typeof res.result === 'string' ? res.result : '';
    return {
      exitCode,
      stdout: exitCode === 0 ? output : '',
      stderr: exitCode === 0 ? '' : output,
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
    const sandbox = await this.getSandbox(sandboxId);
    const started = Date.now();
    const timeoutSec = Math.max(
      1,
      Math.round(
        Math.min(timeoutMs || 60_000, Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000) / 1000
      )
    );

    if (language === 'typescript') {
      const tmpPath = `${DEFAULT_WORKDIR}/.agent_run_${Date.now()}.ts`;
      await sandbox.fs.uploadFile(Buffer.from(code, 'utf8'), tmpPath);
      try {
        const res = await sandbox.process.executeCommand(
          `npx --yes tsx ${quotePosixArg(tmpPath)}`,
          DEFAULT_WORKDIR,
          undefined,
          timeoutSec
        );
        const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
        const output = typeof res.result === 'string' ? res.result : '';
        return {
          exitCode,
          stdout: exitCode === 0 ? output : '',
          stderr: exitCode === 0 ? '' : output,
          durationMs: Date.now() - started,
        };
      } finally {
        await sandbox.fs.deleteFile(tmpPath).catch(() => undefined);
      }
    }

    if (language === 'javascript') {
      const tmpPath = `${DEFAULT_WORKDIR}/.agent_run_${Date.now()}.mjs`;
      await sandbox.fs.uploadFile(Buffer.from(code, 'utf8'), tmpPath);
      try {
        const res = await sandbox.process.executeCommand(
          `node ${quotePosixArg(tmpPath)}`,
          DEFAULT_WORKDIR,
          undefined,
          timeoutSec
        );
        const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
        const output = typeof res.result === 'string' ? res.result : '';
        return {
          exitCode,
          stdout: exitCode === 0 ? output : '',
          stderr: exitCode === 0 ? '' : output,
          durationMs: Date.now() - started,
        };
      } finally {
        await sandbox.fs.deleteFile(tmpPath).catch(() => undefined);
      }
    }

    // Python via native Daytona codeRun or python3
    const res = await sandbox.process.codeRun(code, undefined, timeoutSec);
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');
    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : 0;
    const output = typeof res.result === 'string' ? res.result : '';
    return {
      exitCode,
      stdout: exitCode === 0 ? output : '',
      stderr: exitCode === 0 ? '' : output,
      durationMs: Date.now() - started,
    };
  }

  async readFile(sandboxId: string, filePath: string): Promise<SandboxFileReadResult> {
    const sandbox = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const buf = await sandbox.fs.downloadFile(resolved);
    const content = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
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
    const sandbox = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const parentDir = resolved.slice(0, resolved.lastIndexOf('/')) || DEFAULT_WORKDIR;
    await sandbox.fs.createFolder(parentDir, '755').catch(() => undefined);
    const buf = Buffer.from(content, 'utf8');
    await sandbox.fs.uploadFile(buf, resolved);
    return { path: resolved, bytesWritten: buf.byteLength };
  }

  async listFiles(sandboxId: string, dirPath?: string): Promise<SandboxFileEntry[]> {
    const sandbox = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(dirPath || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const items = await sandbox.fs.listFiles(resolved);
    return (items || []).map(
      (item: { name?: string; isDir?: boolean; size?: number; modTime?: string | Date }) => {
        const name = item.name || '';
        const entryPath = resolved === '/' ? `/${name}` : `${resolved}/${name}`;
        return {
          name,
          path: entryPath,
          isDir: Boolean(item.isDir),
          sizeBytes: typeof item.size === 'number' ? item.size : undefined,
          modifiedAt: item.modTime ? String(item.modTime) : undefined,
        };
      }
    );
  }

  async deleteFile(sandboxId: string, filePath: string): Promise<{ path: string; deleted: boolean }> {
    const sandbox = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    await sandbox.fs.deleteFile(resolved);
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
    const sandbox = await this.getSandbox(sandboxId);
    const started = Date.now();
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
      await sandbox.git.clone(safeUrl, target, params.branch);
      return {
        exitCode: 0,
        stdout: `Repositório clonado em ${target}`,
        stderr: '',
        durationMs: Date.now() - started,
      };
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
    const sandbox = await this.getSandbox(sandboxId);
    if (startCommand && startCommand.trim()) {
      const resolvedCwd = resolveSandboxPath(cwd || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
      await sandbox.process.executeCommand(
        `nohup sh -c ${quotePosixArg(startCommand.trim())} > /tmp/preview-${port}.log 2>&1 &`,
        resolvedCwd
      );
    }
    await sandbox.setPublic(true).catch(() => undefined);
    const preview = await sandbox.getPreviewLink(port);
    return {
      url: preview.url,
      port,
    };
  }
}
