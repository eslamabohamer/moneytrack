/** The 14 bilingual MoneyTrack categories (ids match src/lib/finance.ts). */
export const CATEGORIES = [
  { id: 'salary', ar: 'مرتب', en: 'Salary', color: '#0c7a55', kind: 'income' },
  { id: 'freelance', ar: 'عمل حر', en: 'Freelance', color: '#2e9e6b', kind: 'income' },
  { id: 'other-income', ar: 'دخل آخر', en: 'Other income', color: '#7fb069', kind: 'income' },
  { id: 'housing', ar: 'سكن وإيجار', en: 'Housing & rent', color: '#8a5a2b', kind: 'expense' },
  { id: 'groceries', ar: 'بقالة وسوبر ماركت', en: 'Groceries', color: '#3d8b37', kind: 'expense' },
  { id: 'dining', ar: 'أكل بره وكافيهات', en: 'Dining & cafés', color: '#c05621', kind: 'expense' },
  { id: 'transport', ar: 'مواصلات وبنزين', en: 'Transport & fuel', color: '#2b6cb0', kind: 'expense' },
  { id: 'utilities', ar: 'فواتير ومرافق', en: 'Utilities & bills', color: '#b7791f', kind: 'expense' },
  { id: 'health', ar: 'صحة وصيدلية', en: 'Health & pharmacy', color: '#b83280', kind: 'expense' },
  { id: 'shopping', ar: 'تسوق', en: 'Shopping', color: '#6b46c1', kind: 'expense' },
  { id: 'entertainment', ar: 'ترفيه', en: 'Entertainment', color: '#0e7490', kind: 'expense' },
  { id: 'education', ar: 'تعليم وكورسات', en: 'Education & courses', color: '#285e61', kind: 'expense' },
  { id: 'subscriptions', ar: 'اشتراكات', en: 'Subscriptions', color: '#9c4221', kind: 'expense' },
  { id: 'other', ar: 'أخرى', en: 'Other', color: '#5a6b62', kind: 'expense' },
];

export const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
export const categoryKind = (id) => CATEGORIES.find((c) => c.id === id)?.kind;
