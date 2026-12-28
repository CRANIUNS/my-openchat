import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

export const PQC_HANDSHAKE_ALGORITHM = 'ML-KEM-768 + AES-256-GCM + ML-DSA-87 + scrypt';
const PQC_HKDF_INFO = 'openchat-pqc-login-v1';

export interface PqcEncryptedPasswordPayload {
  kemCipherTextB64: string;
  ivB64: string;
  encryptedPayloadB64: string;
}

export interface PqcSessionPayload {
  sub: 'owner';
  jti: string;
  iat: number;
  exp: number;
  alg: 'ML-DSA-87';
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(b64u: string): Uint8Array {
  if (!b64u || typeof b64u !== 'string' || !/^[A-Za-z0-9_-]+$/.test(b64u)) {
    throw new Error('Formato Base64URL inválido.');
  }
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function generateKemKeypair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyB64: string;
} {
  const { publicKey, secretKey } = ml_kem768.keygen();
  return {
    publicKey,
    secretKey,
    publicKeyB64: toBase64Url(publicKey),
  };
}

export function generateDsaKeypair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyB64: string;
} {
  const { publicKey, secretKey } = ml_dsa87.keygen();
  return {
    publicKey,
    secretKey,
    publicKeyB64: toBase64Url(publicKey),
  };
}

async function deriveAesGcmKey(
  sharedSecret: Uint8Array,
  challengeB64: string
): Promise<CryptoKey> {
  const ikm = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBufferView(sharedSecret),
    'HKDF',
    false,
    ['deriveKey']
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBufferView(textEncoder.encode(challengeB64)),
      info: toArrayBufferView(textEncoder.encode(PQC_HKDF_INFO)),
    },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptPasswordWithPqc(
  password: string,
  kemPublicKeyB64: string,
  challengeB64: string
): Promise<PqcEncryptedPasswordPayload> {
  if (!password) {
    throw new Error('Informe a senha de acesso.');
  }
  const kemPublicKey = fromBase64Url(kemPublicKeyB64);
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(kemPublicKey);

  try {
    const aesKey = await deriveAesGcmKey(sharedSecret, challengeB64);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const plaintext = textEncoder.encode(
      JSON.stringify({
        password,
        challengeB64,
        ts: Date.now(),
      })
    );
    const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: toArrayBufferView(textEncoder.encode(challengeB64)),
      },
      aesKey,
      toArrayBufferView(plaintext)
    );

    return {
      kemCipherTextB64: toBase64Url(cipherText),
      ivB64: toBase64Url(iv),
      encryptedPayloadB64: toBase64Url(new Uint8Array(ciphertextBuf)),
    };
  } finally {
    sharedSecret.fill(0);
  }
}

export async function decryptPasswordWithPqc(
  payload: PqcEncryptedPasswordPayload,
  kemSecretKey: Uint8Array,
  expectedChallengeB64: string
): Promise<string> {
  const kemCipherText = fromBase64Url(payload.kemCipherTextB64);
  const iv = fromBase64Url(payload.ivB64);
  if (iv.byteLength !== 12) {
    throw new Error('Vetor de inicialização inválido.');
  }
  const encryptedBytes = fromBase64Url(payload.encryptedPayloadB64);
  const sharedSecret = ml_kem768.decapsulate(kemCipherText, kemSecretKey);

  try {
    const aesKey = await deriveAesGcmKey(sharedSecret, expectedChallengeB64);
    const decryptedBuf = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBufferView(iv),
        additionalData: toArrayBufferView(textEncoder.encode(expectedChallengeB64)),
      },
      aesKey,
      toArrayBufferView(encryptedBytes)
    );

    const parsed = JSON.parse(textDecoder.decode(new Uint8Array(decryptedBuf))) as {
      password?: unknown;
      challengeB64?: unknown;
    };

    if (
      typeof parsed.password !== 'string' ||
      parsed.password.length === 0 ||
      parsed.challengeB64 !== expectedChallengeB64
    ) {
      throw new Error('Desafio criptográfico inválido ou divergente.');
    }

    return parsed.password;
  } finally {
    sharedSecret.fill(0);
  }
}

export function signPqcSessionToken(
  payload: PqcSessionPayload,
  dsaSecretKey: Uint8Array
): string {
  const headerB64 = toBase64Url(
    textEncoder.encode(JSON.stringify({ typ: 'PQC-JWT', alg: 'ML-DSA-87' }))
  );
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = ml_dsa87.sign(textEncoder.encode(signingInput), dsaSecretKey);
  return `${signingInput}.${toBase64Url(signature)}`;
}

export function verifyPqcSessionToken(
  token: string,
  dsaPublicKey: Uint8Array,
  nowMs: number = Date.now()
): PqcSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) return null;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(textDecoder.decode(fromBase64Url(headerB64))) as {
      typ?: unknown;
      alg?: unknown;
    };
    if (header.typ !== 'PQC-JWT' || header.alg !== 'ML-DSA-87') {
      return null;
    }

    const sigBytes = fromBase64Url(sigB64);
    const signingInputBytes = textEncoder.encode(`${headerB64}.${payloadB64}`);
    const validSig = ml_dsa87.verify(sigBytes, signingInputBytes, dsaPublicKey);
    if (!validSig) {
      return null;
    }

    const payload = JSON.parse(textDecoder.decode(fromBase64Url(payloadB64))) as Partial<PqcSessionPayload>;
    if (
      payload.sub !== 'owner' ||
      payload.alg !== 'ML-DSA-87' ||
      typeof payload.jti !== 'string' ||
      !payload.jti ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowMs
    ) {
      return null;
    }

    return payload as PqcSessionPayload;
  } catch {
    return null;
  }
}
