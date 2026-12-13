/**
 * MoneyTrack core finance logic — pure, framework-free, fully unit-tested.
 * All amounts are in Egyptian pounds (EGP). Dates are local YYYY-MM-DD strings.
 * Demo/seed data is fictional and clearly labelled as such in the UI and README.
 */

export type TxType = 'income' | 'expense';
export type Lang = 'ar' | 'en';
export type Frequency = 'weekly' | 'monthly';

export interface Transaction {
  id: string;
  type: TxType;
  title: string;
  amount: number; // always > 0; direction comes from `type`
  category: string;
  date: string; // YYYY-MM-DD
  note?: string;
  recurringId?: string;
}

export interface Budget {
  id: string;
  /** category id, or 'total' for the overall monthly budget */
  category: string;
  limit: number;
}

export interface Goal {
  id: string;
  title: string;
  target: number;
  saved: number;
  deadline: string; // YYYY-MM-DD
  color: string;
}

export interface Recurring {
  id: string;
  type: TxType;
  title: string;
  amount: number;
  category: string;
  frequency: Frequency;
  nextDate: string; // YYYY-MM-DD of the next occurrence
  active: boolean;
}

export interface FinanceState {
  transactions: Transaction[];
  budgets: Budget[];
  goals: Goal[];
  recurring: Recurring[];
}

export interface Category {
  id: string;
  ar: string;
  en: string;
  color: string;
  kind: TxType;
}

export const CATEGORIES: Category[] = [
  { id: 'salary', ar: 'مرتب', en: 'Salary', color: '#0c7a55', kind: 'income' },
  { id: 'freelance', ar: 'عمل حر', en: 'Freelance', color: '#2e9e6b', kind: 'income' },
  { id: 'other-income', ar: 'دخل آخر', en: 'Other income', color: '#7fb069', kind: 'income' },
  { id: 'housing', ar: 'سكن وإيجار', en: 'Housing & rent', color: '#8a5a2b', kind: 'expense' },
  { id: 'groceries', ar: 'بقالة وسوبر ماركت', en: 'Groceries', color: '#3d8b37', kind: 'expense' },
  { id: 'dining', ar: 'أكل بره وكافيهات', en: 'Dining & cafés', color: '#c05621', kind: 'expense' },
  { id: 'transport', ar: 'مواصلات وبنزين', en: 'Transport & fuel', color: '#2b6cb0', kind: 'expense' },
  { id: 'utilities', ar: 'فواتير ومرافق', en: 'Utilities & bills', color: '#b7791f', kind: 'expense' },
  { id: 'health', ar: 'صحة وصيدلية', en: 'Health & pharmacy', color: '#b83280', kind: 'expense' },
  { id: 'shopping', ar: 'تسوق', en: 'Shopping', color: '#6b46c1', kind: 'expense' },
  { id: 'entertainment', ar: 'ترفيه', en: 'Entertainment', color: '#0e7490', kind: 'expense' },
  { id: 'education', ar: 'تعليم وكورسات', en: 'Education & courses', color: '#285e61', kind: 'expense' },
  { id: 'subscriptions', ar: 'اشتراكات', en: 'Subscriptions', color: '#9c4221', kind: 'expense' },
  { id: 'other', ar: 'أخرى', en: 'Other', color: '#5a6b62', kind: 'expense' },
];

export const categoryById = (id: string): Category =>
  CATEGORIES.find((c) => c.id === id) ?? CATEGORIES[CATEGORIES.length - 1];

export const categoryName = (id: string, lang: Lang): string =>
  id === 'total' ? (lang === 'ar' ? 'إجمالي الشهر' : 'Monthly total') : categoryById(id)[lang];

let counter = 0;
export function uid(prefix = 'id'): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ---------------- dates ---------------- */

export const pad = (n: number) => String(n).padStart(2, '0');
export const toISODate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthKeyOf = (isoDate: string) => isoDate.slice(0, 7); // YYYY-MM
export const currentMonthKey = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

