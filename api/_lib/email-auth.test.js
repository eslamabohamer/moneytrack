/**
 * Email verification + password reset tests.
 *
 * No live database: the service functions take a pg-style `query()` and
 * these tests drive them against an in-memory fake that mirrors the SQL
 * semantics (atomic single-use consume, expiry, invalidation on re-issue,
 * token_version bump, outbox queueing). The real-Postgres integration
 * path is scripts/test-api.mjs.
 */
import { describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from './auth.js';
import {
  RESET_REQUEST_MESSAGE,
  TOKEN_TTL_MS,
  appBaseUrl,
  authLink,
  buildAuthEmail,
  consumeToken,
  generateToken,
  hashToken,
  issueAndSend,
  issueToken,
  mailProviderConfigured,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  sendMail,
  verifyEmail,
} from './email-auth.js';

const silent = { log: vi.fn(), error: vi.fn() };
const noProviderEnv = {}; // no RESEND_API_KEY / MAIL_FROM

/** In-memory stand-in for the moneytrack schema tables these flows touch. */
function fakeDb(users = []) {
  const db = {
    users: users.map((u) => ({
      email_verified_at: null,
      token_version: 0,
      password_hash: 'unset',
      ...u,
    })),
    tokens: [],
    outbox: [],
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SELECT id, email, name FROM moneytrack.users WHERE email')) {
        const rows = db.users.filter((u) => u.email === params[0]);
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('UPDATE moneytrack.auth_tokens SET used_at') && q.includes('user_id = $1')) {
        // Invalidate previous unused tokens for (user, purpose).
        let rowCount = 0;
        for (const t of db.tokens) {
          if (t.user_id === params[0] && t.purpose === params[1] && !t.used_at) {
            t.used_at = params[2];
            rowCount += 1;
          }
        }
        return { rows: [], rowCount };
      }
      if (q.startsWith('INSERT INTO moneytrack.auth_tokens')) {
        db.tokens.push({
          id: params[0],
          user_id: params[1],
          purpose: params[2],
          token_hash: params[3],
          expires_at: params[4],
          created_at: params[5],
          used_at: null,
        });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('UPDATE moneytrack.auth_tokens SET used_at') && q.includes('token_hash = $1')) {
        // Atomic consume: unused + unexpired only, exactly once.
        const t = db.tokens.find(
          (x) =>
            x.token_hash === params[0] &&
            x.purpose === params[1] &&
            !x.used_at &&
            x.expires_at > params[2],
        );
        if (!t) return { rows: [], rowCount: 0 };
        t.used_at = params[2];
        return { rows: [{ user_id: t.user_id }], rowCount: 1 };
      }
      if (q.startsWith('UPDATE moneytrack.users SET password_hash')) {
        const u = db.users.find((x) => x.id === params[0]);
        u.password_hash = params[1];
        u.token_version += 1;
        u.email_verified_at = u.email_verified_at ?? params[2];
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('UPDATE moneytrack.users SET email_verified_at')) {
        const u = db.users.find((x) => x.id === params[0]);
        u.email_verified_at = u.email_verified_at ?? params[1];
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('INSERT INTO moneytrack.email_outbox')) {
        db.outbox.push({
          id: params[0],
          to_email: params[1],
          subject: params[2],
          body: params[3],
          status: params[4],
        });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`fakeDb: unhandled SQL: ${q}`);
    },
  };
  return db;
}

const alice = { id: 'u1', email: 'alice@test.app', name: 'Alice' };
const linkToken = (body, param) => new URL(body.match(/https?:\/\/\S+/)[0]).searchParams.get(param);

