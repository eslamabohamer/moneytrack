import { categoryById, categoryName, formatEGP, formatPercent, type Lang, type MonthPoint } from '../lib/finance';
import { monthShort } from '../lib/i18n';

/** Accessible SVG donut of spending by category (legend carries the numbers). */
export function Donut({
  data,
  lang,
  centerLabel,
}: {
  data: { category: string; total: number; share: number }[];
  lang: Lang;
  centerLabel: string;
}) {
  const total = data.reduce((s, d) => s + d.total, 0);
  const r = 70;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  const segments = data.map((d) => {
    const length = d.share * circumference;
    const seg = { ...d, dash: `${Math.max(0, length - 2)} ${circumference - length + 2}`, offset: -offset };
    offset += length;
    return seg;
  });

  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 180 180" className="donut" role="img" aria-label={centerLabel}>
        <circle cx="90" cy="90" r={r} className="donut-track" />
        {segments.map((s) => (
          <circle
            key={s.category}
            cx="90"
            cy="90"
            r={r}
            fill="none"
            stroke={categoryById(s.category).color}
            strokeWidth="26"
            strokeDasharray={s.dash}
            strokeDashoffset={s.offset}
            transform="rotate(-90 90 90)"
          >
            <title>{`${categoryName(s.category, lang)}: ${formatEGP(s.total, lang)} (${formatPercent(s.share, lang)})`}</title>
          </circle>
        ))}
        <text x="90" y="86" textAnchor="middle" className="donut-center-label">
          {centerLabel}
        </text>
        <text x="90" y="108" textAnchor="middle" className="donut-center-value">
          {formatEGP(total, lang)}
        </text>
      </svg>
      <ul className="legend">
        {data.map((d) => (
          <li key={d.category}>
            <span className="dot" style={{ background: categoryById(d.category).color }} aria-hidden="true" />
            <span className="legend-name">{categoryName(d.category, lang)}</span>
            <span className="legend-value">
              {formatEGP(d.total, lang)} · {formatPercent(d.share, lang)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Grouped income/expense bars per month with a balance line on top. */
export function MonthlyBars({
  series,
  lang,
  incomeLabel,
  expenseLabel,
}: {
  series: MonthPoint[];
  lang: Lang;
  incomeLabel: string;
  expenseLabel: string;
}) {
  const width = 640;
  const height = 260;
  const padX = 36;
  const padTop = 18;
  const padBottom = 34;
  const chartH = height - padTop - padBottom;
  const max = Math.max(1, ...series.flatMap((p) => [p.income, p.expense, Math.abs(p.balance)]));
  const slot = (width - padX * 2) / series.length;
  const barW = Math.min(26, slot / 3);
  const y = (v: number) => padTop + chartH - (v / max) * chartH;
  const linePoints = series
    .map((p, i) => `${padX + slot * i + slot / 2},${y(Math.max(0, p.balance))}`)
    .join(' ');

  return (
    <figure className="bars-figure">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="bars"
        role="img"
        aria-label={`${incomeLabel} / ${expenseLabel}: ${series
          .map((p) => `${monthShort(p.month, lang)} ${formatEGP(p.income, lang)} / ${formatEGP(p.expense, lang)}`)
          .join('؛ ')}`}
      >
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={padX} x2={width - padX} y1={y(max * f)} y2={y(max * f)} className="grid-line" />
        ))}
        {series.map((p, i) => {
          const cx = padX + slot * i + slot / 2;
          return (
            <g key={p.month}>
              <rect x={cx - barW - 2} y={y(p.income)} width={barW} height={padTop + chartH - y(p.income)} rx="4" className="bar-income">
                <title>{`${monthShort(p.month, lang)} — ${incomeLabel}: ${formatEGP(p.income, lang)}`}</title>
              </rect>
              <rect x={cx + 2} y={y(p.expense)} width={barW} height={padTop + chartH - y(p.expense)} rx="4" className="bar-expense">
                <title>{`${monthShort(p.month, lang)} — ${expenseLabel}: ${formatEGP(p.expense, lang)}`}</title>
              </rect>
              <text x={cx} y={height - 12} textAnchor="middle" className="axis-label">
                {monthShort(p.month, lang)}
              </text>
            </g>
          );
        })}
        <polyline points={linePoints} className="balance-line" fill="none" />
        {series.map((p, i) => (
          <circle key={p.month} cx={padX + slot * i + slot / 2} cy={y(Math.max(0, p.balance))} r="4" className="balance-dot">
            <title>{`${monthShort(p.month, lang)} — ${formatEGP(p.balance, lang)}`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="bars-legend">
        <span><span className="dot dot-income" aria-hidden="true" /> {incomeLabel}</span>
        <span><span className="dot dot-expense" aria-hidden="true" /> {expenseLabel}</span>
      </figcaption>
    </figure>
  );
}