export function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export const daysInMonth = (monthKey: string) => {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

export function addFrequency(isoDate: string, frequency: Frequency): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (frequency === 'weekly') return toISODate(new Date(y, m - 1, d + 7));
  const next = new Date(y, m, 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  return toISODate(new Date(next.getFullYear(), next.getMonth(), Math.min(d, lastDay)));
}

/* ---------------- currency ---------------- */

/** Format an amount in EGP. Arabic uses ar-EG (ج.م. with Arabic-Indic digits kept Latin for clarity). */
export function formatEGP(amount: number, lang: Lang, opts: { decimals?: boolean } = {}): string {
  const value = Math.round(amount * 100) / 100;
  const formatted = new Intl.NumberFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-EG', {
    minimumFractionDigits: opts.decimals ? 2 : 0,
    maximumFractionDigits: opts.decimals ? 2 : 0,
  }).format(Math.abs(value));
  const sign = value < 0 ? '−' : '';
  return lang === 'ar' ? `${sign}${formatted} ج.م.` : `${sign}EGP ${formatted}`;
}

export const formatPercent = (ratio: number, lang: Lang) =>
  `${new Intl.NumberFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-EG', { maximumFractionDigits: 0 }).format(
    Math.round(ratio * 100),
  )}%`;

/* ---------------- summaries ---------------- */

export interface MonthSummary {
  income: number;
  expense: number;
  balance: number;
  count: number;
  savingsRate: number; // balance / income, 0 when no income
}

export function summarize(transactions: Transaction[], monthKey: string): MonthSummary {
  let income = 0;
  let expense = 0;
  let count = 0;
  for (const tx of transactions) {
    if (monthKeyOf(tx.date) !== monthKey) continue;
    count += 1;
    if (tx.type === 'income') income += tx.amount;
    else expense += tx.amount;
  }
  const balance = income - expense;
  return { income, expense, balance, count, savingsRate: income > 0 ? balance / income : 0 };
}

export function categoryTotals(
  transactions: Transaction[],
  monthKey: string,
  type: TxType = 'expense',
): { category: string; total: number; share: number }[] {
  const map = new Map<string, number>();
  let grand = 0;
  for (const tx of transactions) {
    if (tx.type !== type || monthKeyOf(tx.date) !== monthKey) continue;
    map.set(tx.category, (map.get(tx.category) ?? 0) + tx.amount);
    grand += tx.amount;
  }
  return [...map.entries()]
    .map(([category, total]) => ({ category, total, share: grand > 0 ? total / grand : 0 }))
    .sort((a, b) => b.total - a.total);
}

export interface MonthPoint extends MonthSummary {
  month: string;
}

export function monthlySeries(transactions: Transaction[], months: number, endMonth: string): MonthPoint[] {
  const points: MonthPoint[] = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const month = shiftMonth(endMonth, -i);
    points.push({ month, ...summarize(transactions, month) });
  }
  return points;
}

/* ---------------- budgets & alerts ---------------- */

export type BudgetLevel = 'ok' | 'warning' | 'over';

export interface BudgetStatus {
  budget: Budget;
  spent: number;
  remaining: number;
  ratio: number; // spent / limit
  level: BudgetLevel;
}

export function budgetStatuses(state: FinanceState, monthKey: string): BudgetStatus[] {
  const totals = new Map(categoryTotals(state.transactions, monthKey).map((t) => [t.category, t.total]));
  const totalSpent = summarize(state.transactions, monthKey).expense;
  return state.budgets
    .map((budget) => {
      const spent = budget.category === 'total' ? totalSpent : totals.get(budget.category) ?? 0;
      const ratio = budget.limit > 0 ? spent / budget.limit : 0;
      const level: BudgetLevel = ratio > 1 ? 'over' : ratio >= 0.8 ? 'warning' : 'ok';
      return { budget, spent, remaining: budget.limit - spent, ratio, level };
    })
    .sort((a, b) => b.ratio - a.ratio);
}

/** Alerts = budgets at ≥80% of their limit (warning) or over it. */
export const budgetAlerts = (state: FinanceState, monthKey: string): BudgetStatus[] =>
  budgetStatuses(state, monthKey).filter((s) => s.level !== 'ok');

/**
 * "Safe to spend per day" (PocketGuard-style): what is left of the total
 * monthly budget spread over the remaining days of the month.
 */
