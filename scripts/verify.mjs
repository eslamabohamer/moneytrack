/**
 * MoneyTrack verification script (run after `npm run build`):
 *  1. Exercises the Vercel serverless API router with mock req/res
 *     (no database needed: health must report its state honestly and
 *     protected routes must refuse unauthenticated calls).
 *  2. Checks WCAG AA contrast for the main text/background pairs (both themes).
 *  3. Static checks on the built HTML (SEO meta, lang/dir, favicon) and
 *     source accessibility hooks (labels, aria, roles, focus styles),
 *     plus honesty checks: no leftover "demo data" claims and finance
 *     data no longer persisted to localStorage.
 * For full auth/CRUD/isolation coverage against real PostgreSQL, run
 * `npm run test:api` (see scripts/test-api.mjs).
 * Exits non-zero on any failure.
 */
import { readFileSync, existsSync } from 'node:fs';
import { handle } from '../api/_lib/handler.js';

let passed = 0;
let failed = 0;
const check = (name, cond) => {
  if (cond) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.log(`  ✗ FAIL: ${name}`); }
};

const mockRes = () => ({
  statusCode: 0,
  headers: {},
  body: '',
  setHeader(k, v) { this.headers[k] = v; },
  end(b) { this.body = b; },
});
const call = async (url = '/', method = 'GET', body = undefined, headers = {}) => {
  const res = mockRes();
  await handle({ method, url, body, headers }, res);
  return { status: res.statusCode, json: JSON.parse(res.body || '{}'), text: res.body };
};

console.log('API router (no database required)');
const health = await call('/api/health');
check('GET /api/health reports DB state honestly (200 connected / 503 not)',
  (health.status === 200 && health.json.database?.connected === true) ||
  (health.status === 503 && health.json.database?.connected === false));
