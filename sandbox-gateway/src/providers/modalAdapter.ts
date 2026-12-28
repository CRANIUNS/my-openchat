import { ModalClient } from 'modal';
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

const DEFAULT_WORKDIR = '/workspace';
const ALLOWED_ROOTS = ['/workspace', '/tmp'];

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

function createModalClient(): ModalClient {
  const tokenId = (process.env.MODAL_TOKEN_ID || '').trim();
  const tokenSecret = (process.env.MODAL_TOKEN_SECRET || '').trim();
  if (!tokenId || !tokenSecret) {
    throw new Error(
      'MODAL_TOKEN_ID e MODAL_TOKEN_SECRET não configurados no servidor Sandbox Gateway.'
    );
  }
  return new ModalClient({ tokenId, tokenSecret });
}

export class ModalAdapter implements SandboxProviderAdapter {
  readonly id = 'modal' as const;
  readonly label = 'Modal';
  readonly priority = 3;

  isConfigured(): boolean {
    return Boolean(
      (process.env.MODAL_TOKEN_ID || '').trim() &&
        (process.env.MODAL_TOKEN_SECRET || '').trim()
    );
  }

  private async getSandbox(sandboxId: string) {
    const modal = createModalClient();
    return modal.sandboxes.fromId(sandboxId);
  }

  async createSandbox(options: CreateSandboxOptions): Promise<SandboxInstanceInfo> {
    const modal = createModalClient();
    const resources = getLimits(options);
    const app = await modal.apps.fromName('openchat-agent-sandbox', {
      createIfMissing: true,
    });
    const image = modal.images.fromRegistry('node:22-bookworm');

    const sb = await modal.sandboxes.create(app, image, {
      cpu: resources.cpu,
      memoryMiB: resources.memoryMb,
      timeoutMs: resources.idleTimeoutMs,
      idleTimeoutMs: resources.idleTimeoutMs,
      blockNetwork: resources.restrictNetwork,
      encryptedPorts: [3000, 5173, 8000, 8080],
    });

    await sb.exec(['mkdir', '-p', DEFAULT_WORKDIR]);

    return {
      provider: this.id,
      sandboxId: sb.sandboxId,
      state: 'running',
      workdir: DEFAULT_WORKDIR,
      allowedRoots: ALLOWED_ROOTS,
      resources,
    };
  }

  async getStatus(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sb = await this.getSandbox(sandboxId);
    const exit = await sb.poll();
    return {
      sandboxId: sb.sandboxId,
      state: exit === null ? 'running' : 'stopped',
    };
  }

  async startSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const status = await this.getStatus(sandboxId);
    if (status.state === 'running') {
      return status;
    }
    throw new Error(
      'Sandboxes encerrados no Modal não podem ser reabertos com o mesmo ID; crie ou reinicie um novo ambiente.'
    );
  }

  async stopSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sb = await this.getSandbox(sandboxId);
    await sb.terminate();
    return { sandboxId: sb.sandboxId, state: 'stopped' };
  }

  async restartSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    await this.stopSandbox(sandboxId).catch(() => undefined);
    const created = await this.createSandbox({});
    return { sandboxId: created.sandboxId, state: created.state };
  }

  async deleteSandbox(sandboxId: string): Promise<{ sandboxId: string; state: SandboxLifecycleState }> {
    const sb = await this.getSandbox(sandboxId);
    await sb.terminate();
    return { sandboxId: sb.sandboxId, state: 'deleted' };
  }

  async executeCommand(
    sandboxId: string,
    command: string,
    cwd?: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<SandboxCommandResult> {
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');
    const sb = await this.getSandbox(sandboxId);
    const resolvedCwd = cwd
      ? resolveSandboxPath(cwd, ALLOWED_ROOTS, DEFAULT_WORKDIR)
      : DEFAULT_WORKDIR;
    const boundedTimeout = Math.min(
      timeoutMs || 60_000,
      Number(process.env.SANDBOX_MAX_TIMEOUT_MS) || 120_000
    );

    const started = Date.now();
    const proc = await sb.exec(['sh', '-lc', command], {
      workdir: resolvedCwd,
      timeoutMs: boundedTimeout,
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      proc.stdout.readText(),
      proc.stderr.readText(),
      proc.wait(),
    ]);
    if (signal?.aborted) throw new Error('Execução interrompida pelo usuário.');

    return {
      exitCode,
      stdout,
      stderr,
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
    const ext = language === 'python' ? 'py' : language === 'typescript' ? 'ts' : 'mjs';
    const tmpPath = `${DEFAULT_WORKDIR}/.agent_run_${Date.now()}.${ext}`;
    await this.writeFile(sandboxId, tmpPath, code);

    const runner =
      language === 'python'
        ? `python3 ${quotePosixArg(tmpPath)}`
        : language === 'typescript'
          ? `npx --yes tsx ${quotePosixArg(tmpPath)}`
          : `node ${quotePosixArg(tmpPath)}`;

    try {
      return await this.executeCommand(sandboxId, runner, DEFAULT_WORKDIR, timeoutMs, signal);
    } finally {
      await this.deleteFile(sandboxId, tmpPath).catch(() => undefined);
    }
  }

  async readFile(sandboxId: string, filePath: string): Promise<SandboxFileReadResult> {
    const sb = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const content = await sb.filesystem.readText(resolved);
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
    const sb = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const parentDir = resolved.slice(0, resolved.lastIndexOf('/')) || DEFAULT_WORKDIR;
    await sb.filesystem.makeDirectory(parentDir, { createParents: true }).catch(() => undefined);
    await sb.filesystem.writeText(content, resolved);
    return {
      path: resolved,
      bytesWritten: Buffer.byteLength(content, 'utf8'),
    };
  }

  async listFiles(sandboxId: string, dirPath?: string): Promise<SandboxFileEntry[]> {
    const sb = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(dirPath || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    const items = await sb.filesystem.listFiles(resolved);
    return items.map((entry) => ({
      name: entry.name || entry.path.split('/').pop() || entry.path,
      path: entry.path.startsWith('/') ? entry.path : `${resolved}/${entry.path}`,
      isDir: String(entry.type || '').toLowerCase().includes('dir'),
      sizeBytes: typeof entry.size === 'number' ? entry.size : undefined,
      modifiedAt: entry.modifiedTime
        ? new Date(entry.modifiedTime * 1000).toISOString()
        : undefined,
    }));
  }

  async deleteFile(sandboxId: string, filePath: string): Promise<{ path: string; deleted: boolean }> {
    const sb = await this.getSandbox(sandboxId);
    const resolved = resolveSandboxPath(filePath, ALLOWED_ROOTS, DEFAULT_WORKDIR);
    await sb.filesystem.remove(resolved, { recursive: true });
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
    const sb = await this.getSandbox(sandboxId);
    if (startCommand && startCommand.trim()) {
      const resolvedCwd = resolveSandboxPath(cwd || DEFAULT_WORKDIR, ALLOWED_ROOTS, DEFAULT_WORKDIR);
      await sb.exec([
        'sh',
        '-lc',
        `cd ${quotePosixArg(resolvedCwd)} && nohup sh -c ${quotePosixArg(startCommand.trim())} > /tmp/preview-${port}.log 2>&1 &`,
      ]);
    }

    const tunnels = await sb.tunnels();
    const tunnel = tunnels[port];
    if (!tunnel) {
      throw new Error(
        `A porta ${port} não está exposta nos túneis do Modal (portas pré-habilitadas: 3000, 5173, 8000, 8080).`
      );
    }
    return {
      url: tunnel.url,
      port: tunnel.port,
    };
  }
}
