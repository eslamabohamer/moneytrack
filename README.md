# MoneyTrack — Personal Expense Tracker (EGP)

> **Live demo:** https://moneytrack-lilac.vercel.app · **Demo mode:** no sign-up or password — the app opens straight into a fully working demo account loaded with realistic fictional data in Egyptian pounds. Use **“Reset demo data”** in the top strip to restore the original dataset at any time.

MoneyTrack is a bilingual (Arabic RTL / English LTR) personal-finance web app for tracking income and expenses in **Egyptian pounds (EGP)**, built with React, TypeScript and Vite, plus Node.js serverless API functions on Vercel.

![MoneyTrack](public/favicon.svg)

## The problem

Most expense trackers are built around USD/EUR, English-only interfaces, and bank sync that doesn't exist for most Egyptian users. People end up with a notes app or a spreadsheet: no budgets, no alerts when a category blows up, no idea whether they'll make it to month-end, and savings goals that live in their head. MoneyTrack is a focused, local-first answer: record money in EGP, see where it goes, get warned *before* you overspend, and watch savings goals fill up.

## Features

### Core
- **Income & expense tracking** — add, edit and delete transactions with title, amount, category, date and note; full form validation.
- **14 bilingual categories** (salary, freelance, housing, groceries, dining, transport, utilities, health, shopping, entertainment, education, subscriptions, …) with a consistent color system.
- **Monthly budgets** — a cap for the whole month and/or per category, with progress bars and remaining amounts.
- **Savings goals** — target, saved-so-far, deadline, progress bar, “save monthly” amount needed to hit the deadline, and one-tap top-ups.
- **Charts** — SVG donut of spending by category and a 6-month income-vs-expenses bar chart with a balance line (accessible: every chart carries text equivalents).
- **Recurring transactions** — weekly or monthly (salary, rent, subscriptions…), pause/resume, due badges, and one-click “apply due” that materialises occurrences into real transactions.
- **CSV export** — Excel-friendly (UTF-8 BOM so Arabic opens correctly), respects the active filters.
- **EGP formatting** — `٣٨٬٥٠٠ ج.م.` style grouping in Arabic (`ar-EG`, Latin digits for clarity) and `EGP 38,500` in English.
- **Month navigation** — browse any month; every stat, chart, budget and alert recomputes.
- **Local-first persistence** — transactions, budgets, goals and recurring items live in `localStorage`; nothing is sent to a server.

### Extra features (from competitor research)
Benchmarked against Rocket Money, YNAB, Monarch Money, PocketGuard, Quicken Simplifi, Wallet by BudgetBakers and Lunch Money, then implemented the highest-value gaps for a local-first app:

1. **Budget overrun alerts** — warnings at 80% of a category/total budget and explicit over-budget alerts with the overshoot amount (Rocket Money / Simplifi style).
2. **“Safe to spend per day”** — remaining monthly budget spread over the days left (PocketGuard's “In My Pocket” idea).
3. **Month-end forecast** — projected spending and balance from your variable daily burn rate plus upcoming recurring items (Wallet / Simplifi projected cash flow). Fixed costs (rent, bills, subscriptions) are excluded from the daily rate so the forecast doesn't explode in week one.
4. **Search & filtering** — full-text search across titles, notes, category names in both languages and amounts, combined with category/type filters and live filtered totals (Lunch Money style).
5. **CSV import** — re-import MoneyTrack's own export (or any CSV with `date,type,title,category,amount_egp,note` columns); invalid rows are skipped and reported.
6. **Dark / light theme** and a **printable monthly summary** (print stylesheet → clean A4 report or PDF) with category breakdown, budget table and goal progress.
7. **Insights strip** — savings rate, top spending category, average daily variable spend.

### Design & accessibility
- A distinctive “modern ledger” identity — warm paper, deep emerald ink, brass gold — instead of a generic fintech template; serif display numerals, dotted ledger rules, diamond category markers.
- Fully responsive (mobile → desktop), Arabic RTL and English LTR with one toggle.
- WCAG AA contrast in both themes (verified programmatically, all text pairs ≥ 4.5:1), labelled controls, `aria-live` toasts and alerts, progressbar semantics, skip link, visible focus rings, and a focus-trapped modal dialog (Esc to close).
- Basic SEO: meta description, Open Graph/Twitter cards, JSON-LD `WebApplication` schema, `robots.txt`, SVG favicon.

## Demo data

All figures are **fictional sample data** generated relative to today (6 months of history so the charts are alive, current month up to today, one category intentionally over budget so alerts are visible, one recurring item due so “apply due” can be tried). There is no real financial information anywhere in the app, the API, or this repository, and user edits never leave the browser.

## Serverless API (Vercel Functions, Node.js)

| Endpoint | Description |
| --- | --- |
| `GET /api/summary` | Current-month demo summary: income, expense, balance, per-category breakdown (`?month=YYYY-MM` for a specific month) |
| `GET /api/categories` | The 14 bilingual categories with colors and kind |
| `GET /api/seed` | Full fictional demo dataset (transactions, budgets, goals, categories) |

Every response is labelled `{ "demo": true, "notice": "Demo data only: …" }`. Non-GET methods return `405`.

## Tech stack

- **React 18 + TypeScript (strict) + Vite 5** — no UI/chart libraries; charts are hand-built accessible SVG.
- **Pure finance core** (`src/lib/finance.ts`) — framework-free logic for summaries, budgets, alerts, goals, forecasting, recurring schedules, CSV parse/serialize, validation and EGP formatting.
- **Node.js serverless functions** in `api/` for Vercel.
- **Vitest** unit tests + a Node verification script.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173 (API routes need `vercel dev`, UI works without them)
npm test           # 26 unit tests
npm run build      # type-check + production build
node scripts/verify.mjs   # API + contrast + SEO/a11y checks (after build)
npm run preview    # preview the production build
```

## Testing

- **26 Vitest unit tests** covering: balance/income/expense math, edit/delete effects, category shares, 6-month series, budget warning/over levels, safe-to-spend, goal progress & monthly-needed, weekly/monthly recurrence (incl. month-end clamping and idempotent apply), forecast math, CSV export escaping + export→import round-trip + invalid-row skipping, bilingual search/filtering, form validation, EGP formatting (ar/en, negatives, decimals), and demo-seed integrity.
- **`scripts/verify.mjs` — 38 checks**: API handlers (200s, demo labelling, balance identity, invalid-month fallback, 405), WCAG AA contrast ratios for 14 text/background pairs across both themes, built-HTML SEO/meta/lang checks, and accessibility hooks (labels, aria, focus styles, print CSS, responsive breakpoints).

## Project structure

```
api/                 Vercel serverless functions (summary, categories, seed) + shared demo data
src/lib/finance.ts   Pure finance logic (tested)
src/lib/i18n.ts      Arabic/English strings + locale date formatting
src/components/      Accessible SVG charts (donut, monthly bars + balance line)
src/App.tsx          Dashboard, transactions, budgets, goals, recurring, printable report
scripts/verify.mjs   API / contrast / SEO / a11y verification
```

## Roadmap

- Optional cloud sync with real accounts (the API shape is ready for it).
- Multi-currency support with EGP as base and live-ish conversion for freelance income.
- Custom categories and tags; rules-based auto-categorisation on CSV import.
- Bill calendar view and due-date reminders; debt/installment tracking.
- PWA install + offline queue; Arabic voice quick-add (“صرفت ٢٠٠ جنيه مواصلات”).

## License

MIT — built as a portfolio project by [eslamabohamer](https://github.com/eslamabohamer).
