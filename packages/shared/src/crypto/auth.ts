import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export interface JwtPayload {
  sub: string;
  email: string;
  iat: number;
  exp: number;
}

function getJwtSecret(explicitSecret?: string): string {
  const secret = (explicitSecret ?? process.env.JWT_SECRET ?? '').trim();
  if (secret.length < 16) {
    throw new Error('JWT_SECRET must be at least 16 characters.');
  }
  return secret;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function signJwt(
  claims: { sub: string; email: string },
  explicitSecret?: string,
  expiresInSeconds: number = 86400 * 7,
): string {
  const secret = getJwtSecret(explicitSecret);
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      sub: claims.sub,
      email: claims.email,
      iat: now,
      exp: now + expiresInSeconds,
    }),
  ).toString('base64url');

  const signature = createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');

  return `${header}.${payload}.${signature}`;
}

export function verifyJwt(token: string, explicitSecret?: string): JwtPayload {
  const secret = getJwtSecret(explicitSecret);
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT.');
  }

  const [header, payloadB64, sigB64] = parts;
  const expectedSig = createHmac('sha256', secret)
    .update(`${header}.${payloadB64}`)
    .digest();
  const actualSig = Buffer.from(sigB64, 'base64url');

  if (
    expectedSig.length !== actualSig.length ||
    !timingSafeEqual(expectedSig, actualSig)
  ) {
    throw new Error('Invalid JWT signature.');
  }

  const payload = JSON.parse(
    Buffer.from(payloadB64, 'base64url').toString('utf8'),
  ) as JwtPayload;
  const now = Math.floor(Date.now() / 1000);
  if (!payload.sub || typeof payload.exp !== 'number' || payload.exp < now) {
    throw new Error('JWT expired.');
  }

  return payload;
}

export function signUnsubscribeToken(
  email: string,
  campaignId: string,
  explicitSecret?: string,
): string {
  const secret = getJwtSecret(explicitSecret);
  return createHmac('sha256', secret)
    .update(`unsubscribe:${email.toLowerCase()}:${campaignId}`)
    .digest('base64url');
}

export function verifyUnsubscribeToken(
  email: string,
  campaignId: string,
  signature: string,
  explicitSecret?: string,
): boolean {
  try {
    const expected = Buffer.from(
      signUnsubscribeToken(email, campaignId, explicitSecret),
      'utf8',
    );
    const actual = Buffer.from(signature, 'utf8');
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
