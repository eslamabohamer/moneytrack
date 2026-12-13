/**
 * Shared demo dataset for the MoneyTrack serverless API.
 * FICTIONAL sample data in Egyptian pounds (EGP) — no real financial information.
 */

export const DEMO_NOTICE =
  'Demo data only: fictional sample figures in EGP, generated for illustration. No real financial data.';

export const CATEGORIES = [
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

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Deterministic fictional transactions for the last 6 months, relative to today. */
export function demoTransactions(now = new Date()) {
  const rows = [];
  let n = 0;
  const push = (offset, day, type, title, amount, category) => {
    const base = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const lastDay = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
    const d = Math.min(day, lastDay);
    if (offset === 0 && d > now.getDate()) return;
    n += 1;
    rows.push({ id: `demo-tx-${n}`, type, title, amount, category, date: iso(new Date(base.getFullYear(), base.getMonth(), d)) });
  };
  for (let offset = 5; offset >= 0; offset -= 1) {
    push(offset, 1, 'income', 'مرتب شهري — شركة تقنية', 38500, 'salary');
    if (offset % 2 === 0) push(offset, 14, 'income', 'مشروع Freelance', 12000, 'freelance');
    push(offset, 3, 'expense', 'إيجار الشقة', 9000, 'housing');
    push(offset, 5, 'expense', 'سوبر ماركت', 4200, 'groceries');
    push(offset, 12, 'expense', 'خضار ولحوم', 2100, 'groceries');
    push(offset, 6, 'expense', 'بنزين ومواصلات', 1450, 'transport');
    push(offset, 8, 'expense', 'فاتورة كهرباء ومياه', 1150, 'utilities');
    push(offset, 9, 'expense', 'إنترنت منزلي + موبايل', 940, 'utilities');
    push(offset, 10, 'expense', 'عشاء مع الأصدقاء', 950, 'dining');
    push(offset, 16, 'expense', 'ملابس', 2300, 'shopping');
    push(offset, 4, 'expense', 'اشتراكات', 585, 'subscriptions');
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : -1));
}

export function demoBudgets() {
  return [
    { id: 'budget-total', category: 'total', limit: 32000 },
    { id: 'budget-housing', category: 'housing', limit: 9500 },
    { id: 'budget-groceries', category: 'groceries', limit: 9000 },
    { id: 'budget-dining', category: 'dining', limit: 3000 },
    { id: 'budget-transport', category: 'transport', limit: 3000 },
    { id: 'budget-subscriptions', category: 'subscriptions', limit: 800 },
  ];
}

export function demoGoals(now = new Date()) {
  const inMonths = (m) => iso(new Date(now.getFullYear(), now.getMonth() + m, 15));
  return [
    { id: 'goal-emergency', title: 'صندوق طوارئ — ٣ شهور', target: 120000, saved: 47500, deadline: inMonths(9) },
    { id: 'goal-travel', title: 'سفرية أوروبا', target: 65000, saved: 18200, deadline: inMonths(7) },
    { id: 'goal-laptop', title: 'لابتوب جديد للشغل', target: 55000, saved: 41000, deadline: inMonths(3) },
  ];
}

export function summarizeMonth(transactions, monthKey) {
  let income = 0;
  let expense = 0;
  const byCategory = {};
  for (const tx of transactions) {
    if (!tx.date.startsWith(monthKey)) continue;
    if (tx.type === 'income') income += tx.amount;
    else {
      expense += tx.amount;
      byCategory[tx.category] = (byCategory[tx.category] ?? 0) + tx.amount;
    }
  }
  return { month: monthKey, currency: 'EGP', income, expense, balance: income - expense, byCategory };
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.end(JSON.stringify(payload, null, 2));
}

export function methodGuard(req, res) {
  if (req.method === 'GET') return true;
  sendJson(res, 405, { error: 'Method not allowed', demo: true, notice: DEMO_NOTICE });
  return false;
}