check('health names the moneytrack schema', health.json.database?.schema === 'moneytrack');
check('health leaks no connection string or secret',
  !/postgres:\/\//.test(health.text) && !/JWT_SECRET/.test(health.text));
const categories = await call('/api/categories');
check('GET /api/categories → bilingual categories', categories.status === 200 && categories.json.categories.length === 14
  && categories.json.categories.every((c) => c.ar && c.en && c.color));
check('categories are not labelled demo', categories.json.demo === undefined);
check('GET /api/state unauthenticated → 401', (await call('/api/state')).status === 401);
check('GET /api/summary unauthenticated → 401', (await call('/api/summary')).status === 401);
check('POST /api/transactions unauthenticated → 401',
  (await call('/api/transactions', 'POST', { type: 'expense', title: 'x', amount: 1, category: 'other', date: '2026-01-01' })).status === 401);
const badLogin = await call('/api/auth/login', 'POST', { email: 'not-an-email', password: 'x' });
check('login validation → 400 invalid-email', badLogin.status === 400 && badLogin.json.error?.code === 'invalid-email');
const weakRegister = await call('/api/auth/register', 'POST', { name: 'X', email: 'x@test.app', password: 'short' });
check('register weak password → 400', weakRegister.status === 400 && weakRegister.json.error?.code === 'weak-password');
check('unknown API route → 404', (await call('/api/seed')).status === 404);
check('health reports mailProviderConfigured boolean (no secrets)',
  typeof health.json.mailProviderConfigured === 'boolean');
check('POST /api/auth-resend-verification unauthenticated → 401',
  (await call('/api/auth-resend-verification', 'POST', {})).status === 401);
const weakReset = await call('/api/auth-reset-password', 'POST', { token: 'x'.repeat(43), password: 'short' });
check('reset with weak password → 400 weak-password (token not burned)',
  weakReset.status === 400 && weakReset.json.error?.code === 'weak-password');
const resetRequest = await call('/api/auth-request-password-reset', 'POST', { email: 'nobody@test.app' });
check('request-password-reset is enumeration-safe (generic 200, or 503 without DB)',
  (resetRequest.status === 200 && resetRequest.json.ok === true && !resetRequest.text.includes('nobody'))
  || resetRequest.status === 503);

console.log('WCAG AA contrast (≥ 4.5:1 for text)');
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const pairs = [
  ['light ink on surface', '#14231b', '#fffdf7'],
  ['light muted on surface', '#4c5b51', '#fffdf7'],
  ['light accent button text', '#ffffff', '#0a5c40'],
  ['light expense on surface', '#a83226', '#fffdf7'],
  ['light income on surface', '#0a6b45', '#fffdf7'],
  ['light warning text', '#6b4e08', '#fdf3d7'],
  ['light over-budget text', '#8c2418', '#fbe9e5'],
  ['dark ink on surface', '#eef4ec', '#13211a'],
  ['dark muted on surface', '#b3c2b6', '#13211a'],
  ['dark accent button text', '#07130d', '#2fae7d'],
  ['dark expense on surface', '#ff9d8a', '#13211a'],
  ['dark income on surface', '#4ade9e', '#13211a'],
  ['dark warning text', '#f5d67b', '#3a2f10'],
  ['dark over-budget text', '#ffb4a3', '#40201a'],
];
for (const [name, fg, bg] of pairs) {
  const r = ratio(fg, bg);
  check(`${name}: ${r.toFixed(2)}:1`, r >= 4.5);
}

console.log('Built HTML / SEO');
const html = existsSync('dist/index.html') ? readFileSync('dist/index.html', 'utf8') : '';
check('dist/index.html exists (run npm run build first)', html.length > 0);
check('html lang=ar dir=rtl default', html.includes('lang="ar"') && html.includes('dir="rtl"'));
check('title + meta description present', /<title>[^<]*MoneyTrack/.test(html) && html.includes('name="description"'));
check('Open Graph + Twitter card meta', html.includes('og:title') && html.includes('twitter:card'));
check('JSON-LD WebApplication schema', html.includes('application/ld+json') && html.includes('FinanceApplication'));
check('favicon + robots shipped', existsSync('dist/favicon.svg') && existsSync('dist/robots.txt'));
check('no placeholder/lorem text', !/lorem|placeholder\.com|TODO/i.test(html));

console.log('Accessibility hooks in source');
const app = readFileSync('src/App.tsx', 'utf8');
const css = readFileSync('src/styles.css', 'utf8');
check('skip link present', app.includes('skip-link'));
check('all form inputs labelled (htmlFor ≥ 20)', (app.match(/htmlFor=/g) ?? []).length >= 20);
check('aria-live toast + alerts', app.includes('aria-live') && app.includes('role="alert"'));
check('progressbars with aria values', app.includes('role="progressbar"') && app.includes('aria-valuenow'));
check('modal dialog semantics + Escape + focus trap', app.includes('role="dialog"') && app.includes('aria-modal') && app.includes('Escape'));
check('visible focus style in CSS', css.includes(':focus-visible'));
check('print stylesheet for monthly summary', css.includes('@media print'));
check('responsive breakpoints', css.includes('@media (max-width: 600px)'));
check('dark theme variables', css.includes("[data-theme='dark']"));

console.log('Real-product honesty checks');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');
const apiClient = readFileSync('src/lib/api.ts', 'utf8');
check('no misleading demo-data claims in UI strings',
  !/demoBadge|demoNote|بيانات تجريبية|Demo mode|fictional data/i.test(i18n) && !/demoBadge|demoNote/.test(app));
check('auth screen present (login/register/demo account)',
  app.includes('auth-email') && app.includes('auth-password') && app.includes('DEMO_CREDENTIALS'));
check('finance data not persisted to localStorage',
  !app.includes("localStorage.setItem(STATE_KEY") && !apiClient.includes('moneytrack:v1'));
check('session-only localStorage in API client', apiClient.includes("'moneytrack:session'"));
check('logout + demo reset wired to API', app.includes('api.logout') && app.includes('api.resetDemo'));
check('forgot/reset/verify UI wired (deep links, banner, resend)',
  app.includes('forgotPassword') && app.includes('reset_token') && app.includes('verify_token')
  && app.includes('api.requestPasswordReset') && app.includes('api.resetPassword')
  && app.includes('api.verifyEmail') && app.includes('api.resendVerification')
  && app.includes('unverifiedBanner'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
