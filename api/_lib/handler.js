/**
 * MoneyTrack API router — every /api/* function delegates here.
 *
 * Real product behaviour:
 *  - Accounts are real: register / login / logout against PostgreSQL,
 *    scrypt-hashed passwords, signed JWT sessions, logout revokes the
 *    token server-side.
 *  - Every query is scoped by the authenticated user's id, so a user can
 *    only ever read or modify their own rows. Touching another user's id
 *    returns 404 (no existence leak).
 *  - The shared demo account (see seed.js) is just a normal user whose
 *    sample data was seeded once; it can restore that sample data, and
 *    nobody should store real finances in it.
 */
import { randomUUID } from 'node:crypto';
import { hashPassword, jwtSecretInfo, signToken, verifyPassword, verifyToken } from './auth.js';
import { CATEGORIES } from './categories.js';
import { databaseUrl, ensureReady, insertState, withTransaction } from './db.js';
import { DEMO_EMAIL, demoSeedData } from './seed.js';
import { parseImportCSV } from './csv.js';
import { clientIp, readJsonBody, sendError, sendJson, throttleAuth } from './http.js';
import {
  issueAndSend,
  mailProviderConfigured,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  verifyEmail,
} from './email-auth.js';
import {
  ApiError,
  badRequest,
  isValidISODate,
  validateAccount,
  validateBudget,
  validateCredentials,
  normalizeEmail,
  validateGoal,
  validatePassword,
  validateRecurring,
  validateSavingsAmount,
  validateTransaction,
} from './validate.js';

/* ---------------- row mappers (DB -> API shape the UI uses) ---------------- */

const num = (v) => (typeof v === 'number' ? v : Number.parseFloat(v));
const dateStr = (v) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));

const mapTx = (r) => ({
  id: r.id,
  type: r.type,
  title: r.title,
  amount: num(r.amount),
  category: r.category,
  date: dateStr(r.date),
  ...(r.note ? { note: r.note } : {}),
  ...(r.recurring_id ? { recurringId: r.recurring_id } : {}),
});
const mapBudget = (r) => ({ id: r.id, category: r.category, limit: num(r.limit) });
const mapGoal = (r) => ({
  id: r.id,
  title: r.title,
  target: num(r.target),
  saved: num(r.saved),
  deadline: dateStr(r.deadline),
  color: r.color,
});
const mapRecurring = (r) => ({
  id: r.id,
  type: r.type,
  title: r.title,
  amount: num(r.amount),
  category: r.category,
  frequency: r.frequency,
  nextDate: dateStr(r.next_date),
  active: r.active,
});
const mapAccount = (r) => ({ id: r.id, name: r.name, kind: r.kind, balance: num(r.balance) });
const mapUser = (r) => ({
  id: r.id,
  email: r.email,
  name: r.name,
  isDemo: r.email === DEMO_EMAIL,
  emailVerified: Boolean(r.email_verified_at),
});

async function loadState(db, userId) {
  const [tx, budgets, goals, recurring, accounts] = await Promise.all([
    db.query(
      'SELECT * FROM moneytrack.transactions WHERE user_id = $1 ORDER BY date DESC, created_at DESC',
      [userId],
    ),
    db.query('SELECT * FROM moneytrack.budgets WHERE user_id = $1 ORDER BY category', [userId]),
    db.query('SELECT * FROM moneytrack.goals WHERE user_id = $1 ORDER BY deadline', [userId]),
    db.query('SELECT * FROM moneytrack.recurring WHERE user_id = $1 ORDER BY next_date', [userId]),
    db.query('SELECT * FROM moneytrack.accounts WHERE user_id = $1 ORDER BY kind, balance DESC', [userId]),
  ]);
  return {
    transactions: tx.rows.map(mapTx),
    budgets: budgets.rows.map(mapBudget),
    goals: goals.rows.map(mapGoal),
    recurring: recurring.rows.map(mapRecurring),
    accounts: accounts.rows.map(mapAccount),
  };
}

/* ---------------- auth plumbing ---------------- */

async function requireDb() {
  const pool = await ensureReady();
  if (!pool) {
    const err = new Error('DATABASE_URL is not configured');
    err.code = 'MT_NO_DATABASE';
    throw err;
  }
  return pool;
}

