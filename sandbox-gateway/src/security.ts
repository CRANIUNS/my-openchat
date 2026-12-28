import crypto from 'node:crypto';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';

export interface AuthenticatedCaller {
  userId: string;
  email?: string;
}

const RUNTIME_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  return (process.env.SANDBOX_JWT_SECRET || '').trim() || RUNTIME_FALLBACK_SECRET;
}

function constantTimeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function base64UrlDecode(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function verifyBearerToken(token: string): AuthenticatedCaller | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  const staticToken = (process.env.SANDBOX_GATEWAY_ACCESS_TOKEN || '').trim();
  if (staticToken && constantTimeCompare(trimmed, staticToken)) {
    return { userId: 'gateway-token-caller' };
  }

  const configuredJwtSecret = (process.env.SANDBOX_JWT_SECRET || '').trim();
  if (!configuredJwtSecret) {
    return null;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, signatureB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(signingInput, 'utf8').digest()
  );

  if (!constantTimeCompare(signatureB64, expectedSig)) {
    return null;
  }

  try {
    const header = JSON.parse(base64UrlDecode(headerB64)) as { alg?: string };
    if (header.alg !== 'HS256') return null;

    const payload = JSON.parse(base64UrlDecode(payloadB64)) as {
      sub?: string;
      user_id?: string;
      email?: string;
      exp?: number;
    };

    if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
      return null;
    }

    const userId = payload.sub || payload.user_id;
    if (!userId) return null;

    return { userId: String(userId), email: payload.email };
  } catch {
    return null;
  }
}

export function requireGatewayAuth(req: Request, res: Response, next: NextFunction): void {
  const hasAnyAuthConfigured = Boolean(
    (process.env.SANDBOX_JWT_SECRET || '').trim() ||
      (process.env.SANDBOX_GATEWAY_ACCESS_TOKEN || '').trim()
  );

  if (!hasAnyAuthConfigured) {
    res.status(503).json({
      error:
        'Sandbox Gateway sem segredo de autenticação configurado (defina SANDBOX_JWT_SECRET ou SANDBOX_GATEWAY_ACCESS_TOKEN no servidor).',
    });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    res.status(401).json({ error: 'Cabeçalho Authorization: Bearer obrigatório.' });
    return;
  }

  const caller = verifyBearerToken(match[1]);
  if (!caller) {
    res.status(401).json({ error: 'Token de autenticação inválido ou expirado.' });
    return;
  }

  (req as Request & { caller?: AuthenticatedCaller }).caller = caller;
  next();
}

export function resolveSandboxPath(
  inputPath: string,
  allowedRoots: string[],
  defaultRoot: string
): string {
  const raw = (inputPath || '').trim();
  if (!raw) return defaultRoot;
  if (raw.includes('\0')) {
    throw new Error('Caminho de arquivo inválido.');
  }

  const candidate = raw.startsWith('/') ? raw : path.posix.join(defaultRoot, raw);
  const resolved = path.posix.resolve(candidate);

  const isAllowed = allowedRoots.some((root) => {
    const cleanRoot = path.posix.resolve(root);
    return resolved === cleanRoot || resolved.startsWith(`${cleanRoot}/`);
  });

  if (!isAllowed) {
    throw new Error(
      `Acesso negado fora dos diretórios permitidos do sandbox (${allowedRoots.join(', ')}).`
    );
  }

  return resolved;
}

export function validatePackageNames(packages: string[]): string[] {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('Informe ao menos um pacote para instalar.');
  }
  if (packages.length > 25) {
    throw new Error('Limite máximo de 25 pacotes por instalação.');
  }

  const cleaned: string[] = [];
  for (const pkg of packages) {
    const trimmed = String(pkg || '').trim();
    if (!trimmed || trimmed.length > 140 || !/^[a-zA-Z0-9@._/:=-]+$/.test(trimmed)) {
      throw new Error(`Nome de pacote inválido: ${trimmed}`);
    }
    if (trimmed.startsWith('-')) {
      throw new Error(`Flags não permitidas como nome de pacote: ${trimmed}`);
    }
    cleaned.push(trimmed);
  }
  return cleaned;
}

export function validateGitUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL de repositório Git inválida.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Apenas repositórios Git via HTTPS são permitidos.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Endereço de rede interno/privado bloqueado por segurança.');
  }

  return parsed.toString();
}

export function quotePosixArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function sanitizeErrorMessage(err: unknown): string {
  let msg = err instanceof Error ? err.message : 'Erro inesperado no serviço de sandbox.';

  const secretEnvVars = [
    process.env.DAYTONA_API_KEY,
    process.env.E2B_API_KEY,
    process.env.MODAL_TOKEN_ID,
    process.env.MODAL_TOKEN_SECRET,
    process.env.SANDBOX_JWT_SECRET,
    process.env.SANDBOX_GATEWAY_ACCESS_TOKEN,
  ].filter((v): v is string => Boolean(v && v.trim().length >= 6));

  for (const secret of secretEnvVars) {
    msg = msg.split(secret).join('[REDIGIDO]');
  }

  return msg;
}
