import { useState } from 'react';
import {
  cancellationSavings,
  categoryById,
  categoryName,
  formatEGP,
  formatPercent,
  toISODate,
  type Lang,
  type SubscriptionSummary,
} from '../lib/finance';
import { dateLabel, type Strings } from '../lib/i18n';

type T = Strings;

export function SubscriptionsView({
  summary,
  lang,
  t,
  onGoRecurring,
}: {
  summary: SubscriptionSummary;
  lang: Lang;
  t: T;
  onGoRecurring: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const money = (n: number) => formatEGP(n, lang);
  const sim = cancellationSavings(summary, selected);
  const dueWindowEnd = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return dateLabel(toISODate(d), lang);
  })();
  const daysLabel = (days: number) =>
    days === 0 ? t.dueToday : days === 1 ? t.dueTomorrow : t.dueInDays.replace('{n}', String(days));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="card" aria-label={t.subscriptionsTitle}>
      <div className="card-head">
        <div>
          <h2>{t.subscriptionsTitle}</h2>
          <p className="card-hint">{t.subscriptionsHint}</p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={onGoRecurring}>
          {t.subsGoRecurring}
        </button>
      </div>

      {summary.items.length === 0 ? (
        <p className="empty">{t.subsEmpty}</p>
      ) : (
        <>
          <div className="nw-summary" aria-live="polite">
            <div>
              <p className="card-label">{t.subsMonthlyTotal}</p>
              <p className="nw-figure amount-expense">{money(summary.monthlyTotal)}</p>
            </div>
            <div>
              <p className="card-label">{t.subsAnnualTotal}</p>
              <p className="nw-figure">{money(summary.annualTotal)}</p>
            </div>
            <div>
              <p className="card-label">{t.subsIncomeShare}</p>
              <p className="nw-figure">
                {summary.incomeShare === null ? '—' : formatPercent(summary.incomeShare, lang)}
              </p>
              {summary.incomeShare === null && <p className="card-hint">{t.subsNoRecurringIncome}</p>}
            </div>
            <div>
              <p className="card-label">{t.subsDueNext30}</p>
              <p className="nw-figure amount-expense">{money(summary.dueNext30DaysTotal)}</p>
              <p className="card-hint">
                {t.subsDueNext30Hint
                  .replace('{n}', String(summary.dueNext30DaysCount))
                  .replace('{date}', dueWindowEnd)}
              </p>
            </div>
            <div>
              <p className="card-label">{t.subsMostExpensive}</p>
              <p className="nw-figure">
                {summary.mostExpensive
                  ? `${summary.mostExpensive.title} · ${money(summary.mostExpensive.monthlyEquivalent)}`
                  : '—'}
              </p>
            </div>
          </div>

          <ul className="subs-groups">
            {summary.groups.map((g) => (
              <li key={g.group}>
                <strong>{g.group === 'subscriptions' ? t.subsGroupSubscriptions : t.subsGroupBills}</strong>
                {' — '}
                {t.subsGroupLine
                  .replace('{count}', String(g.count))
                  .replace('{monthly}', money(g.monthlyTotal))
                  .replace('{annual}', money(g.annualTotal))}
              </li>
            ))}
          </ul>

          <div className="table-wrap">
            <table className="data-table">
              <caption className="sr-only">{t.subsTableCaption}</caption>
              <thead>
                <tr>
                  <th scope="col">{t.subsColSimulate}</th>
                  <th scope="col">{t.subsColItem}</th>
                  <th scope="col">{t.subsColCharge}</th>
                  <th scope="col">{t.subsColMonthly}</th>
                  <th scope="col">{t.subsColAnnual}</th>
                  <th scope="col">{t.subsColNextCharge}</th>
                  <th scope="col">{t.subsColShare}</th>
                </tr>
              </thead>
              <tbody>
                {summary.items.map((item) => (
                  <tr key={item.recurringId} className={selected.has(item.recurringId) ? 'subs-row-selected' : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        className="subs-check"
                        checked={selected.has(item.recurringId)}
                        aria-label={t.subsSimulateLabel.replace('{title}', item.title)}
                        onChange={() => toggle(item.recurringId)}
                      />
                    </td>
                    <th scope="row">
                      <span className="tx-cat-dot subs-dot" style={{ background: categoryById(item.category).color }} aria-hidden="true" />
                      {item.title}
                      <span className="tx-meta subs-meta">
                        {categoryName(item.category, lang)} ·{' '}
                        {item.group === 'subscriptions' ? t.subsGroupSubscriptions : t.subsGroupBills}
                      </span>
                    </th>
                    <td>
                      {money(item.amount)} · {item.frequency === 'weekly' ? t.weekly : t.monthly}
                    </td>
                    <td>
                      <strong>{money(item.monthlyEquivalent)}</strong>
                    </td>
                    <td>{money(item.annualCost)}</td>
                    <td>
                      {dateLabel(item.nextChargeDate, lang)} · <strong>{daysLabel(item.daysUntilNextCharge)}</strong>
                    </td>
                    <td>{formatPercent(item.share, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="subs-simulator">
            <h3>{t.subsSimulatorTitle}</h3>
            <p className="card-hint">{t.subsSimulatorHint}</p>
            <p aria-live="polite">
              {sim.count === 0
                ? t.subsSimNone
                : t.subsSimResult
                    .replace('{count}', String(sim.count))
                    .replace('{monthly}', money(sim.monthlySaved))
                    .replace('{annual}', money(sim.annualSaved))
                    .replace('{remaining}', money(sim.remainingMonthly))}
            </p>
            {sim.count > 0 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setSelected(new Set())}>
                {t.subsSimClear}
              </button>
            )}
          </div>
        </>
      )}

      {summary.pausedItems.length > 0 && (
        <>
          <h3>{t.subsPausedTitle}</h3>
          <ul className="tx-list">
            {summary.pausedItems.map((item) => (
              <li key={item.recurringId} className="tx-row">
                <span className="tx-cat-dot" style={{ background: categoryById(item.category).color }} aria-hidden="true" />
                <div className="tx-main">
                  <p className="tx-title">{item.title}</p>
                  <p className="tx-meta">
                    {categoryName(item.category, lang)} · {item.frequency === 'weekly' ? t.weekly : t.monthly} · {t.paused}
                  </p>
                </div>
                <p className="tx-amount">
                  {money(item.monthlyEquivalent)} · {t.subsColMonthly}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
