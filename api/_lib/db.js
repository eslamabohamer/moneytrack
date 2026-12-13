/**
 * PostgreSQL access for MoneyTrack (Neon on Vercel, or any Postgres).
 *
 * - Connection comes from DATABASE_URL (POSTGRES_URL accepted as fallback,
 *   which is what some Vercel/Neon integrations also set).
 * - Everything lives in its own `moneytrack` schema, so this app can share
 *   a database with other projects without collisions.
 * - The schema is created by an idempotent migration that runs lazily on
 *   the first request of each serverless instance, guarded by a Postgres
 *   advisory lock so concurrent cold starts cannot race each other.
 * - The shared demo account is seeded exactly once: it is inserted with
 *   ON CONFLICT (email) DO NOTHING and its sample data is only written by
 *   the request that actually created the user, inside the same
 *   transaction. Later requests (and visitor edits) never re-seed it;
 *   the demo user can restore the sample data explicitly from the UI.
 */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth.js';
import { DEMO_EMAIL, DEMO_NAME, DEMO_PASSWORD, demoSeedData } from './seed.js';

const { Pool } = pg;

// Dates as YYYY-MM-DD strings, numerics as JS numbers (amounts are EGP with
// 2 decimals — well inside double precision).
pg.types.setTypeParser(1082, (v) => v); // date
pg.types.setTypeParser(1700, (v) => Number.parseFloat(v)); // numeric

export const SCHEMA = 'moneytrack';

export function databaseUrl(env = process.env) {
  return env.DATABASE_URL || env.POSTGRES_URL || null;
}

let pool = null;

