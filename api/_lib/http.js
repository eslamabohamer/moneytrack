/** Small HTTP helpers shared by every MoneyTrack API route. */
import { ApiError } from './validate.js';

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export function sendError(res, err) {
  if (err instanceof ApiError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    return;
  }
  // Database not linked yet / unreachable: say so plainly, leak nothing.
  if (err?.code === 'MT_NO_DATABASE') {
    sendJson(res, 503, {
      error: {
        code: 'database-not-configured',
        message: 'The database is not connected yet (DATABASE_URL is missing).',
      },
    });
    return;
  }
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' && err.code.length <= 8) {
    console.error('[moneytrack] database error:', err.code, err.message);
    sendJson(res, 503, {
      error: { code: 'database-unavailable', message: 'The database is temporarily unavailable.' },
    });
    return;
  }
  console.error('[moneytrack] unexpected error:', err);
  sendJson(res, 500, { error: { code: 'server-error', message: 'Something went wrong on the server.' } });
}

const MAX_BODY_BYTES = 1_500_000;

/** Read a JSON body whether Vercel pre-parsed it or it arrives as a stream. */
export async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      if (!req.body.trim()) return {};
      try {
        return JSON.parse(req.body);
      } catch {
        throw new ApiError(400, 'invalid-json', 'Request body must be valid JSON.');
      }
    }
    return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(413, 'body-too-large', 'Request body is too large.');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid-json', 'Request body must be valid JSON.');
  }
}

export function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress ?? 'unknown';
}

/**
 * Best-effort in-memory throttle for credential endpoints (per serverless
 * instance — a speed bump against brute force, not a hard guarantee).
 */
const attempts = new Map();
export function throttleAuth(key, { maxFailures = 10, windowMs = 10 * 60 * 1000 } = {}) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (entry && now - entry.firstAt < windowMs && entry.failures >= maxFailures) {
    throw new ApiError(429, 'too-many-attempts', 'Too many failed attempts. Wait a few minutes and try again.');
  }
  return {
    fail() {
      const current = attempts.get(key);
      if (!current || now - current.firstAt >= windowMs) {
        attempts.set(key, { failures: 1, firstAt: now });
      } else {
        current.failures += 1;
      }
    },
    succeed() {
      attempts.delete(key);
    },
  };
}
