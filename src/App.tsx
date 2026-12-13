import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORIES,
  applyDueRecurring,
  budgetAlerts,
  budgetStatuses,
  categoryById,
  categoryName,
  categoryTotals,
  currentMonthKey,
  dueOccurrences,
  filterTransactions,
  forecastMonth,
  formatEGP,
  formatPercent,
  goalMonthlyNeeded,
  goalProgress,
  monthlySeries,
  parseTransactionsCSV,
  safeToSpendPerDay,
  seedState,
  shiftMonth,
  summarize,
  toISODate,
  transactionsToCSV,
  uid,
  validateBudget,
  validateGoal,
  validateTransaction,
  type Budget,
  type FinanceState,
  type Frequency,
  type Goal,
  type Lang,
  type Recurring,
  type Transaction,
  type TxType,
} from './lib/finance';
import { STRINGS, dateLabel, monthLabel } from './lib/i18n';
import { Donut, MonthlyBars } from './components/Charts';

type View = 'dashboard' | 'transactions' | 'budgets' | 'goals' | 'recurring' | 'report';
type Theme = 'light' | 'dark';

const STATE_KEY = 'moneytrack:v1';
const PREFS_KEY = 'moneytrack:prefs';

function loadState(): FinanceState {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as FinanceState;
      if (Array.isArray(parsed.transactions) && Array.isArray(parsed.budgets)) return parsed;
    }
  } catch {
    /* fall through to seed */
  }
  return seedState();
}

function loadPrefs(): { lang: Lang; theme: Theme } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return JSON.parse(raw) as { lang: Lang; theme: Theme };
  } catch {
    /* defaults below */
  }
  return { lang: 'ar', theme: 'light' };
}

