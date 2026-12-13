import { describe, expect, it } from 'vitest';
import {
  addFrequency,
  applyDueRecurring,
  budgetAlerts,
  budgetStatuses,
  categoryTotals,
  dueOccurrences,
  filterTransactions,
  forecastMonth,
  formatEGP,
  goalMonthlyNeeded,
  goalProgress,
  monthlySeries,
  parseTransactionsCSV,
  safeToSpendPerDay,
  seedState,
  shiftMonth,
  summarize,
  transactionsToCSV,
  validateBudget,
  validateGoal,
  validateTransaction,
  type FinanceState,
  type Transaction,
} from './finance';

const tx = (partial: Partial<Transaction>): Transaction => ({
  id: Math.random().toString(36),
  type: 'expense',
  title: 'Test',
  amount: 100,
  category: 'groceries',
  date: '2026-12-05',
  ...partial,
});

const baseState = (partial: Partial<FinanceState> = {}): FinanceState => ({
  transactions: [],
  budgets: [],
  goals: [],
  recurring: [],
  ...partial,
});

describe('summarize / balance', () => {
  it('adds income, subtracts expenses, ignores other months', () => {
    const s = summarize(
      [
        tx({ type: 'income', amount: 38500, category: 'salary' }),
        tx({ amount: 9000, category: 'housing' }),
        tx({ amount: 1500 }),
        tx({ amount: 9999, date: '2026-11-05' }),
      ],
      '2026-12',
    );
    expect(s.income).toBe(38500);
    expect(s.expense).toBe(10500);
    expect(s.balance).toBe(28000);
    expect(s.count).toBe(3);
    expect(s.savingsRate).toBeCloseTo(28000 / 38500);
  });

  it('handles an empty month', () => {
    expect(summarize([], '2026-12')).toEqual({ income: 0, expense: 0, balance: 0, count: 0, savingsRate: 0 });
  });

  it('editing and deleting a transaction updates totals', () => {
    const list = [tx({ id: 'a', amount: 500 }), tx({ id: 'b', amount: 300 })];
    const edited = list.map((t) => (t.id === 'a' ? { ...t, amount: 800 } : t));
    expect(summarize(edited, '2026-12').expense).toBe(1100);
    const deleted = edited.filter((t) => t.id !== 'b');
    expect(summarize(deleted, '2026-12').expense).toBe(800);
  });
});

