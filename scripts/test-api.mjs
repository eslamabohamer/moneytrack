/**
 * MoneyTrack API integration test — real HTTP against the real handlers
 * and a real PostgreSQL database.
 *
 * Usage:
 *   TEST_DATABASE_URL=postgres://user:pass@host:5432/moneytrack_test npm run test:api
 *   (DATABASE_URL is accepted too. The database name must contain "test":
 *    the moneytrack schema is dropped and recreated for a clean run.)
 *
 * If neither variable is set, it tries the optional `embedded-postgres`
 * dev package (`npm i -D embedded-postgres`) and boots a throwaway
 * Postgres. Note: Postgres refuses to run as root, so in root containers
 * point TEST_DATABASE_URL at any reachable test database instead.
 *
 * Covers: health, categories, auth (register/login/logout/revocation,
 * duplicate email, weak password, wrong password, unknown email,
 * email verification + password reset via the email_outbox fallback,
 * enumeration-safe reset requests, session revocation on reset),
 * per-user isolation, CRUD for every collection, goal savings cap,
 * recurring apply-due idempotence, CSV import de-duplication, summary
 * math, validation errors, and persistence across re-login.
 */
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ FAIL: ${name} ${extra}`);
  }
};

let embedded = null;
let embeddedDir = null;
let databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || null;

if (!databaseUrl) {
  try {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    embeddedDir = mkdtempSync(join(tmpdir(), 'moneytrack-pg-'));
    embedded = new EmbeddedPostgres({
      databaseDir: join(embeddedDir, 'data'),
      user: 'postgres',
      password: 'postgres',
      port: 55439,
      persistent: false,
    });
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase('moneytrack_test');
    databaseUrl = 'postgres://postgres:postgres@127.0.0.1:55439/moneytrack_test';
    console.log('Using embedded Postgres (throwaway)');
  } catch {
    console.error(
      'No test database. Set TEST_DATABASE_URL to a PostgreSQL database whose name contains "test",\n' +
        'or install the optional embedded-postgres package: npm i -D embedded-postgres',
    );
    process.exit(2);
  }
}

const dbName = new URL(databaseUrl).pathname.replace(/^\//, '');
if (!dbName.includes('test')) {
  console.error(`Refusing to reset schema in database "${dbName}" — name must contain "test".`);
  process.exit(2);
}

process.env.DATABASE_URL = databaseUrl;
process.env.JWT_SECRET = 'moneytrack-integration-test-secret';
// Force the no-provider mail path so verification/reset messages land in
// email_outbox deterministically (never send real mail from tests).
delete process.env.RESEND_API_KEY;
delete process.env.MAIL_FROM;

// Clean slate: drop the app schema so migration + demo seed run from zero.
const { default: pg } = await import('pg');
{
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS moneytrack CASCADE');
  await admin.end();
}

const { handle } = await import('../api/_lib/handler.js');
const server = createServer((req, res) => {
  void handle(req, res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const call = async (method, path, body, token) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* keep {} */
  }
  return { status: res.status, json, text };
};

const today = new Date();
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = iso(today);
const monthKey = todayISO.slice(0, 7);
const yesterdayISO = iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1));

try {
  console.log('Health & public routes');
  const health = await call('GET', '/api/health');
  check('GET /api/health → 200 connected', health.status === 200 && health.json.database?.connected === true);
  check('health reports moneytrack schema + demo ready', health.json.database?.schema === 'moneytrack' && health.json.demoAccountReady === true);
  check('health leaks no secrets', !health.text.includes('postgres://') && !health.text.includes('integration-test-secret'));
  const categories = await call('GET', '/api/categories');
  check('GET /api/categories → 14 bilingual', categories.status === 200 && categories.json.categories.length === 14);

  console.log('Auth guards');
  check('GET /api/state without token → 401', (await call('GET', '/api/state')).status === 401);
  check('GET /api/state with garbage token → 401', (await call('GET', '/api/state', undefined, 'not-a-jwt')).status === 401);
  check('unknown route → 404', (await call('GET', '/api/nope')).status === 404);

  console.log('Demo account (seeded once)');
  const demo = await call('POST', '/api/auth/login', { email: 'demo@moneytrack.app', password: 'Demo1234!' });
  check('demo login → 200 + token', demo.status === 200 && typeof demo.json.token === 'string');
  check('demo user flagged isDemo', demo.json.user?.isDemo === true);
  check(
    'demo state seeded (tx/budgets/goals/recurring/accounts)',
    demo.json.state.transactions.length >= 90 &&
      demo.json.state.budgets.length === 11 &&
      demo.json.state.goals.length === 3 &&
      demo.json.state.recurring.length === 7 &&
      demo.json.state.accounts.length === 6,
    JSON.stringify(Object.fromEntries(Object.entries(demo.json.state).map(([k, v]) => [k, v.length]))),
  );
  const demoToken = demo.json.token;
  const demoTxCount = demo.json.state.transactions.length;
  const wrongPw = await call('POST', '/api/auth/login', { email: 'demo@moneytrack.app', password: 'WrongPass1' });
  check('wrong password → 401 invalid-credentials', wrongPw.status === 401 && wrongPw.json.error?.code === 'invalid-credentials');
  const unknown = await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'Whatever123' });
  check('unknown email → same 401 (no enumeration)', unknown.status === 401 && unknown.json.error?.code === 'invalid-credentials');

  console.log('Registration');
  const regA = await call('POST', '/api/auth/register', { name: 'أحمد', email: 'Ahmed@Test.app', password: 'password123' });
  check('register A → 201, email normalized', regA.status === 201 && regA.json.user.email === 'ahmed@test.app');
  check(
    'new user starts empty',
    Object.values(regA.json.state).every((list) => Array.isArray(list) && list.length === 0),
  );
  const tokenA = regA.json.token;
  const dup = await call('POST', '/api/auth/register', { name: 'أحمد', email: 'ahmed@test.app', password: 'password123' });
  check('duplicate email → 409 email-taken', dup.status === 409 && dup.json.error?.code === 'email-taken');
  const weak = await call('POST', '/api/auth/register', { name: 'X', email: 'x@test.app', password: 'short' });
  check('weak password → 400', weak.status === 400 && weak.json.error?.code === 'weak-password');
  const badEmail = await call('POST', '/api/auth/register', { name: 'X', email: 'not-an-email', password: 'password123' });
  check('invalid email → 400', badEmail.status === 400);
  const regB = await call('POST', '/api/auth/register', { name: 'سارة', email: 'sara@test.app', password: 'password456' });
  check('register B → 201', regB.status === 201);
  const tokenB = regB.json.token;

  console.log('CRUD (user A)');
  const tx1 = await call('POST', '/api/transactions', { type: 'income', title: 'مرتب', amount: 20000, category: 'salary', date: `${monthKey}-01` }, tokenA);
  check('create income tx → 201', tx1.status === 201 && tx1.json.item.amount === 20000);
  const tx2 = await call('POST', '/api/transactions', { type: 'expense', title: 'قهوة', amount: 85.5, category: 'dining', date: todayISO }, tokenA);
  check('create expense tx → 201', tx2.status === 201);
  const budget = await call('POST', '/api/budgets', { category: 'dining', limit: 2000 }, tokenA);
  check('create budget → 201', budget.status === 201);
  const budgetDup = await call('POST', '/api/budgets', { category: 'dining', limit: 3000 }, tokenA);
  check('second budget same category → 409', budgetDup.status === 409);
  const goal = await call('POST', '/api/goals', { title: 'عربية', target: 100000, saved: 90000, deadline: '2027-12-31', color: '#2b6cb0' }, tokenA);
  check('create goal → 201', goal.status === 201);
  const savings = await call('POST', `/api/goals/${goal.json.item.id}/savings`, { amount: 25000 }, tokenA);
  check('goal savings capped at target', savings.status === 200 && savings.json.item.saved === 100000);
  const rec = await call('POST', '/api/recurring', { type: 'expense', title: 'اشتراك موسيقى', amount: 149, category: 'subscriptions', frequency: 'weekly', nextDate: yesterdayISO, active: true }, tokenA);
  check('create recurring (due yesterday) → 201', rec.status === 201);
  const account = await call('POST', '/api/accounts', { name: 'حساب بنكي', kind: 'asset', balance: 15000 }, tokenA);
  check('create account → 201', account.status === 201);
  const liability = await call('POST', '/api/accounts', { name: 'بطاقة ائتمان', kind: 'liability', balance: 2000 }, tokenA);
  check('create liability → 201', liability.status === 201);

  console.log('Validation');
  check('negative amount → 400', (await call('POST', '/api/transactions', { type: 'expense', title: 'x', amount: -5, category: 'dining', date: todayISO }, tokenA)).status === 400);
  check('category/kind mismatch → 400', (await call('POST', '/api/transactions', { type: 'income', title: 'x', amount: 5, category: 'dining', date: todayISO }, tokenA)).status === 400);
  check('impossible date → 400', (await call('POST', '/api/transactions', { type: 'expense', title: 'x', amount: 5, category: 'dining', date: '2026-02-30' }, tokenA)).status === 400);

  console.log('User isolation');
  const meB = await call('GET', '/api/auth/me', undefined, tokenB);
  check('B sees none of A\u2019s data', Object.values(meB.json.state).every((list) => list.length === 0));
  const stealPut = await call('PUT', `/api/transactions/${tx2.json.item.id}`, { type: 'expense', title: 'hacked', amount: 1, category: 'dining', date: todayISO }, tokenB);
  check('B updating A\u2019s tx → 404', stealPut.status === 404);
  const stealDelete = await call('DELETE', `/api/transactions/${tx2.json.item.id}`, undefined, tokenB);
  check('B deleting A\u2019s tx → 404', stealDelete.status === 404);
  const summaryB = await call('GET', `/api/summary?month=${monthKey}`, undefined, tokenB);
  check('B summary is zero', summaryB.json.income === 0 && summaryB.json.expense === 0);

  console.log('Update, summary, recurring apply-due');
  const upd = await call('PUT', `/api/transactions/${tx2.json.item.id}`, { type: 'expense', title: 'قهوة مختصة', amount: 120, category: 'dining', date: todayISO }, tokenA);
  check('update tx → 200 new amount', upd.status === 200 && upd.json.item.amount === 120);
  const applied = await call('POST', '/api/recurring/apply-due', { today: todayISO }, tokenA);
  check('apply-due materialises 1 occurrence', applied.status === 200 && applied.json.added === 1, `added=${applied.json.added}`);
  const appliedAgain = await call('POST', '/api/recurring/apply-due', { today: todayISO }, tokenA);
  check('apply-due again → 0 (idempotent)', appliedAgain.json.added === 0);
  const summaryA = await call('GET', `/api/summary?month=${monthKey}`, undefined, tokenA);
  check(
    'summary math (income 20000, expense 120+149)',
    summaryA.json.income === 20000 && summaryA.json.expense === 269 && summaryA.json.balance === 19731,
    JSON.stringify(summaryA.json),
  );

  console.log('CSV import with de-duplication');
  const csv = [
    'date,type,title,category,amount_egp,note',
    `${todayISO},expense,قهوة مختصة,dining,120.00,duplicate of existing`,
    `${todayISO},expense,سوبر ماركت,groceries,750,`,
    `${todayISO},expense,سوبر ماركت,groceries,750.00,same row again`,
    'not-a-date,expense,صف فاسد,groceries,10,',
    `${todayISO},income,عمل حر,freelance,3000,مشروع`,
  ].join('\n');
  const imported = await call('POST', '/api/import', { csv }, tokenA);
  check(
    'import report added=2 duplicates=2 invalid=1',
    imported.status === 200 &&
      imported.json.report.added === 2 &&
      imported.json.report.duplicates === 2 &&
      imported.json.report.invalid === 1,
    JSON.stringify(imported.json.report),
  );
  const reimported = await call('POST', '/api/import', { csv }, tokenA);
  check('re-import is a no-op (added=0)', reimported.json.report.added === 0 && reimported.json.report.duplicates === 4);

  console.log('Persistence across re-login');
  const relogin = await call('POST', '/api/auth/login', { email: 'ahmed@test.app', password: 'password123' });
  check('re-login → 200', relogin.status === 200);
  check(
    'data survived (5 tx, 1 budget, 1 goal, 1 recurring, 2 accounts)',
    relogin.json.state.transactions.length === 5 &&
      relogin.json.state.budgets.length === 1 &&
      relogin.json.state.goals.length === 1 &&
      relogin.json.state.recurring.length === 1 &&
      relogin.json.state.accounts.length === 2,
    JSON.stringify(Object.fromEntries(Object.entries(relogin.json.state).map(([k, v]) => [k, v.length]))),
  );

  console.log('Delete + logout revocation');
  const del = await call('DELETE', `/api/accounts/${liability.json.item.id}`, undefined, tokenA);
  check('delete own account → 200', del.status === 200);
  check('delete again → 404', (await call('DELETE', `/api/accounts/${liability.json.item.id}`, undefined, tokenA)).status === 404);
  check('logout → 200', (await call('POST', '/api/auth/logout', {}, tokenA)).status === 200);
  check('revoked token → 401', (await call('GET', '/api/auth/me', undefined, tokenA)).status === 401);
  check('other session (re-login token) still works', (await call('GET', '/api/auth/me', undefined, relogin.json.token)).status === 200);

  console.log('Profile, notifications, server-side search');
  const profile = await call('PATCH', '/api/auth/me', { name: 'أحمد محمد' }, relogin.json.token);
  check('profile name update → 200', profile.status === 200 && profile.json.user.name === 'أحمد محمد');
  check('profile empty name → 400', (await call('PATCH', '/api/auth/me', { name: '  ' }, relogin.json.token)).status === 400);
  await call('POST', '/api/goals', { title: 'سفرية', target: 10000, saved: 9500, deadline: '2027-06-30' }, relogin.json.token);
  const notifs = await call('GET', '/api/notifications', undefined, relogin.json.token);
  check(
    'notifications include near-complete goal',
    notifs.status === 200 && notifs.json.notifications.some((n) => n.type === 'goal-almost'),
    JSON.stringify(notifs.json),
  );
  const search = await call('GET', `/api/transactions?q=${encodeURIComponent('قهوة')}&month=${monthKey}`, undefined, relogin.json.token);
  check('server search finds own tx by text', search.status === 200 && search.json.total === 1 && search.json.items[0].title.includes('قهوة'));
  const paged = await call('GET', '/api/transactions?sort=amount-desc&limit=2&offset=0', undefined, relogin.json.token);
  check(
    'server sort+pagination (largest first, total=5)',
    paged.json.items.length === 2 && paged.json.total === 5 && paged.json.items[0].amount === 20000,
    JSON.stringify(paged.json),
  );
  const searchB = await call('GET', `/api/transactions?q=${encodeURIComponent('قهوة')}`, undefined, tokenB);
  check('server search isolation (B finds nothing of A)', searchB.json.total === 0);

  console.log('Flat production routes');
  const flatLogin = await call('POST', '/api/auth-login', { email: 'demo@moneytrack.app', password: 'Demo1234!' });
  check('POST /api/auth-login (flat) → 200', flatLogin.status === 200);
  const flatMe = await call('GET', '/api/auth-me', undefined, flatLogin.json.token);
  check('GET /api/auth-me (flat) → 200', flatMe.status === 200 && flatMe.json.user.isDemo === true);

  console.log('Email verification & password reset (outbox fallback, no provider)');
  const health2 = await call('GET', '/api/health');
  check('health mailProviderConfigured === false without provider env',
    health2.json.mailProviderConfigured === false);
  check('demo account is email-verified', demo.json.user?.emailVerified === true);
  check('new registration starts unverified, mail queued honestly',
    regA.json.user?.emailVerified === false &&
      regA.json.verification?.mailStatus === 'queued-no-provider',
    JSON.stringify(regA.json.verification));
  const mailDb = new pg.Client({ connectionString: databaseUrl });
  await mailDb.connect();
  const latestOutboxToken = async (email, param) => {
    const rows = await mailDb.query(
      'SELECT body, status FROM moneytrack.email_outbox WHERE to_email = $1 AND body LIKE $2 ORDER BY created_at DESC LIMIT 1',
      [email, `%${param}=%`],
    );
    const match = rows.rows[0]?.body.match(new RegExp(`${param}=([A-Za-z0-9_-]+)`));
    return { token: match?.[1], status: rows.rows[0]?.status };
  };
  const verifyMail = await latestOutboxToken('sara@test.app', 'verify_token');
  check('verification queued in outbox with queued-no-provider status',
    Boolean(verifyMail.token) && verifyMail.status === 'queued-no-provider');
  const verified = await call('POST', '/api/auth-verify-email', { token: verifyMail.token });
  check('verify email with outbox token → 200', verified.status === 200 && verified.json.emailVerified === true);
  const meB2 = await call('GET', '/api/auth-me', undefined, tokenB);
  check('user B now emailVerified (login was never blocked)', meB2.json.user?.emailVerified === true);
  check('verify token replay → 400', (await call('POST', '/api/auth-verify-email', { token: verifyMail.token })).status === 400);
  const resend = await call('POST', '/api/auth-resend-verification', {}, tokenB);
  check('resend after verified → alreadyVerified', resend.status === 200 && resend.json.alreadyVerified === true);
  const resetKnown = await call('POST', '/api/auth-request-password-reset', { email: 'sara@test.app' });
  const resetUnknown = await call('POST', '/api/auth-request-password-reset', { email: 'ghost@test.app' });
  check('reset request enumeration-safe (identical response)',
    resetKnown.status === 200 && resetUnknown.status === 200 &&
      JSON.stringify(resetKnown.json) === JSON.stringify(resetUnknown.json));
  const resetMail = await latestOutboxToken('sara@test.app', 'reset_token');
  check('reset link queued in outbox', Boolean(resetMail.token) && resetMail.status === 'queued-no-provider');
  check('reset with weak password → 400 (token not burned)',
    (await call('POST', '/api/auth-reset-password', { token: resetMail.token, password: 'short' })).status === 400);
  const didReset = await call('POST', '/api/auth-reset-password', { token: resetMail.token, password: 'newpassword789' });
  check('reset password with outbox token → 200', didReset.status === 200);
  check('pre-reset session revoked → 401', (await call('GET', '/api/auth-me', undefined, tokenB)).status === 401);
  check('old password no longer works',
    (await call('POST', '/api/auth-login', { email: 'sara@test.app', password: 'password456' })).status === 401);
  check('new password works',
    (await call('POST', '/api/auth-login', { email: 'sara@test.app', password: 'newpassword789' })).status === 200);
  check('reset token replay → 400',
    (await call('POST', '/api/auth-reset-password', { token: resetMail.token, password: 'anotherpass123' })).status === 400);
  await mailDb.end();

  console.log('Demo reset');
  check('non-demo reset → 403', (await call('POST', '/api/auth/reset-demo', {}, tokenB)).status === 403);
  const demoTxId = demo.json.state.transactions[0].id;
  check('delete a demo tx → 200', (await call('DELETE', `/api/transactions/${demoTxId}`, undefined, demoToken)).status === 200);
  const reset = await call('POST', '/api/auth/reset-demo', {}, demoToken);
  check('demo reset restores seed', reset.status === 200 && reset.json.state.transactions.length === demoTxCount);
  const demoAgain = await call('POST', '/api/auth/login', { email: 'demo@moneytrack.app', password: 'Demo1234!' });
  check('demo seed not duplicated on later logins', demoAgain.json.state.transactions.length === demoTxCount);
} finally {
  server.close();
  if (embedded) await embedded.stop().catch(() => {});
  if (embeddedDir) rmSync(embeddedDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
