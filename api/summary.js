import { DEMO_NOTICE, demoTransactions, methodGuard, sendJson, summarizeMonth } from './_data.js';

/**
 * GET /api/summary            → current month demo summary
 * GET /api/summary?month=YYYY-MM → specific month
 * Fictional demo data in EGP.
 */
export default function handler(req, res) {
  if (!methodGuard(req, res)) return;
  const now = new Date();
  const fallback = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthParam = new URL(req.url, 'http://localhost').searchParams.get('month');
  const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam : fallback;
  sendJson(res, 200, {
    demo: true,
    notice: DEMO_NOTICE,
    app: 'MoneyTrack',
    ...summarizeMonth(demoTransactions(now), month),
  });
}
