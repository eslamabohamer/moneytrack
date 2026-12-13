/**
 * MoneyTrack API client. All finance data lives on the server in
 * PostgreSQL, scoped to the signed-in user; localStorage only keeps the
 * session token (and UI preferences, handled in App).
 */
import type { Account, Budget, FinanceState, Goal, Recurring, Transaction } from './finance';

export interface User {
  id: string;
  email: string;
  name: string;
  isDemo: boolean;
  emailVerified: boolean;
}

export interface Session {
  token: string;
  user: User;
}

export const DEMO_CREDENTIALS = { email: 'demo@moneytrack.app', password: 'Demo1234!' };

const SESSION_KEY = 'moneytrack:session';

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    return parsed.token && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  opts: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network-error', 'Could not reach the server.');
  }
  const data = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  } & T;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data.error?.code ?? 'server-error',
      data.error?.message ?? 'Something went wrong.',
    );
  }
  return data;
}

interface AuthPayload {
  token: string;
  user: User;
  state: FinanceState;
}

export interface HealthPayload {
  ok: boolean;
  database: { configured: boolean; connected: boolean; schema: string };
  demoAccountReady: boolean;
  mailProviderConfigured?: boolean;
}

export type MailStatus = 'sent' | 'queued-no-provider' | 'failed-provider-error';

export type Collection = 'transactions' | 'budgets' | 'goals' | 'recurring' | 'accounts';
export type ItemOf<C extends Collection> = C extends 'transactions'
  ? Transaction
  : C extends 'budgets'
    ? Budget
    : C extends 'goals'
      ? Goal
      : C extends 'recurring'
        ? Recurring
        : Account;

export type NotificationItem =
  | { type: 'budget-over' | 'budget-near'; category: string; spent: number; limit: number }
  | { type: 'recurring-due'; title: string; amount: number; category: string; txType: 'income' | 'expense'; date: string; overdue: boolean }
  | { type: 'goal-almost'; title: string; saved: number; target: number };

export const api = {
  health: () => request<HealthPayload>('/api/health'),
  register: (name: string, email: string, password: string) =>
    request<AuthPayload>('/api/auth-register', { method: 'POST', body: { name, email, password } }),
  login: (email: string, password: string) =>
    request<AuthPayload>('/api/auth-login', { method: 'POST', body: { email, password } }),
  logout: (token: string) => request<{ ok: boolean }>('/api/auth-logout', { method: 'POST', token }),
  // Enumeration-safe: same response whether or not the email is registered.
  requestPasswordReset: (email: string) =>
    request<{ ok: boolean; message: string }>('/api/auth-request-password-reset', {
      method: 'POST',
      body: { email },
    }),
  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean }>('/api/auth-reset-password', { method: 'POST', body: { token, password } }),
  verifyEmail: (token: string) =>
    request<{ ok: boolean; emailVerified: boolean }>('/api/auth-verify-email', {
      method: 'POST',
      body: { token },
    }),
  resendVerification: (token: string) =>
    request<{ ok: boolean; alreadyVerified: boolean; mailStatus: MailStatus | null }>(
      '/api/auth-resend-verification',
      { method: 'POST', token },
    ),
  me: (token: string) => request<{ user: User; state: FinanceState }>('/api/auth-me', { token }),
  updateProfile: (token: string, name: string) =>
    request<{ user: User }>('/api/auth-me', { method: 'PATCH', token, body: { name } }),
  notifications: (token: string) =>
    request<{ notifications: NotificationItem[]; count: number }>('/api/notifications', { token }),
  listTransactions: (
    token: string,
    params: { q?: string; category?: string; type?: string; month?: string; sort?: string; limit?: number; offset?: number } = {},
  ) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') query.set(key, String(value));
    }
    return request<{ items: Transaction[]; total: number; limit: number; offset: number }>(
      `/api/transactions?${query.toString()}`,
      { token },
    );
  },
  resetDemo: (token: string) =>
    request<{ user: User; state: FinanceState }>('/api/reset-demo', { method: 'POST', token }),
  createItem: <C extends Collection>(token: string, collection: C, payload: unknown) =>
    request<{ item: ItemOf<C> }>(`/api/${collection}`, { method: 'POST', token, body: payload }),
  updateItem: <C extends Collection>(token: string, collection: C, id: string, payload: unknown) =>
    request<{ item: ItemOf<C> }>(`/api/${collection}?id=${encodeURIComponent(id)}`, {
      method: 'PUT',
      token,
      body: payload,
    }),
  deleteItem: (token: string, collection: Collection, id: string) =>
    request<{ ok: boolean }>(`/api/${collection}?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      token,
    }),
  addGoalSavings: (token: string, goalId: string, amount: number) =>
    request<{ item: Goal }>(`/api/goal-savings?id=${encodeURIComponent(goalId)}`, {
      method: 'POST',
      token,
      body: { amount },
    }),
  applyDueRecurring: (token: string, today: string) =>
    request<{ added: number; state: FinanceState }>('/api/apply-due', {
      method: 'POST',
      token,
      body: { today },
    }),
  importCsv: (token: string, csv: string) =>
    request<{ report: { added: number; duplicates: number; invalid: number }; state: FinanceState }>(
      '/api/import',
      { method: 'POST', token, body: { csv } },
    ),
};