async function requireUser(req) {
  const header = req.headers?.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const claims = token ? verifyToken(token) : null;
  if (!claims) throw new ApiError(401, 'unauthorized', 'Sign in to continue.');
  const db = await requireDb();
  const revoked = await db.query('SELECT 1 FROM moneytrack.revoked_tokens WHERE jti = $1', [claims.jti]);
  if (revoked.rowCount > 0) throw new ApiError(401, 'unauthorized', 'Session has been signed out.');
  const user = await db.query(
    'SELECT id, email, name, email_verified_at, token_version FROM moneytrack.users WHERE id = $1',
    [claims.sub],
  );
  if (user.rowCount === 0) throw new ApiError(401, 'unauthorized', 'Account no longer exists.');
  // A password reset bumps token_version, revoking all older sessions.
  if ((claims.tv ?? 0) !== (user.rows[0].token_version ?? 0)) {
    throw new ApiError(401, 'unauthorized', 'Session has been signed out.');
  }
  return { db, user: mapUser(user.rows[0]), claims };
}

let dummyHashPromise = null;
const dummyHash = () => {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(randomUUID());
  return dummyHashPromise;
};

async function authResponse(res, status, db, userRow, extra = {}) {
  const user = mapUser(userRow);
  const token = signToken({ ...user, tokenVersion: userRow.token_version ?? 0 });
  sendJson(res, status, { token, user, state: await loadState(db, user.id), ...extra });
}

/** Origin of this request, for building emailed links when APP_URL is unset. */
function requestOrigin(req) {
  const host = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  if (typeof host !== 'string' || !host) return '';
  const proto = req.headers?.['x-forwarded-proto'] ?? 'https';
  return `${proto}://${host}`;
}

