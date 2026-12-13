import { describe, expect, it } from 'vitest';
import {
  addFrequency,
  applyDueRecurring,
  budgetAlerts,
  budgetStatuses,
  cashFlowForecast,
  categoryTotals,
  dueOccurrences,
  filterTransactions,
  forecastMonth,
  formatEGP,
  goalMonthlyNeeded,
  goalProgress,
  importTransactionsCSV,
  accountsByKind,
  cancellationSavings,
  monthlyEquivalent,
  monthlySeries,
  netWorth,
  nextChargeDate,
  subscriptionSummary,
  parseTransactionsCSV,
  safeToSpendPerDay,
  seedState,
  shiftMonth,
  summarize,
  transactionsToCSV,
  upcomingRecurring,
  validateAccount,
  validateBudget,
  validateGoal,
  validateTransaction,
  type Account,
  type FinanceState,
  type Recurring,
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
  accounts: [],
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

describe('upcoming bills timeline (next 14 days)', () => {
  const rec = (partial: Partial<Recurring>): Recurring => ({
    id: Math.random().toString(36),
    type: 'expense',
    title: 'Bill',
    amount: 500,
    category: 'utilities',
    frequency: 'monthly',
    nextDate: '2026-12-20',
    active: true,
    ...partial,
  });
  const today = '2026-12-13';

  it('window is [today, today+14): today and day +13 in, day +14 out', () => {
    const state = baseState({
      recurring: [
        rec({ id: 'today', title: 'Today bill', nextDate: '2026-12-13' }),
        rec({ id: 'day13', title: 'Day 13 bill', nextDate: '2026-12-26' }),
        rec({ id: 'day14', title: 'Day 14 bill', nextDate: '2026-12-27' }),
      ],
    });
    const out = upcomingRecurring(state, today, 14);
    expect(out.items.map((i) => [i.recurringId, i.date, i.daysUntil])).toEqual([
      ['today', '2026-12-13', 0],
      ['day13', '2026-12-26', 13],
    ]);
    expect(out.days).toBe(14);
  });

  it('a weekly item occurs twice in the window, never three times', () => {
    const state = baseState({
      recurring: [rec({ id: 'w', title: 'Weekly groceries', amount: 900, category: 'groceries', frequency: 'weekly', nextDate: today })],
    });
    const out = upcomingRecurring(state, today);
    expect(out.items.map((i) => [i.date, i.daysUntil])).toEqual([
      ['2026-12-13', 0],
      ['2026-12-20', 7],
    ]); // 2026-12-27 (+14) is outside the window
    expect(out.totalOut).toBe(1800);
  });

  it('a monthly item occurs once, including across a month boundary', () => {
    const state = baseState({
      recurring: [
        rec({ id: 'rent', title: 'Rent', amount: 9000, category: 'housing', nextDate: '2026-12-20' }),
        rec({ id: 'salary', type: 'income', title: 'Salary', amount: 38500, category: 'salary', nextDate: '2027-01-01' }),
      ],
    });
    // From Dec 25 the salary (Jan 1) is inside 14 days; rent's next is Jan 20, outside.
    const out = upcomingRecurring(state, '2026-12-25', 14);
    expect(out.items.map((i) => [i.recurringId, i.date, i.daysUntil])).toEqual([['salary', '2027-01-01', 7]]);
    // From Dec 13 the rent appears exactly once (next would be Jan 20).
    expect(upcomingRecurring(state, today).items.filter((i) => i.recurringId === 'rent')).toHaveLength(1);
  });

  it('excludes inactive items and advances a past nextDate to its next occurrence', () => {
    const state = baseState({
      recurring: [
        rec({ id: 'paused', title: 'Paused gym', nextDate: '2026-12-14', active: false }),
        // Overdue weekly: Dec 9 is past, so the projection shows Dec 16, not Dec 9.
        rec({ id: 'overdue', title: 'Weekly', frequency: 'weekly', nextDate: '2026-12-09' }),
      ],
    });
    const out = upcomingRecurring(state, today);
    expect(out.items.map((i) => [i.recurringId, i.date, i.daysUntil])).toEqual([
      ['overdue', '2026-12-16', 3],
      ['overdue', '2026-12-23', 10],
    ]);
    // Read-only: nothing in state was mutated or applied.
    expect(state.recurring[1].nextDate).toBe('2026-12-09');
    expect(state.transactions).toHaveLength(0);
  });

  it('sorts by date (expenses before income on the same day) and totals in/out/net', () => {
    const state = baseState({
      recurring: [
        rec({ id: 'in-late', type: 'income', title: 'Freelance', amount: 12000, category: 'freelance', nextDate: '2026-12-18' }),
        rec({ id: 'out-late', title: 'Internet', amount: 940, nextDate: '2026-12-18' }),
        rec({ id: 'out-early', title: 'Subscriptions', amount: 585, category: 'subscriptions', nextDate: '2026-12-14' }),
      ],
    });
    const out = upcomingRecurring(state, today);
    expect(out.items.map((i) => i.recurringId)).toEqual(['out-early', 'out-late', 'in-late']);
    expect(out.items[0]).toMatchObject({ title: 'Subscriptions', category: 'subscriptions', type: 'expense', daysUntil: 1 });
    expect(out.totalOut).toBe(1525);
    expect(out.totalIn).toBe(12000);
    expect(out.net).toBe(10475);
  });

  it('is empty with zero totals when nothing is due', () => {
    expect(upcomingRecurring(baseState(), today)).toEqual({ items: [], totalOut: 0, totalIn: 0, net: 0, days: 14 });
    const far = baseState({ recurring: [rec({ nextDate: '2027-02-01' })] });
    expect(upcomingRecurring(far, today).items).toEqual([]);
    expect(upcomingRecurring(far, today, 0).items).toEqual([]);
  });
});

describe('net worth', () => {
  const accounts: Account[] = [
    { id: 'a1', name: 'Cash', kind: 'asset', balance: 6500 },
    { id: 'a2', name: 'Bank', kind: 'asset', balance: 48200 },
    { id: 'a3', name: 'Wallet', kind: 'asset', balance: 3200 },
    { id: 'l1', name: 'Credit card', kind: 'liability', balance: 8400 },
    { id: 'l2', name: 'Installment', kind: 'liability', balance: 12000 },
  ];

  it('sums assets, subtracts liabilities', () => {
    const nw = netWorth(accounts);
    expect(nw.assets).toBe(57900);
    expect(nw.liabilities).toBe(20400);
    expect(nw.net).toBe(37500);
    expect(nw.assetCount).toBe(3);
    expect(nw.liabilityCount).toBe(2);
    expect(nw.debtRatio).toBeCloseTo(20400 / 57900);
  });

  it('handles empty accounts', () => {
    expect(netWorth([])).toEqual({
      assets: 0, liabilities: 0, net: 0, assetCount: 0, liabilityCount: 0, debtRatio: null,
    });
  });

  it('goes negative when debts exceed assets, ratio above 1', () => {
    const nw = netWorth([
      { id: 'a', name: 'Cash', kind: 'asset', balance: 1000 },
      { id: 'l', name: 'Loan', kind: 'liability', balance: 5000 },
    ]);
    expect(nw.net).toBe(-4000);
    expect(nw.debtRatio).toBe(5);
  });

  it('liabilities with no assets give a null debt ratio, never Infinity', () => {
    const nw = netWorth([{ id: 'l', name: 'Loan', kind: 'liability', balance: 5000 }]);
    expect(nw.net).toBe(-5000);
    expect(nw.debtRatio).toBeNull();
  });

  it('add / edit / delete of an account moves the totals', () => {
    const added = [...accounts, { id: 'a4', name: 'Savings', kind: 'asset' as const, balance: 10000 }];
    expect(netWorth(added).net).toBe(47500);
    const edited = added.map((a) => (a.id === 'l1' ? { ...a, balance: 0 } : a));
    expect(netWorth(edited).net).toBe(55900);
    const deleted = edited.filter((a) => a.id !== 'a2');
    expect(netWorth(deleted).net).toBe(7700);
  });

  it('groups accounts by kind, largest first', () => {
    expect(accountsByKind(accounts, 'asset').map((a) => a.id)).toEqual(['a2', 'a1', 'a3']);
    expect(accountsByKind(accounts, 'liability').map((a) => a.id)).toEqual(['l2', 'l1']);
  });

  it('validates account input', () => {
    expect(validateAccount('Bank', 'asset', 1000)).toEqual([]);
    expect(validateAccount('Card', 'liability', 0)).toEqual([]);
    expect(validateAccount(' ', 'asset', 100)).toContain('name-required');
    expect(validateAccount('Bank', 'asset', -1)).toContain('balance-negative');
    expect(validateAccount('Bank', 'nope', 100)).toContain('kind-invalid');
    expect(validateAccount('Bank', 'asset', Number.NaN)).toContain('balance-negative');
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

describe('cash-flow forecast (next 3 months)', () => {
  const today = new Date(2026, 11, 13); // 13 Dec 2026
  const rec = (partial: Partial<Recurring>): Recurring => ({
    id: Math.random().toString(36),
    type: 'expense',
    title: 'Rec',
    amount: 1000,
    category: 'other',
    frequency: 'monthly',
    nextDate: '2027-01-01',
    active: true,
    ...partial,
  });

  it('converts weekly recurring ×52/12, excludes paused, chains balances', () => {
    const state = baseState({
      transactions: [
        tx({ type: 'income', amount: 30000, category: 'salary', date: '2026-09-01' }),
        tx({ amount: 3000, date: '2026-09-10' }),
        tx({ amount: 6000, date: '2026-10-10' }),
        tx({ amount: 9000, date: '2026-11-10' }),
        // Materialised recurring rent: must NOT enter the variable average.
        tx({ amount: 9000, category: 'housing', date: '2026-11-03', recurringId: 'r-rent' }),
        // Future-dated: excluded from the starting balance.
        tx({ type: 'income', amount: 99999, category: 'salary', date: '2027-01-01' }),
      ],
      recurring: [
        rec({ type: 'income', title: 'Salary', amount: 20000, category: 'salary' }),
        rec({ type: 'income', title: 'Freelance', amount: 1000, category: 'freelance', frequency: 'weekly' }),
        rec({ id: 'r-rent', title: 'Rent', amount: 9000, category: 'housing' }),
        rec({ title: 'Groceries', amount: 900, category: 'groceries', frequency: 'weekly' }),
        rec({ title: 'Gym (paused)', amount: 750, category: 'health', active: false }),
      ],
    });
    const f = cashFlowForecast(state, today);
    expect(f.hasData).toBe(true);
    expect(f.startingBalanceSource).toBe('transactions');
    expect(f.startingBalance).toBe(30000 - 3000 - 6000 - 9000 - 9000);
    expect(f.basisMonths).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(f.averageVariableExpense).toBe(6000); // (3000+6000+9000)/3, rent excluded
    expect(f.recurringIncomeMonthly).toBeCloseTo(20000 + (1000 * 52) / 12);
    expect(f.recurringExpenseMonthly).toBeCloseTo(9000 + (900 * 52) / 12); // paused gym excluded
    expect(f.months.map((m) => m.month)).toEqual(['2027-01', '2027-02', '2027-03']);
    // Non-recurring income is not projected: income is recurring only.
    expect(f.months[0].projectedIncome).toBeCloseTo(f.recurringIncomeMonthly);
    expect(f.months[0].projectedExpense).toBeCloseTo(12900 + 6000);
    expect(f.months[0].startingBalance).toBe(f.startingBalance);
    expect(f.months[1].startingBalance).toBeCloseTo(f.months[0].endingBalance);
    expect(f.months[2].endingBalance).toBeCloseTo(3000 + 3 * (f.recurringIncomeMonthly - 18900));
    expect(f.anyNegative).toBe(false);
    expect(f.firstNegativeMonth).toBeNull();
  });

  it('averages only over complete months that contain transactions', () => {
    const state = baseState({
      transactions: [
        // September: nothing recorded (before the user started) — excluded.
        tx({ type: 'income', amount: 10000, category: 'salary', date: '2026-10-01' }),
        tx({ amount: 4000, date: '2026-11-10' }),
        // Current (incomplete) month never enters the average.
        tx({ amount: 50000, date: '2026-12-05' }),
      ],
    });
    const f = cashFlowForecast(state, today);
    expect(f.basisMonths).toEqual(['2026-10', '2026-11']);
    expect(f.averageVariableExpense).toBe(2000); // 4000 / 2 basis months, not /3
  });

  it('flags a negative projection and names the first negative month', () => {
    const state = baseState({
      transactions: [tx({ type: 'income', amount: 5000, category: 'salary', date: '2026-11-01' })],
      recurring: [
        rec({ type: 'income', title: 'Salary', amount: 10000, category: 'salary' }),
        rec({ title: 'Rent', amount: 9000, category: 'housing' }),
      ],
    });
    // Variable average: Nov has a transaction but no variable expense → 0.
    // Net +1000/month from 5000 would stay positive, so add variable spend:
    state.transactions.push(tx({ amount: 4500, date: '2026-11-10' }));
    const f = cashFlowForecast(state, today);
    expect(f.startingBalance).toBe(500);
    expect(f.averageVariableExpense).toBe(4500);
    expect(f.months[0].net).toBe(10000 - 9000 - 4500);
    expect(f.months[0].endingBalance).toBe(-3000);
    expect(f.months[0].negative).toBe(true);
    expect(f.anyNegative).toBe(true);
    expect(f.firstNegativeMonth).toBe('2027-01');
  });

  it('starts from net worth when accounts exist, never adding transactions', () => {
    const state = baseState({
      transactions: [tx({ type: 'income', amount: 123456, category: 'salary', date: '2026-11-01' })],
      accounts: [
        { id: 'a1', name: 'Bank', kind: 'asset', balance: 50000 },
        { id: 'a2', name: 'Card', kind: 'liability', balance: 8000 },
      ],
    });
    const f = cashFlowForecast(state, today);
    expect(f.startingBalanceSource).toBe('accounts');
    expect(f.startingBalance).toBe(42000);
  });

  it('reports no-data honestly with three zero months', () => {
    const f = cashFlowForecast(baseState(), today);
    expect(f.hasData).toBe(false);
    expect(f.startingBalance).toBe(0);
    expect(f.startingBalanceSource).toBe('none');
    expect(f.basisMonths).toEqual([]);
    expect(f.averageVariableExpense).toBe(0);
    expect(f.months).toHaveLength(3);
    expect(f.months.every((m) => m.endingBalance === 0 && !m.negative)).toBe(true);
    expect(f.anyNegative).toBe(false);
    expect(f.firstNegativeMonth).toBeNull();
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

describe('CSV import duplicate prevention', () => {
  const header = 'date,type,title,category,amount_egp,note';

  it('skips rows that duplicate an existing transaction', () => {
    const existing = [
      tx({ id: 'old-1', date: '2026-12-01', title: 'سوبر ماركت', amount: 250, category: 'groceries' }),
    ];
    // Same date/type/title/category/amount — title spacing/case and a
    // different note do not make it a new transaction.
    const csv = `${header}\n2026-12-01,expense, سوبر   ماركت ,groceries,250.00,ملاحظة مختلفة\n2026-12-02,expense,كافيه,dining,120,\n`;
    const report = importTransactionsCSV(csv, existing);
    expect(report.added).toBe(1);
    expect(report.duplicates).toBe(1);
    expect(report.invalid).toBe(0);
    expect(report.transactions[0].title).toBe('كافيه');
  });

  it('skips rows duplicated inside the file itself (first copy wins)', () => {
    const csv = [
      header,
      '2026-12-03,expense,بنزين,transport,600,أولى',
      '2026-12-03,expense,بنزين,transport,600,ثانية',
      '2026-12-03,expense,بنزين,transport,600.00,ثالثة',
      '2026-12-04,expense,أوبر,transport,150,',
    ].join('\n');
    const report = parseTransactionsCSV(csv);
    expect(report.added).toBe(2);
    expect(report.duplicates).toBe(2);
    expect(report.transactions[0].note).toBe('أولى');
  });

  it('does not treat similar rows with a different amount or date as duplicates', () => {
    const existing = [tx({ date: '2026-12-01', title: 'سوبر ماركت', amount: 250, category: 'groceries' })];
    const csv = [
      header,
      '2026-12-01,expense,سوبر ماركت,groceries,251,', // different amount
      '2026-12-08,expense,سوبر ماركت,groceries,250,', // different date
      '2026-12-01,expense,سوبر ماركت,dining,250,', // different category
      '2026-12-01,income,سوبر ماركت,groceries,250,', // different type
    ].join('\n');
    const report = importTransactionsCSV(csv, existing);
    expect(report.added).toBe(4);
    expect(report.duplicates).toBe(0);
  });

  it('imports a clean file with no duplicates and reports zeros', () => {
    const csv = `${header}\n2026-12-01,income,مرتب,salary,38500,\n2026-12-03,expense,إيجار,housing,9000,\n`;
    const report = importTransactionsCSV(csv, []);
    expect(report).toMatchObject({ added: 2, duplicates: 0, invalid: 0, skipped: 0 });
    expect(report.transactions).toHaveLength(2);
  });

  it('re-importing the same export is a no-op, with a full added/duplicate/invalid report', () => {
    const current = [
      tx({ id: 'a', date: '2026-12-01', type: 'income', title: 'مرتب', amount: 38500, category: 'salary' }),
      tx({ id: 'b', date: '2026-12-03', title: 'إيجار', amount: 9000, category: 'housing' }),
    ];
    const csv = `${transactionsToCSV(current)}bad-row,expense,,groceries,abc,\n`;
    const report = importTransactionsCSV(csv, current);
    expect(report.added).toBe(0);
    expect(report.duplicates).toBe(2);
    expect(report.invalid).toBe(1);
    expect(report.added + report.duplicates + report.invalid).toBe(3);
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
    // Demo balance sheet: fictional accounts, positive net worth.
    expect(seed.accounts.length).toBeGreaterThanOrEqual(5);
    expect(netWorth(seed.accounts).net).toBe(144200);
    expect(seed.accounts.every((a) => validateAccount(a.name, a.kind, a.balance).length === 0)).toBe(true);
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

describe('subscriptions view (derived from recurring expenses)', () => {
  const rec = (partial: Partial<Recurring>): Recurring => ({
    id: Math.random().toString(36),
    type: 'expense',
    title: 'Netflix',
    amount: 300,
    category: 'subscriptions',
    frequency: 'monthly',
    nextDate: '2026-12-20',
    active: true,
    ...partial,
  });
  const today = '2026-12-13';

  it('converts weekly to monthly-equivalent (×52/12) and annual (×52); monthly ×12', () => {
    expect(monthlyEquivalent(900, 'weekly')).toBe(3900); // not 3600
    expect(monthlyEquivalent(585, 'monthly')).toBe(585);
    const s = subscriptionSummary(
      baseState({
        recurring: [
          rec({ id: 'w', title: 'Weekly groceries', amount: 900, category: 'groceries', frequency: 'weekly' }),
          rec({ id: 'm', amount: 585 }),
        ],
      }),
      today,
    );
    const weekly = s.items.find((i) => i.recurringId === 'w')!;
    expect(weekly.monthlyEquivalent).toBe(3900);
    expect(weekly.annualCost).toBe(46800);
    expect(s.items.find((i) => i.recurringId === 'm')!.annualCost).toBe(7020);
    expect(s.monthlyTotal).toBe(4485);
    expect(s.annualTotal).toBe(53820);
    // Sorted most expensive first, with shares of the monthly total.
    expect(s.items.map((i) => i.recurringId)).toEqual(['w', 'm']);
    expect(weekly.share).toBeCloseTo(3900 / 4485);
    expect(s.mostExpensive?.recurringId).toBe('w');
  });

  it('covers ALL active recurring expenses, grouped subscriptions vs other bills', () => {
    const s = subscriptionSummary(
      baseState({
        recurring: [
          rec({ id: 'sub', amount: 585 }),
          rec({ id: 'rent', title: 'Rent', amount: 9000, category: 'housing' }),
          rec({ id: 'net', title: 'Internet', amount: 940, category: 'utilities' }),
          rec({ id: 'salary', type: 'income', title: 'Salary', amount: 38500, category: 'salary' }),
        ],
      }),
      today,
    );
    expect(s.items).toHaveLength(3); // income is never a "subscription"
    expect(s.groups).toEqual([
      { group: 'subscriptions', count: 1, monthlyTotal: 585, annualTotal: 7020 },
      { group: 'bills', count: 2, monthlyTotal: 9940, annualTotal: 119280 },
    ]);
    expect(s.monthlyTotal).toBe(10525);
  });

  it('next charge date: future kept, today kept, past advanced by frequency', () => {
    expect(nextChargeDate(rec({ nextDate: '2026-12-20' }), today)).toBe('2026-12-20');
    expect(nextChargeDate(rec({ nextDate: today }), today)).toBe(today);
    // Overdue monthly (Dec 4) → next real charge Jan 4, not the stale date.
    expect(nextChargeDate(rec({ nextDate: '2026-12-04' }), today)).toBe('2027-01-04');
    expect(nextChargeDate(rec({ frequency: 'weekly', nextDate: '2026-12-09' }), today)).toBe('2026-12-16');
    const s = subscriptionSummary(baseState({ recurring: [rec({ nextDate: '2026-12-20' })] }), today);
    expect(s.items[0]).toMatchObject({ nextChargeDate: '2026-12-20', daysUntilNextCharge: 7 });
  });

  it('paused items are listed separately and excluded from every total', () => {
    const s = subscriptionSummary(
      baseState({
        recurring: [
          rec({ id: 'on', amount: 300 }),
          rec({ id: 'off', title: 'Paused gym', amount: 750, category: 'health', active: false, nextDate: '2026-12-14' }),
        ],
      }),
      today,
    );
    expect(s.items.map((i) => i.recurringId)).toEqual(['on']);
    expect(s.pausedItems.map((i) => i.recurringId)).toEqual(['off']);
    expect(s.pausedItems[0].share).toBe(0);
    expect(s.monthlyTotal).toBe(300);
    expect(s.annualTotal).toBe(3600);
    expect(s.dueNext30DaysTotal).toBe(300); // paused gym due tomorrow does not count
    expect(s.mostExpensive?.recurringId).toBe('on');
  });

  it('income share uses monthly-equivalent recurring income; zero income → null', () => {
    const withIncome = subscriptionSummary(
      baseState({
        recurring: [
          rec({ id: 'sub', amount: 1000 }),
          rec({ id: 'salary', type: 'income', title: 'Salary', amount: 10000, category: 'salary' }),
          // Weekly income 1200 → 5200/month; paused income must not count.
          rec({ id: 'side', type: 'income', title: 'Side gig', amount: 1200, category: 'freelance', frequency: 'weekly' }),
          rec({ id: 'old', type: 'income', title: 'Old job', amount: 99999, category: 'salary', active: false }),
        ],
      }),
      today,
    );
    expect(withIncome.monthlyRecurringIncome).toBe(15200);
    expect(withIncome.incomeShare).toBeCloseTo(1000 / 15200);

    const noIncome = subscriptionSummary(baseState({ recurring: [rec({ amount: 1000 })] }), today);
    expect(noIncome.monthlyRecurringIncome).toBe(0);
    expect(noIncome.incomeShare).toBeNull(); // never Infinity/NaN
  });

  it('charges due in next 30 days count real occurrences in [today, today+30)', () => {
    const s = subscriptionSummary(
      baseState({
        recurring: [
          // Weekly from today: Dec 13, 20, 27, Jan 3, Jan 10 → 5 charges (Jan 12 = +30 excluded).
          rec({ id: 'w', title: 'Weekly', amount: 100, category: 'groceries', frequency: 'weekly', nextDate: today }),
          // Monthly on Jan 12 (= today+30) is outside; Dec 20 is inside.
          rec({ id: 'in', amount: 500, nextDate: '2026-12-20' }),
          rec({ id: 'edge', amount: 700, nextDate: '2027-01-12' }),
        ],
      }),
      today,
    );
    expect(s.dueNext30DaysCount).toBe(6);
    expect(s.dueNext30DaysTotal).toBe(5 * 100 + 500);
  });

  it('empty state: no items, zero totals, null most-expensive and income share', () => {
    const s = subscriptionSummary(baseState(), today);
    expect(s).toMatchObject({
      items: [], pausedItems: [], monthlyTotal: 0, annualTotal: 0,
      monthlyRecurringIncome: 0, incomeShare: null, mostExpensive: null,
      dueNext30DaysTotal: 0, dueNext30DaysCount: 0, groups: [],
    });
  });

  it('cancellation simulator math is hypothetical and selection-only', () => {
    const state = baseState({
      recurring: [
        rec({ id: 'a', amount: 585 }),
        rec({ id: 'b', title: 'Weekly', amount: 900, category: 'groceries', frequency: 'weekly' }),
        rec({ id: 'c', title: 'Rent', amount: 9000, category: 'housing' }),
      ],
    });
    const s = subscriptionSummary(state, today);
    expect(cancellationSavings(s, [])).toEqual({ count: 0, monthlySaved: 0, annualSaved: 0, remainingMonthly: 13485 });
    const sim = cancellationSavings(s, ['a', 'b', 'unknown-id']);
    expect(sim.count).toBe(2);
    expect(sim.monthlySaved).toBe(4485); // 585 + 3900 weekly-equivalent
    expect(sim.annualSaved).toBe(53820);
    expect(sim.remainingMonthly).toBe(9000);
    // Selecting everything leaves zero; data itself is untouched.
    expect(cancellationSavings(s, ['a', 'b', 'c']).remainingMonthly).toBe(0);
    expect(state.recurring.every((r) => r.active)).toBe(true);
    expect(s.monthlyTotal).toBe(13485);
  });
});