export function safeToSpendPerDay(state: FinanceState, monthKey: string, today = new Date()): number | null {
  const total = state.budgets.find((b) => b.category === 'total');
  if (!total) return null;
  const spent = summarize(state.transactions, monthKey).expense;
  const current = currentMonthKey(today);
  const totalDays = daysInMonth(monthKey);
  // Past month: average leftover per day. Future month: whole month ahead.
  // Current month: remaining budget over the days still left (incl. today).
  const remainingDays =
    monthKey < current ? totalDays : monthKey > current ? totalDays : Math.max(1, totalDays - today.getDate() + 1);
  return (total.limit - spent) / remainingDays;
}

/* ---------------- goals ---------------- */

export const goalProgress = (goal: Goal) =>
  goal.target > 0 ? Math.min(1, Math.max(0, goal.saved / goal.target)) : 0;

/** Monthly amount still needed to hit the goal by its deadline. */
export function goalMonthlyNeeded(goal: Goal, today = new Date()): number {
  const remaining = Math.max(0, goal.target - goal.saved);
  if (remaining === 0) return 0;
  const [y, m, d] = goal.deadline.split('-').map(Number);
  const deadline = new Date(y, m - 1, d);
  const months =
    (deadline.getFullYear() - today.getFullYear()) * 12 +
    (deadline.getMonth() - today.getMonth()) +
    (deadline.getDate() >= today.getDate() ? 0 : -0.5);
  return remaining / Math.max(1, Math.ceil(months));
}

/* ---------------- forecast ---------------- */

export interface Forecast {
  projectedExpense: number;
  projectedBalance: number;
  dailyAverage: number;
  upcomingRecurringExpense: number;
  upcomingRecurringIncome: number;
}

/**
 * Month-end forecast (Wallet/Simplifi-style projected cash flow):
 * average daily spend so far projected over the full month, plus the
 * recurring occurrences still due before month-end.
 */
export function forecastMonth(
  state: FinanceState,
  monthKey: string,
  today = new Date(),
): Forecast {
  const summary = summarize(state.transactions, monthKey);
  const totalDays = daysInMonth(monthKey);
  const isCurrent = monthKey === currentMonthKey(today);
  const elapsed = isCurrent ? Math.max(1, today.getDate()) : totalDays;
  // Fixed costs (rent, bills, subscriptions) are front-loaded, so the daily
  // burn rate is computed from variable spending only — otherwise the
  // forecast would explode in the first week of every month.
  const fixed = categoryTotals(state.transactions, monthKey)
    .filter((t) => ['housing', 'utilities', 'subscriptions'].includes(t.category))
    .reduce((sum, t) => sum + t.total, 0);
  const dailyAverage = Math.max(0, summary.expense - fixed) / elapsed;

  let upcomingExpense = 0;
  let upcomingIncome = 0;
  if (isCurrent) {
    const monthEnd = `${monthKey}-${pad(totalDays)}`;
    for (const rec of state.recurring) {
      if (!rec.active) continue;
      let date = rec.nextDate;
      let guard = 0;
      while (date <= monthEnd && guard < 60) {
        if (date > toISODate(today)) {
          if (rec.type === 'expense') upcomingExpense += rec.amount;
          else upcomingIncome += rec.amount;
        }
        date = addFrequency(date, rec.frequency);
        guard += 1;
      }
    }
  }

  const projectedExpense = isCurrent
    ? summary.expense + dailyAverage * (totalDays - elapsed) + upcomingExpense
    : summary.expense;
  return {
    projectedExpense,
    projectedBalance: summary.income + upcomingIncome - projectedExpense,
    dailyAverage,
    upcomingRecurringExpense: upcomingExpense,
    upcomingRecurringIncome: upcomingIncome,
  };
}

/* ---------------- recurring ---------------- */

/** Occurrences of a recurring item that are due on/before `todayISO`. */
export function dueOccurrences(rec: Recurring, todayISO: string): string[] {
  if (!rec.active) return [];
  const dates: string[] = [];
  let date = rec.nextDate;
  let guard = 0;
  while (date <= todayISO && guard < 120) {
    dates.push(date);
    date = addFrequency(date, rec.frequency);
    guard += 1;
  }
  return dates;
}