/* ---------------- recurring date math (mirrors src/lib/finance.ts) ---------------- */

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function addFrequency(isoDate, frequency) {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (frequency === 'weekly') return isoOf(new Date(y, m - 1, d + 7));
  const next = new Date(y, m, 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  return isoOf(new Date(next.getFullYear(), next.getMonth(), Math.min(d, lastDay)));
}

/* ---------------- route handlers ---------------- */

async function health(req, res) {
  const configured = Boolean(databaseUrl());
  let connected = false;
  let demoAccountReady = false;
  if (configured) {
    try {
      const db = await ensureReady();
      await db.query('SELECT 1');
      connected = true;
      const demo = await db.query('SELECT 1 FROM moneytrack.users WHERE email = $1', [DEMO_EMAIL]);
      demoAccountReady = demo.rowCount > 0;
    } catch (err) {
      console.error('[moneytrack] health check failed:', err.message);
    }
  }
  sendJson(res, connected ? 200 : 503, {
    ok: connected,
    app: 'MoneyTrack',
    database: { configured, connected, schema: 'moneytrack' },
    demoAccountReady,
    // Boolean only — never the key or sender address.
    mailProviderConfigured: mailProviderConfigured(),
    auth: { jwtSecretSource: jwtSecretInfo().source },
    time: new Date().toISOString(),
  });
}

async function register(req, res) {
  const body = await readJsonBody(req);
  const { email, password, name } = validateCredentials(body, { requireName: true });
  const throttle = throttleAuth(`register:${clientIp(req)}`);
  const db = await requireDb();
  try {
    const inserted = await db.query(
      `INSERT INTO moneytrack.users (id, email, name, password_hash)
       VALUES ($1,$2,$3,$4) RETURNING id, email, name, email_verified_at, token_version`,
      [randomUUID(), email, name, await hashPassword(password)],
    );
    throttle.succeed();
    // Issue the verification link. Login is NOT blocked while unverified
    // (the UI shows a banner with a resend button); a mail failure must
    // never fail the registration itself.
    let mailStatus = null;
    try {
      ({ mailStatus } = await issueAndSend(db, inserted.rows[0], 'verify', {
        requestOrigin: requestOrigin(req),
      }));
    } catch (err) {
      console.error('[moneytrack] verification mail failed:', err?.message ?? 'unknown');
    }
    await authResponse(res, 201, db, inserted.rows[0], {
      verification: { emailVerified: false, mailStatus },
    });
  } catch (err) {
    if (err?.code === '23505') {
      throttle.fail();
      throw new ApiError(409, 'email-taken', 'An account with this email already exists. Try signing in.');
    }
    throw err;
  }
}

async function login(req, res) {
  const body = await readJsonBody(req);
  const { email, password } = validateCredentials(body);
  const throttle = throttleAuth(`login:${clientIp(req)}:${email}`);
  const db = await requireDb();
  const found = await db.query(
    'SELECT id, email, name, password_hash, email_verified_at, token_version FROM moneytrack.users WHERE email = $1',
    [email],
  );
  const user = found.rows[0];
  // Verify against a dummy hash when the email is unknown, so response
  // timing does not reveal which emails are registered.
  const ok = await verifyPassword(password, user ? user.password_hash : await dummyHash());
  if (!user || !ok) {
    throttle.fail();
    throw new ApiError(401, 'invalid-credentials', 'Email or password is incorrect.');
  }
  throttle.succeed();
  await authResponse(res, 200, db, user);
}

async function logout(req, res) {
  const { db, user, claims } = await requireUser(req);
  await db.query(
    `INSERT INTO moneytrack.revoked_tokens (jti, user_id, expires_at)
     VALUES ($1,$2,to_timestamp($3)) ON CONFLICT (jti) DO NOTHING`,
    [claims.jti, user.id, claims.exp],
  );
  // Opportunistic cleanup of expired revocations.
  await db.query('DELETE FROM moneytrack.revoked_tokens WHERE expires_at < now()').catch(() => {});
  sendJson(res, 200, { ok: true });
}

async function me(req, res) {
  const { db, user } = await requireUser(req);
  sendJson(res, 200, { user, state: await loadState(db, user.id) });
}

/* ---- email verification & password reset ---- */

const invalidToken = () =>
  new ApiError(400, 'invalid-or-expired-token', 'This link is invalid or has expired. Request a new one.');

/**
 * Enumeration-safe: identical response whether or not the email is
 * registered (even for a malformed address). Rate-limited per submitted
 * email + IP and per IP, keyed on the submitted value so the limiter
 * itself cannot reveal which emails exist.
 */
async function requestReset(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body?.email);
  const ip = clientIp(req);
  const perEmail = throttleAuth(`reset:${ip}:${email || 'invalid'}`, {
    maxFailures: 5,
    windowMs: 15 * 60 * 1000,
  });
  const perIp = throttleAuth(`reset-ip:${ip}`, { maxFailures: 20, windowMs: 15 * 60 * 1000 });
  perEmail.fail();
  perIp.fail();
  const db = await requireDb();
  const result = email
    ? await requestPasswordReset(db, email, { requestOrigin: requestOrigin(req) })
    : { ok: true, message: 'If an account exists for that email, a password reset link is on its way.' };
  sendJson(res, 200, result);
}

async function resetPasswordWithToken(req, res) {
  const body = await readJsonBody(req);
  // Validate the new password first so a weak one never burns the token.
  const password = validatePassword(body?.password);
  const throttle = throttleAuth(`reset-token:${clientIp(req)}`, {
    maxFailures: 20,
    windowMs: 15 * 60 * 1000,
  });
  const db = await requireDb();
  const ok = await resetPassword(db, body?.token, password);
  if (!ok) {
    throttle.fail();
    throw invalidToken();
  }
  throttle.succeed();
  sendJson(res, 200, { ok: true });
}

async function verifyEmailWithToken(req, res) {
  const body = await readJsonBody(req);
  const throttle = throttleAuth(`verify-token:${clientIp(req)}`, {
    maxFailures: 20,
    windowMs: 15 * 60 * 1000,
  });
  const db = await requireDb();
  const ok = await verifyEmail(db, body?.token);
  if (!ok) {
    throttle.fail();
    throw invalidToken();
  }
  throttle.succeed();
  sendJson(res, 200, { ok: true, emailVerified: true });
}

