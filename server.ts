import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import {
  decryptPasswordWithPqc,
  generateDsaKeypair,
  generateKemKeypair,
  PQC_HANDSHAKE_ALGORITHM,
  signPqcSessionToken,
  toBase64Url,
  verifyPqcSessionToken,
  type PqcEncryptedPasswordPayload,
} from './src/utils/pqcAuth.ts';

interface StoredOwnerHash {
  version: 1;
  saltB64: string;
  hashB64: string;
  createdAt: string;
}

interface PendingChallenge {
  challengeB64: string;
  expiresAt: number;
}

interface RateLimitEntry {
  failures: number;
  windowStart: number;
  blockedUntil: number;
}

const PORT = Number(process.env.PORT) || 3000;
const AUTH_STATE_FILE = path.resolve(
  (process.env.OPENCHAT_AUTH_FILE || '').trim() ||
    path.join(process.cwd(), '.openchat-auth.json')
);
const CHALLENGE_TTL_MS = 120_000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_BLOCK_MS = 5 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 512;

const kemKeypair = generateKemKeypair();
const dsaKeypair = generateDsaKeypair();
const pendingChallenges = new Map<string, PendingChallenge>();
const revokedSessionIds = new Map<string, number>();
const rateLimitByIp = new Map<string, RateLimitEntry>();
let isClaimingSetup = false;

function getEnvPassword(): string {
  return (process.env.OPENCHAT_ACCESS_PASSWORD || '').trim();
}