export default function App() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { lang, theme } = prefs;
  const t = STRINGS[lang];
  const [state, setState] = useState<FinanceState>(loadState);
  const [view, setView] = useState<View>('dashboard');
  const [month, setMonth] = useState(currentMonthKey());
  const [toast, setToast] = useState('');
  const [txModal, setTxModal] = useState<Transaction | 'new' | null>(null);
  const [query, setQuery] = useState('');
  const [filterCat, setFilterCat] = useState('all');
  const [filterType, setFilterType] = useState<'all' | TxType>('all');
  const [apiStatus, setApiStatus] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  }, [state]);

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.theme = theme;
  }, [prefs, lang, theme]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  // Demo serverless API (Vercel Functions). Silently absent in plain `vite dev`.
  useEffect(() => {
    fetch('/api/summary')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { demo?: boolean }) => {
        if (data.demo) setApiStatus('/api/summary ✓');
      })
      .catch(() => setApiStatus(''));
  }, []);

  const summary = useMemo(() => summarize(state.transactions, month), [state, month]);
  const catTotals = useMemo(() => categoryTotals(state.transactions, month), [state, month]);
  const series = useMemo(() => monthlySeries(state.transactions, 6, month), [state, month]);
  const alerts = useMemo(() => budgetAlerts(state, month), [state, month]);
  const statuses = useMemo(() => budgetStatuses(state, month), [state, month]);
  const forecast = useMemo(() => forecastMonth(state, month), [state, month]);
  const safe = useMemo(() => safeToSpendPerDay(state, month), [state, month]);
  const filtered = useMemo(
    () => filterTransactions(state.transactions, { query, category: filterCat, type: filterType, month }),
    [state, query, filterCat, filterType, month],
  );
  const dueCount = useMemo(
    () => state.recurring.reduce((sum, r) => sum + dueOccurrences(r, toISODate(new Date())).length, 0),
    [state],
  );

  const money = (n: number) => formatEGP(n, lang);

  const saveTransaction = (tx: Transaction) => {
    setState((s) => {
      const exists = s.transactions.some((x) => x.id === tx.id);
      return {
        ...s,
        transactions: exists ? s.transactions.map((x) => (x.id === tx.id ? tx : x)) : [tx, ...s.transactions],
      };
    });
    setTxModal(null);
    setToast(t.savedToast);
  };

  const deleteTransaction = (id: string) => {
    if (!window.confirm(t.confirmDelete)) return;
    setState((s) => ({ ...s, transactions: s.transactions.filter((x) => x.id !== id) }));
    setToast(t.deletedToast);
  };

  const exportCsv = () => {
    const blob = new Blob([transactionsToCSV(filtered)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `moneytrack-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importCsv = async (file: File) => {
    const text = await file.text();
    const { transactions, skipped } = parseTransactionsCSV(text);
    if (transactions.length > 0) {
      setState((s) => ({ ...s, transactions: [...transactions, ...s.transactions] }));
    }
    setToast(`${t.importedToast} ${transactions.length} · ${skipped} ${t.skippedRows}`);
  };

  const applyDue = () => {
    const { state: next, added } = applyDueRecurring(state, toISODate(new Date()));
    if (added.length === 0) {
      setToast(t.nothingDue);
      return;
    }
    setState(next);
    setToast(`${added.length} ${t.appliedToast} ✓`);
  };

  const resetDemo = () => {
    if (!window.confirm(t.confirmDelete)) return;
    setState(seedState());
    setMonth(currentMonthKey());
    setToast(t.resetToast);
  };

  const navItems: { id: View; label: string }[] = [
    { id: 'dashboard', label: t.navDashboard },
    { id: 'transactions', label: t.navTransactions },
    { id: 'budgets', label: t.navBudgets },
    { id: 'goals', label: t.navGoals },
    { id: 'recurring', label: t.navRecurring },
    { id: 'report', label: t.navReport },
  ];

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        {t.skipToContent}
      </a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 40 40" width="40" height="40">
              <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeWidth="2.5" />
              <path d="M11 26 L17 18 L21 22 L29 12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="29" cy="12" r="2.6" fill="currentColor" />
            </svg>
          </span>
          <div>
            <p className="brand-name">{t.appName}</p>
            <p className="brand-tag">{t.tagline}</p>
          </div>
          <span className="demo-badge">{t.demoBadge}</span>
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setPrefs((p) => ({ ...p, lang: lang === 'ar' ? 'en' : 'ar' }))}>
            {t.langToggle}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={t.themeToggle}
            aria-pressed={theme === 'dark'}
            onClick={() => setPrefs((p) => ({ ...p, theme: theme === 'dark' ? 'light' : 'dark' }))}
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setTxModal('new')}>
            {t.addTransaction}
          </button>
        </div>
      </header>

      <div className="demo-strip" role="note">
        <span>{t.demoNote}</span>
        <button type="button" className="link-btn" onClick={resetDemo}>
          {t.resetDemo}
        </button>
      </div>

      <nav className="tabs" aria-label="MoneyTrack">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={view === item.id ? 'tab tab-active' : 'tab'}
            aria-current={view === item.id ? 'page' : undefined}
            onClick={() => setView(item.id)}
          >
            {item.label}
            {item.id === 'recurring' && dueCount > 0 && <span className="due-pill">{dueCount}</span>}
          </button>
        ))}
        <div className="month-picker">
          <button type="button" className="btn btn-ghost btn-small" aria-label={t.prevMonth} onClick={() => setMonth(shiftMonth(month, -1))}>
            {lang === 'ar' ? '›' : '‹'}
          </button>
          <label className="sr-only" htmlFor="month-input">
            {t.month}
          </label>
          <input id="month-input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          <button type="button" className="btn btn-ghost btn-small" aria-label={t.nextMonth} onClick={() => setMonth(shiftMonth(month, 1))}>
            {lang === 'ar' ? '‹' : '›'}
          </button>
        </div>
      </nav>

      <main id="main" className="main">
        {view === 'dashboard' && (
          <>
            <section className="hero-grid" aria-label={monthLabel(month, lang)}>
              <article className="card hero-card">
                <p className="card-label">{t.balance} · {monthLabel(month, lang)}</p>
                <p className={`hero-balance ${summary.balance < 0 ? 'negative' : ''}`}>{money(summary.balance)}</p>
                <div className="hero-split">
                  <span>
                    <span className="dot dot-income" aria-hidden="true" /> {t.income}: <strong>{money(summary.income)}</strong>
                  </span>
                  <span>
                    <span className="dot dot-expense" aria-hidden="true" /> {t.expense}: <strong>{money(summary.expense)}</strong>
                  </span>
                  <span>
                    {t.savingsRate}: <strong>{formatPercent(summary.savingsRate, lang)}</strong>
                  </span>
                </div>
                <div className="hero-bar" role="progressbar" aria-label={t.expense} aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={summary.income > 0 ? Math.min(100, Math.round((summary.expense / summary.income) * 100)) : 0}>
                  <span style={{ width: `${summary.income > 0 ? Math.min(100, (summary.expense / summary.income) * 100) : 0}%` }} />
                </div>
              </article>
              <article className="card stat-card">
                <p className="card-label">{t.safeToSpend}</p>
                <p className="stat-value">{safe === null ? '—' : money(safe)}</p>
                <p className="card-hint">{t.safeToSpendHint}</p>
              </article>
              <article className="card stat-card">
                <p className="card-label">{t.forecast}</p>
                <p className="stat-value">{money(forecast.projectedExpense)}</p>
                <p className="card-hint">
                  {t.projectedBalance}: <strong className={forecast.projectedBalance < 0 ? 'negative' : ''}>{money(forecast.projectedBalance)}</strong>
                </p>
                <p className="card-hint">{t.forecastHint}</p>
              </article>
              <article className="card stat-card">
                <p className="card-label">{t.topCategory}</p>
                <p className="stat-value stat-value-small">
                  {catTotals[0] ? categoryName(catTotals[0].category, lang) : '—'}
                </p>
                <p className="card-hint">
                  {catTotals[0] ? `${money(catTotals[0].total)} · ${formatPercent(catTotals[0].share, lang)}` : ''}
                </p>
                <p className="card-hint">
                  {t.dailyAverage}: <strong>{money(forecast.dailyAverage)}</strong> · {summary.count} {t.txCount}
                </p>
              </article>
            </section>

            {alerts.length > 0 && (
              <section className="card alerts-card" aria-label={t.alerts}>
                <h2>⚠ {t.alerts}</h2>
                <ul className="alerts-list">
                  {alerts.map((a) => (
                    <li key={a.budget.id} className={a.level === 'over' ? 'alert-over' : 'alert-warning'}>
                      {a.level === 'over' ? t.alertOver : t.alertNear}{' '}
                      <strong>{categoryName(a.budget.category, lang)}</strong> — {money(a.spent)} {t.of} {money(a.budget.limit)} (
                      {formatPercent(a.ratio, lang)})
                      {a.level === 'over' ? ` · ${t.by} ${money(-a.remaining)}` : ` · ${money(a.remaining)} ${t.left}`}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="charts-grid">
              <article className="card">
                <h2>{t.spendingByCategory}</h2>
                {catTotals.length > 0 ? (
                  <Donut data={catTotals} lang={lang} centerLabel={t.expense} />
                ) : (
                  <p className="empty">{t.noTransactions}</p>
                )}
              </article>
              <article className="card">
                <h2>{t.last6Months}</h2>
                <MonthlyBars series={series} lang={lang} incomeLabel={t.chartIncome} expenseLabel={t.chartExpense} />
              </article>
            </section>

            <section className="charts-grid">
              <article className="card">
                <div className="card-head">
                  <h2>{t.recent}</h2>
                  <button type="button" className="link-btn" onClick={() => setView('transactions')}>
                    {t.viewAll}
                  </button>
                </div>
                <TxList
                  items={filterTransactions(state.transactions, { month }).slice(0, 6)}
                  lang={lang}
                  t={t}
                  onEdit={setTxModal}
                  onDelete={deleteTransaction}
                />
              </article>
              <article className="card">
                <div className="card-head">
                  <h2>{t.navGoals}</h2>
                  <button type="button" className="link-btn" onClick={() => setView('goals')}>
                    {t.viewAll}
                  </button>
                </div>
                {state.goals.map((g) => (
                  <GoalProgress key={g.id} goal={g} lang={lang} t={t} />
                ))}
              </article>
            </section>
          </>
        )}

        {view === 'transactions' && (
          <section className="card">
            <div className="toolbar">
              <div className="toolbar-field grow">
                <label htmlFor="tx-search">{t.search}</label>
                <input
                  id="tx-search"
                  type="search"
                  placeholder={t.searchPlaceholder}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="toolbar-field">
                <label htmlFor="tx-cat">{t.filterCategory}</label>
                <select id="tx-cat" value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
                  <option value="all">{t.allCategories}</option>
                  {CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c[lang]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="toolbar-field">
                <label htmlFor="tx-type">{t.filterType}</label>
                <select id="tx-type" value={filterType} onChange={(e) => setFilterType(e.target.value as 'all' | TxType)}>
                  <option value="all">{t.allTypes}</option>
                  <option value="income">{t.income}</option>
                  <option value="expense">{t.expense}</option>
                </select>
              </div>
              <div className="toolbar-actions">
                <button type="button" className="btn btn-ghost" onClick={exportCsv}>
                  ⬇ {t.exportCsv}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => fileRef.current?.click()}>
                  ⬆ {t.importCsv}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  aria-label={t.importCsv}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void importCsv(f);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>
            <p className="card-hint" aria-live="polite">
              {filtered.length} · {t.income}: {money(filtered.filter((x) => x.type === 'income').reduce((s, x) => s + x.amount, 0))} ·{' '}
              {t.expense}: {money(filtered.filter((x) => x.type === 'expense').reduce((s, x) => s + x.amount, 0))}
            </p>
            {filtered.length === 0 ? (
              <p className="empty">{t.noTransactions}</p>
            ) : (
              <TxList items={filtered} lang={lang} t={t} onEdit={setTxModal} onDelete={deleteTransaction} />
            )}
          </section>
        )}

        {view === 'budgets' && (
          <BudgetsView
            statuses={statuses}
            state={state}
            setState={setState}
            lang={lang}
            t={t}
            setToast={setToast}
          />
        )}

        {view === 'goals' && <GoalsView state={state} setState={setState} lang={lang} t={t} setToast={setToast} />}

        {view === 'recurring' && (
          <RecurringView
            state={state}
            setState={setState}
            lang={lang}
            t={t}
            setToast={setToast}
            dueCount={dueCount}
            onApplyDue={applyDue}
          />
        )}

        {view === 'report' && (
          <section className="card">
            <div className="card-head no-print">
              <div>
                <h2>{t.reportTitle}</h2>
                <p className="card-hint">{t.reportHint}</p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => window.print()}>
                🖨 {t.print}
              </button>
            </div>
            <div className="print-area">
              <h2 className="report-title">
                MoneyTrack — {monthLabel(month, lang)}
              </h2>
              <p className="card-hint">
                {t.generatedOn}: {dateLabel(toISODate(new Date()), lang)} · {t.demoBadge}
              </p>
              <div className="report-grid">
                <p>{t.income}: <strong>{money(summary.income)}</strong></p>
                <p>{t.expense}: <strong>{money(summary.expense)}</strong></p>
                <p>{t.balance}: <strong>{money(summary.balance)}</strong></p>
                <p>{t.savingsRate}: <strong>{formatPercent(summary.savingsRate, lang)}</strong></p>
                <p>{t.forecast}: <strong>{money(forecast.projectedExpense)}</strong></p>
                <p>{t.safeToSpend}: <strong>{safe === null ? '—' : money(safe)}</strong></p>
              </div>
              <h3>{t.spendingByCategory}</h3>
              <table className="report-table">
                <thead>
                  <tr>
                    <th scope="col">{t.category}</th>
                    <th scope="col">{t.amount}</th>
                    <th scope="col">%</th>
                  </tr>
                </thead>
                <tbody>
                  {catTotals.map((c) => (
                    <tr key={c.category}>
                      <td>{categoryName(c.category, lang)}</td>
                      <td>{money(c.total)}</td>
                      <td>{formatPercent(c.share, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>{t.budgetsTitle}</h3>
              <table className="report-table">
                <thead>
                  <tr>
                    <th scope="col">{t.category}</th>
                    <th scope="col">{t.spent}</th>
                    <th scope="col">{t.monthlyLimit}</th>
                    <th scope="col">%</th>
                  </tr>
                </thead>
                <tbody>
                  {statuses.map((s) => (
                    <tr key={s.budget.id}>
                      <td>{categoryName(s.budget.category, lang)}</td>
                      <td>{money(s.spent)}</td>
                      <td>{money(s.budget.limit)}</td>
                      <td>{formatPercent(s.ratio, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>{t.goalsTitle}</h3>
              {state.goals.map((g) => (
                <GoalProgress key={g.id} goal={g} lang={lang} t={t} />
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="footer">
        <p>{t.footer}</p>
        {apiStatus && (
          <p className="api-status">
            {t.apiNote}: <code>{apiStatus}</code> · <code>/api/categories</code> · <code>/api/seed</code>
          </p>
        )}
      </footer>

      {txModal && (
        <TxModal
          initial={txModal === 'new' ? null : txModal}
          lang={lang}
          t={t}
          onClose={() => setTxModal(null)}
          onSave={saveTransaction}
        />
      )}
      <div className="toast" role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}

type T = (typeof STRINGS)['ar'];

function TxList({
  items,
  lang,
  t,
  onEdit,
  onDelete,
}: {
  items: Transaction[];
  lang: Lang;
  t: T;
  onEdit: (tx: Transaction) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <ul className="tx-list">
      {items.map((tx) => (
        <li key={tx.id} className="tx-row">
          <span className="tx-cat-dot" style={{ background: categoryById(tx.category).color }} aria-hidden="true" />
          <div className="tx-main">
            <p className="tx-title">{tx.title}</p>
            <p className="tx-meta">
              {categoryName(tx.category, lang)} · {dateLabel(tx.date, lang)}
              {tx.note && tx.note !== 'recurring' ? ` · ${tx.note}` : ''}
              {tx.recurringId ? ' · ↻' : ''}
            </p>
          </div>
          <p className={`tx-amount ${tx.type === 'income' ? 'amount-income' : 'amount-expense'}`}>
            {tx.type === 'income' ? '+' : '−'} {formatEGP(tx.amount, lang)}
          </p>
          <div className="tx-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => onEdit(tx)} aria-label={`${t.edit}: ${tx.title}`}>
              {t.edit}
            </button>
            <button type="button" className="btn btn-ghost btn-small btn-danger" onClick={() => onDelete(tx.id)} aria-label={`${t.delete}: ${tx.title}`}>
              {t.delete}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function GoalProgress({ goal, lang, t }: { goal: Goal; lang: Lang; t: T }) {
  const progress = goalProgress(goal);
  return (
    <div className="goal-progress">
      <div className="goal-progress-head">
        <span>{goal.title}</span>
        <span>
          {formatEGP(goal.saved, lang)} {t.of} {formatEGP(goal.target, lang)} · {formatPercent(progress, lang)}
        </span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={`${t.progressOf}: ${goal.title}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <span style={{ width: `${progress * 100}%`, background: goal.color }} />
      </div>
    </div>
  );
}

function TxModal({
  initial,
  lang,
  t,
  onClose,
  onSave,
}: {
  initial: Transaction | null;
  lang: Lang;
  t: T;
  onClose: () => void;
  onSave: (tx: Transaction) => void;
}) {
  const [type, setType] = useState<TxType>(initial?.type ?? 'expense');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [amount, setAmount] = useState(initial ? String(initial.amount) : '');
  const [category, setCategory] = useState(initial?.category ?? 'groceries');
  const [date, setDate] = useState(initial?.date ?? toISODate(new Date()));
  const [note, setNote] = useState(initial?.note === 'recurring' ? '' : initial?.note ?? '');
  const [error, setError] = useState('');
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        // Keep keyboard focus inside the dialog.
        const dialog = document.querySelector('.modal');
        const focusables = dialog?.querySelectorAll<HTMLElement>('button, input, select, [tabindex]');
        if (!focusables || focusables.length === 0) return;
        const list = [...focusables].filter((el) => !el.hasAttribute('disabled'));
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const changeType = (next: TxType) => {
    setType(next);
    setCategory(CATEGORIES.find((c) => c.kind === next)?.id ?? 'other');
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = { title, amount: Number(amount), category, date, type };
    if (validateTransaction(input).length > 0) {
      setError(t.formError);
      return;
    }
    onSave({ id: initial?.id ?? uid('tx'), ...input, note: note.trim() || undefined, recurringId: initial?.recurringId });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={initial ? t.editTransaction : t.newTransaction}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>{initial ? t.editTransaction : t.newTransaction}</h2>
        <form onSubmit={submit} noValidate>
          <fieldset className="type-toggle">
            <legend>{t.type}</legend>
            <label>
              <input type="radio" name="tx-type" checked={type === 'expense'} onChange={() => changeType('expense')} /> {t.expense}
            </label>
            <label>
              <input type="radio" name="tx-type" checked={type === 'income'} onChange={() => changeType('income')} /> {t.income}
            </label>
          </fieldset>
          <label htmlFor="tx-title">{t.title}</label>
          <input id="tx-title" ref={firstField} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={80} />
          <label htmlFor="tx-amount">{t.amount}</label>
          <input id="tx-amount" type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          <label htmlFor="tx-category">{t.category}</label>
          <select id="tx-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.filter((c) => c.kind === type).map((c) => (
              <option key={c.id} value={c.id}>
                {c[lang]}
              </option>
            ))}
          </select>
          <label htmlFor="tx-date">{t.date}</label>
          <input id="tx-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          <label htmlFor="tx-note">{t.note}</label>
          <input id="tx-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-primary">
              {t.save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BudgetsView({
  statuses,
  state,
  setState,
  lang,
  t,
  setToast,
}: {
  statuses: ReturnType<typeof budgetStatuses>;
  state: FinanceState;
  setState: React.Dispatch<React.SetStateAction<FinanceState>>;
  lang: Lang;
  t: T;
  setToast: (s: string) => void;
}) {
  const used = new Set(state.budgets.map((b) => b.category));
  const available = ['total', ...CATEGORIES.filter((c) => c.kind === 'expense').map((c) => c.id)].filter((c) => !used.has(c));
  const [pickedCat, setPickedCat] = useState('total');
  const newCat = available.includes(pickedCat) ? pickedCat : available[0] ?? 'total';
  const [newLimit, setNewLimit] = useState('');
  const [error, setError] = useState('');

  const updateLimit = (budget: Budget, value: string) => {
    const limit = Number(value);
    if (validateBudget(limit).length > 0) {
      setError(t.budgetError);
      return;
    }
    setError('');
    setState((s) => ({ ...s, budgets: s.budgets.map((b) => (b.id === budget.id ? { ...b, limit } : b)) }));
    setToast(t.savedToast);
  };

  const addBudget = (e: React.FormEvent) => {
    e.preventDefault();
    const limit = Number(newLimit);
    if (validateBudget(limit).length > 0 || !newCat) {
      setError(t.budgetError);
      return;
    }
    setError('');
    setState((s) => ({ ...s, budgets: [...s.budgets, { id: uid('budget'), category: newCat, limit }] }));
    setNewLimit('');
    setToast(t.savedToast);
  };

  return (
    <section className="card">
      <h2>{t.budgetsTitle}</h2>
      <p className="card-hint">{t.budgetsHint}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="budget-list">
        {statuses.map((s) => (
          <li key={s.budget.id} className={`budget-row level-${s.level}`}>
            <div className="budget-head">
              <span className="dot" style={{ background: s.budget.category === 'total' ? 'var(--accent)' : categoryById(s.budget.category).color }} aria-hidden="true" />
              <strong>{categoryName(s.budget.category, lang)}</strong>
              <span className="budget-numbers">
                {formatEGP(s.spent, lang)} {t.of} {formatEGP(s.budget.limit, lang)} · {formatPercent(s.ratio, lang)}
                {s.level === 'over' ? ` · ⚠ ${t.by} ${formatEGP(-s.remaining, lang)}` : ` · ${formatEGP(s.remaining, lang)} ${t.left}`}
              </span>
            </div>
            <div className="progress-track" role="progressbar" aria-label={categoryName(s.budget.category, lang)}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(s.ratio * 100))}>
              <span className={`progress-fill level-${s.level}`} style={{ width: `${Math.min(100, s.ratio * 100)}%` }} />
            </div>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                updateLimit(s.budget, String(new FormData(e.currentTarget).get('limit')));
              }}
            >
              <label htmlFor={`limit-${s.budget.id}`}>{t.monthlyLimit}</label>
              <input id={`limit-${s.budget.id}`} name="limit" type="number" min="1" step="any" defaultValue={s.budget.limit} />
              <button type="submit" className="btn btn-ghost btn-small">{t.save}</button>
              <button
                type="button"
                className="btn btn-ghost btn-small btn-danger"
                onClick={() => {
                  if (window.confirm(t.confirmDelete)) {
                    setState((st) => ({ ...st, budgets: st.budgets.filter((b) => b.id !== s.budget.id) }));
                    setToast(t.deletedToast);
                  }
                }}
              >
                {t.delete}
              </button>
            </form>
          </li>
        ))}
      </ul>
      {available.length > 0 && (
        <form className="add-form" onSubmit={addBudget}>
          <h3>{t.addBudget}</h3>
          <div className="form-row">
            <div>
              <label htmlFor="new-budget-cat">{t.category}</label>
              <select id="new-budget-cat" value={newCat} onChange={(e) => setPickedCat(e.target.value)}>
                {available.map((c) => (
                  <option key={c} value={c}>
                    {categoryName(c, lang)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-budget-limit">{t.monthlyLimit}</label>
              <input id="new-budget-limit" type="number" min="1" step="any" value={newLimit} onChange={(e) => setNewLimit(e.target.value)} required />
            </div>
            <button type="submit" className="btn btn-primary">{t.add}</button>
          </div>
        </form>
      )}
    </section>
  );
}

function GoalsView({
  state,
  setState,
  lang,
  t,
  setToast,
}: {
  state: FinanceState;
  setState: React.Dispatch<React.SetStateAction<FinanceState>>;
  lang: Lang;
  t: T;
  setToast: (s: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState('');
  const [saved, setSaved] = useState('0');
  const [deadline, setDeadline] = useState(toISODate(new Date(new Date().getFullYear(), new Date().getMonth() + 6, 15)));
  const [error, setError] = useState('');

  const addGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (validateGoal(title, Number(target), Number(saved), deadline).length > 0) {
      setError(t.goalError);
      return;
    }
    setError('');
    const colors = ['#0c7a55', '#2b6cb0', '#b7791f', '#b83280', '#6b46c1'];
    setState((s) => ({
      ...s,
      goals: [...s.goals, { id: uid('goal'), title: title.trim(), target: Number(target), saved: Number(saved), deadline, color: colors[s.goals.length % colors.length] }],
    }));
    setTitle('');
    setTarget('');
    setSaved('0');
    setToast(t.savedToast);
  };

  const addSavings = (goal: Goal, value: string) => {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError(t.goalError);
      return;
    }
    setError('');
    setState((s) => ({
      ...s,
      goals: s.goals.map((g) => (g.id === goal.id ? { ...g, saved: Math.min(g.target, g.saved + amount) } : g)),
    }));
    setToast(t.savedToast);
  };

  return (
    <section className="card">
      <h2>{t.goalsTitle}</h2>
      <p className="card-hint">{t.goalsHint}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="goals-grid">
        {state.goals.map((g) => (
          <article key={g.id} className="goal-card">
            <GoalProgress goal={g} lang={lang} t={t} />
            <p className="card-hint">
              {t.deadline}: {dateLabel(g.deadline, lang)}
              {goalProgress(g) >= 1 ? ` · ${t.goalDone}` : ` · ${t.monthlyNeeded}: ${formatEGP(goalMonthlyNeeded(g), lang)}`}
            </p>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                addSavings(g, String(new FormData(e.currentTarget).get('amount')));
                e.currentTarget.reset();
              }}
            >
              <label htmlFor={`save-${g.id}`}>{t.savingsAmount}</label>
              <input id={`save-${g.id}`} name="amount" type="number" min="1" step="any" required />
              <button type="submit" className="btn btn-ghost btn-small">{t.addSavings}</button>
              <button
                type="button"
                className="btn btn-ghost btn-small btn-danger"
                onClick={() => {
                  if (window.confirm(t.confirmDelete)) {
                    setState((s) => ({ ...s, goals: s.goals.filter((x) => x.id !== g.id) }));
                    setToast(t.deletedToast);
                  }
                }}
              >
                {t.delete}
              </button>
            </form>
          </article>
        ))}
      </div>
      <form className="add-form" onSubmit={addGoal}>
        <h3>{t.addGoal}</h3>
        <div className="form-row">
          <div>
            <label htmlFor="goal-title">{t.goalTitle}</label>
            <input id="goal-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={60} />
          </div>
          <div>
            <label htmlFor="goal-target">{t.target}</label>
            <input id="goal-target" type="number" min="1" step="any" value={target} onChange={(e) => setTarget(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="goal-saved">{t.saved}</label>
            <input id="goal-saved" type="number" min="0" step="any" value={saved} onChange={(e) => setSaved(e.target.value)} />
          </div>
          <div>
            <label htmlFor="goal-deadline">{t.deadline}</label>
            <input id="goal-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} required />
          </div>
          <button type="submit" className="btn btn-primary">{t.add}</button>
        </div>
      </form>
    </section>
  );
}

function RecurringView({
  state,
  setState,
  lang,
  t,
  setToast,
  dueCount,
  onApplyDue,
}: {
  state: FinanceState;
  setState: React.Dispatch<React.SetStateAction<FinanceState>>;
  lang: Lang;
  t: T;
  setToast: (s: string) => void;
  dueCount: number;
  onApplyDue: () => void;
}) {
  const [type, setType] = useState<TxType>('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('subscriptions');
  const [frequency, setFrequency] = useState<Frequency>('monthly');
  const [nextDate, setNextDate] = useState(toISODate(new Date()));
  const [error, setError] = useState('');

  const addRecurring = (e: React.FormEvent) => {
    e.preventDefault();
    if (validateTransaction({ title, amount: Number(amount), category, date: nextDate, type }).length > 0) {
      setError(t.formError);
      return;
    }
    setError('');
    const rec: Recurring = { id: uid('rec'), type, title: title.trim(), amount: Number(amount), category, frequency, nextDate, active: true };
    setState((s) => ({ ...s, recurring: [...s.recurring, rec] }));
    setTitle('');
    setAmount('');
    setToast(t.savedToast);
  };

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>{t.recurringTitle}</h2>
          <p className="card-hint">{t.recurringHint}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={onApplyDue}>
          ↻ {t.applyDue}
          {dueCount > 0 ? ` (${dueCount} ${t.dueNow})` : ''}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="tx-list">
        {state.recurring.map((r) => {
          const due = dueOccurrences(r, toISODate(new Date())).length;
          return (
            <li key={r.id} className="tx-row">
              <span className="tx-cat-dot" style={{ background: categoryById(r.category).color }} aria-hidden="true" />
              <div className="tx-main">
                <p className="tx-title">
                  {r.title} {due > 0 && <span className="due-pill">{due} {t.dueNow}</span>}
                </p>
                <p className="tx-meta">
                  {categoryName(r.category, lang)} · {r.frequency === 'weekly' ? t.weekly : t.monthly} · {t.nextDate}: {dateLabel(r.nextDate, lang)} ·{' '}
                  {r.active ? t.active : t.paused}
                </p>
              </div>
              <p className={`tx-amount ${r.type === 'income' ? 'amount-income' : 'amount-expense'}`}>
                {r.type === 'income' ? '+' : '−'} {formatEGP(r.amount, lang)}
              </p>
              <div className="tx-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  aria-pressed={r.active}
                  onClick={() =>
                    setState((s) => ({ ...s, recurring: s.recurring.map((x) => (x.id === r.id ? { ...x, active: !x.active } : x)) }))
                  }
                >
                  {r.active ? t.paused : t.active}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small btn-danger"
                  onClick={() => {
                    if (window.confirm(t.confirmDelete)) {
                      setState((s) => ({ ...s, recurring: s.recurring.filter((x) => x.id !== r.id) }));
                      setToast(t.deletedToast);
                    }
                  }}
                >
                  {t.delete}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <form className="add-form" onSubmit={addRecurring}>
        <h3>{t.addRecurring}</h3>
        <div className="form-row">
          <div>
            <label htmlFor="rec-type">{t.type}</label>
            <select
              id="rec-type"
              value={type}
              onChange={(e) => {
                const next = e.target.value as TxType;
                setType(next);
                setCategory(CATEGORIES.find((c) => c.kind === next)?.id ?? 'other');
              }}
            >
              <option value="expense">{t.expense}</option>
              <option value="income">{t.income}</option>
            </select>
          </div>
          <div>
            <label htmlFor="rec-title">{t.title}</label>
            <input id="rec-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={80} />
          </div>
          <div>
            <label htmlFor="rec-amount">{t.amount}</label>
            <input id="rec-amount" type="number" min="1" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="rec-category">{t.category}</label>
            <select id="rec-category" value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.filter((c) => c.kind === type).map((c) => (
                <option key={c.id} value={c.id}>
                  {c[lang]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rec-frequency">{t.frequency}</label>
            <select id="rec-frequency" value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency)}>
              <option value="monthly">{t.monthly}</option>
              <option value="weekly">{t.weekly}</option>
            </select>
          </div>
          <div>
            <label htmlFor="rec-next">{t.nextDate}</label>
            <input id="rec-next" type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} required />
          </div>
          <button type="submit" className="btn btn-primary">{t.add}</button>
        </div>
      </form>
    </section>
  );
}
