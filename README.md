# MoneyTrack — Personal Expense Tracker (EGP)

> **Live:** https://moneytrack-lilac.vercel.app
>
> **Try it instantly — shared demo account:** `demo@moneytrack.app` / `Demo1234!`
> (pre-loaded with realistic sample data in Egyptian pounds; anyone can see
> and edit it, so never put real finances there — use the "Restore demo
> account data" button in the app to reset it). Or **create your own
> account** in seconds: your data is private, stored on the server, and
> follows you across browsers and devices.

MoneyTrack is a bilingual (Arabic RTL / English LTR) personal-finance web
app for tracking income and expenses in **Egyptian pounds (EGP)**, built
with React, TypeScript and Vite, Node.js serverless API functions on
Vercel, and **PostgreSQL (Neon)** for real per-user data.

## Real accounts & data

- **Register / sign in / sign out** with email + password. Passwords are
  hashed server-side with **scrypt** (`node:crypto`, per-user salt);
  sessions are **HS256 JWTs** signed with `JWT_SECRET` from the
  environment (if unset, a key is derived from `DATABASE_URL` so
  production never signs with a public value; a labelled development
  fallback exists only when no database is configured either).
- **Logout revokes the token server-side** (revocation list in Postgres),
  so a signed-out session cannot be replayed.
- **Email verification & password reset** — registration emails a
  verification link (24h, single-use); sign-in is *not* blocked while
  unverified, the app shows a banner with a resend button instead.
  "Forgot password?" emails a reset link (1h, single-use) through an
  enumeration-safe endpoint (identical response whether or not the email
  is registered, rate-limited per email + IP). Only the **SHA-256 hash**
  of each token is stored, issuing a new link invalidates previous ones,
  and a successful reset bumps the account's session token version so
  **every existing session is revoked**. The seeded demo account counts
  as verified. Mail goes through **Resend** when `RESEND_API_KEY` +
  `MAIL_FROM` are configured; **without a mail provider, messages are
  queued in the `moneytrack.email_outbox` table** with status
  `queued-no-provider` — they are *not* sent and the UI says so honestly
  (an admin can read the queued link from the table). Links are built
  from `APP_URL` (falling back to the request origin).
- **Complete per-user isolation:** every API query is scoped by the
  authenticated user's id. Reading or modifying another user's rows
  returns `404` — their existence is not leaked.
- **Everything persists in PostgreSQL:** transactions, budgets, savings
  goals, recurring items, net-worth accounts and CSV imports are saved
  server-side and reappear after reload, in another browser, or on
  another device. `localStorage` keeps only the session token and UI
  preferences (language/theme).
- A **new user starts with their own empty data** — no sample numbers.
- The app uses its own **`moneytrack` schema** inside the database, so it
  can safely share one Postgres (e.g. a free Neon database) with other
  projects. The schema is created by an **idempotent migration** on the
  first request (advisory-lock guarded), and the demo account is seeded
  **exactly once** (`ON CONFLICT DO NOTHING` + same-transaction seed).
- `GET /api/health` reports database connectivity and demo-account
  readiness without leaking any secret.

## The problem

Most expense trackers are built around USD/EUR, English-only interfaces,
and bank sync that doesn't exist for most Egyptian users. People end up
with a notes app or a spreadsheet: no budgets, no alerts when a category
blows up, no idea whether they'll make it to month-end, and savings goals
that live in their head. MoneyTrack is a focused answer: record money in
EGP, see where it goes, get warned *before* you overspend, and watch
savings goals fill up — from any device, with your own private account.

## Features

### Core
- **Income & expense tracking** — add, edit and delete transactions with title, amount, category, date and note; validated on client *and* server.
- **14 bilingual categories** (salary, freelance, housing, groceries, dining, transport, utilities, health, shopping, entertainment, education, subscriptions, …) with a consistent color system.
- **Monthly budgets** — a cap for the whole month and/or per category, with progress bars and remaining amounts.
- **Savings goals** — target, saved-so-far, deadline, progress bar, "save monthly" amount needed to hit the deadline, and one-tap top-ups (atomic, capped at the target).
- **Charts** — SVG donut of spending by category and a 6-month income-vs-expenses bar chart with a balance line (accessible: every chart carries text equivalents).
- **Recurring transactions** — weekly or monthly (salary, rent, subscriptions…), pause/resume, due badges, a 14-day upcoming-bills timeline, and one-click "apply due" that materialises occurrences into real transactions on the server (idempotent).
- **CSV export** — Excel-friendly (UTF-8 BOM so Arabic opens correctly), respects the active filters.
- **EGP formatting** — grouped `38,500 ج.م.` in Arabic (`ar-EG`, Latin digits for clarity) and `EGP 38,500` in English.
- **Month navigation** — browse any month; every stat, chart, budget and alert recomputes.
- **Net worth** — a balance sheet of assets (cash, bank, e-wallet, savings) minus liabilities (credit card, installments, loans), with totals, debt-to-assets ratio, and add/edit/delete accounts; summarised on the dashboard and in the printable report.
- **Arabic RTL / English LTR, dark & light themes**, responsive mobile → desktop.
- **In-app notifications** — a bell in the header lists budget near/over-limit alerts, recurring items due within 3 days (or overdue), and savings goals at ≥90%, computed by the server from your own data and localized ar/en.
- **Profile settings** — edit your display name (email shown read-only); empty/loading/error states and delete confirmations throughout.

### Extra features (from competitor research)
Benchmarked against Rocket Money, YNAB, Monarch Money, PocketGuard, Quicken Simplifi, Wallet by BudgetBakers and Lunch Money:

1. **Budget overrun alerts** — warnings at 80% of a category/total budget and explicit over-budget alerts with the overshoot amount (Rocket Money / Simplifi style).
2. **"Safe to spend per day"** — remaining monthly budget spread over the days left (PocketGuard's "In My Pocket" idea).
3. **Month-end forecast** — projected spending and balance from your variable daily burn rate plus upcoming recurring items (Wallet / Simplifi projected cash flow). Fixed costs (rent, bills, subscriptions) are excluded from the daily rate so the forecast doesn't explode in week one.
4. **Search & filtering** — full-text search across titles, notes, category names in both languages and amounts, combined with category/type filters and live filtered totals (Lunch Money style).
5. **CSV import with duplicate prevention** — parsed and de-duplicated **on the server** against your saved transactions (date + type + title + category + amount; title case/spacing and `250` vs `250.00` don't fool it), so importing the same file twice is a no-op. Every import reports **added X · duplicates skipped Y · invalid Z** in Arabic and English.
6. **Printable monthly summary** — print stylesheet → clean A4 report or PDF with category breakdown, budget table and goal progress.
7. **Insights strip** — savings rate, top spending category, average daily variable spend.
8. **Upcoming bills timeline (next 14 days)** — an itemised, read-only list on the dashboard of every active recurring occurrence due in the next 14 calendar days starting today (window `[today, today+14)`), sorted by date with today/tomorrow/in-N-days labels, plus total due out, total expected in and net. Nothing is auto-applied.
9. **Net-worth tracking** — Monarch Money's flagship view (assets − liabilities) adapted to manual EGP accounts since bank sync isn't available locally.
10. **Subscriptions view** — Rocket Money-style, derived honestly from your own recurring items (no bank sync): *all* active recurring expenses grouped and labelled as subscriptions vs other recurring bills (rent, internet…), each with monthly-equivalent cost (weekly ×52÷12), annual cost, next charge date and share of the total; totals per month/year, share of monthly recurring income (hidden when there is none), most expensive item, and actual charges due in the next 30 days. A local-only **cancellation-savings simulator** shows what cancelling ticked items would save per month/year — it modifies nothing. Paused items are listed separately and excluded from totals. Summarised on the dashboard, full view in its own tab.
11. **3-month cash-flow forecast** — its own tab projecting the next 3 complete months from your real data, extending the month-end forecast. Starting balance is your net worth when you track accounts, otherwise the cumulative balance of all transactions up to today (the two are never added together). Projected income is active recurring income only (weekly ×52÷12 monthly-equivalent, same conversion as the subscriptions view; non-recurring income is deliberately not projected, keeping it conservative); projected expenses are active recurring expenses plus average variable spending over the last 3 complete months that contain transactions. Variable spending excludes transactions linked to a recurring item (`recurringId`), so recurring costs are not double-counted — a recurring cost re-entered manually as an unlinked transaction can still slip into the average, and the UI states the full method honestly. Paused items are excluded. Each month card shows starting balance, projected income/expenses (bar pair plus text values, never colour-only), net and projected end-of-month balance, with a written warning when a projected balance goes negative. Read-only; empty state when there is no data yet.

### Design & accessibility
- A distinctive "modern ledger" identity — warm paper, deep emerald ink, brass gold — instead of a generic fintech template; serif display numerals, dotted ledger rules, diamond category markers.
- WCAG AA contrast in both themes (verified programmatically, all text pairs ≥ 4.5:1), labelled controls, `aria-live` toasts and alerts, progressbar semantics, skip link, visible focus rings, and a focus-trapped modal dialog (Esc to close).
- Basic SEO: meta description, Open Graph/Twitter cards, JSON-LD `WebApplication` schema, `robots.txt`, SVG favicon.

## Serverless API (Vercel Functions, Node.js)

All endpoints except `health` and `categories` require
`Authorization: Bearer <JWT>`. Routes are flat single segments under
`/api` (e.g. `/api/auth-login`, item ids via `?id=`) because the whole API
is one catch-all Vercel Function; legacy nested spellings are still
accepted by the router. Errors are `{ "error": { "code", "message" } }`
with stable codes the UI localizes.

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | DB configured/connected, schema name, demo readiness, JWT-secret source, `mailProviderConfigured` boolean (no secrets) |
| `GET /api/categories` | The 14 bilingual categories with colors and kind |
| `POST /api/auth-register` | Create account → `{ token, user, state, verification }` (201; 409 if email taken; verification link emailed/queued) |
| `POST /api/auth-login` | Sign in → `{ token, user, state }` (generic 401 on bad credentials) |
| `POST /api/auth-logout` | Revoke the current token server-side |
| `POST /api/auth-request-password-reset` | Email a reset link; enumeration-safe generic response, rate-limited |
| `POST /api/auth-reset-password` | `{ token, password }` → set new password, revoke all sessions |
| `POST /api/auth-verify-email` | `{ token }` → mark email verified |
| `POST /api/auth-resend-verification` | Signed-in: re-send verification link (rate-limited; reports honest `mailStatus`) |
| `GET /api/auth-me` · `GET /api/state` | Current user + their full finance state |
| `POST /api/reset-demo` | Demo account only: restore its sample data |
| `GET /api/summary?month=YYYY-MM` | Your month summary: income, expense, balance, per-category |
| `POST /api/transactions` · `PUT/DELETE /api/transactions?id=` | Transaction CRUD (own rows only) |
| `POST /api/budgets` · `PUT/DELETE /api/budgets?id=` | Budget CRUD (one per category) |
| `POST /api/goals` · `PUT/DELETE /api/goals?id=` · `POST /api/goal-savings?id=` | Goal CRUD + atomic savings top-up |
| `POST /api/recurring` · `PUT/DELETE /api/recurring?id=` | Recurring-item CRUD |
| `POST /api/apply-due` | Materialise due occurrences into transactions |
| `POST /api/accounts` · `PUT/DELETE /api/accounts?id=` | Net-worth account CRUD |
| `POST /api/import` | CSV import `{ csv }` with duplicate prevention + report |
| `GET /api/transactions?q=&category=&type=&month=&sort=&limit=&offset=` | Server-side search/filter/sort/pagination over your own rows |
| `GET /api/notifications` | In-app notifications derived from your data (budget near/over, recurring due ≤3 days, goals ≥90%) |
| `PATCH /api/auth-me` | Update your profile name |

## Tech stack

- **React 18 + TypeScript (strict) + Vite 5** — no UI/chart libraries; charts are hand-built accessible SVG.
- **Pure finance core** (`src/lib/finance.ts`) — framework-free logic for summaries, budgets, alerts, goals, forecasting, recurring schedules, CSV parse/serialize, validation and EGP formatting.
- **Node.js serverless function** in `api/` — one catch-all (`api/[...path].js`) delegating to the router in `api/_lib/handler.js`, keeping the deployment inside function-count limits.
- **PostgreSQL via `pg`** using `DATABASE_URL` (Neon on Vercel); own `moneytrack` schema, idempotent auto-migration, one-time demo seed.
- **Vitest** unit tests + a real-Postgres API integration test + a Node verification script.

## Configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (Neon integration injects it on Vercel). `POSTGRES_URL` also accepted. |
| `JWT_SECRET` | Recommended | Signs session JWTs. If unset, derived from `DATABASE_URL`; dev-only fallback otherwise. |
| `APP_URL` | Recommended | Public origin used to build verification/reset links (falls back to the request origin). |
| `RESEND_API_KEY` | For real email | Resend API key. Together with `MAIL_FROM`, enables actually sending verification/reset mail. |
| `MAIL_FROM` | For real email | Sender, e.g. `MoneyTrack <no-reply@yourdomain>`. Without both mail vars, messages queue in `moneytrack.email_outbox` (`queued-no-provider`) and are not sent. |

See `.env.example`. Never commit real values.

## Run locally

```bash
npm install
# Point DATABASE_URL at any PostgreSQL (local, Docker, or a Neon branch):
export DATABASE_URL=postgres://user:pass@localhost:5432/moneytrack
export JWT_SECRET=some-long-random-string
npx vercel dev        # UI + API together (recommended)
# or: npm run dev     # UI only on :5173 — sign-in needs the API above

npm test              # 80 unit tests
npm run build         # type-check + production build
node scripts/verify.mjs   # API-router + contrast + SEO/a11y checks (after build)

# Full API integration test against a real (throwaway) PostgreSQL —
# the database name must contain "test"; its moneytrack schema is reset:
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/moneytrack_test npm run test:api
```

## Testing

- **80 Vitest unit tests** — 18 email-verification/password-reset tests
  (`api/_lib/email-auth.test.js`, in-memory fake DB, no live Postgres:
  token entropy + SHA-256-only storage, 24h/1h expiry, single-use,
  wrong-purpose/garbage rejection, invalidation on re-issue, verify marks
  verified, reset changes the password + revokes sessions via
  token-version, enumeration-safe reset request, outbox fallback with
  honest `queued-no-provider` status, Resend send/failure paths, and
  no token ever logged) plus the finance core (balance math, category shares, 6-month series, budget warning/over levels, safe-to-spend, goal progress & monthly-needed, recurrence incl. month-end clamping and idempotent apply, forecast math, upcoming-bills 14-day window boundaries, subscriptions view (weekly→monthly ×52÷12 conversion, grouping, next-charge advancement, paused exclusion, zero-income guard, 30-day due charges, cancellation-simulator math), 3-month cash-flow forecast (weekly→monthly conversion, paused exclusion, basis-month averaging window, recurring-linked double-count exclusion, negative-projection flagging, accounts-vs-transactions starting balance, no-data), CSV export/import round-trip + duplicate prevention, bilingual search/filtering, net-worth math and account validation, form validation, EGP formatting, sample-data integrity) plus session-storage/API-client basics.
- **75 API integration checks** (`scripts/test-api.mjs`) against real PostgreSQL over real HTTP: health without secret leaks, demo seed counts, wrong-password/unknown-email indistinguishability, registration (empty start, duplicate 409, weak password, bad email), CRUD for every collection, duplicate-budget 409, goal-savings cap, server validation (negative amount, category/kind mismatch, impossible date), **per-user isolation** (other user's rows invisible, update/delete → 404, summary zero), summary math, recurring apply-due idempotence, CSV import report + re-import no-op, persistence across re-login, delete semantics, **logout token revocation**, **email verification + password reset** (outbox fallback, enumeration-safe reset request, single-use/replay rejection, session revocation on reset, demo verified / new users unverified-but-not-blocked), and demo reset (403 for real users, restores seed, never duplicates).
- **`scripts/verify.mjs` — 51 checks**: API router without a database (honest health, 401s, validation codes, 404s, mail-provider flag, enumeration-safe reset request, resend auth, weak-password reset), WCAG AA contrast for 14 text/background pairs, built-HTML SEO/meta/lang, accessibility hooks, and honesty checks (no leftover "demo data" claims; finance data not in `localStorage`).

## Project structure

```
api/[...path].js       Single catch-all Vercel Function for the whole API
api/_lib/handler.js    API router: auth, per-user CRUD, import, summary, health
api/_lib/db.js         pg pool, idempotent migration, one-time demo seed
api/_lib/auth.js       scrypt password hashing + HS256 JWT (no dependencies)
api/_lib/email-auth.js Verification/reset tokens (hashed, single-use) + Resend/outbox mailer
api/_lib/seed.js       Demo-account sample data (seeded once, resettable)
api/_lib/validate.js   Server-side input validation
api/_lib/csv.js        Server-side CSV import parsing + de-duplication
src/lib/finance.ts     Pure finance logic (tested)
src/lib/api.ts         API client + session storage (localStorage: session only)
src/lib/i18n.ts        Arabic/English strings + locale date formatting
src/components/        Accessible SVG charts, subscriptions view, cash-flow
                       forecast view, transaction list / goal progress
src/App.tsx            Auth screen, dashboard, transactions, budgets, goals,
                       recurring, subscriptions, cash-flow forecast, net worth, report
scripts/test-api.mjs   Real-Postgres API integration test
scripts/verify.mjs     API-router / contrast / SEO / a11y verification
```

## Development roadmap (ordered)

From the shared portfolio roadmap (`ROADMAP.md`); improvement cycles work
through this list in order. Already shipped from it: real auth with
rate-limit throttling, personal dashboard with live DB statistics, in-app
notifications, server-side search/filter/sort/pagination, CSV
export/import + printable reports, dark/light + Arabic/English RTL,
profile settings, input validation, empty/loading/error states with
delete confirmations, and email verification & password reset (Resend
when configured, honest `email_outbox` queue otherwise).

1. **Multiple money accounts with transfers** — link transactions to cash/bank/wallet accounts and move money between them (net-worth accounts become transactional).
2. **Smarter budgets & automatic savings plans** — projected-overrun warnings before month-end; goals that auto-allocate a fixed amount or % of income on payday.
3. **Monthly PDF reports & year-over-year charts** — scheduled report generation and 12-month comparison views.
4. **Bank-statement import with rule-based auto-categorisation** — map statement formats, learn merchant → category rules per user.
5. **Shared family budget with permissions** — invite members with owner/editor/viewer roles over one household's data.
6. **Email notifications for important events** (budget overruns, due bills) on top of the shipped verification/reset mailer (needs a configured mail provider to actually deliver).
7. **Multi-currency** (EGP base, live-ish conversion for freelance income), custom categories/tags, net-worth history snapshots, PWA install + offline queue, Arabic voice quick-add ("صرفت ٢٠٠ جنيه مواصلات").

## License

MIT — built as a portfolio project by [eslamabohamer](https://github.com/eslamabohamer).
