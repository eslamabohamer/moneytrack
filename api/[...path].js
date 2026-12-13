import { handle } from './_lib/handler.js';

/**
 * Single catch-all Vercel Function for the whole API. The router in
 * _lib/handler.js dispatches on the pathname (/api/health,
 * /api/auth/login, /api/transactions/:id, …). One function keeps the
 * deployment well inside serverless function-count limits.
 */
export default handle;
