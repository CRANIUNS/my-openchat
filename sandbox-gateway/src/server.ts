import 'dotenv/config';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import { getProviderAdapter, listProviderMetadata } from './providers/registry.js';
import type {
  CodeLanguage,
  GitOperationType,
  PackageManager,
  SandboxProviderId,
} from './providers/types.js';
import {
  type AuthenticatedCaller,
  requireGatewayAuth,
  sanitizeErrorMessage,
} from './security.js';

interface TrackedSandbox {
  provider: SandboxProviderId;
  sandboxId: string;
  ownerUserId: string;
  idleTimeoutMs: number;
  lastActivityAt: number;
  workdir: string;
}

interface GatewayLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'error';
  action: string;
  summary: string;
  durationMs?: number;
  exitCode?: number;
}

const activeSandboxes = new Map<string, TrackedSandbox>();
const executionLogs = new Map<string, GatewayLogEntry[]>();
const activeControllers = new Map<string, Set<AbortController>>();

function sandboxKey(provider: string, sandboxId: string): string {
  return `${provider.toLowerCase()}:${sandboxId}`;
}

function appendLog(
  provider: string,
  sandboxId: string,
  entry: Omit<GatewayLogEntry, 'id' | 'timestamp'>
) {
  const key = sandboxKey(provider, sandboxId);
  const existing = executionLogs.get(key) || [];
  const next: GatewayLogEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  executionLogs.set(key, [...existing.slice(-99), next]);
}

function touchSandbox(
  provider: SandboxProviderId,
  sandboxId: string,
  ownerUserId: string,
  idleTimeoutMs?: number,
  workdir?: string
) {
  const key = sandboxKey(provider, sandboxId);
  const prev = activeSandboxes.get(key);
  activeSandboxes.set(key, {
    provider,
    sandboxId,
    ownerUserId: prev?.ownerUserId || ownerUserId,
    idleTimeoutMs:
      idleTimeoutMs ||
      prev?.idleTimeoutMs ||
      Number(process.env.SANDBOX_DEFAULT_IDLE_TIMEOUT_MS) ||
      900_000,
    lastActivityAt: Date.now(),
    workdir: workdir || prev?.workdir || '/workspace',
  });
}

function assertSandboxOwner(
  req: Request,
  provider: string,
  sandboxId: string
): boolean {
  const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
  const tracked = activeSandboxes.get(sandboxKey(provider, sandboxId));
  if (!tracked || !caller) return true;
  if (caller.userId === 'gateway-token-caller') return true;
  return tracked.ownerUserId === caller.userId;
}

function registerAbortController(provider: string, sandboxId: string): AbortController {
  const key = sandboxKey(provider, sandboxId);
  const controller = new AbortController();
  let set = activeControllers.get(key);
  if (!set) {
    set = new Set();
    activeControllers.set(key, set);
  }
  set.add(controller);
  return controller;
}

function unregisterAbortController(
  provider: string,
  sandboxId: string,
  controller: AbortController
) {
  const key = sandboxKey(provider, sandboxId);
  const set = activeControllers.get(key);
  if (set) {
    set.delete(controller);
  }
}

// Auto-stop idle sandboxes to enforce lifecycle and cost limits
setInterval(() => {
  const now = Date.now();
  for (const [key, tracked] of activeSandboxes.entries()) {
    if (now - tracked.lastActivityAt > tracked.idleTimeoutMs) {
      activeSandboxes.delete(key);
      void (async () => {
        try {
          const adapter = getProviderAdapter(tracked.provider);
          await adapter.stopSandbox(tracked.sandboxId);
          appendLog(tracked.provider, tracked.sandboxId, {
            level: 'info',
            action: 'auto_stop_idle',
            summary: 'Sandbox encerrado automaticamente por inatividade.',
          });
        } catch {
          // Ignore cleanup errors for already terminated sandboxes
        }
      })();
    }
  }
}, 60_000).unref();

const app = express();
app.use(express.json({ limit: '5mb' }));

const allowedOrigins = (process.env.SANDBOX_GATEWAY_ALLOWED_ORIGINS || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const clean = origin.replace(/\/+$/, '');
      if (allowedOrigins.includes(clean)) {
        return cb(null, true);
      }
      return cb(new Error('Origem não autorizada pela política CORS do Sandbox Gateway.'));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'openchat-sandbox-gateway' });
});

app.use('/api/sandbox', requireGatewayAuth);

app.get('/api/sandbox/providers', (_req: Request, res: Response) => {
  res.json({ providers: listProviderMetadata() });
});

