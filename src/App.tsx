import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORIES,
  accountsByKind,
  budgetAlerts,
  budgetStatuses,
  cashFlowForecast,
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
  netWorth,
  safeToSpendPerDay,
  shiftMonth,
  subscriptionSummary,
  summarize,
  toISODate,
  transactionsToCSV,
  upcomingRecurring,
  validateAccount,
  validateBudget,
  validateGoal,
  validateTransaction,
  type Account,
  type AccountKind,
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
import {
  ApiError,
  DEMO_CREDENTIALS,
  api,
  clearSession,
  loadSession,
  saveSession,
  type NotificationItem,
  type Session,
  type User,
} from './lib/api';
import { Donut, MonthlyBars } from './components/Charts';
import { CashFlowForecastView } from './components/CashFlowForecast';
import { SubscriptionsView } from './components/SubscriptionsView';
import { GoalProgress, TxList } from './components/TxList';

type View = 'dashboard' | 'transactions' | 'budgets' | 'goals' | 'recurring' | 'subscriptions' | 'forecast' | 'networth' | 'report';
type Theme = 'light' | 'dark';
type T = (typeof STRINGS)['ar'];

const PREFS_KEY = 'moneytrack:prefs';
// Pre-account versions kept finance data in localStorage; it is no longer
// read (data lives on the server now) and is cleared on first load.
const LEGACY_STATE_KEY = 'moneytrack:v1';

const EMPTY_STATE: FinanceState = { transactions: [], budgets: [], goals: [], recurring: [], accounts: [] };

function loadPrefs(): { lang: Lang; theme: Theme } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return JSON.parse(raw) as { lang: Lang; theme: Theme };
  } catch {
    /* defaults below */
  }
  return { lang: 'ar', theme: 'light' };
}

/** Map an API error code to a localized, user-facing message. */
function describeError(error: unknown, t: T): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'invalid-credentials':
        return t.errInvalidCredentials;
      case 'email-taken':
        return t.errEmailTaken;
      case 'weak-password':
        return t.errWeakPassword;
      case 'invalid-email':
        return t.errInvalidEmail;
      case 'invalid-name':
        return t.errInvalidName;
      case 'too-many-attempts':
        return t.errTooManyAttempts;
      case 'database-not-configured':
      case 'database-unavailable':
      case 'network-error':
        return t.errDatabase;
      case 'unauthorized':
        return t.errUnauthorized;
      case 'budget-exists':
        return t.errBudgetExists;
      case 'invalid-or-expired-token':
        return t.errInvalidToken;
      default:
        return error.status === 400 ? t.errValidation : t.errGeneric;
    }
  }
  return t.errGeneric;
}

const replaceOrAdd = <TItem extends { id: string }>(list: TItem[], item: TItem): TItem[] =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];