async function resendVerificationEmail(req, res) {
  const { db, user } = await requireUser(req);
  if (user.emailVerified) {
    return sendJson(res, 200, { ok: true, alreadyVerified: true, mailStatus: null });
  }
  const throttle = throttleAuth(`resend-verify:${user.id}`, {
    maxFailures: 5,
    windowMs: 60 * 60 * 1000,
  });
  throttle.fail();
  const result = await resendVerification(db, user, { requestOrigin: requestOrigin(req) });
  sendJson(res, 200, { ok: true, ...result });
}

async function resetDemo(req, res) {
  const { db, user } = await requireUser(req);
  if (!user.isDemo) {
    throw new ApiError(403, 'not-demo-account', 'Only the shared demo account can be reset.');
  }
  await withTransaction(async (client) => {
    for (const table of ['transactions', 'budgets', 'goals', 'recurring', 'accounts']) {
      await client.query(`DELETE FROM moneytrack.${table} WHERE user_id = $1`, [user.id]);
    }
    await insertState(client, user.id, demoSeedData());
  });
  sendJson(res, 200, { user, state: await loadState(db, user.id) });
}

async function summary(req, res, url) {
  const { db, user } = await requireUser(req);
  const now = new Date();
  const fallback = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const monthParam = url.searchParams.get('month');
  const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam : fallback;
  const rows = await db.query(
    `SELECT type, category, COALESCE(SUM(amount),0) AS total
       FROM moneytrack.transactions
      WHERE user_id = $1 AND to_char(date, 'YYYY-MM') = $2
      GROUP BY type, category`,
    [user.id, month],
  );
  let income = 0;
  let expense = 0;
  const byCategory = {};
  for (const row of rows.rows) {
    if (row.type === 'income') income += num(row.total);
    else {
      expense += num(row.total);
      byCategory[row.category] = num(row.total);
    }
  }
  sendJson(res, 200, { app: 'MoneyTrack', month, currency: 'EGP', income, expense, balance: income - expense, byCategory });
}

async function updateProfile(req, res) {
  const { db, user } = await requireUser(req);
  const body = await readJsonBody(req);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 60) {
    throw badRequest('invalid-name', 'Name is required (max 60 characters).');
  }
  const updated = await db.query(
    'UPDATE moneytrack.users SET name = $2 WHERE id = $1 RETURNING id, email, name, email_verified_at',
    [user.id, name],
  );
  sendJson(res, 200, { user: mapUser(updated.rows[0]) });
}

/**
 * In-app notifications derived from the user's own data: budgets near/over
 * their limit this month, recurring items due within 3 days, and savings
 * goals almost reached. The client localizes each typed item.
 */
async function notifications(req, res) {
  const { db, user } = await requireUser(req);
  const now = new Date();
  const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const today = isoOf(now);
  const in3Days = isoOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3));
  const items = [];

  const budgetRows = await db.query(
    `SELECT b.category, b."limit" AS limit,
            COALESCE(SUM(t.amount), 0) AS spent
       FROM moneytrack.budgets b
       LEFT JOIN moneytrack.transactions t
         ON t.user_id = b.user_id AND t.type = 'expense'
        AND to_char(t.date, 'YYYY-MM') = $2
        AND (b.category = 'total' OR t.category = b.category)
      WHERE b.user_id = $1
      GROUP BY b.category, b."limit"`,
    [user.id, month],
  );
  for (const row of budgetRows.rows) {
    const ratio = num(row.limit) > 0 ? num(row.spent) / num(row.limit) : 0;
    if (ratio > 1) items.push({ type: 'budget-over', category: row.category, spent: num(row.spent), limit: num(row.limit) });
    else if (ratio >= 0.8) items.push({ type: 'budget-near', category: row.category, spent: num(row.spent), limit: num(row.limit) });
  }

  const dueRows = await db.query(
    `SELECT title, amount, category, type, next_date FROM moneytrack.recurring
      WHERE user_id = $1 AND active = TRUE AND next_date <= $2
      ORDER BY next_date LIMIT 20`,
    [user.id, in3Days],
  );
  for (const row of dueRows.rows) {
    items.push({
      type: 'recurring-due',
      title: row.title,
      amount: num(row.amount),
      category: row.category,
      txType: row.type,
      date: dateStr(row.next_date),
      overdue: dateStr(row.next_date) < today,
    });
  }

  const goalRows = await db.query(
    `SELECT title, target, saved FROM moneytrack.goals
      WHERE user_id = $1 AND target > 0 AND saved >= target * 0.9 AND saved < target`,
    [user.id],
  );
  for (const row of goalRows.rows) {
    items.push({ type: 'goal-almost', title: row.title, saved: num(row.saved), target: num(row.target) });
  }

  sendJson(res, 200, { notifications: items, count: items.length });
}