function readStoredOwnerHash(): StoredOwnerHash | null {
  try {
    if (!fs.existsSync(AUTH_STATE_FILE)) return null;
    const raw = fs.readFileSync(AUTH_STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredOwnerHash>;
    if (
      parsed.version === 1 &&
      typeof parsed.saltB64 === 'string' &&
      parsed.saltB64.length > 0 &&
      typeof parsed.hashB64 === 'string' &&
      parsed.hashB64.length > 0
    ) {
      return parsed as StoredOwnerHash;
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredOwnerHash(password: string): void {
  fs.mkdirSync(path.dirname(AUTH_STATE_FILE), { recursive: true });
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const record: StoredOwnerHash = {
    version: 1,
    saltB64: salt.toString('base64'),
    hashB64: derived.toString('base64'),
    createdAt: new Date().toISOString(),
  };
  const tmpFile = `${AUTH_STATE_FILE}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpFile, JSON.stringify(record, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, AUTH_STATE_FILE);
}

function getAuthConfigState(): {
  configured: boolean;
  source: 'env' | 'claimed' | 'unconfigured';
} {
  if (getEnvPassword().length > 0) {
    return { configured: true, source: 'env' };
  }
  if (readStoredOwnerHash()) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'unconfigured' };
}

function verifyPasswordConstantTime(candidatePassword: string): boolean {
  const envPassword = getEnvPassword();
  if (envPassword.length > 0) {
    const expectedDigest = crypto.createHash('sha512').update(envPassword, 'utf8').digest();
    const candidateDigest = crypto
      .createHash('sha512')
      .update(candidatePassword, 'utf8')
      .digest();
    return crypto.timingSafeEqual(expectedDigest, candidateDigest);
  }

  const stored = readStoredOwnerHash();
  if (!stored) return false;

  try {
    const salt = Buffer.from(stored.saltB64, 'base64');
    const expectedHash = Buffer.from(stored.hashB64, 'base64');
    const candidateHash = crypto.scryptSync(candidatePassword, salt, 64, {
      N: 16384,
      r: 8,
      p: 1,
    });
    if (expectedHash.length !== candidateHash.length) return false;
    return crypto.timingSafeEqual(expectedHash, candidateHash);
  } catch {
    return false;
  }
}

function pruneTransientMaps(): void {
  const now = Date.now();
  for (const [id, entry] of pendingChallenges.entries()) {
    if (entry.expiresAt <= now) {
      pendingChallenges.delete(id);
    }
  }
  for (const [jti, exp] of revokedSessionIds.entries()) {
    if (exp <= now) {
      revokedSessionIds.delete(jti);
    }
  }
  for (const [ip, entry] of rateLimitByIp.entries()) {
    if (
      entry.blockedUntil <= now &&
      now - entry.windowStart > RATE_LIMIT_WINDOW_MS
    ) {
      rateLimitByIp.delete(ip);
    }
  }
}

function createChallenge(): { challengeId: string; challengeB64: string } {
  pruneTransientMaps();
  if (pendingChallenges.size > 500) {
    const oldestKey = pendingChallenges.keys().next().value;
    if (oldestKey) pendingChallenges.delete(oldestKey);
  }
  const challengeId = crypto.randomUUID();
  const challengeB64 = toBase64Url(crypto.randomBytes(32));
  pendingChallenges.set(challengeId, {
    challengeB64,
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
  });
  return { challengeId, challengeB64 };
}

function consumeChallenge(challengeId: unknown): PendingChallenge | null {
  if (typeof challengeId !== 'string' || !challengeId) return null;
  const entry = pendingChallenges.get(challengeId);
  pendingChallenges.delete(challengeId);
  if (!entry || entry.expiresAt <= Date.now()) {
    return null;
  }
  return entry;
}

function getClientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(clientKey: string): number {
  const now = Date.now();
  const entry = rateLimitByIp.get(clientKey);
  if (!entry) return 0;
  if (entry.blockedUntil > now) {
    return Math.ceil((entry.blockedUntil - now) / 1000);
  }
  return 0;
}

function recordAuthFailure(clientKey: string): void {
  const now = Date.now();
  const existing = rateLimitByIp.get(clientKey);
  if (!existing || now - existing.windowStart > RATE_LIMIT_WINDOW_MS) {
    rateLimitByIp.set(clientKey, {
      failures: 1,
      windowStart: now,
      blockedUntil: 0,
    });
    return;
  }
  const failures = existing.failures + 1;
  const blockedUntil =
    failures >= RATE_LIMIT_MAX_FAILURES ? now + RATE_LIMIT_BLOCK_MS : 0;
  rateLimitByIp.set(clientKey, {
    failures,
    windowStart: existing.windowStart,
    blockedUntil,
  });
}

function clearAuthFailures(clientKey: string): void {
  rateLimitByIp.delete(clientKey);
}

function extractPqcBody(body: unknown): {
  challengeId: string;
  encrypted: PqcEncryptedPasswordPayload;
} | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  if (
    typeof raw.challengeId !== 'string' ||
    typeof raw.kemCipherTextB64 !== 'string' ||
    typeof raw.ivB64 !== 'string' ||
    typeof raw.encryptedPayloadB64 !== 'string'
  ) {
    return null;
  }
  if (
    raw.challengeId.length === 0 ||
    raw.challengeId.length > 128 ||
    raw.kemCipherTextB64.length === 0 ||
    raw.kemCipherTextB64.length > 4096 ||
    raw.ivB64.length === 0 ||
    raw.ivB64.length > 64 ||
    raw.encryptedPayloadB64.length === 0 ||
    raw.encryptedPayloadB64.length > 8192
  ) {
    return null;
  }
  return {
    challengeId: raw.challengeId,
    encrypted: {
      kemCipherTextB64: raw.kemCipherTextB64,
      ivB64: raw.ivB64,
      encryptedPayloadB64: raw.encryptedPayloadB64,
    },
  };
}

function issueSignedSession(): {
  token: string;
  expiresAt: number;
  algorithm: string;
  dsaPublicKeyB64: string;
} {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const token = signPqcSessionToken(
    {
      sub: 'owner',
      jti: crypto.randomUUID(),
      iat: now,
      exp: expiresAt,
      alg: 'ML-DSA-87',
    },
    dsaKeypair.secretKey
  );
  return {
    token,
    expiresAt,
    algorithm: PQC_HANDSHAKE_ALGORITHM,
    dsaPublicKeyB64: dsaKeypair.publicKeyB64,
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=()');
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', express.json({ limit: '64kb' }));
  app.use('/api/auth', (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  app.get('/api/auth/status', (_req: Request, res: Response) => {
    const config = getAuthConfigState();
    const { challengeId, challengeB64 } = createChallenge();
    res.json({
      configured: config.configured,
      source: config.source,
      algorithm: PQC_HANDSHAKE_ALGORITHM,
      kemPublicKeyB64: kemKeypair.publicKeyB64,
      dsaPublicKeyB64: dsaKeypair.publicKeyB64,
      challengeId,
      challengeB64,
    });
  });

  app.post('/api/auth/setup', async (req: Request, res: Response) => {
    const clientKey = getClientKey(req);
    const retryAfter = checkRateLimit(clientKey);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Muitas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.',
      });
      return;
    }

    if (isClaimingSetup) {
      res.status(409).json({
        error: 'Configuração de senha em andamento. Tente novamente em instantes.',
      });
      return;
    }

    const currentConfig = getAuthConfigState();
    if (currentConfig.configured) {
      res.status(409).json({
        error: 'A senha de acesso já está configurada no servidor.',
      });
      return;
    }

    const parsedBody = extractPqcBody(req.body);
    if (!parsedBody) {
      res.status(400).json({ error: 'Pacote criptográfico pós-quântico inválido.' });
      return;
    }

    const challenge = consumeChallenge(parsedBody.challengeId);
    if (!challenge) {
      res.status(400).json({
        error: 'Desafio criptográfico expirado ou já utilizado. Tente novamente.',
      });
      return;
    }

    isClaimingSetup = true;
    try {
      const password = await decryptPasswordWithPqc(
        parsedBody.encrypted,
        kemKeypair.secretKey,
        challenge.challengeB64
      );
      if (password.trim().length < MIN_PASSWORD_LENGTH) {
        res.status(400).json({
          error: `A senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
        });
        return;
      }
      if (password.length > MAX_PASSWORD_LENGTH) {
        res.status(400).json({
          error: `A senha deve ter no máximo ${MAX_PASSWORD_LENGTH} caracteres.`,
        });
        return;
      }
      if (getAuthConfigState().configured) {
        res.status(409).json({
          error: 'A senha de acesso já está configurada no servidor.',
        });
        return;
      }

      writeStoredOwnerHash(password);
      clearAuthFailures(clientKey);
      res.status(201).json(issueSignedSession());
    } catch {
      recordAuthFailure(clientKey);
      res.status(400).json({
        error: 'Não foi possível validar o envelope pós-quântico enviado.',
      });
    } finally {
      isClaimingSetup = false;
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const clientKey = getClientKey(req);
    const retryAfter = checkRateLimit(clientKey);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Muitas tentativas incorretas. Aguarde alguns minutos antes de tentar novamente.',
      });
      return;
    }

    const currentConfig = getAuthConfigState();
    if (!currentConfig.configured) {
      res.status(409).json({
        error: 'Nenhuma senha foi configurada ainda. Defina a senha inicial primeiro.',
      });
      return;
    }

    const parsedBody = extractPqcBody(req.body);
    if (!parsedBody) {
      res.status(400).json({ error: 'Pacote criptográfico pós-quântico inválido.' });
      return;
    }

    const challenge = consumeChallenge(parsedBody.challengeId);
    if (!challenge) {
      res.status(400).json({
        error: 'Desafio criptográfico expirado ou já utilizado. Tente novamente.',
      });
      return;
    }

    try {
      const candidatePassword = await decryptPasswordWithPqc(
        parsedBody.encrypted,
        kemKeypair.secretKey,
        challenge.challengeB64
      );
      if (
        candidatePassword.length > MAX_PASSWORD_LENGTH ||
        !verifyPasswordConstantTime(candidatePassword)
      ) {
        recordAuthFailure(clientKey);
        res.status(401).json({ error: 'Senha incorreta.' });
        return;
      }

      clearAuthFailures(clientKey);
      res.json(issueSignedSession());
    } catch {
      recordAuthFailure(clientKey);
      res.status(401).json({
        error: 'Falha ao validar a credencial criptografada.',
      });
    }
  });

  app.get('/api/auth/verify', (req: Request, res: Response) => {
    pruneTransientMaps();
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ authenticated: false, error: 'Sessão ausente.' });
      return;
    }

    const payload = verifyPqcSessionToken(token, dsaKeypair.publicKey);
    if (!payload || revokedSessionIds.has(payload.jti)) {
      res.status(401).json({ authenticated: false, error: 'Sessão inválida ou expirada.' });
      return;
    }

    const currentConfig = getAuthConfigState();
    if (!currentConfig.configured) {
      res.status(401).json({ authenticated: false, error: 'Acesso não configurado.' });
      return;
    }

    res.json({
      authenticated: true,
      expiresAt: payload.exp,
      algorithm: PQC_HANDSHAKE_ALGORITHM,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      const payload = verifyPqcSessionToken(token, dsaKeypair.publicKey);
      if (payload) {
        revokedSessionIds.set(payload.jti, payload.exp);
      }
    }
    res.json({ ok: true });
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Rota não encontrada.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OpenChat server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