describe('category totals & monthly series', () => {
  it('groups by category with shares, sorted desc', () => {
    const totals = categoryTotals(
      [tx({ amount: 300 }), tx({ amount: 100 }), tx({ amount: 600, category: 'dining' })],
      '2026-12',
    );
    expect(totals[0]).toMatchObject({ category: 'dining', total: 600, share: 0.6 });
    expect(totals[1]).toMatchObject({ category: 'groceries', total: 400, share: 0.4 });
  });

  it('builds a 6-month series ending at the given month', () => {
    const series = monthlySeries([tx({ date: '2026-10-02', amount: 700 })], 6, '2026-12');
    expect(series.map((p) => p.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(series[3].expense).toBe(700);
  });

  it('shifts months across year boundaries', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });
});

describe('budgets & alerts', () => {
  const state = baseState({
    transactions: [tx({ amount: 3200, category: 'dining' }), tx({ amount: 5000 })],
    budgets: [
      { id: 'b1', category: 'total', limit: 10000 },
      { id: 'b2', category: 'dining', limit: 3000 },
      { id: 'b3', category: 'groceries', limit: 6000 },
    ],
  });

  it('flags over-budget and near-limit categories', () => {
    const statuses = budgetStatuses(state, '2026-12');
    const dining = statuses.find((s) => s.budget.category === 'dining')!;
    expect(dining.level).toBe('over');
    expect(dining.remaining).toBe(-200);
    const groceries = statuses.find((s) => s.budget.category === 'groceries')!;
    expect(groceries.level).toBe('warning'); // 5000/6000 = 83%
    // dining over + groceries warning + total 8200/10000 = 82% warning
    expect(budgetAlerts(state, '2026-12')).toHaveLength(3);
  });

  it('computes safe-to-spend per day from the total budget', () => {
    // Dec 2026, today = 13th → 19 remaining days incl. today; (10000-8200)/19
    const safe = safeToSpendPerDay(state, '2026-12', new Date(2026, 11, 13));
    expect(safe).toBeCloseTo(1800 / 19);
  });

  it('returns null without a total budget', () => {
    expect(safeToSpendPerDay(baseState(), '2026-12')).toBeNull();
  });
});

describe('goals', () => {
  const goal = { id: 'g', title: 'Trip', target: 60000, saved: 15000, deadline: '2027-06-15', color: '#000' };
  it('progress is clamped 0..1', () => {
    expect(goalProgress(goal)).toBe(0.25);
    expect(goalProgress({ ...goal, saved: 999999 })).toBe(1);
  });
  it('monthly needed spreads the remainder to the deadline', () => {
    // Dec 13 2026 → Jun 15 2027 ≈ 6 months; 45000/6 = 7500
    expect(goalMonthlyNeeded(goal, new Date(2026, 11, 13))).toBe(7500);
    expect(goalMonthlyNeeded({ ...goal, saved: 60000 })).toBe(0);
  });
});

describe('recurring', () => {
  it('advances weekly and monthly dates, clamping month-end', () => {
    expect(addFrequency('2026-12-13', 'weekly')).toBe('2026-12-20');
    expect(addFrequency('2026-01-31', 'monthly')).toBe('2026-02-28');
    expect(addFrequency('2026-12-03', 'monthly')).toBe('2027-01-03');
  });

  it('lists due occurrences and materialises them once', () => {
    const rec = {
      id: 'r1', type: 'expense' as const, title: 'Gym', amount: 750,
      category: 'health', frequency: 'weekly' as const, nextDate: '2026-11-30', active: true,
    };
    expect(dueOccurrences(rec, '2026-12-13')).toEqual(['2026-11-30', '2026-12-07']);
    const { state, added } = applyDueRecurring(baseState({ recurring: [rec] }), '2026-12-13');
    expect(added).toHaveLength(2);
    expect(added.every((t) => t.amount === 750 && t.recurringId === 'r1')).toBe(true);
    expect(state.recurring[0].nextDate).toBe('2026-12-14');
    // Applying again adds nothing new.
    expect(applyDueRecurring(state, '2026-12-13').added).toHaveLength(0);
  });

  it('inactive recurring items never fire', () => {
    const rec = {
      id: 'r2', type: 'expense' as const, title: 'Old', amount: 10,
      category: 'other', frequency: 'monthly' as const, nextDate: '2020-01-01', active: false,
    };
    expect(dueOccurrences(rec, '2026-12-13')).toEqual([]);
  });
});

describe('forecast', () => {
  it('projects month-end from variable daily burn + upcoming recurring', () => {
    const state = baseState({
      transactions: [
        tx({ type: 'income', amount: 40000, category: 'salary', date: '2026-12-01' }),
        tx({ amount: 9000, category: 'housing', date: '2026-12-03' }),
        tx({ amount: 1300, category: 'groceries', date: '2026-12-05' }),
      ],
      recurring: [{
        id: 'r', type: 'expense', title: 'Internet', amount: 940, category: 'utilities',
        frequency: 'monthly', nextDate: '2026-12-20', active: true,
      }],
    });
    // Today Dec 13: variable spend 1300/13 = 100/day × 18 remaining = 1800; +940 recurring.
    const f = forecastMonth(state, '2026-12', new Date(2026, 11, 13));
    expect(f.dailyAverage).toBe(100);
    expect(f.upcomingRecurringExpense).toBe(940);
    expect(f.projectedExpense).toBe(10300 + 1800 + 940);
    expect(f.projectedBalance).toBe(40000 - f.projectedExpense);
  });
});

describe('CSV export / import', () => {
  const list = [
    tx({ id: '1', date: '2026-12-01', type: 'income', title: 'مرتب, شهري', amount: 38500, category: 'salary' }),
    tx({ id: '2', date: '2026-12-03', title: 'إيجار "الشقة"', amount: 9000, category: 'housing', note: 'تحويل بنكي' }),
  ];

  it('exports a BOM header and escaped rows', () => {
    const csv = transactionsToCSV(list);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('date,type,title,category,amount_egp,note');
    expect(csv).toContain('"مرتب, شهري"');
    expect(csv).toContain('38500.00');
  });

  it('round-trips export → import without losing data', () => {
    const { transactions, skipped } = parseTransactionsCSV(transactionsToCSV(list));
    expect(skipped).toBe(0);
    expect(transactions).toHaveLength(2);
    expect(transactions[0]).toMatchObject({ title: 'مرتب, شهري', amount: 38500, type: 'income', category: 'salary' });
    expect(transactions[1]).toMatchObject({ title: 'إيجار "الشقة"', note: 'تحويل بنكي' });
  });

  it('skips invalid rows and reports the count', () => {
    const csv = 'date,type,title,category,amount_egp\n2026-12-01,expense,Ok,groceries,250\nbad,expense,Nope,groceries,abc\n2026-12-02,expense,,groceries,100\n';
    const { transactions, skipped } = parseTransactionsCSV(csv);
    expect(transactions).toHaveLength(1);
    expect(skipped).toBe(2);
  });
});

describe('search & filtering', () => {
  const list = [
    tx({ title: 'سوبر ماركت', amount: 500, date: '2026-12-02' }),
    tx({ title: 'كافيه', amount: 200, category: 'dining', date: '2026-12-04' }),
    tx({ title: 'مرتب', amount: 38500, type: 'income', category: 'salary', date: '2026-12-01' }),
  ];
  it('searches title/category/amount in both languages', () => {
    expect(filterTransactions(list, { query: 'كافيه' })).toHaveLength(1);
    expect(filterTransactions(list, { query: 'dining' })).toHaveLength(1);
    expect(filterTransactions(list, { query: '38500' })).toHaveLength(1);
  });
  it('filters by type, category and month, newest first', () => {
    const out = filterTransactions(list, { type: 'expense', month: '2026-12' });
    expect(out.map((t) => t.title)).toEqual(['كافيه', 'سوبر ماركت']);
    expect(filterTransactions(list, { category: 'salary' })).toHaveLength(1);
  });
});

describe('validation', () => {
  it('rejects empty title, non-positive amount, bad date/category', () => {
    const errors = validateTransaction({ title: ' ', amount: 0, category: 'nope', date: '13/12/2026', type: 'expense' });
    expect(errors).toEqual(expect.arrayContaining(['title-required', 'amount-positive', 'date-invalid', 'category-invalid']));
    expect(validateTransaction({ title: 'Ok', amount: 10, category: 'other', date: '2026-12-13', type: 'expense' })).toEqual([]);
  });
  it('validates goals and budgets', () => {
    expect(validateGoal('Trip', 1000, 2000, '2027-01-01')).toContain('saved-exceeds-target');
    expect(validateGoal('Trip', 1000, 500, '2027-01-01')).toEqual([]);
    expect(validateBudget(0)).toEqual(['limit-positive']);
    expect(validateBudget(5000)).toEqual([]);
  });
});

describe('EGP formatting', () => {
  it('formats Arabic with ج.م. and grouped digits', () => {
    expect(formatEGP(38500, 'ar')).toContain('ج.م.');
    expect(formatEGP(38500, 'ar')).toMatch(/38[,٬]500/);
  });
  it('formats English with EGP prefix and handles negatives', () => {
    expect(formatEGP(1234.5, 'en')).toBe('EGP 1,235');
    expect(formatEGP(-500, 'en')).toContain('500');
    expect(formatEGP(99.9, 'en', { decimals: true })).toBe('EGP 99.90');
  });
});

describe('demo seed', () => {
  const seed = seedState(new Date(2026, 11, 13));
  it('has 6 months of data, budgets, goals and recurring items', () => {
    expect(seed.transactions.length).toBeGreaterThan(80);
    expect(seed.budgets.some((b) => b.category === 'total')).toBe(true);
    expect(seed.goals).toHaveLength(3);
    expect(seed.recurring.length).toBeGreaterThanOrEqual(5);
    const months = new Set(seed.transactions.map((t) => t.date.slice(0, 7)));
    expect(months.size).toBe(6);
  });
  it('current month has income, expenses and a visible budget alert', () => {
    const s = summarize(seed.transactions, '2026-12');
    expect(s.income).toBeGreaterThan(30000);
    expect(s.expense).toBeGreaterThan(10000);
    expect(budgetAlerts(seed, '2026-12').length).toBeGreaterThanOrEqual(1);
    expect(seed.transactions.every((t) => t.date <= '2026-12-13')).toBe(true);
  });
});