export default function App() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { lang, theme } = prefs;
  const t = STRINGS[lang];
  const [session, setSession] = useState<Session | null>(loadSession);
  const [user, setUser] = useState<User | null>(session?.user ?? null);
  const [state, setState] = useState<FinanceState | null>(null);
  const [restoring, setRestoring] = useState(Boolean(session));
  const [restoreError, setRestoreError] = useState('');
  const [restoreNonce, setRestoreNonce] = useState(0);
  // Emailed deep links: /?reset_token=… opens the reset form,
  // /?verify_token=… verifies on load (see effect below).
  const [deepLink] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return { resetToken: params.get('reset_token') ?? '', verifyToken: params.get('verify_token') ?? '' };
    } catch {
      return { resetToken: '', verifyToken: '' };
    }
  });
  const [resetToken, setResetToken] = useState(deepLink.resetToken);
  const [authNotice, setAuthNotice] = useState('');
  const [resendBusy, setResendBusy] = useState(false);
  const [resendMessage, setResendMessage] = useState('');
  const verifyHandledRef = useRef(false);
  const [dbConnected, setDbConnected] = useState<boolean | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [view, setView] = useState<View>('dashboard');
  const [month, setMonth] = useState(currentMonthKey());
  const [toast, setToast] = useState('');
  const [txModal, setTxModal] = useState<Transaction | 'new' | null>(null);
  const [query, setQuery] = useState('');
  const [filterCat, setFilterCat] = useState('all');
  const [filterType, setFilterType] = useState<'all' | TxType>('all');
  const fileRef = useRef<HTMLInputElement>(null);

  const token = session?.token ?? '';
  const data = state ?? EMPTY_STATE;

  useEffect(() => {
    localStorage.removeItem(LEGACY_STATE_KEY);
  }, []);

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.theme = theme;
  }, [prefs, lang, theme]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    api
      .health()
      .then((h) => setDbConnected(h.database.connected))
      .catch(() => setDbConnected(false));
  }, []);

  const signOutLocal = useCallback(() => {
    clearSession();
    setSession(null);
    setUser(null);
    setState(null);
    setRestoring(false);
    setRestoreError('');
  }, []);

  const clearDeepLinkParams = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('reset_token');
      url.searchParams.delete('verify_token');
      window.history.replaceState(null, '', url.toString());
    } catch {
      /* non-browser environment */
    }
  }, []);

  // Handle a ?verify_token= deep link exactly once (single-use token):
  // verify, strip the token from the URL, and report bilingually.
  useEffect(() => {
    if (!deepLink.verifyToken || verifyHandledRef.current) return;
    verifyHandledRef.current = true;
    const hadSession = Boolean(loadSession());
    const report = (message: string) => {
      if (hadSession) setToast(message);
      else setAuthNotice(message);
    };
    report(STRINGS[lang].verifyingEmail);
    api.verifyEmail(deepLink.verifyToken)
      .then(() => {
        setUser((u) => (u ? { ...u, emailVerified: true } : u));
        const saved = loadSession();
        if (saved) {
          const next = { ...saved, user: { ...saved.user, emailVerified: true } };
          saveSession(next);
          setSession(next);
        }
        report(STRINGS[lang].verifySuccess);
      })
      .catch((error: unknown) => report(describeError(error, STRINGS[lang])))
      .finally(clearDeepLinkParams);
    // Runs once for the initial deep link; lang only picks message copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink.verifyToken, clearDeepLinkParams]);

  // Restore a saved session: fetch the user's real data from the server.
  useEffect(() => {
    if (!session || state) return;
    let cancelled = false;
    setRestoring(true);
    api
      .me(session.token)
      .then(({ user: freshUser, state: freshState }) => {
        if (cancelled) return;
        setUser(freshUser);
        setState(freshState);
        setRestoreError('');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          signOutLocal();
          setToast(STRINGS[lang].errUnauthorized);
        } else {
          setRestoreError(describeError(error, STRINGS[lang]));
        }
      })
      .finally(() => {
        if (!cancelled) setRestoring(false);
      });
    return () => {
      cancelled = true;
    };
    // lang is only used for the error toast; re-running on language change
    // would refetch unnecessarily.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, state, restoreNonce, signOutLocal]);

  // In-app notifications (budget alerts, due recurring, near-complete
  // goals) are computed by the server from the user's own data.
  useEffect(() => {
    if (!session || !state) return;
    let cancelled = false;
    api
      .notifications(session.token)
      .then(({ notifications: items }) => {
        if (!cancelled) setNotifications(items);
      })
      .catch(() => {
        /* notifications are best-effort; the dashboard shows the same data */
      });
    return () => {
      cancelled = true;
    };
  }, [session, state]);

  const formatNotification = (item: NotificationItem): string => {
    switch (item.type) {
      case 'budget-over':
        return t.notifBudgetOver
          .replace('{category}', categoryName(item.category, lang))
          .replace('{spent}', money(item.spent))
          .replace('{limit}', money(item.limit));
      case 'budget-near':
        return t.notifBudgetNear
          .replace('{category}', categoryName(item.category, lang))
          .replace('{spent}', money(item.spent))
          .replace('{limit}', money(item.limit));
      case 'recurring-due':
        return (item.overdue ? t.notifRecurringOverdue : t.notifRecurringDue)
          .replace('{title}', item.title)
          .replace('{amount}', money(item.amount))
          .replace('{date}', dateLabel(item.date, lang));
      case 'goal-almost':
        return t.notifGoalAlmost
          .replace('{title}', item.title)
          .replace('{saved}', money(item.saved))
          .replace('{target}', money(item.target));
    }
  };

  const saveProfile = async (name: string) => {
    const { user: freshUser } = await guard(() => api.updateProfile(token, name));
    setUser(freshUser);
    if (session) {
      const next = { ...session, user: freshUser };
      saveSession(next);
      setSession(next);
    }
    setShowProfile(false);
    setToast(t.savedToast);
  };

  const handleAuthed = (newToken: string, newUser: User, newState: FinanceState) => {
    const newSession = { token: newToken, user: newUser };
    saveSession(newSession);
    setSession(newSession);
    setUser(newUser);
    setState(newState);
    setRestoreError('');
    setAuthNotice('');
    setMonth(currentMonthKey());
    setView('dashboard');
  };

  const logout = async () => {
    try {
      if (token) await api.logout(token);
    } catch {
      /* session is discarded locally either way */
    }
    signOutLocal();
  };

  /** Run an API call; an expired/revoked session returns to the login screen. */
  const guard = async <TResult,>(fn: () => Promise<TResult>): Promise<TResult> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        signOutLocal();
        setToast(t.errUnauthorized);
      }
      throw error;
    }
  };

  const summary = useMemo(() => summarize(data.transactions, month), [data, month]);
  const catTotals = useMemo(() => categoryTotals(data.transactions, month), [data, month]);
  const series = useMemo(() => monthlySeries(data.transactions, 6, month), [data, month]);
  const alerts = useMemo(() => budgetAlerts(data, month), [data, month]);
  const statuses = useMemo(() => budgetStatuses(data, month), [data, month]);
  const forecast = useMemo(() => forecastMonth(data, month), [data, month]);
  const safe = useMemo(() => safeToSpendPerDay(data, month), [data, month]);
  const filtered = useMemo(
    () => filterTransactions(data.transactions, { query, category: filterCat, type: filterType, month }),
    [data, query, filterCat, filterType, month],
  );
  const nw = useMemo(() => netWorth(data.accounts), [data]);
  const dueCount = useMemo(
    () => data.recurring.reduce((sum, r) => sum + dueOccurrences(r, toISODate(new Date())).length, 0),
    [data],
  );
  // Read-only 14-day projection of active recurring items (never applied).
  const upcoming = useMemo(() => upcomingRecurring(data, toISODate(new Date()), 14), [data]);
  // Read-only subscriptions projection over active recurring expenses.
  const subs = useMemo(() => subscriptionSummary(data, toISODate(new Date())), [data]);
  // Read-only 3-month cash-flow projection from recurring items + variable-spend average.
  const cashFlow = useMemo(() => cashFlowForecast(data), [data]);
  const daysUntilLabel = (daysUntil: number) =>
    daysUntil === 0 ? t.dueToday : daysUntil === 1 ? t.dueTomorrow : t.dueInDays.replace('{n}', String(daysUntil));

  const money = (n: number) => formatEGP(n, lang);

  /* ----- mutations: every change goes to the server first ----- */

  const saveTransaction = async (tx: Transaction) => {
    const payload = {
      type: tx.type,
      title: tx.title,
      amount: tx.amount,
      category: tx.category,
      date: tx.date,
      note: tx.note ?? null,
    };
    const exists = data.transactions.some((x) => x.id === tx.id);
    const { item } = await guard(() =>
      exists
        ? api.updateItem(token, 'transactions', tx.id, payload)
        : api.createItem(token, 'transactions', payload),
    );
    setState((s) =>
      s
        ? {
            ...s,
            transactions: replaceOrAdd(s.transactions, item).sort((a, b) => (a.date < b.date ? 1 : -1)),
          }
        : s,
    );
    setTxModal(null);
    setToast(t.savedToast);
  };

  const deleteTransaction = async (id: string) => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      await guard(() => api.deleteItem(token, 'transactions', id));
      setState((s) => (s ? { ...s, transactions: s.transactions.filter((x) => x.id !== id) } : s));
      setToast(t.deletedToast);
    } catch (error) {
      setToast(describeError(error, t));
    }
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
    try {
      const text = await file.text();
      // Parsed and de-duplicated on the server against the saved data, so
      // importing the same export twice never doubles anything.
      const { report, state: freshState } = await guard(() => api.importCsv(token, text));
      setState(freshState);
      setToast(
        `${t.importAdded} ${report.added} · ${t.importDuplicates} ${report.duplicates} · ${t.importInvalid} ${report.invalid}`,
      );
    } catch (error) {
      setToast(describeError(error, t));
    }
  };

  const applyDue = async () => {
    try {
      const { added, state: freshState } = await guard(() =>
        api.applyDueRecurring(token, toISODate(new Date())),
      );
      setState(freshState);
      setToast(added === 0 ? t.nothingDue : `${added} ${t.appliedToast} ✓`);
    } catch (error) {
      setToast(describeError(error, t));
    }
  };

  const resetDemo = async () => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      const { state: freshState } = await guard(() => api.resetDemo(token));
      setState(freshState);
      setMonth(currentMonthKey());
      setToast(t.resetToast);
    } catch (error) {
      setToast(describeError(error, t));
    }
  };

  const resendVerification = async () => {
    setResendBusy(true);
    setResendMessage('');
    try {
      const result = await guard(() => api.resendVerification(token));
      if (result.alreadyVerified) {
        setUser((u) => (u ? { ...u, emailVerified: true } : u));
        setResendMessage(t.verificationAlready);
      } else {
        // Honest copy: only claim "sent" when a provider actually sent it.
        setResendMessage(result.mailStatus === 'sent' ? t.verificationSent : t.verificationQueued);
      }
    } catch (error) {
      setToast(describeError(error, t));
    } finally {
      setResendBusy(false);
    }
  };

  const addBudget = async (category: string, limit: number) => {
    const { item } = await guard(() => api.createItem(token, 'budgets', { category, limit }));
    setState((s) => (s ? { ...s, budgets: replaceOrAdd(s.budgets, item) } : s));
    setToast(t.savedToast);
  };
  const updateBudget = async (budget: Budget, limit: number) => {
    const { item } = await guard(() =>
      api.updateItem(token, 'budgets', budget.id, { category: budget.category, limit }),
    );
    setState((s) => (s ? { ...s, budgets: replaceOrAdd(s.budgets, item) } : s));
    setToast(t.savedToast);
  };
  const deleteBudget = async (id: string) => {
    await guard(() => api.deleteItem(token, 'budgets', id));
    setState((s) => (s ? { ...s, budgets: s.budgets.filter((b) => b.id !== id) } : s));
    setToast(t.deletedToast);
  };

  const addGoal = async (payload: Omit<Goal, 'id'>) => {
    const { item } = await guard(() => api.createItem(token, 'goals', payload));
    setState((s) => (s ? { ...s, goals: replaceOrAdd(s.goals, item) } : s));
    setToast(t.savedToast);
  };
  const addGoalSavings = async (goal: Goal, amount: number) => {
    const { item } = await guard(() => api.addGoalSavings(token, goal.id, amount));
    setState((s) => (s ? { ...s, goals: replaceOrAdd(s.goals, item) } : s));
    setToast(t.savedToast);
  };
  const deleteGoal = async (id: string) => {
    await guard(() => api.deleteItem(token, 'goals', id));
    setState((s) => (s ? { ...s, goals: s.goals.filter((g) => g.id !== id) } : s));
    setToast(t.deletedToast);
  };

  const addRecurring = async (payload: Omit<Recurring, 'id'>) => {
    const { item } = await guard(() => api.createItem(token, 'recurring', payload));
    setState((s) => (s ? { ...s, recurring: replaceOrAdd(s.recurring, item) } : s));
    setToast(t.savedToast);
  };
  const toggleRecurring = async (rec: Recurring) => {
    const { item } = await guard(() =>
      api.updateItem(token, 'recurring', rec.id, { ...rec, active: !rec.active }),
    );
    setState((s) => (s ? { ...s, recurring: replaceOrAdd(s.recurring, item) } : s));
  };
  const deleteRecurring = async (id: string) => {
    await guard(() => api.deleteItem(token, 'recurring', id));
    setState((s) => (s ? { ...s, recurring: s.recurring.filter((r) => r.id !== id) } : s));
    setToast(t.deletedToast);
  };

  const saveAccount = async (existing: Account | null, payload: Omit<Account, 'id'>) => {
    const { item } = await guard(() =>
      existing
        ? api.updateItem(token, 'accounts', existing.id, payload)
        : api.createItem(token, 'accounts', payload),
    );
    setState((s) => (s ? { ...s, accounts: replaceOrAdd(s.accounts, item) } : s));
    setToast(t.savedToast);
  };
  const deleteAccount = async (id: string) => {
    await guard(() => api.deleteItem(token, 'accounts', id));
    setState((s) => (s ? { ...s, accounts: s.accounts.filter((a) => a.id !== id) } : s));
    setToast(t.deletedToast);
  };

  const navItems: { id: View; label: string }[] = [
    { id: 'dashboard', label: t.navDashboard },
    { id: 'transactions', label: t.navTransactions },
    { id: 'budgets', label: t.navBudgets },
    { id: 'goals', label: t.navGoals },
    { id: 'recurring', label: t.navRecurring },
    { id: 'subscriptions', label: t.navSubscriptions },
    { id: 'forecast', label: t.navForecast },
    { id: 'networth', label: t.navNetWorth },
    { id: 'report', label: t.navReport },
  ];

  if (resetToken || !session || !user) {
    return (
      <AuthScreen
        key={resetToken ? 'reset' : 'auth'}
        theme={theme}
        t={t}
        dbConnected={dbConnected}
        toast={toast}
        notice={authNotice}
        resetToken={resetToken}
        onToggleLang={() => setPrefs((p) => ({ ...p, lang: lang === 'ar' ? 'en' : 'ar' }))}
        onToggleTheme={() => setPrefs((p) => ({ ...p, theme: theme === 'dark' ? 'light' : 'dark' }))}
        onAuthed={handleAuthed}
        onPasswordReset={() => {
          // Server revoked every session; drop the local one too and
          // land on sign-in with a success notice.
          clearDeepLinkParams();
          setResetToken('');
          signOutLocal();
          setAuthNotice(t.resetSuccess);
        }}
        onCancelReset={() => {
          clearDeepLinkParams();
          setResetToken('');
        }}
      />
    );
  }

  if (!state) {
    return (
      <div className="app">
        <main className="auth-wrap">
          <section className="card auth-card" aria-live="polite">
            <p className="brand-name">{t.appName}</p>
            {restoreError ? (
              <>
                <p className="form-error" role="alert">
                  {restoreError}
                </p>
                <div className="modal-actions">
                  <button type="button" className="btn btn-ghost" onClick={signOutLocal}>
                    {t.signOut}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setRestoreError('');
                      setRestoreNonce((n) => n + 1);
                    }}
                  >
                    {t.retry}
                  </button>
                </div>
              </>
            ) : (
              <p className="card-hint">{restoring ? t.loading : t.loading}</p>
            )}
          </section>
        </main>
      </div>
    );
  }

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
          {user.isDemo && <span className="demo-badge">{t.demoAccountBadge}</span>}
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
          <button
            type="button"
            className="btn btn-ghost notif-btn"
            aria-label={t.notifications}
            aria-expanded={showNotifications}
            onClick={() => setShowNotifications((v) => !v)}
          >
            🔔
            {notifications.length > 0 && <span className="due-pill">{notifications.length}</span>}
          </button>
          <button
            type="button"
            className="user-chip"
            title={user.email}
            aria-label={t.profile}
            onClick={() => setShowProfile(true)}
          >
            {user.name}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void logout()}>
            {t.signOut}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setTxModal('new')}>
            {t.addTransaction}
          </button>
        </div>
      </header>

      {showNotifications && (
        <section className="card notif-panel" aria-label={t.notifications}>
          <div className="card-head">
            <h2>🔔 {t.notifications}</h2>
            <button type="button" className="link-btn" onClick={() => setShowNotifications(false)}>
              {t.cancel}
            </button>
          </div>
          {notifications.length === 0 ? (
            <p className="empty">{t.noNotifications}</p>
          ) : (
            <ul className="alerts-list">
              {notifications.map((item, i) => (
                <li key={i} className={item.type === 'budget-over' ? 'alert-over' : 'alert-warning'}>
                  {formatNotification(item)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {user.isDemo && (
        <div className="demo-strip" role="note">
          <span>{t.demoAccountNote}</span>
          <button type="button" className="link-btn" onClick={() => void resetDemo()}>
            {t.resetDemoData}
          </button>
        </div>
      )}

      {!user.emailVerified && (
        <div className="verify-strip" role="note">
          <span>{t.unverifiedBanner}</span>
          <button
            type="button"
            className="link-btn"
            disabled={resendBusy}
            onClick={() => void resendVerification()}
          >
            {t.resendVerification}
          </button>
          {resendMessage && (
            <span role="status" aria-live="polite">
              {resendMessage}
            </span>
          )}
        </div>
      )}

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

            <section className="card" aria-label={t.upcomingTitle}>
              <div className="card-head">
                <div>
                  <h2>{t.upcomingTitle}</h2>
                  <p className="card-hint">{t.upcomingHint}</p>
                </div>
                <button type="button" className="link-btn" onClick={() => setView('recurring')}>
                  {t.navRecurring}
                </button>
              </div>
              <div className="nw-summary" aria-live="polite">
                <div>
                  <p className="card-label">{t.upcomingDueOut}</p>
                  <p className="nw-figure amount-expense">{money(upcoming.totalOut)}</p>
                </div>
                <div>
                  <p className="card-label">{t.upcomingExpectedIn}</p>
                  <p className="nw-figure amount-income">{money(upcoming.totalIn)}</p>
                </div>
                <div>
                  <p className="card-label">{t.upcomingNet}</p>
                  <p className={`nw-figure ${upcoming.net < 0 ? 'negative' : ''}`}>{money(upcoming.net)}</p>
                </div>
              </div>
              {upcoming.items.length === 0 ? (
                <p className="empty">{t.upcomingEmpty}</p>
              ) : (
                <ul className="tx-list">
                  {upcoming.items.map((item) => (
                    <li key={`${item.recurringId}-${item.date}`} className="tx-row">
                      <span className="tx-cat-dot" style={{ background: categoryById(item.category).color }} aria-hidden="true" />
                      <div className="tx-main">
                        <p className="tx-title">{item.title}</p>
                        <p className="tx-meta">
                          {categoryName(item.category, lang)} · {item.type === 'income' ? t.income : t.expense} ·{' '}
                          {dateLabel(item.date, lang)} · <strong>{daysUntilLabel(item.daysUntil)}</strong>
                        </p>
                      </div>
                      <p className={`tx-amount ${item.type === 'income' ? 'amount-income' : 'amount-expense'}`}>
                        {item.type === 'income' ? '+' : '−'} {money(item.amount)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="card" aria-label={t.subscriptionsTitle}>
              <div className="card-head">
                <div>
                  <h2>{t.subscriptionsTitle}</h2>
                  <p className="card-hint">
                    {subs.items.length === 0
                      ? t.subsEmpty
                      : t.subsDashLine
                          .replace('{count}', String(subs.items.length))
                          .replace('{annual}', money(subs.annualTotal))
                          .replace('{due}', money(subs.dueNext30DaysTotal))}
                  </p>
                </div>
                <button type="button" className="link-btn" onClick={() => setView('subscriptions')}>
                  {t.viewAll}
                </button>
              </div>
              {subs.items.length > 0 && (
                <div className="nw-summary" aria-live="polite">
                  <div>
                    <p className="card-label">{t.subsMonthlyTotal}</p>
                    <p className="nw-figure amount-expense">{money(subs.monthlyTotal)}</p>
                  </div>
                  <div>
                    <p className="card-label">{t.subsAnnualTotal}</p>
                    <p className="nw-figure">{money(subs.annualTotal)}</p>
                  </div>
                  <div>
                    <p className="card-label">{t.subsIncomeShare}</p>
                    <p className="nw-figure">{subs.incomeShare === null ? '—' : formatPercent(subs.incomeShare, lang)}</p>
                  </div>
                  <div>
                    <p className="card-label">{t.subsMostExpensive}</p>
                    <p className="nw-figure">
                      {subs.mostExpensive ? `${subs.mostExpensive.title} · ${money(subs.mostExpensive.monthlyEquivalent)}` : '—'}
                    </p>
                  </div>
                </div>
              )}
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
                  items={filterTransactions(data.transactions, { month }).slice(0, 6)}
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
                {data.goals.length === 0 ? (
                  <p className="empty">{t.noGoals}</p>
                ) : (
                  data.goals.map((g) => <GoalProgress key={g.id} goal={g} lang={lang} t={t} />)
                )}
              </article>
            </section>

            <section className="card" aria-label={t.netWorthTitle}>
              <div className="card-head">
                <h2>{t.netWorthTitle}</h2>
                <button type="button" className="link-btn" onClick={() => setView('networth')}>
                  {t.viewAll}
                </button>
              </div>
              <div className="nw-summary">
                <div>
                  <p className="card-label">{t.netWorthTitle} · {t.netWorthFormula}</p>
                  <p className={`stat-value ${nw.net < 0 ? 'negative' : ''}`}>{money(nw.net)}</p>
                </div>
                <div>
                  <p className="card-label">{t.totalAssets}</p>
                  <p className="nw-figure amount-income">{money(nw.assets)}</p>
                </div>
                <div>
                  <p className="card-label">{t.totalLiabilities}</p>
                  <p className="nw-figure amount-expense">{money(nw.liabilities)}</p>
                </div>
                <div>
                  <p className="card-label">{t.debtRatio}</p>
                  <p className="nw-figure">{nw.debtRatio === null ? '—' : formatPercent(nw.debtRatio, lang)}</p>
                </div>
              </div>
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
            budgets={data.budgets}
            lang={lang}
            t={t}
            onAdd={addBudget}
            onUpdate={updateBudget}
            onDelete={deleteBudget}
          />
        )}

        {view === 'goals' && (
          <GoalsView goals={data.goals} lang={lang} t={t} onAdd={addGoal} onAddSavings={addGoalSavings} onDelete={deleteGoal} />
        )}

        {view === 'recurring' && (
          <RecurringView
            recurring={data.recurring}
            lang={lang}
            t={t}
            dueCount={dueCount}
            onApplyDue={() => void applyDue()}
            onAdd={addRecurring}
            onToggle={toggleRecurring}
            onDelete={deleteRecurring}
          />
        )}

        {view === 'subscriptions' && (
          <SubscriptionsView summary={subs} lang={lang} t={t} onGoRecurring={() => setView('recurring')} />
        )}

        {view === 'forecast' && <CashFlowForecastView forecast={cashFlow} lang={lang} t={t} />}

        {view === 'networth' && (
          <NetWorthView accounts={data.accounts} lang={lang} t={t} onSave={saveAccount} onDelete={deleteAccount} />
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
                {t.generatedOn}: {dateLabel(toISODate(new Date()), lang)} · {user.name} ({user.email})
              </p>
              <div className="report-grid">
                <p>{t.income}: <strong>{money(summary.income)}</strong></p>
                <p>{t.expense}: <strong>{money(summary.expense)}</strong></p>
                <p>{t.balance}: <strong>{money(summary.balance)}</strong></p>
                <p>{t.savingsRate}: <strong>{formatPercent(summary.savingsRate, lang)}</strong></p>
                <p>{t.forecast}: <strong>{money(forecast.projectedExpense)}</strong></p>
                <p>{t.safeToSpend}: <strong>{safe === null ? '—' : money(safe)}</strong></p>
                <p>{t.totalAssets}: <strong>{money(nw.assets)}</strong></p>
                <p>{t.totalLiabilities}: <strong>{money(nw.liabilities)}</strong></p>
                <p>{t.netWorthTitle}: <strong>{money(nw.net)}</strong></p>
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
              {data.goals.map((g) => (
                <GoalProgress key={g.id} goal={g} lang={lang} t={t} />
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="footer">
        <p>{t.footer}</p>
        {dbConnected !== null && (
          <p className="api-status">
            {t.apiNote}: <code>{dbConnected ? 'API ✓ · PostgreSQL ✓' : 'PostgreSQL ✗'}</code> ·{' '}
            <code>/api/health</code> · <code>/api/auth-me</code> · <code>/api/state</code>
          </p>
        )}
      </footer>

      {showProfile && (
        <ProfileModal user={user} t={t} onClose={() => setShowProfile(false)} onSave={saveProfile} />
      )}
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

function AuthScreen({
  theme,
  t,
  dbConnected,
  toast,
  notice,
  resetToken,
  onToggleLang,
  onToggleTheme,
  onAuthed,
  onPasswordReset,
  onCancelReset,
}: {
  theme: Theme;
  t: T;
  dbConnected: boolean | null;
  toast: string;
  notice: string;
  resetToken: string;
  onToggleLang: () => void;
  onToggleTheme: () => void;
  onAuthed: (token: string, user: User, state: FinanceState) => void;
  onPasswordReset: () => void;
  onCancelReset: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(
    resetToken ? 'reset' : 'login',
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const switchMode = (next: 'login' | 'register' | 'forgot' | 'reset') => {
    setMode(next);
    setError('');
    setSuccess('');
  };

  const run = async (fn: () => Promise<{ token: string; user: User; state: FinanceState }>) => {
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      onAuthed(result.token, result.user, result.state);
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(() =>
      mode === 'login' ? api.login(email.trim(), password) : api.register(name.trim(), email.trim(), password),
    );
  };

  const submitForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      setError(t.errInvalidEmail);
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      // Enumeration-safe endpoint: the same generic outcome either way.
      await api.requestPasswordReset(email.trim());
      setSuccess(t.resetRequestSent);
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const submitReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      setError(t.errWeakPassword);
      return;
    }
    if (password !== confirmPassword) {
      setError(t.errPasswordsMismatch);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.resetPassword(resetToken, password);
      onPasswordReset();
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setBusy(false);
    }
  };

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
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn btn-ghost" onClick={onToggleLang}>
            {t.langToggle}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={t.themeToggle}
            aria-pressed={theme === 'dark'}
            onClick={onToggleTheme}
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      <main id="main" className="auth-wrap">
        <section className="card auth-card">
          <h1 className="auth-title">
            {mode === 'forgot' || mode === 'reset' ? t.forgotTitle : t.welcomeBack}
          </h1>
          <p className="card-hint">{mode === 'forgot' || mode === 'reset' ? t.forgotHint : t.authIntro}</p>
          {notice && (
            <p className="form-success" role="status" aria-live="polite">
              {notice}
            </p>
          )}
          {dbConnected === false && (
            <p className="form-error" role="alert">
              {t.dbNotReady}
            </p>
          )}
          {(mode === 'login' || mode === 'register') && (
          <div className="auth-tabs" role="tablist" aria-label={t.signIn}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'tab tab-active' : 'tab'}
              onClick={() => switchMode('login')}
            >
              {t.signIn}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'tab tab-active' : 'tab'}
              onClick={() => switchMode('register')}
            >
              {t.createAccount}
            </button>
          </div>
          )}
          {mode === 'forgot' ? (
            <form onSubmit={(e) => void submitForgot(e)} noValidate>
              <label htmlFor="forgot-email">{t.email}</label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="email"
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              {success && (
                <p className="form-success" role="status" aria-live="polite">
                  {success}
                </p>
              )}
              <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                {t.sendResetLink}
              </button>
              <button type="button" className="link-btn auth-back" onClick={() => switchMode('login')}>
                {t.backToSignIn}
              </button>
            </form>
          ) : mode === 'reset' ? (
            <form onSubmit={(e) => void submitReset(e)} noValidate>
              <label htmlFor="reset-password">{t.newPassword}</label>
              <input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
              />
              <p className="card-hint">{t.passwordHint}</p>
              <label htmlFor="reset-confirm">{t.confirmPassword}</label>
              <input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                dir="ltr"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
              />
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
                {t.resetPasswordBtn}
              </button>
              <button type="button" className="link-btn auth-back" onClick={onCancelReset}>
                {t.backToSignIn}
              </button>
            </form>
          ) : (
          <form onSubmit={submit} noValidate>
            {mode === 'register' && (
              <>
                <label htmlFor="auth-name">{t.name}</label>
                <input
                  id="auth-name"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={60}
                />
              </>
            )}
            <label htmlFor="auth-email">{t.email}</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <label htmlFor="auth-password">{t.password}</label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
            />
            {mode === 'register' && <p className="card-hint">{t.passwordHint}</p>}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
              {mode === 'login' ? t.signIn : t.createAccount}
            </button>
            {mode === 'login' && (
              <button type="button" className="link-btn auth-back" onClick={() => switchMode('forgot')}>
                {t.forgotPassword}
              </button>
            )}
          </form>
          )}

          {(mode === 'login' || mode === 'register') && (
          <div className="demo-box">
            <h2>{t.demoAccountTitle}</h2>
            <p className="card-hint">{t.demoAccountHint}</p>
            <p className="demo-creds" dir="ltr">
              <code>{DEMO_CREDENTIALS.email}</code> · <code>{DEMO_CREDENTIALS.password}</code>
            </p>
            <button
              type="button"
              className="btn btn-ghost auth-submit"
              disabled={busy}
              onClick={() => void run(() => api.login(DEMO_CREDENTIALS.email, DEMO_CREDENTIALS.password))}
            >
              {t.useDemoAccount}
            </button>
          </div>
          )}
        </section>
      </main>
      <footer className="footer">
        <p>{t.footer}</p>
      </footer>
      <div className="toast" role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}

function ProfileModal({
  user,
  t,
  onClose,
  onSave,
}: {
  user: User;
  t: T;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(user.name);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t.errInvalidName);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(name.trim());
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t.profile} onClick={(e) => e.stopPropagation()}>
        <h2>{t.profile}</h2>
        {user.isDemo && <p className="card-hint">{t.demoAccountNote}</p>}
        <form onSubmit={(e) => void submit(e)} noValidate>
          <label htmlFor="profile-name">{t.name}</label>
          <input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
          <label htmlFor="profile-email">{t.email}</label>
          <input id="profile-email" type="email" value={user.email} readOnly dir="ltr" />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {t.save}
            </button>
          </div>
        </form>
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
  onSave: (tx: Transaction) => Promise<void>;
}) {
  const [type, setType] = useState<TxType>(initial?.type ?? 'expense');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [amount, setAmount] = useState(initial ? String(initial.amount) : '');
  const [category, setCategory] = useState(initial?.category ?? 'groceries');
  const [date, setDate] = useState(initial?.date ?? toISODate(new Date()));
  const [note, setNote] = useState(initial?.note === 'recurring' ? '' : initial?.note ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = { title, amount: Number(amount), category, date, type };
    if (validateTransaction(input).length > 0) {
      setError(t.formError);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: initial?.id ?? '',
        ...input,
        note: note.trim() || undefined,
        recurringId: initial?.recurringId,
      });
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setSaving(false);
    }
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
            <button type="submit" className="btn btn-primary" disabled={saving}>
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
  budgets,
  lang,
  t,
  onAdd,
  onUpdate,
  onDelete,
}: {
  statuses: ReturnType<typeof budgetStatuses>;
  budgets: Budget[];
  lang: Lang;
  t: T;
  onAdd: (category: string, limit: number) => Promise<void>;
  onUpdate: (budget: Budget, limit: number) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const used = new Set(budgets.map((b) => b.category));
  const available = ['total', ...CATEGORIES.filter((c) => c.kind === 'expense').map((c) => c.id)].filter((c) => !used.has(c));
  const [pickedCat, setPickedCat] = useState('total');
  const newCat = available.includes(pickedCat) ? pickedCat : available[0] ?? 'total';
  const [newLimit, setNewLimit] = useState('');
  const [error, setError] = useState('');

  const updateLimit = async (budget: Budget, value: string) => {
    const limit = Number(value);
    if (validateBudget(limit).length > 0) {
      setError(t.budgetError);
      return;
    }
    setError('');
    try {
      await onUpdate(budget, limit);
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const addBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    const limit = Number(newLimit);
    if (validateBudget(limit).length > 0 || !newCat) {
      setError(t.budgetError);
      return;
    }
    setError('');
    try {
      await onAdd(newCat, limit);
      setNewLimit('');
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const removeBudget = async (id: string) => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      await onDelete(id);
    } catch (err) {
      setError(describeError(err, t));
    }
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
      {statuses.length === 0 && <p className="empty">{t.noBudgets}</p>}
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
                void updateLimit(s.budget, String(new FormData(e.currentTarget).get('limit')));
              }}
            >
              <label htmlFor={`limit-${s.budget.id}`}>{t.monthlyLimit}</label>
              <input id={`limit-${s.budget.id}`} name="limit" type="number" min="1" step="any" defaultValue={s.budget.limit} />
              <button type="submit" className="btn btn-ghost btn-small">{t.save}</button>
              <button
                type="button"
                className="btn btn-ghost btn-small btn-danger"
                onClick={() => void removeBudget(s.budget.id)}
              >
                {t.delete}
              </button>
            </form>
          </li>
        ))}
      </ul>
      {available.length > 0 && (
        <form className="add-form" onSubmit={(e) => void addBudget(e)}>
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
  goals,
  lang,
  t,
  onAdd,
  onAddSavings,
  onDelete,
}: {
  goals: Goal[];
  lang: Lang;
  t: T;
  onAdd: (payload: Omit<Goal, 'id'>) => Promise<void>;
  onAddSavings: (goal: Goal, amount: number) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState('');
  const [saved, setSaved] = useState('0');
  const [deadline, setDeadline] = useState(toISODate(new Date(new Date().getFullYear(), new Date().getMonth() + 6, 15)));
  const [error, setError] = useState('');

  const addGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validateGoal(title, Number(target), Number(saved), deadline).length > 0) {
      setError(t.goalError);
      return;
    }
    setError('');
    const colors = ['#0c7a55', '#2b6cb0', '#b7791f', '#b83280', '#6b46c1'];
    try {
      await onAdd({
        title: title.trim(),
        target: Number(target),
        saved: Number(saved),
        deadline,
        color: colors[goals.length % colors.length],
      });
      setTitle('');
      setTarget('');
      setSaved('0');
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const addSavings = async (goal: Goal, value: string) => {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError(t.goalError);
      return;
    }
    setError('');
    try {
      await onAddSavings(goal, amount);
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const removeGoal = async (id: string) => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      await onDelete(id);
    } catch (err) {
      setError(describeError(err, t));
    }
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
      {goals.length === 0 && <p className="empty">{t.noGoals}</p>}
      <div className="goals-grid">
        {goals.map((g) => (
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
                void addSavings(g, String(new FormData(e.currentTarget).get('amount')));
                e.currentTarget.reset();
              }}
            >
              <label htmlFor={`save-${g.id}`}>{t.savingsAmount}</label>
              <input id={`save-${g.id}`} name="amount" type="number" min="1" step="any" required />
              <button type="submit" className="btn btn-ghost btn-small">{t.addSavings}</button>
              <button
                type="button"
                className="btn btn-ghost btn-small btn-danger"
                onClick={() => void removeGoal(g.id)}
              >
                {t.delete}
              </button>
            </form>
          </article>
        ))}
      </div>
      <form className="add-form" onSubmit={(e) => void addGoal(e)}>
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

function NetWorthView({
  accounts,
  lang,
  t,
  onSave,
  onDelete,
}: {
  accounts: Account[];
  lang: Lang;
  t: T;
  onSave: (existing: Account | null, payload: Omit<Account, 'id'>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const nw = netWorth(accounts);
  const [editing, setEditing] = useState<Account | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AccountKind>('asset');
  const [balance, setBalance] = useState('');
  const [error, setError] = useState('');

  const startEdit = (account: Account) => {
    setEditing(account);
    setName(account.name);
    setKind(account.kind);
    setBalance(String(account.balance));
    setError('');
  };

  const cancelEdit = () => {
    setEditing(null);
    setName('');
    setKind('asset');
    setBalance('');
    setError('');
  };

  const saveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validateAccount(name, kind, Number(balance)).length > 0) {
      setError(t.accountError);
      return;
    }
    setError('');
    try {
      await onSave(editing, { name: name.trim(), kind, balance: Number(balance) });
      cancelEdit();
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const deleteAccount = async (account: Account) => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      await onDelete(account.id);
      if (editing?.id === account.id) cancelEdit();
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const renderGroup = (groupKind: AccountKind, heading: string, total: number) => {
    const items = accountsByKind(accounts, groupKind);
    return (
      <article className="goal-card">
        <div className="goal-progress-head">
          <h3>{heading}</h3>
          <span className={groupKind === 'asset' ? 'amount-income' : 'amount-expense'}>
            {formatEGP(total, lang)}
          </span>
        </div>
        {items.length === 0 ? (
          <p className="empty">{t.noAccounts}</p>
        ) : (
          <ul className="tx-list">
            {items.map((account) => (
              <li key={account.id} className="tx-row">
                <span
                  className="tx-cat-dot"
                  style={{ background: groupKind === 'asset' ? 'var(--income)' : 'var(--expense)' }}
                  aria-hidden="true"
                />
                <div className="tx-main">
                  <p className="tx-title">{account.name}</p>
                  <p className="tx-meta">{groupKind === 'asset' ? t.asset : t.liability}</p>
                </div>
                <p className={`tx-amount ${groupKind === 'asset' ? 'amount-income' : 'amount-expense'}`}>
                  {groupKind === 'asset' ? '+' : '−'} {formatEGP(account.balance, lang)}
                </p>
                <div className="tx-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => startEdit(account)}
                    aria-label={`${t.edit}: ${account.name}`}
                  >
                    {t.edit}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small btn-danger"
                    onClick={() => void deleteAccount(account)}
                    aria-label={`${t.delete}: ${account.name}`}
                  >
                    {t.delete}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </article>
    );
  };

  return (
    <section className="card" aria-label={t.netWorthTitle}>
      <h2>{t.netWorthTitle}</h2>
      <p className="card-hint">{t.netWorthHint}</p>
      <div className="nw-summary" aria-live="polite">
        <div>
          <p className="card-label">{t.netWorthTitle} · {t.netWorthFormula}</p>
          <p className={`stat-value ${nw.net < 0 ? 'negative' : ''}`}>{formatEGP(nw.net, lang)}</p>
        </div>
        <div>
          <p className="card-label">{t.totalAssets} ({nw.assetCount})</p>
          <p className="nw-figure amount-income">{formatEGP(nw.assets, lang)}</p>
        </div>
        <div>
          <p className="card-label">{t.totalLiabilities} ({nw.liabilityCount})</p>
          <p className="nw-figure amount-expense">{formatEGP(nw.liabilities, lang)}</p>
        </div>
        <div>
          <p className="card-label">{t.debtRatio}</p>
          <p className="nw-figure">{nw.debtRatio === null ? '—' : formatPercent(nw.debtRatio, lang)}</p>
        </div>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={t.debtRatio}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={nw.debtRatio === null ? 0 : Math.min(100, Math.round(nw.debtRatio * 100))}
      >
        <span
          className={`progress-fill ${nw.net < 0 ? 'level-over' : 'level-ok'}`}
          style={{ width: `${nw.debtRatio === null ? 0 : Math.min(100, nw.debtRatio * 100)}%` }}
        />
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="goals-grid">
        {renderGroup('asset', t.assets, nw.assets)}
        {renderGroup('liability', t.liabilities, nw.liabilities)}
      </div>
      <form className="add-form" onSubmit={(e) => void saveAccount(e)}>
        <h3>{editing ? `${t.editAccount}: ${editing.name}` : t.addAccount}</h3>
        <div className="form-row">
          <div>
            <label htmlFor="account-name">{t.accountName}</label>
            <input id="account-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
          </div>
          <div>
            <label htmlFor="account-kind">{t.accountKind}</label>
            <select id="account-kind" value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
              <option value="asset">{t.asset}</option>
              <option value="liability">{t.liability}</option>
            </select>
          </div>
          <div>
            <label htmlFor="account-balance">{t.accountBalance}</label>
            <input
              id="account-balance"
              type="number"
              min="0"
              step="any"
              value={balance}
              onChange={(e) => setBalance(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="btn btn-primary">{editing ? t.save : t.add}</button>
          {editing && (
            <button type="button" className="btn btn-ghost" onClick={cancelEdit}>
              {t.cancel}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function RecurringView({
  recurring,
  lang,
  t,
  dueCount,
  onApplyDue,
  onAdd,
  onToggle,
  onDelete,
}: {
  recurring: Recurring[];
  lang: Lang;
  t: T;
  dueCount: number;
  onApplyDue: () => void;
  onAdd: (payload: Omit<Recurring, 'id'>) => Promise<void>;
  onToggle: (rec: Recurring) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [type, setType] = useState<TxType>('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('subscriptions');
  const [frequency, setFrequency] = useState<Frequency>('monthly');
  const [nextDate, setNextDate] = useState(toISODate(new Date()));
  const [error, setError] = useState('');

  const addRecurring = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validateTransaction({ title, amount: Number(amount), category, date: nextDate, type }).length > 0) {
      setError(t.formError);
      return;
    }
    setError('');
    try {
      await onAdd({
        type,
        title: title.trim(),
        amount: Number(amount),
        category,
        frequency,
        nextDate,
        active: true,
      });
      setTitle('');
      setAmount('');
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const toggle = async (rec: Recurring) => {
    try {
      await onToggle(rec);
    } catch (err) {
      setError(describeError(err, t));
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm(t.confirmDelete)) return;
    try {
      await onDelete(id);
    } catch (err) {
      setError(describeError(err, t));
    }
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
      {recurring.length === 0 && <p className="empty">{t.noRecurring}</p>}
      <ul className="tx-list">
        {recurring.map((r) => {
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
                  onClick={() => void toggle(r)}
                >
                  {r.active ? t.paused : t.active}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small btn-danger"
                  onClick={() => void remove(r.id)}
                >
                  {t.delete}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <form className="add-form" onSubmit={(e) => void addRecurring(e)}>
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

/**
 * Subscriptions view: every active recurring expense (subscriptions grouped
 * separately from other recurring bills), with monthly-equivalent / annual
 * cost, next charge and share, plus a purely local cancellation-savings
 * simulator. Read-only — selection lives in component state only and never
 * touches the server or the user's data.
 */
