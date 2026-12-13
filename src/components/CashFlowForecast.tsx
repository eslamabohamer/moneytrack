import { formatEGP, type CashFlowForecast, type Lang } from '../lib/finance';
import { monthLabel, type Strings } from '../lib/i18n';

type T = Strings;

/**
 * 3-month cash-flow forecast view: one card per projected month with a
 * simple income-vs-expense bar pair. Every bar value is also shown as
 * text (never colour-only), and a negative projected balance is called
 * out in words, not just in red.
 */
export function CashFlowForecastView({
  forecast,
  lang,
  t,
}: {
  forecast: CashFlowForecast;
  lang: Lang;
  t: T;
}) {
  const money = (n: number) => formatEGP(n, lang);
  const basis =
    forecast.basisMonths.length > 0
      ? t.cashFlowBasisMonths
          .replace('{n}', String(forecast.basisMonths.length))
          .replace(
            '{months}',
            forecast.basisMonths.map((m) => monthLabel(m, lang)).join(lang === 'ar' ? '، ' : ', '),
          )
      : t.cashFlowBasisNone;
  const maxBar = Math.max(
    1,
    ...forecast.months.flatMap((m) => [m.projectedIncome, m.projectedExpense]),
  );

  return (
    <section className="card" aria-label={t.cashFlowTitle}>
      <h2>{t.cashFlowTitle}</h2>
      <p className="card-hint">{t.cashFlowHint}</p>

      {!forecast.hasData ? (
        <p className="empty">{t.cashFlowEmpty}</p>
      ) : (
        <>
          <p className="card-hint">{t.cashFlowMethod.replace('{basis}', basis)}</p>

          <div className="nw-summary" aria-live="polite">
            <div>
              <p className="card-label">{t.cashFlowStartingBalance}</p>
              <p className={`nw-figure ${forecast.startingBalance < 0 ? 'negative' : ''}`}>
                {money(forecast.startingBalance)}
              </p>
              <p className="card-hint">
                {forecast.startingBalanceSource === 'accounts'
                  ? t.cashFlowStartFromAccounts
                  : t.cashFlowStartFromTransactions}
              </p>
            </div>
            <div>
              <p className="card-label">{t.cashFlowRecurringIncome}</p>
              <p className="nw-figure amount-income">{money(forecast.recurringIncomeMonthly)}</p>
            </div>
            <div>
              <p className="card-label">{t.cashFlowRecurringExpense}</p>
              <p className="nw-figure amount-expense">{money(forecast.recurringExpenseMonthly)}</p>
            </div>
            <div>
              <p className="card-label">{t.cashFlowAvgVariable}</p>
              <p className="nw-figure">{money(forecast.averageVariableExpense)}</p>
            </div>
          </div>

          {forecast.anyNegative && forecast.firstNegativeMonth && (
            <p className="form-error" role="alert">
              ⚠{' '}
              {t.cashFlowNegativeWarning.replace(
                '{month}',
                monthLabel(forecast.firstNegativeMonth, lang),
              )}
            </p>
          )}

          <div className="cashflow-grid">
            {forecast.months.map((m) => (
              <article
                key={m.month}
                className={`cashflow-card${m.negative ? ' cashflow-negative' : ''}`}
                aria-label={monthLabel(m.month, lang)}
              >
                <h3>{monthLabel(m.month, lang)}</h3>
                <div
                  className="cashflow-bars"
                  role="img"
                  aria-label={t.cashFlowBarLabel
                    .replace('{month}', monthLabel(m.month, lang))
                    .replace('{income}', money(m.projectedIncome))
                    .replace('{expense}', money(m.projectedExpense))
                    .replace('{balance}', money(m.endingBalance))}
                >
                  <div className="cashflow-bar-row">
                    <span className="cashflow-bar-label">{t.cashFlowProjectedIncome}</span>
                    <span className="cashflow-bar-track" aria-hidden="true">
                      <span
                        className="cashflow-bar cashflow-bar-income"
                        style={{ width: `${(m.projectedIncome / maxBar) * 100}%` }}
                      />
                    </span>
                    <strong>{money(m.projectedIncome)}</strong>
                  </div>
                  <div className="cashflow-bar-row">
                    <span className="cashflow-bar-label">{t.cashFlowProjectedExpense}</span>
                    <span className="cashflow-bar-track" aria-hidden="true">
                      <span
                        className="cashflow-bar cashflow-bar-expense"
                        style={{ width: `${(m.projectedExpense / maxBar) * 100}%` }}
                      />
                    </span>
                    <strong>{money(m.projectedExpense)}</strong>
                  </div>
                </div>
                <dl className="cashflow-rows">
                  <div>
                    <dt>{t.cashFlowMonthStart}</dt>
                    <dd>{money(m.startingBalance)}</dd>
                  </div>
                  <div>
                    <dt>
                      {t.cashFlowRecurringExpense} + {t.cashFlowAvgVariable}
                    </dt>
                    <dd>
                      {money(m.recurringExpense)} + {money(m.variableExpense)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.cashFlowNet}</dt>
                    <dd className={m.net < 0 ? 'negative' : ''}>{money(m.net)}</dd>
                  </div>
                  <div>
                    <dt>{t.cashFlowEndingBalance}</dt>
                    <dd className={m.negative ? 'negative' : ''}>
                      <strong>{money(m.endingBalance)}</strong>
                    </dd>
                  </div>
                </dl>
                <p className={m.negative ? 'cashflow-status-negative' : 'card-hint'}>
                  {m.negative ? `⚠ ${t.cashFlowMonthNegative}` : t.cashFlowMonthPositive}
                </p>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
