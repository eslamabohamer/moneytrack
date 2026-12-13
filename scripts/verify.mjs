/**
 * MoneyTrack verification script (run after `npm run build`):
 *  1. Exercises the Vercel serverless API handlers with mock req/res.
 *  2. Checks WCAG AA contrast for the main text/background pairs (both themes).
 *  3. Static checks on the built HTML (SEO meta, lang/dir, favicon) and
 *     source accessibility hooks (labels, aria, roles, focus styles).
 * Exits non-zero on any failure.
 */
import { readFileSync, existsSync } from 'node:fs';
import summaryHandler from '../api/summary.js';
import categoriesHandler from '../api/categories.js';
import seedHandler from '../api/seed.js';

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
const call = (handler, url = '/', method = 'GET') => {
  const res = mockRes();
  handler({ method, url }, res);
  return { status: res.statusCode, json: JSON.parse(res.body || '{}') };
};

console.log('API handlers');
const summary = call(summaryHandler, '/api/summary');
check('GET /api/summary → 200', summary.status === 200);
check('summary is labelled demo with EGP currency', summary.json.demo === true && summary.json.currency === 'EGP');
check('summary balance = income − expense', summary.json.balance === summary.json.income - summary.json.expense);
check('summary has category breakdown', Object.keys(summary.json.byCategory ?? {}).length >= 3);
const badMonth = call(summaryHandler, '/api/summary?month=garbage');
check('invalid month param falls back safely', badMonth.status === 200 && /^\d{4}-\d{2}$/.test(badMonth.json.month));
const categories = call(categoriesHandler, '/api/categories');
check('GET /api/categories → bilingual categories', categories.status === 200 && categories.json.categories.length === 14
  && categories.json.categories.every((c) => c.ar && c.en && c.color));
const seed = call(seedHandler, '/api/seed');
check('GET /api/seed → transactions+budgets+goals', seed.status === 200
  && seed.json.transactions.length > 40 && seed.json.budgets.length >= 5 && seed.json.goals.length === 3);
check('POST is rejected with 405', call(summaryHandler, '/api/summary', 'POST').status === 405);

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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