describe('token generation & hashing', () => {
  it('generates >=32 bytes of entropy, unique per token', () => {
    const a = generateToken();
    const b = generateToken();
    expect(Buffer.from(a, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect(a).not.toBe(b);
  });

  it('stores only the SHA-256 hash, never the raw token', async () => {
    const db = fakeDb([alice]);
    const raw = await issueToken(db, alice.id, 'reset');
    expect(db.tokens).toHaveLength(1);
    expect(db.tokens[0].token_hash).toBe(hashToken(raw));
    expect(db.tokens[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(db.tokens)).not.toContain(raw);
  });

  it('sets 24h verify / 1h reset expiry', async () => {
    const db = fakeDb([alice]);
    const now = new Date('2026-12-13T10:00:00Z');
    await issueToken(db, alice.id, 'verify', now);
    await issueToken(db, alice.id, 'reset', now);
    const [verify, reset] = db.tokens;
    expect(verify.expires_at - now).toBe(TOKEN_TTL_MS.verify);
    expect(TOKEN_TTL_MS.verify).toBe(24 * 60 * 60 * 1000);
    expect(reset.expires_at - now).toBe(TOKEN_TTL_MS.reset);
    expect(TOKEN_TTL_MS.reset).toBe(60 * 60 * 1000);
  });
});

describe('consume: single-use, expiry, purpose, invalidation', () => {
  it('consumes exactly once', async () => {
    const db = fakeDb([alice]);
    const raw = await issueToken(db, alice.id, 'verify');
    expect(await consumeToken(db, 'verify', raw)).toBe(alice.id);
    expect(await consumeToken(db, 'verify', raw)).toBeNull();
  });

  it('rejects expired tokens', async () => {
    const db = fakeDb([alice]);
    const issued = new Date('2026-12-13T10:00:00Z');
    const raw = await issueToken(db, alice.id, 'reset', issued);
    const afterExpiry = new Date(issued.getTime() + TOKEN_TTL_MS.reset + 1000);
    expect(await consumeToken(db, 'reset', raw, afterExpiry)).toBeNull();
    const justInTime = new Date(issued.getTime() + TOKEN_TTL_MS.reset - 1000);
    expect(await consumeToken(db, 'reset', raw, justInTime)).toBe(alice.id);
  });

  it('rejects a token used for the wrong purpose and garbage input', async () => {
    const db = fakeDb([alice]);
    const raw = await issueToken(db, alice.id, 'verify');
    expect(await consumeToken(db, 'reset', raw)).toBeNull();
    expect(await consumeToken(db, 'verify', 'not-a-token')).toBeNull();
    expect(await consumeToken(db, 'verify', '')).toBeNull();
    expect(await consumeToken(db, 'verify', undefined)).toBeNull();
    // The real token still works afterwards.
    expect(await consumeToken(db, 'verify', raw)).toBe(alice.id);
  });

  it('issuing a new token invalidates previous unused ones of that purpose', async () => {
    const db = fakeDb([alice]);
    const first = await issueToken(db, alice.id, 'reset');
    const verify = await issueToken(db, alice.id, 'verify');
    const second = await issueToken(db, alice.id, 'reset');
    expect(await consumeToken(db, 'reset', first)).toBeNull();
    expect(await consumeToken(db, 'reset', second)).toBe(alice.id);
    // Other purpose untouched.
    expect(await consumeToken(db, 'verify', verify)).toBe(alice.id);
  });
});

describe('verify email flow', () => {
  it('marks the user verified; replay fails', async () => {
    const db = fakeDb([alice]);
    const raw = await issueToken(db, alice.id, 'verify');
    expect(db.users[0].email_verified_at).toBeNull();
    expect(await verifyEmail(db, raw)).toBe(true);
    expect(db.users[0].email_verified_at).toBeInstanceOf(Date);
    expect(await verifyEmail(db, raw)).toBe(false);
  });

  it('resend is a no-op once verified, and re-issues while unverified', async () => {
    const db = fakeDb([alice]);
    const first = await resendVerification(db, { ...alice, emailVerified: false }, {
      env: noProviderEnv,
      logger: silent,
      requestOrigin: 'https://moneytrack.example',
    });
    expect(first).toEqual({ alreadyVerified: false, mailStatus: 'queued-no-provider' });
    expect(db.outbox).toHaveLength(1);

    const again = await resendVerification(db, { ...alice, emailVerified: true }, {
      env: noProviderEnv,
      logger: silent,
    });
    expect(again).toEqual({ alreadyVerified: true, mailStatus: null });
    expect(db.outbox).toHaveLength(1);
  });
});

describe('password reset flow', () => {
  it('changes the password, revokes sessions (token_version), verifies email', async () => {
    const db = fakeDb([{ ...alice, password_hash: await hashPassword('OldPass123') }]);
    const raw = await issueToken(db, alice.id, 'reset');
    expect(await resetPassword(db, raw, 'NewPass456')).toBe(true);
    expect(await verifyPassword('NewPass456', db.users[0].password_hash)).toBe(true);
    expect(await verifyPassword('OldPass123', db.users[0].password_hash)).toBe(false);
    expect(db.users[0].token_version).toBe(1);
    expect(db.users[0].email_verified_at).toBeInstanceOf(Date);
    // Single use: the same link cannot reset again.
    expect(await resetPassword(db, raw, 'ThirdPass789')).toBe(false);
    expect(await verifyPassword('NewPass456', db.users[0].password_hash)).toBe(true);
  });

  it('request is enumeration-safe: same response, mail only for real accounts', async () => {
    const db = fakeDb([alice]);
    const opts = { env: noProviderEnv, logger: silent, requestOrigin: 'https://moneytrack.example' };
    const known = await requestPasswordReset(db, alice.email, opts);
    const unknown = await requestPasswordReset(db, 'nobody@test.app', opts);
    expect(known).toEqual(unknown);
    expect(known).toEqual({ ok: true, message: RESET_REQUEST_MESSAGE });
    // Exactly one message queued — for the real account only.
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0].to_email).toBe(alice.email);
    expect(db.outbox[0].status).toBe('queued-no-provider');
    // The queued link carries a working reset token.
    const raw = linkToken(db.outbox[0].body, 'reset_token');
    expect(raw).toBeTruthy();
    expect(await resetPassword(db, raw, 'BrandNew123')).toBe(true);
  });
});

describe('mailer', () => {
  it('queues to email_outbox with honest status when no provider is configured', async () => {
    const db = fakeDb([alice]);
    const { mailStatus } = await issueAndSend(db, alice, 'verify', {
      env: noProviderEnv,
      logger: silent,
      requestOrigin: 'https://moneytrack.example',
    });
    expect(mailStatus).toBe('queued-no-provider');
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ to_email: alice.email, status: 'queued-no-provider' });
    expect(db.outbox[0].body).toContain('?verify_token=');
    // And that queued link actually verifies.
    expect(await verifyEmail(db, linkToken(db.outbox[0].body, 'verify_token'))).toBe(true);
  });

  it('requires BOTH Resend key and sender before claiming a provider', () => {
    expect(mailProviderConfigured({})).toBe(false);
    expect(mailProviderConfigured({ RESEND_API_KEY: 'x' })).toBe(false);
    expect(mailProviderConfigured({ MAIL_FROM: 'a@b.app' })).toBe(false);
    expect(mailProviderConfigured({ RESEND_API_KEY: 'x', MAIL_FROM: 'a@b.app' })).toBe(true);
  });

  it('sends via Resend when configured (and does not queue)', async () => {
    const db = fakeDb([alice]);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200 }));
    const result = await sendMail(
      db,
      { to: alice.email, subject: 's', text: 'body' },
      { env: { RESEND_API_KEY: 'test-key', MAIL_FROM: 'MoneyTrack <no-reply@test.app>' }, fetchImpl, logger: silent },
    );
    expect(result).toEqual({ status: 'sent' });
    expect(db.outbox).toHaveLength(0);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(init.body)).toMatchObject({ to: [alice.email], subject: 's', text: 'body' });
  });

  it('queues with failed-provider-error when Resend rejects', async () => {
    const db = fakeDb([alice]);
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 422 }));
    const result = await sendMail(
      db,
      { to: alice.email, subject: 's', text: 'body' },
      { env: { RESEND_API_KEY: 'test-key', MAIL_FROM: 'a@b.app' }, fetchImpl, logger: silent },
    );
    expect(result).toEqual({ status: 'failed-provider-error' });
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0].status).toBe('failed-provider-error');
  });

  it('never logs the token/link', async () => {
    const db = fakeDb([alice]);
    const logger = { log: vi.fn(), error: vi.fn() };
    await issueAndSend(db, alice, 'reset', {
      env: noProviderEnv,
      logger,
      requestOrigin: 'https://moneytrack.example',
    });
    const logged = [...logger.log.mock.calls, ...logger.error.mock.calls].flat().join(' ');
    expect(logged).not.toContain('reset_token');
    expect(logged).not.toContain(linkToken(db.outbox[0].body, 'reset_token'));
  });
});

describe('links & message copy', () => {
  it('APP_URL wins over request origin; trailing slash trimmed', () => {
    expect(appBaseUrl({ APP_URL: 'https://app.example/' }, 'https://other.example')).toBe(
      'https://app.example',
    );
    expect(appBaseUrl({}, 'https://req.example')).toBe('https://req.example');
    expect(authLink('verify', 'tok en', { APP_URL: 'https://app.example' })).toBe(
      'https://app.example/?verify_token=tok%20en',
    );
    expect(authLink('reset', 'abc', {}, 'https://req.example')).toBe(
      'https://req.example/?reset_token=abc',
    );
  });

  it('emails are bilingual and state the expiry', () => {
    const verify = buildAuthEmail('verify', 'https://x/?verify_token=t');
    expect(verify.text).toContain('24 ساعة');
    expect(verify.text).toContain('24 hours');
    const reset = buildAuthEmail('reset', 'https://x/?reset_token=t');
    expect(reset.text).toContain('ساعة واحدة');
    expect(reset.text).toContain('1 hour');
  });
});