app.post('/api/sandbox/:provider/create', async (req: Request, res: Response) => {
  try {
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const body = (req.body || {}) as Record<string, unknown>;

    const info = await adapter.createSandbox({
      language:
        body.language === 'python' || body.language === 'javascript' || body.language === 'typescript'
          ? body.language
          : 'typescript',
      restrictNetwork: Boolean(body.restrictNetwork),
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
      idleTimeoutMs: typeof body.idleTimeoutMs === 'number' ? body.idleTimeoutMs : undefined,
      cpu: typeof body.cpu === 'number' ? body.cpu : undefined,
      memoryMb: typeof body.memoryMb === 'number' ? body.memoryMb : undefined,
      storageGb: typeof body.storageGb === 'number' ? body.storageGb : undefined,
    });

    touchSandbox(
      adapter.id,
      info.sandboxId,
      caller?.userId || 'unknown',
      info.resources.idleTimeoutMs,
      info.workdir
    );
    appendLog(adapter.id, info.sandboxId, {
      level: 'info',
      action: 'create_sandbox',
      summary: `Sandbox ${adapter.label} criado (${info.sandboxId}) em ${info.workdir}.`,
    });

    res.status(201).json(info);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.get('/api/sandbox/:provider/:id/status', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const status = await adapter.getStatus(req.params.id);
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/start', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const status = await adapter.startSandbox(req.params.id);
    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'start_sandbox',
      summary: 'Sandbox iniciado.',
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/stop', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const status = await adapter.stopSandbox(req.params.id);
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'stop_sandbox',
      summary: 'Sandbox interrompido/pausado.',
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/restart', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const status = await adapter.restartSandbox(req.params.id);
    touchSandbox(adapter.id, status.sandboxId, caller?.userId || 'unknown');
    appendLog(adapter.id, status.sandboxId, {
      level: 'info',
      action: 'restart_sandbox',
      summary: 'Sandbox reiniciado.',
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.delete('/api/sandbox/:provider/:id', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const status = await adapter.deleteSandbox(req.params.id);
    activeSandboxes.delete(sandboxKey(adapter.id, req.params.id));
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'delete_sandbox',
      summary: 'Sandbox excluído definitivamente.',
    });
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/abort', (req: Request, res: Response) => {
  if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
    res.status(403).json({ error: 'Acesso negado a este sandbox.' });
    return;
  }
  const key = sandboxKey(req.params.provider, req.params.id);
  const controllers = activeControllers.get(key);
  let aborted = 0;
  if (controllers) {
    for (const ctrl of controllers) {
      ctrl.abort();
      aborted++;
    }
  }
  appendLog(req.params.provider, req.params.id, {
    level: 'info',
    action: 'abort_execution',
    summary: `Execução interrompida imediatamente (${aborted} tarefas sinalizadas).`,
  });
  res.json({ aborted });
});

app.post('/api/sandbox/:provider/:id/command', async (req: Request, res: Response) => {
  const controller = registerAbortController(req.params.provider, req.params.id);
  req.on('close', () => controller.abort());

  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { command, cwd, timeoutMs } = (req.body || {}) as {
      command?: string;
      cwd?: string;
      timeoutMs?: number;
    };
    if (!command || !String(command).trim()) {
      res.status(400).json({ error: 'Informe o comando de terminal a executar.' });
      return;
    }

    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.executeCommand(
      req.params.id,
      String(command),
      cwd,
      timeoutMs,
      controller.signal
    );
    appendLog(adapter.id, req.params.id, {
      level: result.exitCode === 0 ? 'info' : 'error',
      action: 'execute_command',
      summary: `$ ${String(command).slice(0, 120)}`,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
    res.json(result);
  } catch (err) {
    const msg = sanitizeErrorMessage(err);
    appendLog(req.params.provider, req.params.id, {
      level: 'error',
      action: 'execute_command',
      summary: msg,
    });
    res.status(400).json({ error: msg });
  } finally {
    unregisterAbortController(req.params.provider, req.params.id, controller);
  }
});

app.post('/api/sandbox/:provider/:id/code', async (req: Request, res: Response) => {
  const controller = registerAbortController(req.params.provider, req.params.id);
  req.on('close', () => controller.abort());

  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { language, code, timeoutMs } = (req.body || {}) as {
      language?: CodeLanguage;
      code?: string;
      timeoutMs?: number;
    };
    if (!code || !String(code).trim()) {
      res.status(400).json({ error: 'Informe o código a executar.' });
      return;
    }
    const lang: CodeLanguage =
      language === 'python' || language === 'javascript' || language === 'typescript'
        ? language
        : 'python';

    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.executeCode(
      req.params.id,
      lang,
      String(code),
      timeoutMs,
      controller.signal
    );
    appendLog(adapter.id, req.params.id, {
      level: result.exitCode === 0 ? 'info' : 'error',
      action: 'execute_code',
      summary: `Execução ${lang} (${String(code).length} chars)`,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
    res.json(result);
  } catch (err) {
    const msg = sanitizeErrorMessage(err);
    appendLog(req.params.provider, req.params.id, {
      level: 'error',
      action: 'execute_code',
      summary: msg,
    });
    res.status(400).json({ error: msg });
  } finally {
    unregisterAbortController(req.params.provider, req.params.id, controller);
  }
});

app.post('/api/sandbox/:provider/:id/install', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { manager, packages, cwd, timeoutMs } = (req.body || {}) as {
      manager?: PackageManager;
      packages?: string[];
      cwd?: string;
      timeoutMs?: number;
    };
    const pkgManager: PackageManager =
      manager === 'npm' || manager === 'pip' || manager === 'pnpm' || manager === 'yarn'
        ? manager
        : 'npm';

    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.installPackage(
      req.params.id,
      pkgManager,
      packages || [],
      cwd,
      timeoutMs
    );
    appendLog(adapter.id, req.params.id, {
      level: result.exitCode === 0 ? 'info' : 'error',
      action: 'install_package',
      summary: `${pkgManager} install ${(packages || []).join(', ')}`,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/git', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { operation, repoUrl, targetPath, message, branch, cwd } = (req.body || {}) as {
      operation?: GitOperationType;
      repoUrl?: string;
      targetPath?: string;
      message?: string;
      branch?: string;
      cwd?: string;
    };
    const op: GitOperationType =
      operation === 'clone' ||
      operation === 'status' ||
      operation === 'diff' ||
      operation === 'commit' ||
      operation === 'checkout'
        ? operation
        : 'status';

    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.gitOperation(req.params.id, op, {
      repoUrl,
      targetPath,
      message,
      branch,
      cwd,
    });
    appendLog(adapter.id, req.params.id, {
      level: result.exitCode === 0 ? 'info' : 'error',
      action: `git_${op}`,
      summary: `Git ${op}`,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/sandbox/:provider/:id/preview', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { port, startCommand, cwd } = (req.body || {}) as {
      port?: number;
      startCommand?: string;
      cwd?: string;
    };
    const portNum = Number(port) || 3000;
    if (portNum < 1024 || portNum > 65535) {
      res.status(400).json({ error: 'Informe uma porta entre 1024 e 65535.' });
      return;
    }

    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const preview = await adapter.startPreview(req.params.id, portNum, startCommand, cwd);
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'start_preview',
      summary: `Pré-visualização iniciada na porta ${portNum}: ${preview.url}`,
    });
    res.json(preview);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.get('/api/sandbox/:provider/:id/files', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const dirPath = typeof req.query.path === 'string' ? req.query.path : undefined;
    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const files = await adapter.listFiles(req.params.id, dirPath);
    res.json({ files });
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.get('/api/sandbox/:provider/:id/file', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!filePath.trim()) {
      res.status(400).json({ error: 'Parâmetro path obrigatório.' });
      return;
    }
    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const file = await adapter.readFile(req.params.id, filePath);
    res.json(file);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.put('/api/sandbox/:provider/:id/file', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const { path: filePath, content } = (req.body || {}) as {
      path?: string;
      content?: string;
    };
    if (!filePath || !String(filePath).trim()) {
      res.status(400).json({ error: 'Informe o caminho do arquivo.' });
      return;
    }
    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.writeFile(req.params.id, String(filePath), String(content ?? ''));
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'write_file',
      summary: `Arquivo salvo: ${result.path} (${result.bytesWritten} bytes)`,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.delete('/api/sandbox/:provider/:id/file', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const caller = (req as Request & { caller?: AuthenticatedCaller }).caller;
    const filePath =
      typeof req.query.path === 'string'
        ? req.query.path
        : typeof (req.body as { path?: string } | undefined)?.path === 'string'
          ? (req.body as { path: string }).path
          : '';
    if (!filePath.trim()) {
      res.status(400).json({ error: 'Informe o caminho do arquivo para excluir.' });
      return;
    }
    touchSandbox(adapter.id, req.params.id, caller?.userId || 'unknown');
    const result = await adapter.deleteFile(req.params.id, filePath);
    appendLog(adapter.id, req.params.id, {
      level: 'info',
      action: 'delete_file',
      summary: `Arquivo removido: ${result.path}`,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

app.get('/api/sandbox/:provider/:id/logs', (req: Request, res: Response) => {
  if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
    res.status(403).json({ error: 'Acesso negado a este sandbox.' });
    return;
  }
  const key = sandboxKey(req.params.provider, req.params.id);
  res.json({ logs: executionLogs.get(key) || [] });
});

app.get('/api/sandbox/:provider/:id/export', async (req: Request, res: Response) => {
  try {
    if (!assertSandboxOwner(req, req.params.provider, req.params.id)) {
      res.status(403).json({ error: 'Acesso negado a este sandbox.' });
      return;
    }
    const adapter = getProviderAdapter(req.params.provider);
    const dirPath = typeof req.query.path === 'string' ? req.query.path : undefined;
    const entries = await adapter.listFiles(req.params.id, dirPath);
    const exportedFiles: Array<{ path: string; content: string; sizeBytes: number }> = [];

    for (const entry of entries.slice(0, 40)) {
      if (entry.isDir) continue;
      if (entry.sizeBytes && entry.sizeBytes > 250_000) continue;
      try {
        const read = await adapter.readFile(req.params.id, entry.path);
        exportedFiles.push(read);
      } catch {
        // Skip binary/unreadable files
      }
    }

    res.json({
      provider: adapter.id,
      sandboxId: req.params.id,
      exportedAt: new Date().toISOString(),
      files: exportedFiles,
    });
  } catch (err) {
    res.status(400).json({ error: sanitizeErrorMessage(err) });
  }
});

const port = Number(process.env.PORT) || 4000;
app.listen(port, '0.0.0.0', () => {
  console.log(`OpenChat Sandbox Gateway listening on port ${port}`);
});
