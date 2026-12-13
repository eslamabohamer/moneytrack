import {
  categoryById,
  categoryName,
  formatEGP,
  formatPercent,
  goalProgress,
  type Goal,
  type Lang,
  type Transaction,
} from '../lib/finance';
import { dateLabel, type Strings } from '../lib/i18n';

type T = Strings;

export function TxList({
  items,
  lang,
  t,
  onEdit,
  onDelete,
}: {
  items: Transaction[];
  lang: Lang;
  t: T;
  onEdit: (tx: Transaction) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <ul className="tx-list">
      {items.map((tx) => (
        <li key={tx.id} className="tx-row">
          <span className="tx-cat-dot" style={{ background: categoryById(tx.category).color }} aria-hidden="true" />
          <div className="tx-main">
            <p className="tx-title">{tx.title}</p>
            <p className="tx-meta">
              {categoryName(tx.category, lang)} · {dateLabel(tx.date, lang)}
              {tx.note && tx.note !== 'recurring' ? ` · ${tx.note}` : ''}
              {tx.recurringId ? ' · ↻' : ''}
            </p>
          </div>
          <p className={`tx-amount ${tx.type === 'income' ? 'amount-income' : 'amount-expense'}`}>
            {tx.type === 'income' ? '+' : '−'} {formatEGP(tx.amount, lang)}
          </p>
          <div className="tx-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => onEdit(tx)} aria-label={`${t.edit}: ${tx.title}`}>
              {t.edit}
            </button>
            <button type="button" className="btn btn-ghost btn-small btn-danger" onClick={() => onDelete(tx.id)} aria-label={`${t.delete}: ${tx.title}`}>
              {t.delete}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function GoalProgress({ goal, lang, t }: { goal: Goal; lang: Lang; t: T }) {
  const progress = goalProgress(goal);
  return (
    <div className="goal-progress">
      <div className="goal-progress-head">
        <span>{goal.title}</span>
        <span>
          {formatEGP(goal.saved, lang)} {t.of} {formatEGP(goal.target, lang)} · {formatPercent(progress, lang)}
        </span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={`${t.progressOf}: ${goal.title}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <span style={{ width: `${progress * 100}%`, background: goal.color }} />
      </div>
    </div>
  );
}
