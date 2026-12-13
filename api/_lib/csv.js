/**
 * Server-side CSV import parsing with duplicate prevention.
 * Accepts the same shape MoneyTrack exports:
 *   date,type,title,category,amount_egp,note   (any column order)
 * A row duplicates an existing transaction when date + type + title
 * (case/space-insensitive) + category + amount (to the piastre) all match;
 * the note is deliberately ignored. First copy wins within the file too.
 */
import { CATEGORIES } from './categories.js';
import { isValidISODate } from './validate.js';

function parseCSVLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') inQuotes = false;
      else current += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      cells.push(current);
      current = '';
    } else current += ch;
  }
  cells.push(current);
  return cells.map((c) => c.trim());
}

export const duplicateKey = (tx) =>
  [
    typeof tx.date === 'string' ? tx.date : tx.date?.toISOString?.().slice(0, 10),
    tx.type,
    String(tx.title).trim().replace(/\s+/g, ' ').toLowerCase(),
    tx.category,
    Math.round(Number(tx.amount) * 100),
  ].join('|');

/**
 * Parse + validate + de-duplicate against `existing`.
 * Returns { accepted, duplicates, invalid }.
 */
export function parseImportCSV(text, existing = []) {
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { accepted: [], duplicates: 0, invalid: 0 };

  const header = parseCSVLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name) => header.indexOf(name);
  const dateI = idx('date');
  const typeI = idx('type');
  const titleI = idx('title');
  const catI = idx('category');
  const amountI = header.findIndex((h) => h.startsWith('amount'));
  const noteI = idx('note');
  if (dateI < 0 || titleI < 0 || amountI < 0) {
    return { accepted: [], duplicates: 0, invalid: lines.length - 1 };
  }

  const seen = new Set(existing.map(duplicateKey));
  const accepted = [];
  let duplicates = 0;
  let invalid = 0;

  for (const line of lines.slice(1)) {
    const cells = parseCSVLine(line);
    const rawAmount = Number((cells[amountI] ?? '').replace(/[^0-9.\-]/g, ''));
    const type = (cells[typeI] ?? '').toLowerCase() === 'income' ? 'income' : 'expense';
    const rawCategory = (cells[catI] ?? '').toLowerCase();
    const category =
      CATEGORIES.find(
        (c) => c.id === rawCategory || c.en.toLowerCase() === rawCategory || c.ar === cells[catI],
      )?.id ?? (type === 'income' ? 'other-income' : 'other');
    const tx = {
      type,
      title: (cells[titleI] ?? '').trim(),
      amount: Math.round(Math.abs(rawAmount) * 100) / 100,
      category,
      date: cells[dateI] ?? '',
      note: noteI >= 0 && cells[noteI] ? cells[noteI].slice(0, 120) : null,
    };
    const categoryOk = CATEGORIES.some((c) => c.id === category && c.kind === type);
    if (
      !tx.title ||
      tx.title.length > 80 ||
      !Number.isFinite(tx.amount) ||
      tx.amount <= 0 ||
      tx.amount > 10_000_000 ||
      !isValidISODate(tx.date) ||
      !categoryOk
    ) {
      invalid += 1;
      continue;
    }
    const key = duplicateKey(tx);
    if (seen.has(key)) {
      duplicates += 1;
    } else {
      seen.add(key);
      accepted.push(tx);
    }
  }
  return { accepted, duplicates, invalid };
}
