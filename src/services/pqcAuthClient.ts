import {
  encryptPasswordWithPqc,
  fromBase64Url,
  verifyPqcSessionToken,
} from '../utils/pqcAuth';

export interface AuthStatusResponse {
  configured: boolean;
  source: 'env' | 'claimed' | 'unconfigured';
  algorithm: string;
  kemPublicKeyB64: string;
  dsaPublicKeyB64: string;
  challengeId: string;
  challengeB64: string;
}

export interface OwnerAuthSession {
  token: string;
  expiresAt: number;
  algorithm: string;
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  const res = await fetch('/api/auth/status', {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : 'Não foi possível verificar o estado de autenticação.'
    );
  }
  return data as unknown as AuthStatusResponse;
}

async function submitEncryptedPassword(
  endpoint: '/api/auth/login' | '/api/auth/setup',
  password: string,
  prefetchedStatus?: AuthStatusResponse | null
): Promise<OwnerAuthSession> {
  const status =
    prefetchedStatus &&
    prefetchedStatus.challengeId &&
    prefetchedStatus.challengeB64 &&
    prefetchedStatus.kemPublicKeyB64
      ? prefetchedStatus
      : await fetchAuthStatus();

  const encrypted = await encryptPasswordWithPqc(
    password,
    status.kemPublicKeyB64,
    status.challengeB64
  );

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({
      challengeId: status.challengeId,
      kemCipherTextB64: encrypted.kemCipherTextB64,
      ivB64: encrypted.ivB64,
      encryptedPayloadB64: encrypted.encryptedPayloadB64,
    }),
  });

  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : 'Não foi possível validar a senha.'
    );
  }

  const token = typeof data.token === 'string' ? data.token : '';
  const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : 0;
  const algorithm = typeof data.algorithm === 'string' ? data.algorithm : status.algorithm;
  const dsaPublicKeyB64 =
    typeof data.dsaPublicKeyB64 === 'string'
      ? data.dsaPublicKeyB64
      : status.dsaPublicKeyB64;

  if (!token || !dsaPublicKeyB64) {
    throw new Error('Resposta de autenticação incompleta.');
  }

  const verifiedPayload = verifyPqcSessionToken(
    token,
    fromBase64Url(dsaPublicKeyB64)
  );
  if (!verifiedPayload) {
    throw new Error('Assinatura pós-quântica da sessão não pôde ser verificada.');
  }

  return {
    token,
    expiresAt: verifiedPayload.exp || expiresAt,
    algorithm,
  };
}

export async function submitPqcLogin(
  password: string,
  prefetchedStatus?: AuthStatusResponse | null
): Promise<OwnerAuthSession> {
  return submitEncryptedPassword('/api/auth/login', password, prefetchedStatus);
}

export async function submitPqcSetup(
  password: string,
  prefetchedStatus?: AuthStatusResponse | null
): Promise<OwnerAuthSession> {
  return submitEncryptedPassword('/api/auth/setup', password, prefetchedStatus);
}

export async function verifyAccessSession(token: string): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return false;
    const data = await parseJsonSafe(res);
    return data.authenticated === true;
  } catch {
    return false;
  }
}

export async function logoutAccessSession(token: string): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    // Ignore transient network errors when locking locally
  }
}