/**
 * Server-side transaction search/filter/sort/pagination over the caller's
 * own rows only: ?q=&category=&type=&month=YYYY-MM&sort=date-desc|date-asc|
 * amount-desc|amount-asc&limit=&offset=
 */
async function listTransactions(req, res, url) {
  const { db, user } = await requireUser(req);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const category = url.searchParams.get('category') ?? 'all';
  const type = url.searchParams.get('type') ?? 'all';
  const month = url.searchParams.get('month') ?? 'all';
  const sort = url.searchParams.get('sort') ?? 'date-desc';
  const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '50', 10) || 50));
  const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0);
  const orderBy = {
    'date-desc': 'date DESC, created_at DESC',
    'date-asc': 'date ASC, created_at ASC',
    'amount-desc': 'amount DESC, date DESC',
    'amount-asc': 'amount ASC, date DESC',
  }[sort] ?? 'date DESC, created_at DESC';

  const where = ['user_id = $1'];
  const params = [user.id];
  if (category !== 'all') { params.push(category); where.push(`category = $${params.length}`); }
  if (type === 'income' || type === 'expense') { params.push(type); where.push(`type = $${params.length}`); }
  if (/^\d{4}-\d{2}$/.test(month)) { params.push(month); where.push(`to_char(date, 'YYYY-MM') = $${params.length}`); }
  if (q) {
    params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`);
    where.push(`(title ILIKE $${params.length} ESCAPE '\\' OR COALESCE(note,'') ILIKE $${params.length} ESCAPE '\\')`);
  }
  const whereSql = where.join(' AND ');
  const totalRows = await db.query(
    `SELECT COUNT(*)::int AS total FROM moneytrack.transactions WHERE ${whereSql}`,
    params,
  );
  const rows = await db.query(
    `SELECT * FROM moneytrack.transactions WHERE ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  sendJson(res, 200, {
    items: rows.rows.map(mapTx),
    total: totalRows.rows[0].total,
    limit,
    offset,
  });
}

/* Generic per-user CRUD. Every statement carries user_id, so another
   user's row is indistinguishable from a missing one (404). */
const COLLECTIONS = {
  transactions: {
    table: 'transactions',
    map: mapTx,
    validate: validateTransaction,
    columns: (v) => ({
      type: v.type, title: v.title, amount: v.amount, category: v.category, date: v.date, note: v.note,
    }),
  },
  budgets: {
    table: 'budgets',
    map: mapBudget,
    validate: validateBudget,
    columns: (v) => ({ category: v.category, limit: v.limit }),
    uniqueCategory: true,
  },
  goals: {
    table: 'goals',
    map: mapGoal,
    validate: validateGoal,
    columns: (v) => ({ title: v.title, target: v.target, saved: v.saved, deadline: v.deadline, color: v.color }),
  },
  recurring: {
    table: 'recurring',
    map: mapRecurring,
    validate: validateRecurring,
    columns: (v) => ({
      type: v.type, title: v.title, amount: v.amount, category: v.category,
      frequency: v.frequency, next_date: v.nextDate, active: v.active,
    }),
  },
  accounts: {
    table: 'accounts',
    map: mapAccount,
    validate: validateAccount,
    columns: (v) => ({ name: v.name, kind: v.kind, balance: v.balance }),
  },
};

const quoteCol = (c) => (c === 'limit' ? '"limit"' : c);

