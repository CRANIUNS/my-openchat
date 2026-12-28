import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decryptPasswordWithPqc,
  encryptPasswordWithPqc,
  generateDsaKeypair,
  generateKemKeypair,
  signPqcSessionToken,
  toBase64Url,
  verifyPqcSessionToken,
} from './pqcAuth.ts';

test('ML-KEM-768 + AES-256-GCM encrypts and decrypts owner password with matching challenge', async () => {
  const kem = generateKemKeypair();
  const challengeB64 = toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const secretPassword = 'minha-senha-super-segura-2026!';

  const encrypted = await encryptPasswordWithPqc(
    secretPassword,
    kem.publicKeyB64,
    challengeB64
  );

  assert.equal(encrypted.kemCipherTextB64.includes(secretPassword), false);
  assert.equal(encrypted.encryptedPayloadB64.includes(secretPassword), false);

  const decrypted = await decryptPasswordWithPqc(encrypted, kem.secretKey, challengeB64);
  assert.equal(decrypted, secretPassword);
});

test('ML-KEM-768 decryption rejects mismatched challenge or wrong KEM secret key', async () => {
  const kemA = generateKemKeypair();
  const kemB = generateKemKeypair();
  const challenge1 = toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const challenge2 = toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));

  const encrypted = await encryptPasswordWithPqc('senha-correta-123', kemA.publicKeyB64, challenge1);

  await assert.rejects(() =>
    decryptPasswordWithPqc(encrypted, kemA.secretKey, challenge2)
  );
  await assert.rejects(() =>
    decryptPasswordWithPqc(encrypted, kemB.secretKey, challenge1)
  );
});

test('ML-DSA-87 signs, verifies, and rejects tampered or expired session tokens', () => {
  const dsa = generateDsaKeypair();
  const now = 1_700_000_000_000;
  const token = signPqcSessionToken(
    {
      sub: 'owner',
      jti: 'session-123',
      iat: now,
      exp: now + 60_000,
      alg: 'ML-DSA-87',
    },
    dsa.secretKey
  );

  const verified = verifyPqcSessionToken(token, dsa.publicKey, now + 10_000);
  assert.ok(verified);
  assert.equal(verified.jti, 'session-123');
  assert.equal(verified.alg, 'ML-DSA-87');

  assert.equal(verifyPqcSessionToken(token, dsa.publicKey, now + 65_000), null);

  const [header, payload, sig] = token.split('.');
  const tamperedToken = `${header}.${payload.slice(0, -2)}AA.${sig}`;
  assert.equal(verifyPqcSessionToken(tamperedToken, dsa.publicKey, now + 10_000), null);
});
