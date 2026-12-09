import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  encryptNullable,
  decryptNullable,
  parseEncryptionKey,
} from '../src/crypto/encryption.js';

describe('AES-256-GCM Credential Encryption', () => {
  const validHexKey = randomBytes(32).toString('hex');
  const validBase64Key = randomBytes(32).toString('base64');

  it('parses 64-char hex and 32-byte base64 keys', () => {
    expect(parseEncryptionKey(validHexKey)).toHaveLength(32);
    expect(parseEncryptionKey(validBase64Key)).toHaveLength(32);
  });

  it('rejects invalid key lengths or empty keys', () => {
    expect(() => parseEncryptionKey('')).toThrow();
    expect(() => parseEncryptionKey('too-short')).toThrow();
    expect(() => parseEncryptionKey('zz'.repeat(32))).toThrow();
  });

  it('encrypts and decrypts SMTP passwords and OAuth tokens accurately', () => {
    const secret = 's3cr3t-smtp-p@ssw0rd!🔐';
    const encrypted = encryptSecret(secret, validHexKey);

    expect(encrypted).not.toContain(secret);
    expect(encrypted.split(':')).toHaveLength(3);

    const decrypted = decryptSecret(encrypted, validHexKey);
    expect(decrypted).toBe(secret);
  });

  it('produces unique ciphertexts for identical plaintexts (random IV)', () => {
    const secret = 'identical-password';
    const c1 = encryptSecret(secret, validHexKey);
    const c2 = encryptSecret(secret, validHexKey);
    expect(c1).not.toBe(c2);
    expect(decryptSecret(c1, validHexKey)).toBe(secret);
    expect(decryptSecret(c2, validHexKey)).toBe(secret);
  });

  it('detects tampering with ciphertext or authTag', () => {
    const encrypted = encryptSecret('top-secret-token', validHexKey);
    const [iv, authTag, ciphertext] = encrypted.split(':');
    const tamperedCiphertext =
      ciphertext.slice(0, -2) + (ciphertext.endsWith('AA') ? 'BB' : 'AA');

    expect(() =>
      decryptSecret(`${iv}:${authTag}:${tamperedCiphertext}`, validHexKey),
    ).toThrow();
  });

  it('fails decryption with a different key', () => {
    const otherKey = randomBytes(32).toString('hex');
    const encrypted = encryptSecret('my-oauth-refresh-token', validHexKey);
    expect(() => decryptSecret(encrypted, otherKey)).toThrow();
  });

  it('handles nullable secrets safely', () => {
    expect(encryptNullable(null, validHexKey)).toBeNull();
    expect(encryptNullable(undefined, validHexKey)).toBeNull();
    expect(decryptNullable(null, validHexKey)).toBeNull();

    const enc = encryptNullable('optional-pass', validHexKey);
    expect(enc).not.toBeNull();
    expect(decryptNullable(enc, validHexKey)).toBe('optional-pass');
  });
});