/** Materialise every due recurring occurrence into real transactions. */
export function applyDueRecurring(
  state: FinanceState,
  todayISO: string,
): { state: FinanceState; added: Transaction[] } {
  const added: Transaction[] = [];
  const recurring = state.recurring.map((rec) => {
    const due = dueOccurrences(rec, todayISO);
    if (due.length === 0) return rec;
    for (const date of due) {
      added.push({
        id: uid('tx'),
        type: rec.type,
        title: rec.title,
        amount: rec.amount,
        category: rec.category,
        date,
        note: 'recurring',
        recurringId: rec.id,
      });
    }
    return { ...rec, nextDate: addFrequency(due[due.length - 1], rec.frequency) };
  });
  return {
    state: { ...state, recurring, transactions: [...added, ...state.transactions] },
    added,
  };
}

/* ---------------- filtering / search ---------------- */

export interface TxFilter {
  query?: string;
  category?: string; // 'all' or category id
  type?: TxType | 'all';
  month?: string; // YYYY-MM or 'all'
}

export function filterTransactions(transactions: Transaction[], filter: TxFilter): Transaction[] {
  const q = (filter.query ?? '').trim().toLowerCase();
  return transactions
    .filter((tx) => {
      if (filter.month && filter.month !== 'all' && monthKeyOf(tx.date) !== filter.month) return false;
      if (filter.category && filter.category !== 'all' && tx.category !== filter.category) return false;
      if (filter.type && filter.type !== 'all' && tx.type !== filter.type) return false;
      if (q) {
        const haystack = `${tx.title} ${tx.note ?? ''} ${categoryById(tx.category).ar} ${categoryById(tx.category).en} ${tx.amount}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/* ---------------- validation ---------------- */

export interface TxInput {
  title: string;
  amount: number;
  category: string;
  date: string;
  type: TxType;
}

export function validateTransaction(input: TxInput): string[] {
  const errors: string[] = [];
  if (!input.title.trim()) errors.push('title-required');
  if (input.title.trim().length > 80) errors.push('title-too-long');
  if (!Number.isFinite(input.amount) || input.amount <= 0) errors.push('amount-positive');
  if (input.amount > 10_000_000) errors.push('amount-too-large');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) errors.push('date-invalid');
  if (!CATEGORIES.some((c) => c.id === input.category)) errors.push('category-invalid');
  return errors;
}

export function validateGoal(title: string, target: number, saved: number, deadline: string): string[] {
  const errors: string[] = [];
  if (!title.trim()) errors.push('title-required');
  if (!Number.isFinite(target) || target <= 0) errors.push('target-positive');
  if (!Number.isFinite(saved) || saved < 0) errors.push('saved-negative');
  if (saved > target) errors.push('saved-exceeds-target');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) errors.push('date-invalid');
  return errors;
}

export const validateBudget = (limit: number): string[] =>
  Number.isFinite(limit) && limit > 0 && limit <= 10_000_000 ? [] : ['limit-positive'];

/* ---------------- CSV export / import ---------------- */

const csvEscape = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export function transactionsToCSV(transactions: Transaction[]): string {
  const header = 'date,type,title,category,amount_egp,note';
  const rows = [...transactions]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((tx) =>
      [tx.date, tx.type, csvEscape(tx.title), tx.category, tx.amount.toFixed(2), csvEscape(tx.note ?? '')].join(','),
    );
  // BOM so Excel opens Arabic text correctly.
  return `\uFEFF${header}\n${rows.join('\n')}\n`;
}

function parseCSVLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') inQuotes = false;
      else current += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      cells.push(current);
      current = '';
    } else current += ch;
  }
  cells.push(current);
  return cells.map((c) => c.trim());
}

export interface CsvImportResult {
  transactions: Transaction[];
  skipped: number;
}

/** Parse a CSV in the same shape MoneyTrack exports (header row required, any column order). */
export function parseTransactionsCSV(text: string): CsvImportResult {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { transactions: [], skipped: 0 };
  const header = parseCSVLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name: string) => header.indexOf(name);
  const dateI = idx('date');
  const typeI = idx('type');
  const titleI = idx('title');
  const catI = idx('category');
  const amountI = header.findIndex((h) => h.startsWith('amount'));
  const noteI = idx('note');
  if (dateI < 0 || titleI < 0 || amountI < 0) return { transactions: [], skipped: lines.length - 1 };

  const transactions: Transaction[] = [];
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const cells = parseCSVLine(line);
    const amount = Number((cells[amountI] ?? '').replace(/[^0-9.\-]/g, ''));
    const type: TxType = (cells[typeI] ?? '').toLowerCase() === 'income' ? 'income' : 'expense';
    const rawCategory = (cells[catI] ?? '').toLowerCase();
    const category =
      CATEGORIES.find((c) => c.id === rawCategory || c.en.toLowerCase() === rawCategory || c.ar === cells[catI])?.id ??
      (type === 'income' ? 'other-income' : 'other');
    const input: TxInput = {
      title: cells[titleI] ?? '',
      amount: Math.abs(amount),
      category,
      date: cells[dateI] ?? '',
      type,
    };
    if (validateTransaction(input).length > 0) {
      skipped += 1;
      continue;
    }
    transactions.push({ id: uid('tx'), ...input, note: noteI >= 0 ? cells[noteI] || undefined : undefined });
  }
  return { transactions, skipped };
}

/* ---------------- demo seed data (fictional) ---------------- */

/**
 * Realistic fictional demo data in EGP, generated relative to `now` so the
 * current month always has activity and the last 6 months power the charts.
 * This is sample data only — no real financial information.
 */
export function seedState(now = new Date()): FinanceState {
  const transactions: Transaction[] = [];
  let n = 0;
  const push = (
    monthOffset: number,
    day: number,
    type: TxType,
    title: string,
    amount: number,
    category: string,
  ) => {
    const base = new Date(now.getFullYear(), now.getMonth() - monthOffset, 1);
    const lastDay = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
    const d = Math.min(day, lastDay);
    // Current month only contains activity up to today — no future-dated demo rows.
    if (monthOffset === 0 && d > now.getDate()) return;
    n += 1;
    transactions.push({
      id: `seed-tx-${n}`,
      type,
      title,
      amount,
      category,
      date: toISODate(new Date(base.getFullYear(), base.getMonth(), d)),
    });
  };

  // Deterministic variation per month so charts look alive but stable.
  const vary = (base: number, offset: number, spread = 0.12) =>
    Math.round(base * (1 + Math.sin(offset * 2.7 + base) * spread));

  for (let offset = 5; offset >= 0; offset -= 1) {
    push(offset, 1, 'income', 'مرتب شهري — شركة تقنية', 38500, 'salary');
    if (offset % 2 === 0) push(offset, 14, 'income', 'مشروع Freelance — موقع شركة', vary(12000, offset, 0.25), 'freelance');
    push(offset, 3, 'expense', 'إيجار الشقة', 9000, 'housing');
    push(offset, 5, 'expense', 'سوبر ماركت — طلبات الشهر', vary(4200, offset), 'groceries');
    push(offset, 12, 'expense', 'خضار ولحوم — سوق الجمعة', vary(2100, offset), 'groceries');
    push(offset, 19, 'expense', 'سوبر ماركت — إعادة تموين', vary(1600, offset), 'groceries');
    push(offset, 6, 'expense', 'بنزين ومواصلات', vary(1450, offset), 'transport');
    push(offset, 17, 'expense', 'أوبر ومشاوير', vary(780, offset), 'transport');
    push(offset, 8, 'expense', 'فاتورة كهرباء ومياه', vary(1150, offset, 0.2), 'utilities');
    push(offset, 9, 'expense', 'إنترنت منزلي + موبايل', 940, 'utilities');
    push(offset, 10, 'expense', 'عشاء مع الأصدقاء', vary(950, offset, 0.2), 'dining');
    push(offset, 15, 'expense', 'كافيه وقهوة مختصة', vary(620, offset), 'dining');
    push(offset, 21, 'expense', 'طلب أكل — دليفري', vary(540, offset), 'dining');
    push(offset, 11, 'expense', 'صيدلية وفيتامينات', vary(680, offset, 0.3), 'health');
    push(offset, 16, 'expense', 'ملابس وحذاء رياضي', vary(2300, offset, 0.35), 'shopping');
    push(offset, 20, 'expense', 'سينما وخروجة', vary(700, offset), 'entertainment');
    push(offset, 7, 'expense', 'كورس React متقدم', offset === 0 || offset === 3 ? 1800 : 0 + 450, 'education');
    push(offset, 4, 'expense', 'اشتراكات: Netflix + Spotify + iCloud', 585, 'subscriptions');
    if (offset === 0) {
      // Push dining over its demo budget so the alert system is visible.
      push(0, 12, 'expense', 'عزومة عائلية — مطعم', 2100, 'dining');
    }
  }

  const inMonths = (months: number, day = 15) =>
    toISODate(new Date(now.getFullYear(), now.getMonth() + months, day));
  const nextMonthly = (day: number) => {
    const candidate = new Date(now.getFullYear(), now.getMonth(), Math.min(day, 28));
    if (candidate <= now) candidate.setMonth(candidate.getMonth() + 1);
    return toISODate(candidate);
  };
  const nextWeekly = (daysAhead: number) =>
    toISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead));

  return {
    transactions: transactions.sort((a, b) => (a.date < b.date ? 1 : -1)),
    budgets: [
      { id: 'budget-total', category: 'total', limit: 32000 },
      { id: 'budget-housing', category: 'housing', limit: 9500 },
      { id: 'budget-groceries', category: 'groceries', limit: 9000 },
      { id: 'budget-dining', category: 'dining', limit: 3000 },
      { id: 'budget-transport', category: 'transport', limit: 3000 },
      { id: 'budget-utilities', category: 'utilities', limit: 2500 },
      { id: 'budget-shopping', category: 'shopping', limit: 4000 },
      { id: 'budget-health', category: 'health', limit: 2000 },
      { id: 'budget-entertainment', category: 'entertainment', limit: 2000 },
      { id: 'budget-education', category: 'education', limit: 3000 },
      { id: 'budget-subscriptions', category: 'subscriptions', limit: 800 },
    ],
    goals: [
      { id: 'goal-emergency', title: 'صندوق طوارئ — ٣ شهور', target: 120000, saved: 47500, deadline: inMonths(9), color: '#0c7a55' },
      { id: 'goal-travel', title: 'سفرية أوروبا', target: 65000, saved: 18200, deadline: inMonths(7), color: '#2b6cb0' },
      { id: 'goal-laptop', title: 'لابتوب جديد للشغل', target: 55000, saved: 41000, deadline: inMonths(3), color: '#b7791f' },
    ],
    recurring: [
      { id: 'rec-salary', type: 'income', title: 'مرتب شهري — شركة تقنية', amount: 38500, category: 'salary', frequency: 'monthly', nextDate: nextMonthly(1), active: true },
      { id: 'rec-rent', type: 'expense', title: 'إيجار الشقة', amount: 9000, category: 'housing', frequency: 'monthly', nextDate: nextMonthly(3), active: true },
      { id: 'rec-internet', type: 'expense', title: 'إنترنت منزلي + موبايل', amount: 940, category: 'utilities', frequency: 'monthly', nextDate: nextMonthly(9), active: true },
      { id: 'rec-subs', type: 'expense', title: 'اشتراكات: Netflix + Spotify + iCloud', amount: 585, category: 'subscriptions', frequency: 'monthly', nextDate: nextMonthly(4), active: true },
      { id: 'rec-groceries', type: 'expense', title: 'طلبات بقالة أسبوعية', amount: 900, category: 'groceries', frequency: 'weekly', nextDate: nextWeekly(3), active: true },
      { id: 'rec-music', type: 'expense', title: 'اشتراك تطبيق موسيقى', amount: 149, category: 'subscriptions', frequency: 'monthly', nextDate: nextWeekly(-1), active: true },
      { id: 'rec-gym', type: 'expense', title: 'اشتراك جيم', amount: 750, category: 'health', frequency: 'monthly', nextDate: nextMonthly(6), active: false },
    ],
  };
}
