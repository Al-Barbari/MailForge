import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // 96-bit NIST recommended IV for GCM
const AUTH_TAG_LENGTH_BYTES = 16; // 128-bit authentication tag
const KEY_LENGTH_BYTES = 32; // 256-bit AES key

/**
 * Parses and validates a 32-byte AES-256-GCM encryption key from hex (64 chars) or base64.
 * Falls back to `process.env.ENCRYPTION_KEY` when no explicit key is supplied.
 */
export function parseEncryptionKey(rawKey?: string): Buffer {
  const keyInput = (rawKey ?? process.env.ENCRYPTION_KEY ?? '').trim();
  if (!keyInput) {
    throw new Error('ENCRYPTION_KEY is required and cannot be empty.');
  }

  let keyBuffer: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(keyInput)) {
    keyBuffer = Buffer.from(keyInput, 'hex');
  } else {
    keyBuffer = Buffer.from(keyInput, 'base64');
  }

  if (keyBuffer.length !== KEY_LENGTH_BYTES) {
    throw new Error(
      `ENCRYPTION_KEY must decode to exactly ${KEY_LENGTH_BYTES} bytes (got ${keyBuffer.length}).`,
    );
  }

  return keyBuffer;
}

/**
 * Encrypts a plaintext secret using AES-256-GCM.
 * Returns `iv:authTag:ciphertext` in base64url encoding.
 */
export function encryptSecret(plaintext: string, rawKey?: string): string {
  const key = parseEncryptionKey(rawKey);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Decrypts a payload produced by `encryptSecret` (`iv:authTag:ciphertext`).
 * Throws if the payload is malformed, tampered with, or encrypted with a different key.
 */
export function decryptSecret(payload: string, rawKey?: string): string {
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted secret format. Expected iv:authTag:ciphertext.');
  }

  const [ivB64, authTagB64, ciphertextB64] = parts;
  const key = parseEncryptionKey(rawKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(authTagB64, 'base64url');
  const ciphertext = Buffer.from(ciphertextB64, 'base64url');

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new Error(`Invalid IV length: expected ${IV_LENGTH_BYTES} bytes.`);
  }
  if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error(`Invalid authTag length: expected ${AUTH_TAG_LENGTH_BYTES} bytes.`);
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function encryptNullable(
  plaintext: string | null | undefined,
  rawKey?: string,
): string | null {
  if (plaintext === null || plaintext === undefined || plaintext === '') {
    return null;
  }
  return encryptSecret(plaintext, rawKey);
}

export function decryptNullable(
  payload: string | null | undefined,
  rawKey?: string,
): string | null {
  if (payload === null || payload === undefined || payload === '') {
    return null;
  }
  return decryptSecret(payload, rawKey);
}
