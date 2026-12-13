import { CATEGORIES, DEMO_NOTICE, demoBudgets, demoGoals, demoTransactions, methodGuard, sendJson } from './_data.js';

/** GET /api/seed → the full fictional demo dataset (transactions, budgets, goals, categories). */
export default function handler(req, res) {
  if (!methodGuard(req, res)) return;
  const now = new Date();
  sendJson(res, 200, {
    demo: true,
    notice: DEMO_NOTICE,
    app: 'MoneyTrack',
    currency: 'EGP',
    categories: CATEGORIES,
    transactions: demoTransactions(now),
    budgets: demoBudgets(),
    goals: demoGoals(now),
  });
}
