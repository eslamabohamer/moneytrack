/** Server-side input validation — the API never trusts the client. */
import { CATEGORY_IDS, categoryKind } from './categories.js';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code, message) => new ApiError(400, code, message);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Normalized email, or '' when the value cannot be an email address. */
export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return EMAIL_RE.test(email) && email.length <= 254 ? email : '';
}

/** Throws weak-password unless the value is an acceptable new password. */
export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw badRequest('weak-password', 'Password must be at least 8 characters.');
  }
  return password;
}

export function validateCredentials(body, { requireName = false } = {}) {
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === 'string' ? body.password : '';
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!email) {
    throw badRequest('invalid-email', 'Enter a valid email address.');
  }
  validatePassword(password);
  if (requireName && (name.length < 1 || name.length > 60)) {
    throw badRequest('invalid-name', 'Name is required (max 60 characters).');
  }
  return { email, password, name };
}

export function isValidISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const amount = (value, { min = 0.01, max = 10_000_000 } = {}) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : null;
};

const text = (value, max) => {
  const s = typeof value === 'string' ? value.trim() : '';
  return s.length >= 1 && s.length <= max ? s : null;
};

function typeAndCategory(body) {
  const type = body?.type;
  const category = body?.category;
  if (type !== 'income' && type !== 'expense') return null;
  if (!CATEGORY_IDS.has(category) || categoryKind(category) !== type) return null;
  return { type, category };
}

export function validateTransaction(body) {
  const tc = typeAndCategory(body);
  const title = text(body?.title, 80);
  const amt = amount(body?.amount);
  const note =
    body?.note === undefined || body?.note === null || body?.note === ''
      ? null
      : typeof body.note === 'string' && body.note.trim().length <= 120
        ? body.note.trim()
        : undefined;
  if (!tc || !title || amt === null || !isValidISODate(body?.date) || note === undefined) {
    throw badRequest('invalid-transaction', 'Check the transaction: title, positive amount, category and valid date are required.');
  }
  return { ...tc, title, amount: amt, date: body.date, note };
}

export function validateBudget(body) {
  const category = body?.category;
  const limit = amount(body?.limit);
  const validCategory =
    category === 'total' || (CATEGORY_IDS.has(category) && categoryKind(category) === 'expense');
  if (!validCategory || limit === null) {
    throw badRequest('invalid-budget', 'Check the budget: a category and a positive monthly limit are required.');
  }
  return { category, limit };
}

export function validateGoal(body) {
  const title = text(body?.title, 60);
  const target = amount(body?.target, { max: 100_000_000 });
  const saved = amount(body?.saved ?? 0, { min: 0, max: 100_000_000 });
  const color =
    typeof body?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : '#0c7a55';
  if (!title || target === null || saved === null || saved > target || !isValidISODate(body?.deadline)) {
    throw badRequest('invalid-goal', 'Check the goal: title, positive target, saved not above target, and a valid deadline are required.');
  }
  return { title, target, saved, deadline: body.deadline, color };
}

export function validateRecurring(body) {
  const tc = typeAndCategory(body);
  const title = text(body?.title, 80);
  const amt = amount(body?.amount);
  const frequency = body?.frequency;
  if (
    !tc ||
    !title ||
    amt === null ||
    (frequency !== 'weekly' && frequency !== 'monthly') ||
    !isValidISODate(body?.nextDate)
  ) {
    throw badRequest('invalid-recurring', 'Check the recurring item: title, positive amount, category, frequency and next date are required.');
  }
  return {
    ...tc,
    title,
    amount: amt,
    frequency,
    nextDate: body.nextDate,
    active: body?.active === undefined ? true : Boolean(body.active),
  };
}

export function validateAccount(body) {
  const name = text(body?.name, 60);
  const kind = body?.kind;
  const balance = amount(body?.balance, { min: 0, max: 100_000_000 });
  if (!name || (kind !== 'asset' && kind !== 'liability') || balance === null) {
    throw badRequest('invalid-account', 'Check the account: a name, a kind and a balance of zero or more are required.');
  }
  return { name, kind, balance };
}

export function validateSavingsAmount(body) {
  const amt = amount(body?.amount, { max: 100_000_000 });
  if (amt === null) throw badRequest('invalid-amount', 'Enter a positive amount.');
  return amt;
}
