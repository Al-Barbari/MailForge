import { describe, it, expect } from 'vitest';
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../src/crypto/auth.js';
import { isBlockedIp, validateExternalMailHost } from '../src/security/ssrf.js';

describe('Auth, JWT, Unsubscribe HMAC & SSRF Guard', () => {
  const jwtSecret = 'test-super-secret-key-at-least-32-chars';

  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('MyStr0ngP@ss!');
    expect(verifyPassword('MyStr0ngP@ss!', hash)).toBe(true);
    expect(verifyPassword('wrong-pass', hash)).toBe(false);
  });

  it('signs and verifies HS256 JWTs and rejects tampered/expired tokens', () => {
    const token = signJwt({ sub: 'usr_1', email: 'a@b.com' }, jwtSecret, 3600);
    const payload = verifyJwt(token, jwtSecret);
    expect(payload.sub).toBe('usr_1');
    expect(payload.email).toBe('a@b.com');

    expect(() => verifyJwt(token + 'x', jwtSecret)).toThrow();
    const expired = signJwt({ sub: 'usr_1', email: 'a@b.com' }, jwtSecret, -10);
    expect(() => verifyJwt(expired, jwtSecret)).toThrow();
  });

  it('signs and verifies HMAC-SHA256 unsubscribe tokens', () => {
    const sig = signUnsubscribeToken('lead@acme.com', 'camp_1', jwtSecret);
    expect(verifyUnsubscribeToken('lead@acme.com', 'camp_1', sig, jwtSecret)).toBe(true);
    expect(verifyUnsubscribeToken('other@acme.com', 'camp_1', sig, jwtSecret)).toBe(false);
    expect(verifyUnsubscribeToken('lead@acme.com', 'camp_2', sig, jwtSecret)).toBe(false);
  });

  it('blocks loopback, RFC1918 private, link-local, and internal Docker hosts (SSRF)', async () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('10.0.0.5')).toBe(true);
    expect(isBlockedIp('172.16.0.1')).toBe(true);
    expect(isBlockedIp('192.168.1.10')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('8.8.8.8')).toBe(false);

    await expect(validateExternalMailHost('localhost')).rejects.toThrow();
    await expect(validateExternalMailHost('redis')).rejects.toThrow();
    await expect(validateExternalMailHost('169.254.169.254')).rejects.toThrow();
    await expect(
      validateExternalMailHost('evil.example', async () => ['127.0.0.1']),
    ).rejects.toThrow();
    await expect(
      validateExternalMailHost('smtp.gmail.com', async () => ['142.250.10.108']),
    ).resolves.toBeUndefined();
  });
});