async function createItem(req, res, name) {
  const spec = COLLECTIONS[name];
  const { db, user } = await requireUser(req);
  const value = spec.validate(await readJsonBody(req));
  const cols = spec.columns(value);
  const keys = Object.keys(cols);
  try {
    const inserted = await db.query(
      `INSERT INTO moneytrack.${spec.table} (id, user_id, ${keys.map(quoteCol).join(', ')})
       VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING *`,
      [randomUUID(), user.id, ...keys.map((k) => cols[k])],
    );
    sendJson(res, 201, { item: spec.map(inserted.rows[0]) });
  } catch (err) {
    if (err?.code === '23505' && spec.uniqueCategory) {
      throw new ApiError(409, 'budget-exists', 'A budget for this category already exists.');
    }
    throw err;
  }
}

async function updateItem(req, res, name, id) {
  const spec = COLLECTIONS[name];
  const { db, user } = await requireUser(req);
  const value = spec.validate(await readJsonBody(req));
  const cols = spec.columns(value);
  const keys = Object.keys(cols);
  try {
    const updated = await db.query(
      `UPDATE moneytrack.${spec.table}
          SET ${keys.map((k, i) => `${quoteCol(k)} = $${i + 3}`).join(', ')}
        WHERE id = $1 AND user_id = $2 RETURNING *`,
      [id, user.id, ...keys.map((k) => cols[k])],
    );
    if (updated.rowCount === 0) throw new ApiError(404, 'not-found', 'Item not found.');
    sendJson(res, 200, { item: spec.map(updated.rows[0]) });
  } catch (err) {
    if (err?.code === '23505' && spec.uniqueCategory) {
      throw new ApiError(409, 'budget-exists', 'A budget for this category already exists.');
    }
    throw err;
  }
}

async function deleteItem(req, res, name, id) {
  const spec = COLLECTIONS[name];
  const { db, user } = await requireUser(req);
  const deleted = await db.query(
    `DELETE FROM moneytrack.${spec.table} WHERE id = $1 AND user_id = $2`,
    [id, user.id],
  );
  if (deleted.rowCount === 0) throw new ApiError(404, 'not-found', 'Item not found.');
  sendJson(res, 200, { ok: true });
}

async function addGoalSavings(req, res, id) {
  const { db, user } = await requireUser(req);
  const amount = validateSavingsAmount(await readJsonBody(req));
  const updated = await db.query(
    `UPDATE moneytrack.goals SET saved = LEAST(target, saved + $3)
      WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, user.id, amount],
  );
  if (updated.rowCount === 0) throw new ApiError(404, 'not-found', 'Goal not found.');
  sendJson(res, 200, { item: mapGoal(updated.rows[0]) });
}

async function applyDueRecurring(req, res) {
  const { db, user } = await requireUser(req);
  const body = await readJsonBody(req).catch(() => ({}));
  const today = isValidISODate(body?.today) ? body.today : isoOf(new Date());
  const added = await withTransaction(async (client) => {
    const rows = await client.query(
      'SELECT * FROM moneytrack.recurring WHERE user_id = $1 AND active = TRUE FOR UPDATE',
      [user.id],
    );
    let count = 0;
    for (const rec of rows.rows) {
      let date = dateStr(rec.next_date);
      let guard = 0;
      while (date <= today && guard < 120) {
        await client.query(
          `INSERT INTO moneytrack.transactions (id, user_id, type, title, amount, category, date, note, recurring_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'recurring',$8)`,
          [randomUUID(), user.id, rec.type, rec.title, rec.amount, rec.category, date, rec.id],
        );
        count += 1;
        date = addFrequency(date, rec.frequency);
        guard += 1;
      }
      if (date !== dateStr(rec.next_date)) {
        await client.query('UPDATE moneytrack.recurring SET next_date = $3 WHERE id = $1 AND user_id = $2', [
          rec.id, user.id, date,
        ]);
      }
    }
    return count;
  });
  sendJson(res, 200, { added, state: await loadState(db, user.id) });
}

async function importCsv(req, res) {
  const { db, user } = await requireUser(req);
  const body = await readJsonBody(req);
  const csv = typeof body?.csv === 'string' ? body.csv : '';
  if (!csv.trim()) throw badRequest('empty-csv', 'The CSV file is empty.');
  if (csv.length > 1_000_000) throw new ApiError(413, 'csv-too-large', 'CSV file is too large (max 1 MB).');
  const existing = await db.query(
    'SELECT date, type, title, category, amount FROM moneytrack.transactions WHERE user_id = $1',
    [user.id],
  );
  const { accepted, duplicates, invalid } = parseImportCSV(csv, existing.rows);
  if (accepted.length > 5000) {
    throw new ApiError(413, 'csv-too-large', 'Too many rows in one import (max 5000).');
  }
  if (accepted.length > 0) {
    await withTransaction(async (client) => {
      for (const tx of accepted) {
        await client.query(
          `INSERT INTO moneytrack.transactions (id, user_id, type, title, amount, category, date, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [randomUUID(), user.id, tx.type, tx.title, tx.amount, tx.category, tx.date, tx.note],
        );
      }
    });
  }
  sendJson(res, 200, {
    report: { added: accepted.length, duplicates, invalid },
    state: await loadState(db, user.id),
  });
}

