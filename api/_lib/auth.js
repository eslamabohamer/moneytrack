/**
 * Server-side authentication primitives — no external dependencies.
 *
 * Passwords: scrypt (node:crypto) with a per-user random salt; the stored
 * string carries its own parameters: scrypt$N$r$p$salt$hash (base64url).
 *
 * Sessions: HS256 JWTs signed with, in order of preference:
 *   1. JWT_SECRET (or AUTH_SECRET) from the environment — set this in prod.
 *   2. A key derived from DATABASE_URL, so a production deploy that only
 *      has the database linked still never signs with a public value.
 *      (Rotating the database password then invalidates sessions.)
 *   3. A clearly-labelled development fallback, only reachable when neither
 *      of the above exists (i.e. no database configured either).
 */
import { createHmac, createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

/* ---------------- password hashing ---------------- */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  });
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64url'),
    Buffer.from(hash).toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64url');
    const expected = Buffer.from(hashB64, 'base64url');
    const actual = Buffer.from(
      await scryptAsync(password, salt, expected.length, {
        N: Number(n),
        r: Number(r),
        p: Number(p),
      }),
    );
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ---------------- JWT (HS256) ---------------- */

const DEV_FALLBACK_SECRET = 'moneytrack-dev-only-secret-do-not-use-in-production';

export function jwtSecretInfo(env = process.env) {
  if (env.JWT_SECRET) return { secret: env.JWT_SECRET, source: 'env' };
  if (env.AUTH_SECRET) return { secret: env.AUTH_SECRET, source: 'env' };
  const dbUrl = env.DATABASE_URL || env.POSTGRES_URL;
  if (dbUrl) {
    return {
      secret: createHash('sha256').update(`moneytrack-jwt:${dbUrl}`).digest('hex'),
      source: 'derived-from-database-url',
    };
  }
  return { secret: DEV_FALLBACK_SECRET, source: 'dev-fallback' };
}

const b64url = (input) => Buffer.from(input).toString('base64url');

function sign(data, secret) {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function signToken(user, env = process.env) {
  const { secret } = jwtSecretInfo(env);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      iss: 'moneytrack',
      sub: user.id,
      // Session generation: a password reset bumps users.token_version,
      // which revokes every JWT minted with an older tv at once.
      tv: user.tokenVersion ?? user.token_version ?? 0,
      email: user.email,
      name: user.name,
      jti: randomUUID(),
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
    }),
  );
  const signature = sign(`${header}.${payload}`, secret);
  return `${header}.${payload}.${signature}`;
}

/** Returns the payload when the signature and expiry check out, else null. */
export function verifyToken(token, env = process.env) {
  try {
    const [header, payload, signature] = String(token).split('.');
    if (!header || !payload || !signature) return null;
    const { secret } = jwtSecretInfo(env);
    const expected = Buffer.from(sign(`${header}.${payload}`, secret));
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (claims.iss !== 'moneytrack' || !claims.sub || !claims.jti) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}
