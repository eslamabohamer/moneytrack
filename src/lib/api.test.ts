import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, DEMO_CREDENTIALS, clearSession, loadSession, saveSession } from './api';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

describe('session storage (localStorage keeps only the session)', () => {
  it('round-trips a saved session', () => {
    const session = {
      token: 'header.payload.signature',
      user: { id: 'u1', email: 'a@test.app', name: 'أحمد', isDemo: false, emailVerified: true },
    };
    saveSession(session);
    expect(loadSession()).toEqual(session);
    expect([...store.keys()]).toEqual(['moneytrack:session']);
  });

  it('returns null when nothing is saved or the value is corrupt', () => {
    expect(loadSession()).toBeNull();
    store.set('moneytrack:session', '{not json');
    expect(loadSession()).toBeNull();
    store.set('moneytrack:session', JSON.stringify({ token: 'x' }));
    expect(loadSession()).toBeNull();
  });

  it('clearSession removes the session', () => {
    saveSession({ token: 't', user: { id: 'u', email: 'e@x.app', name: 'n', isDemo: true, emailVerified: true } });
    clearSession();
    expect(loadSession()).toBeNull();
  });
});

describe('api client basics', () => {
  it('demo credentials match the documented demo account', () => {
    expect(DEMO_CREDENTIALS.email).toBe('demo@moneytrack.app');
    expect(DEMO_CREDENTIALS.password.length).toBeGreaterThanOrEqual(8);
  });

  it('ApiError carries status and code for localized mapping', () => {
    const err = new ApiError(401, 'invalid-credentials', 'nope');
    expect(err.status).toBe(401);
    expect(err.code).toBe('invalid-credentials');
    expect(err).toBeInstanceOf(Error);
  });
});
