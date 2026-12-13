/**
 * Seed data for the shared demo account ONLY.
 *
 * This is realistic sample data in EGP (6 months of history relative to
 * today) so a visitor can explore every feature immediately. It belongs to
 * the demo account alone; every real registered user starts with their own
 * empty data. Nothing here is anyone's real financial information.
 */

export const DEMO_EMAIL = 'demo@moneytrack.app';
export const DEMO_PASSWORD = 'Demo1234!';
export const DEMO_NAME = 'حساب تجريبي';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function demoSeedData(now = new Date()) {
  const transactions = [];
  let n = 0;
  const push = (monthOffset, day, type, title, amount, category) => {
    const base = new Date(now.getFullYear(), now.getMonth() - monthOffset, 1);
    const lastDay = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
    const d = Math.min(day, lastDay);
    if (monthOffset === 0 && d > now.getDate()) return; // no future-dated rows
    n += 1;
    transactions.push({
      id: `demo-tx-${n}`,
      type,
      title,
      amount,
      category,
      date: iso(new Date(base.getFullYear(), base.getMonth(), d)),
      note: null,
      recurringId: null,
    });
  };
  const vary = (base, offset, spread = 0.12) =>
    Math.round(base * (1 + Math.sin(offset * 2.7 + base) * spread));

  for (let offset = 5; offset >= 0; offset -= 1) {
    push(offset, 1, 'income', 'مرتب شهري — شركة تقنية', 38500, 'salary');
    if (offset % 2 === 0) push(offset, 14, 'income', 'مشروع Freelance — موقع شركة', vary(12000, offset, 0.25), 'freelance');
    push(offset, 3, 'expense', 'إيجار الشقة', 9000, 'housing');
    push(offset, 5, 'expense', 'سوبر ماركت — طلبات الشهر', vary(4200, offset), 'groceries');
    push(offset, 12, 'expense', 'خضار ولحوم — سوق الجمعة', vary(2100, offset), 'groceries');
    push(offset, 19, 'expense', 'سوبر ماركت — إعادة تموين', vary(1600, offset), 'groceries');
    push(offset, 6, 'expense', 'بنزين ومواصلات', vary(1450, offset), 'transport');
    push(offset, 17, 'expense', 'أوبر ومشاوير', vary(780, offset), 'transport');
    push(offset, 8, 'expense', 'فاتورة كهرباء ومياه', vary(1150, offset, 0.2), 'utilities');
    push(offset, 9, 'expense', 'إنترنت منزلي + موبايل', 940, 'utilities');
    push(offset, 10, 'expense', 'عشاء مع الأصدقاء', vary(950, offset, 0.2), 'dining');
    push(offset, 15, 'expense', 'كافيه وقهوة مختصة', vary(620, offset), 'dining');
    push(offset, 21, 'expense', 'طلب أكل — دليفري', vary(540, offset), 'dining');
    push(offset, 11, 'expense', 'صيدلية وفيتامينات', vary(680, offset, 0.3), 'health');
    push(offset, 16, 'expense', 'ملابس وحذاء رياضي', vary(2300, offset, 0.35), 'shopping');
    push(offset, 20, 'expense', 'سينما وخروجة', vary(700, offset), 'entertainment');
    push(offset, 7, 'expense', 'كورس React متقدم', offset === 0 || offset === 3 ? 1800 : 450, 'education');
    push(offset, 4, 'expense', 'اشتراكات: Netflix + Spotify + iCloud', 585, 'subscriptions');
    if (offset === 0) push(0, 12, 'expense', 'عزومة عائلية — مطعم', 2100, 'dining');
  }

  const inMonths = (months, day = 15) => iso(new Date(now.getFullYear(), now.getMonth() + months, day));
  const nextMonthly = (day) => {
    const candidate = new Date(now.getFullYear(), now.getMonth(), Math.min(day, 28));
    if (candidate <= now) candidate.setMonth(candidate.getMonth() + 1);
    return iso(candidate);
  };
  const nextWeekly = (daysAhead) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead));

  return {
    transactions,
    budgets: [
      { id: 'demo-budget-total', category: 'total', limit: 32000 },
      { id: 'demo-budget-housing', category: 'housing', limit: 9500 },
      { id: 'demo-budget-groceries', category: 'groceries', limit: 9000 },
      { id: 'demo-budget-dining', category: 'dining', limit: 3000 },
      { id: 'demo-budget-transport', category: 'transport', limit: 3000 },
      { id: 'demo-budget-utilities', category: 'utilities', limit: 2500 },
      { id: 'demo-budget-shopping', category: 'shopping', limit: 4000 },
      { id: 'demo-budget-health', category: 'health', limit: 2000 },
      { id: 'demo-budget-entertainment', category: 'entertainment', limit: 2000 },
      { id: 'demo-budget-education', category: 'education', limit: 3000 },
      { id: 'demo-budget-subscriptions', category: 'subscriptions', limit: 800 },
    ],
    goals: [
      { id: 'demo-goal-emergency', title: 'صندوق طوارئ — ٣ شهور', target: 120000, saved: 47500, deadline: inMonths(9), color: '#0c7a55' },
      { id: 'demo-goal-travel', title: 'سفرية أوروبا', target: 65000, saved: 18200, deadline: inMonths(7), color: '#2b6cb0' },
      { id: 'demo-goal-laptop', title: 'لابتوب جديد للشغل', target: 55000, saved: 41000, deadline: inMonths(3), color: '#b7791f' },
    ],
    recurring: [
      { id: 'demo-rec-salary', type: 'income', title: 'مرتب شهري — شركة تقنية', amount: 38500, category: 'salary', frequency: 'monthly', nextDate: nextMonthly(1), active: true },
      { id: 'demo-rec-rent', type: 'expense', title: 'إيجار الشقة', amount: 9000, category: 'housing', frequency: 'monthly', nextDate: nextMonthly(3), active: true },
      { id: 'demo-rec-internet', type: 'expense', title: 'إنترنت منزلي + موبايل', amount: 940, category: 'utilities', frequency: 'monthly', nextDate: nextMonthly(9), active: true },
      { id: 'demo-rec-subs', type: 'expense', title: 'اشتراكات: Netflix + Spotify + iCloud', amount: 585, category: 'subscriptions', frequency: 'monthly', nextDate: nextMonthly(4), active: true },
      { id: 'demo-rec-groceries', type: 'expense', title: 'طلبات بقالة أسبوعية', amount: 900, category: 'groceries', frequency: 'weekly', nextDate: nextWeekly(3), active: true },
      { id: 'demo-rec-music', type: 'expense', title: 'اشتراك تطبيق موسيقى', amount: 149, category: 'subscriptions', frequency: 'monthly', nextDate: nextWeekly(-1), active: true },
      { id: 'demo-rec-gym', type: 'expense', title: 'اشتراك جيم', amount: 750, category: 'health', frequency: 'monthly', nextDate: nextMonthly(6), active: false },
    ],
    accounts: [
      { id: 'demo-acc-cash', name: 'كاش في المحفظة', kind: 'asset', balance: 6500 },
      { id: 'demo-acc-bank', name: 'حساب بنكي جاري', kind: 'asset', balance: 48200 },
      { id: 'demo-acc-wallet', name: 'محفظة إلكترونية', kind: 'asset', balance: 3200 },
      { id: 'demo-acc-savings', name: 'حساب توفير', kind: 'asset', balance: 106700 },
      { id: 'demo-acc-card', name: 'بطاقة ائتمان — مستحق', kind: 'liability', balance: 8400 },
      { id: 'demo-acc-installment', name: 'قسط لابتوب — المتبقي', kind: 'liability', balance: 12000 },
    ],
  };
}
