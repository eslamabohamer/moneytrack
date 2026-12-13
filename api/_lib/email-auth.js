/**
 * Email verification + password reset (production-shaped, provider-optional).
 *
 * Tokens:
 *  - 32 random bytes (base64url) are emailed to the user; only their
 *    SHA-256 hash is stored (`moneytrack.auth_tokens`), so a database leak
 *    does not leak usable links.
 *  - Single-use and expiring: verification links live 24h, reset links 1h.
 *    Consuming is one atomic UPDATE, so a token cannot be replayed even
 *    under concurrent requests. Issuing a new token invalidates every
 *    previous unused token for the same user + purpose.
 *  - A successful password reset bumps `users.token_version`, which
 *    revokes every existing session JWT for that account (see auth.js /
 *    handler.js requireUser), and marks the email verified — following
 *    the reset link proves mailbox ownership.
 *
 * Mail:
 *  - Sent through the Resend HTTP API only when both RESEND_API_KEY and
 *    MAIL_FROM are configured. Otherwise (or if the provider call fails)
 *    the message is written to `moneytrack.email_outbox` with an honest
 *    status (`queued-no-provider` / `failed-provider-error`) instead of
 *    pretending it was sent. Nothing here logs a token or a link.
 *  - Links are built from APP_URL when set, else from the request origin
 *    the handler passes in.
 *
 * Every function takes a `db` with a pg-style `query(text, params)` so the
 * logic is unit-testable against an in-memory fake (no live database).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from './auth.js';

export const TOKEN_TTL_MS = {
  verify: 24 * 60 * 60 * 1000, // 24 hours
  reset: 60 * 60 * 1000, // 1 hour
};

export const RESET_REQUEST_MESSAGE =
  'If an account exists for that email, a password reset link is on its way.';

/* ---------------- tokens ---------------- */

/** Raw token for the emailed link: 32 bytes of CSPRNG entropy. */
export function generateToken() {
  return randomBytes(32).toString('base64url');
}

/** What is stored at rest: SHA-256 hex of the raw token, never the token. */
export function hashToken(rawToken) {
  return createHash('sha256').update(String(rawToken)).digest('hex');
}

const plausibleToken = (raw) =>
  typeof raw === 'string' && raw.length >= 32 && raw.length <= 128 && /^[A-Za-z0-9_-]+$/.test(raw);

/**
 * Issue a token for (user, purpose), invalidating previous unused ones.
 * Returns the raw token (for the email link) — it is never stored.
 */
export async function issueToken(db, userId, purpose, now = new Date()) {
  const raw = generateToken();
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS[purpose]);
  await db.query(
    `UPDATE moneytrack.auth_tokens SET used_at = $3
      WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [userId, purpose, now],
  );
  await db.query(
    `INSERT INTO moneytrack.auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), userId, purpose, hashToken(raw), expiresAt, now],
  );
  return raw;
}

/**
 * Atomically consume a token: succeeds exactly once, only before expiry.
 * Returns the owning user id, or null for unknown/expired/used tokens
 * (indistinguishable on purpose).
 */
export async function consumeToken(db, purpose, rawToken, now = new Date()) {
  if (!plausibleToken(rawToken)) return null;
  const consumed = await db.query(
    `UPDATE moneytrack.auth_tokens SET used_at = $3
      WHERE token_hash = $1 AND purpose = $2
        AND used_at IS NULL AND expires_at > $3
      RETURNING user_id`,
    [hashToken(rawToken), purpose, now],
  );
  return consumed.rowCount === 1 ? consumed.rows[0].user_id : null;
}

/* ---------------- mailer ---------------- */

export function mailProviderConfigured(env = process.env) {
  return Boolean(env.RESEND_API_KEY && env.MAIL_FROM);
}

/** Base URL for emailed links: APP_URL wins, then the request origin. */
export function appBaseUrl(env = process.env, requestOrigin = '') {
  const configured = typeof env.APP_URL === 'string' ? env.APP_URL.trim() : '';
  const base = configured || requestOrigin || '';
  return base.replace(/\/+$/, '');
}

export function authLink(purpose, rawToken, env = process.env, requestOrigin = '') {
  const param = purpose === 'verify' ? 'verify_token' : 'reset_token';
  return `${appBaseUrl(env, requestOrigin)}/?${param}=${encodeURIComponent(rawToken)}`;
}