/* ---------------- router ---------------- */

export async function handle(req, res) {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    const route = parts.slice(1).join('/');
    const method = req.method ?? 'GET';

    if (route === 'health' && method === 'GET') return await health(req, res);
    if (route === 'categories' && method === 'GET') {
      return sendJson(res, 200, { app: 'MoneyTrack', categories: CATEGORIES });
    }
    // Flat single-segment routes are the public shape: Vercel's catch-all
    // function only matches one segment under /api, so /api/auth/login
    // would 404 at the platform router. Legacy nested spellings are still
    // accepted here for local development and older clients.
    const flat = {
      'auth/register': 'auth-register',
      'auth/login': 'auth-login',
      'auth/logout': 'auth-logout',
      'auth/me': 'auth-me',
      'auth/reset-demo': 'reset-demo',
      'auth/request-password-reset': 'auth-request-password-reset',
      'auth/reset-password': 'auth-reset-password',
      'auth/verify-email': 'auth-verify-email',
      'auth/resend-verification': 'auth-resend-verification',
      'recurring/apply-due': 'apply-due',
    }[route] ?? route;

    if (flat === 'auth-register' && method === 'POST') return await register(req, res);
    if (flat === 'auth-login' && method === 'POST') return await login(req, res);
    if (flat === 'auth-logout' && method === 'POST') return await logout(req, res);
    if (flat === 'auth-request-password-reset' && method === 'POST') return await requestReset(req, res);
    if (flat === 'auth-reset-password' && method === 'POST') return await resetPasswordWithToken(req, res);
    if (flat === 'auth-verify-email' && method === 'POST') return await verifyEmailWithToken(req, res);
    if (flat === 'auth-resend-verification' && method === 'POST') return await resendVerificationEmail(req, res);
    if (flat === 'auth-me' && method === 'GET') return await me(req, res);
    if (flat === 'auth-me' && method === 'PATCH') return await updateProfile(req, res);
    if (flat === 'notifications' && method === 'GET') return await notifications(req, res);
    if (flat === 'transactions' && method === 'GET') return await listTransactions(req, res, url);
    if (flat === 'reset-demo' && method === 'POST') return await resetDemo(req, res);
    if (flat === 'state' && method === 'GET') return await me(req, res);
    if (flat === 'summary' && method === 'GET') return await summary(req, res, url);
    if (flat === 'import' && method === 'POST') return await importCsv(req, res);
    if (flat === 'apply-due' && method === 'POST') return await applyDueRecurring(req, res);
    if (flat === 'goal-savings' && method === 'POST') {
      return await addGoalSavings(req, res, url.searchParams.get('id') ?? '');
    }

    const [collection, pathId, action] = route.split('/');
    const id = pathId ?? url.searchParams.get('id') ?? undefined;
    if (COLLECTIONS[collection]) {
      if (!id && method === 'POST') return await createItem(req, res, collection);
      if (id && !action && method === 'PUT') return await updateItem(req, res, collection, decodeURIComponent(id));
      if (id && !action && method === 'DELETE') return await deleteItem(req, res, collection, decodeURIComponent(id));
      if (collection === 'goals' && id && action === 'savings' && method === 'POST') {
        return await addGoalSavings(req, res, decodeURIComponent(id));
      }
    }

    throw new ApiError(404, 'not-found', 'API route not found.');
  } catch (err) {
    sendError(res, err);
  }
}

export default handle;
