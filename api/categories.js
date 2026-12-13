import { CATEGORIES, DEMO_NOTICE, methodGuard, sendJson } from './_data.js';

/** GET /api/categories → bilingual (ar/en) transaction categories. */
export default function handler(req, res) {
  if (!methodGuard(req, res)) return;
  sendJson(res, 200, { demo: true, notice: DEMO_NOTICE, app: 'MoneyTrack', categories: CATEGORIES });
}