export function getPool() {
  const url = databaseUrl();
  if (!url) return null;
  if (!pool) {
    let ssl;
    try {
      const parsed = new URL(url);
      const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
      // Neon URLs normally carry sslmode=require (pg honours it). If a
      // remote URL has no sslmode, still require TLS rather than sending
      // credentials in the clear.
      if (!local && !parsed.searchParams.has('sslmode')) {
        ssl = { rejectUnauthorized: false };
      }
    } catch {
      /* let pg surface the connection error */
    }
    pool = new Pool({
      connectionString: url,
      ssl,
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', (err) => console.error('[moneytrack] pool error:', err.message));
  }
  return pool;
}

const DDL = `
CREATE SCHEMA IF NOT EXISTS moneytrack;

CREATE TABLE IF NOT EXISTS moneytrack.users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Email verification / password reset (added idempotently for existing
-- installs): verified-at timestamp + a session token version that a
-- password reset bumps to revoke every outstanding JWT at once.
ALTER TABLE moneytrack.users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE moneytrack.users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- Single-use auth links: only the SHA-256 hash of each token is stored.
CREATE TABLE IF NOT EXISTS moneytrack.auth_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mail that could not be handed to a provider (none configured, or the
-- provider call failed) is queued here with an honest status instead of
-- being silently dropped or falsely reported as sent.
CREATE TABLE IF NOT EXISTS moneytrack.email_outbox (
  id         TEXT PRIMARY KEY,
  to_email   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS moneytrack.revoked_tokens (
  jti        TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS moneytrack.recurring (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL CHECK (type IN ('income','expense')),
  title      TEXT NOT NULL,
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  category   TEXT NOT NULL,
  frequency  TEXT NOT NULL CHECK (frequency IN ('weekly','monthly')),
  next_date  DATE NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS moneytrack.transactions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('income','expense')),
  title        TEXT NOT NULL,
  amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  category     TEXT NOT NULL,
  date         DATE NOT NULL,
  note         TEXT,
  recurring_id TEXT REFERENCES moneytrack.recurring(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS moneytrack.budgets (
  id       TEXT PRIMARY KEY,
  user_id  TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  "limit"  NUMERIC(14,2) NOT NULL CHECK ("limit" > 0),
  UNIQUE (user_id, category)
);

CREATE TABLE IF NOT EXISTS moneytrack.goals (
  id       TEXT PRIMARY KEY,
  user_id  TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  title    TEXT NOT NULL,
  target   NUMERIC(14,2) NOT NULL CHECK (target > 0),
  saved    NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (saved >= 0),
  deadline DATE NOT NULL,
  color    TEXT NOT NULL DEFAULT '#0c7a55'
);

CREATE TABLE IF NOT EXISTS moneytrack.accounts (
  id      TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES moneytrack.users(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('asset','liability')),
  balance NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (balance >= 0)
);

CREATE INDEX IF NOT EXISTS idx_mt_tx_user_date ON moneytrack.transactions (user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_mt_budgets_user ON moneytrack.budgets (user_id);
CREATE INDEX IF NOT EXISTS idx_mt_goals_user ON moneytrack.goals (user_id);
CREATE INDEX IF NOT EXISTS idx_mt_recurring_user ON moneytrack.recurring (user_id);
CREATE INDEX IF NOT EXISTS idx_mt_accounts_user ON moneytrack.accounts (user_id);
CREATE INDEX IF NOT EXISTS idx_mt_auth_tokens_user ON moneytrack.auth_tokens (user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_mt_email_outbox_created ON moneytrack.email_outbox (created_at);
`;

/** Insert one user's full finance state (used for the demo seed / reset). */
export async function insertState(client, userId, state) {
  for (const r of state.recurring) {
    await client.query(
      `INSERT INTO moneytrack.recurring (id, user_id, type, title, amount, category, frequency, next_date, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [r.id, userId, r.type, r.title, r.amount, r.category, r.frequency, r.nextDate, r.active],
    );
  }
  for (const tx of state.transactions) {
    await client.query(
      `INSERT INTO moneytrack.transactions (id, user_id, type, title, amount, category, date, note, recurring_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [tx.id, userId, tx.type, tx.title, tx.amount, tx.category, tx.date, tx.note ?? null, tx.recurringId ?? null],
    );
  }
  for (const b of state.budgets) {
    await client.query(
      'INSERT INTO moneytrack.budgets (id, user_id, category, "limit") VALUES ($1,$2,$3,$4)',
      [b.id, userId, b.category, b.limit],
    );
  }
  for (const g of state.goals) {
    await client.query(
      'INSERT INTO moneytrack.goals (id, user_id, title, target, saved, deadline, color) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [g.id, userId, g.title, g.target, g.saved, g.deadline, g.color],
    );
  }
  for (const a of state.accounts) {
    await client.query(
      'INSERT INTO moneytrack.accounts (id, user_id, name, kind, balance) VALUES ($1,$2,$3,$4,$5)',
      [a.id, userId, a.name, a.kind, a.balance],
    );
  }
}

let demoHashPromise = null;
const demoPasswordHash = () => {
  if (!demoHashPromise) demoHashPromise = hashPassword(DEMO_PASSWORD);
  return demoHashPromise;
};

let readyPromise = null;

/**
 * Ensure schema + demo seed exist. Resolves to the pool, or null when no
 * DATABASE_URL is configured. A failed attempt is not cached, so the next
 * request retries (e.g. after the database is linked and redeployed).
 */
export function ensureReady() {
  const p = getPool();
  if (!p) return Promise.resolve(null);
  if (!readyPromise) {
    readyPromise = (async () => {
      const client = await p.connect();
      try {
        await client.query('BEGIN');
        // Serialize concurrent cold-start migrations across instances.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('moneytrack-migrate-v1'))");
        await client.query(DDL);
        const inserted = await client.query(
          `INSERT INTO moneytrack.users (id, email, name, password_hash, email_verified_at)
           VALUES ($1,$2,$3,$4,now())
           ON CONFLICT (email) DO NOTHING
           RETURNING id`,
          [randomUUID(), DEMO_EMAIL, DEMO_NAME, await demoPasswordHash()],
        );
        // The seeded demo account counts as verified (also when it was
        // created before email verification existed).
        await client.query(
          'UPDATE moneytrack.users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE email = $1',
          [DEMO_EMAIL],
        );
        if (inserted.rowCount === 1) {
          await insertState(client, inserted.rows[0].id, demoSeedData());
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      return p;
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

/** Run `fn(client)` inside a transaction on a pooled client. */
export async function withTransaction(fn) {
  const p = await ensureReady();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