/** Bilingual (Arabic + English) message for either purpose. */
export function buildAuthEmail(purpose, link) {
  if (purpose === 'verify') {
    return {
      subject: 'MoneyTrack — تأكيد البريد الإلكتروني / Verify your email',
      text: [
        'أهلًا بيك في MoneyTrack،',
        'اضغط على الرابط ده عشان تأكّد بريدك الإلكتروني (الرابط صالح لمدة 24 ساعة ويُستخدم مرة واحدة):',
        link,
        'لو ماعملتش حساب عندنا، تجاهل الرسالة دي.',
        '',
        'Welcome to MoneyTrack,',
        'Open this link to verify your email address (valid for 24 hours, single use):',
        link,
        'If you did not create an account, you can ignore this message.',
      ].join('\n'),
    };
  }
  return {
    subject: 'MoneyTrack — إعادة تعيين كلمة المرور / Reset your password',
    text: [
      'وصلنا طلب لإعادة تعيين كلمة مرور حسابك في MoneyTrack.',
      'اضغط على الرابط ده عشان تختار كلمة مرور جديدة (الرابط صالح لمدة ساعة واحدة ويُستخدم مرة واحدة، وكل جلساتك الحالية هتتسجّل خروجها):',
      link,
      'لو مطلبتش ده، تجاهل الرسالة وكلمة مرورك هتفضل زي ما هي.',
      '',
      'We received a request to reset your MoneyTrack password.',
      'Open this link to choose a new password (valid for 1 hour, single use; all current sessions will be signed out):',
      link,
      'If you did not request this, ignore this message and your password stays unchanged.',
    ].join('\n'),
  };
}

/**
 * Deliver one message. Sends via Resend only when configured; otherwise
 * queues it in email_outbox. Never claims success it did not achieve and
 * never logs the body/link. Returns { status } where status is one of
 * 'sent' | 'queued-no-provider' | 'failed-provider-error'.
 */
export async function sendMail(db, { to, subject, text }, opts = {}) {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const logger = opts.logger ?? console;

  const queue = async (status) => {
    await db.query(
      `INSERT INTO moneytrack.email_outbox (id, to_email, subject, body, status)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), to, subject, text, status],
    );
    logger.log(`[moneytrack] mail ${status}`);
    return { status };
  };

  if (!mailProviderConfigured(env)) return queue('queued-no-provider');

  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
    });
    if (!response.ok) throw new Error(`Resend responded ${response.status}`);
    logger.log('[moneytrack] mail sent');
    return { status: 'sent' };
  } catch {
    // Provider trouble must not lose the message or break the request:
    // keep it in the outbox with an honest status for later delivery.
    return queue('failed-provider-error');
  }
}

/** Issue a fresh token and email its link. Returns { mailStatus }. */
export async function issueAndSend(db, user, purpose, opts = {}) {
  const raw = await issueToken(db, user.id, purpose, opts.now ?? new Date());
  const link = authLink(purpose, raw, opts.env ?? process.env, opts.requestOrigin ?? '');
  const { subject, text } = buildAuthEmail(purpose, link);
  const { status } = await sendMail(db, { to: user.email, subject, text }, opts);
  return { mailStatus: status };
}

/* ---------------- flows ---------------- */

/**
 * Enumeration-safe reset request: the caller always gets the same result
 * whether or not the email is registered. Mail/token work only happens
 * for a real account, and its outcome is never reported back.
 */
export async function requestPasswordReset(db, email, opts = {}) {
  const found = await db.query(
    'SELECT id, email, name FROM moneytrack.users WHERE email = $1',
    [email],
  );
  if (found.rowCount === 1) {
    try {
      await issueAndSend(db, found.rows[0], 'reset', opts);
    } catch (err) {
      // Still enumeration-safe: log the failure class, not the address/token.
      (opts.logger ?? console).error('[moneytrack] password reset mail failed:', err?.message ?? 'unknown');
    }
  }
  return { ok: true, message: RESET_REQUEST_MESSAGE };
}

/**
 * Consume a reset token and set the new password. Revokes all existing
 * sessions (token_version bump) and marks the email verified.
 * Returns true on success, false for an invalid/expired/used token.
 * The caller validates the new password BEFORE calling, so a weak
 * password never burns a valid token.
 */
export async function resetPassword(db, rawToken, newPassword, opts = {}) {
  const now = opts.now ?? new Date();
  const passwordHash = await hashPassword(newPassword);
  const userId = await consumeToken(db, 'reset', rawToken, now);
  if (!userId) return false;
  await db.query(
    `UPDATE moneytrack.users
        SET password_hash = $2,
            token_version = token_version + 1,
            email_verified_at = COALESCE(email_verified_at, $3)
      WHERE id = $1`,
    [userId, passwordHash, now],
  );
  return true;
}

/** Consume a verification token and mark the email verified. */
export async function verifyEmail(db, rawToken, opts = {}) {
  const now = opts.now ?? new Date();
  const userId = await consumeToken(db, 'verify', rawToken, now);
  if (!userId) return false;
  await db.query(
    'UPDATE moneytrack.users SET email_verified_at = COALESCE(email_verified_at, $2) WHERE id = $1',
    [userId, now],
  );
  return true;
}

/**
 * Re-send the verification email for a signed-in user. A no-op (with an
 * honest flag) when the email is already verified.
 */
export async function resendVerification(db, user, opts = {}) {
  if (user.emailVerified) return { alreadyVerified: true, mailStatus: null };
  const { mailStatus } = await issueAndSend(db, user, 'verify', opts);
  return { alreadyVerified: false, mailStatus };
}
