'use client';
import { useState, Fragment } from 'react';
import Link from 'next/link';
import { useTranslations, useLocale } from 'next-intl';
import { ANNUAL_RETENTION_EXEMPTION } from '../../../../../lib/payrollRetention';

// Todo llega ya calculado del servidor, semana por semana (ver page.js). Aquí
// solo se agrupa: el mes y el año de una semana son los de su FECHA DE PAGO,
// igual que en /accounting/payroll y en el Historial, así que los totales de
// un mes cuadran con los de esas pantallas.
export default function TechPayrollClient({ techId, currentRate, weeks, years, selectedYear, today, initialTab = 'week' }) {
  const t = useTranslations('accounting.payrollTech');
  const tp = useTranslations('accounting.payroll');
  const locale = useLocale();
  const dateLocale = locale === 'en' ? 'en-US' : 'es-PR';
  const [tab, setTab] = useState(initialTab);
  const [openMonth, setOpenMonth] = useState(null);

  const fmt = n => `$${Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtH = h => `${Number(h).toFixed(1)}h`;
  const fmtD = (key, opts) => new Date(key + 'T00:00:00Z').toLocaleDateString(dateLocale, { timeZone: 'UTC', ...opts });
  const shortD = key => fmtD(key, { month: 'short', day: 'numeric' });
  const monthKeys = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthName = i => tp(`months.${monthKeys[i]}`);

  const sum = (list, k) => list.reduce((a, w) => a + w[k], 0);
  const totals = list => ({
    regular: sum(list, 'regular'),
    overtime: sum(list, 'overtime'),
    gross: sum(list, 'gross'),
    retention: sum(list, 'retention'),
    net: sum(list, 'net'),
    exempt: sum(list, 'exempt'),
    count: list.length,
  });

  const yearOf = w => parseInt(w.payDate.slice(0, 4));
  const yearWeeks = weeks.filter(w => yearOf(w) === selectedYear);
  const yearTotals = totals(yearWeeks);
  const exemptionLeft = Math.max(ANNUAL_RETENTION_EXEMPTION - yearTotals.exempt, 0);

  const months = monthKeys.map((_, i) => {
    const list = yearWeeks.filter(w => parseInt(w.payDate.slice(5, 7)) - 1 === i);
    return { idx: i, weeks: list, ...totals(list) };
  });
  const byYear = years.map(y => ({ year: y, ...totals(weeks.filter(w => yearOf(w) === y)) }));

  const status = w => {
    if (w.paid) return { label: t('status.paid'), color: 'var(--ok)' };
    if (w.payDate > today) return { label: w.weekEnd >= today ? t('status.inProgress') : t('status.toPay'), color: 'var(--amber)' };
    return { label: t('status.unmarked'), color: 'var(--muted)' };
  };

  const right = { textAlign: 'right' };
  const tabBtn = (key, label) => (
    <button key={key} type="button" onClick={() => setTab(key)}
      className={`btn ${tab === key ? 'btn-primary' : 'btn-ghost'}`} style={{ padding: '6px 14px', fontSize: 13 }}>
      {label}
    </button>
  );

  const weekRow = (w, { nested = false } = {}) => {
    const st = status(w);
    return (
      <tr key={w.weekStart} style={nested ? { background: 'var(--surface-2, transparent)' } : undefined}>
        <td style={{ paddingLeft: nested ? 28 : undefined }}>
          <Link href={`/accounting/payroll?view=week&week=${w.weekOffset}`} title={t('openWeek')}
            style={{ color: 'inherit', textDecoration: 'underline', textDecorationColor: 'var(--border)', textUnderlineOffset: 3 }}>
            {shortD(w.weekStart)} – {shortD(w.weekEnd)}
          </Link>
          {w.adjusted && <span title={t('adjustedHint')}> ✏️</span>}
        </td>
        <td>{fmtD(w.payDate, { weekday: 'short', month: 'short', day: 'numeric' })}</td>
        <td style={{ ...right, color: 'var(--muted)' }}>{w.grossOverride ? '—' : `${fmt(w.rate)}/h`}</td>
        <td style={{ ...right, color: 'var(--muted)' }}>{fmtH(w.regular)}</td>
        <td style={{ ...right, color: w.overtime > 0 ? 'var(--amber)' : 'var(--muted)' }}>{fmtH(w.overtime)}</td>
        <td style={{ ...right, fontWeight: 700 }}>{fmt(w.gross)}</td>
        <td style={{ ...right, color: 'var(--warn)' }}>{fmt(w.retention)}</td>
        <td style={{ ...right, fontWeight: 700, color: 'var(--ok)' }}>{fmt(w.net)}</td>
        <td style={{ ...right, color: st.color, fontSize: 12, fontWeight: 600 }}>{st.label}</td>
      </tr>
    );
  };

  const weekHeader = (
    <tr>
      <th>{t('columns.week')}</th>
      <th>{t('columns.payDate')}</th>
      <th style={right}>{t('columns.rate')}</th>
      <th style={right}>{t('columns.regular')}</th>
      <th style={right}>{t('columns.overtime')}</th>
      <th style={right}>{t('columns.gross')}</th>
      <th style={right}>{t('columns.retention')}</th>
      <th style={right}>{t('columns.net')}</th>
      <th style={right}>{t('columns.status')}</th>
    </tr>
  );

  const totalCells = tt => (
    <>
      <td style={{ ...right, fontWeight: 700 }}>{fmtH(tt.regular + tt.overtime)}</td>
      <td style={{ ...right, color: tt.overtime > 0 ? 'var(--amber)' : 'var(--muted)' }}>{fmtH(tt.overtime)}</td>
      <td style={{ ...right, fontWeight: 700 }}>{fmt(tt.gross)}</td>
      <td style={{ ...right, color: 'var(--warn)' }}>{fmt(tt.retention)}</td>
      <td style={{ ...right, fontWeight: 700, color: 'var(--ok)' }}>{fmt(tt.net)}</td>
    </>
  );

  return (
    <>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('year')}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              {years.map(y => (
                <Link key={y} href={`/accounting/payroll/tecnico/${techId}?year=${y}&tab=${tab}`}
                  className={`btn ${y === selectedYear ? 'btn-primary' : 'btn-ghost'}`} style={{ padding: '6px 14px', fontSize: 13 }}>
                  {y}
                </Link>
              ))}
            </div>
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('view')}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              {tabBtn('week', t('tabs.week'))}
              {tabBtn('month', t('tabs.month'))}
              {tabBtn('year', t('tabs.year'))}
            </div>
          </div>
        </div>
      </div>

      <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', marginBottom: 20 }}>
        <div className="stat-card">
          <div className="stat-label">{t('summary.currentRate')}</div>
          <div className="stat-value">{fmt(currentRate)}/h</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('summary.hours', { year: selectedYear })}</div>
          <div className="stat-value">{fmtH(yearTotals.regular + yearTotals.overtime)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('summary.gross', { year: selectedYear })}</div>
          <div className="stat-value" style={{ color: 'var(--navy)' }}>{fmt(yearTotals.gross)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('summary.retention', { year: selectedYear })}</div>
          <div className="stat-value" style={{ color: 'var(--warn)' }}>{fmt(yearTotals.retention)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('summary.net', { year: selectedYear })}</div>
          <div className="stat-value" style={{ color: 'var(--ok)' }}>{fmt(yearTotals.net)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('summary.exemptionLeft')}</div>
          <div className="stat-value">{fmt(exemptionLeft)}</div>
        </div>
      </div>

      <div className="card">
        {tab === 'week' && (
          yearWeeks.length === 0 ? (
            <div className="empty"><p>{t('emptyYear', { year: selectedYear })}</p></div>
          ) : (
            <div className="table-wrap">
              <table className="table-dense">
                <thead>{weekHeader}</thead>
                <tbody>{yearWeeks.map(w => weekRow(w))}</tbody>
                <tfoot>
                  <tr style={{ borderTop: '2px solid var(--border)' }}>
                    <td colSpan={3} style={{ fontWeight: 700, paddingTop: 12 }}>{t('total')}</td>
                    <td style={{ ...right, paddingTop: 12, color: 'var(--muted)' }}>{fmtH(yearTotals.regular)}</td>
                    <td style={{ ...right, paddingTop: 12, color: yearTotals.overtime > 0 ? 'var(--amber)' : 'var(--muted)' }}>{fmtH(yearTotals.overtime)}</td>
                    <td style={{ ...right, paddingTop: 12, fontWeight: 900, color: 'var(--navy)' }}>{fmt(yearTotals.gross)}</td>
                    <td style={{ ...right, paddingTop: 12, fontWeight: 700, color: 'var(--warn)' }}>{fmt(yearTotals.retention)}</td>
                    <td style={{ ...right, paddingTop: 12, fontWeight: 900, color: 'var(--ok)' }}>{fmt(yearTotals.net)}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )
        )}

        {tab === 'month' && (
          <div className="table-wrap">
            <table className="table-dense">
              <thead>
                <tr>
                  <th>{t('columns.month')}</th>
                  <th style={right}>{t('columns.weeks')}</th>
                  <th style={right}>{t('columns.hours')}</th>
                  <th style={right}>{t('columns.overtime')}</th>
                  <th style={right}>{t('columns.gross')}</th>
                  <th style={right}>{t('columns.retention')}</th>
                  <th style={right}>{t('columns.net')}</th>
                </tr>
              </thead>
              <tbody>
                {months.map(m => (
                  <Fragment key={m.idx}>
                    <tr style={{ opacity: m.count === 0 ? 0.4 : 1, cursor: m.count ? 'pointer' : 'default' }}
                      onClick={() => m.count && setOpenMonth(openMonth === m.idx ? null : m.idx)}>
                      <td style={{ color: 'var(--amber)', fontWeight: 600 }}>
                        {m.count > 0 ? (openMonth === m.idx ? '▾ ' : '▸ ') : ''}{monthName(m.idx)}
                      </td>
                      <td style={{ ...right, color: 'var(--muted)' }}>{m.count}</td>
                      {totalCells(m)}
                    </tr>
                    {openMonth === m.idx && (
                      <tr>
                        <td colSpan={7} style={{ padding: '4px 0 12px' }}>
                          <table className="table-dense" style={{ width: '100%' }}>
                            <thead>{weekHeader}</thead>
                            <tbody>{m.weeks.map(w => weekRow(w, { nested: true }))}</tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid var(--border)' }}>
                  <td style={{ fontWeight: 700, paddingTop: 12 }}>{t('total')}</td>
                  <td style={{ ...right, paddingTop: 12, color: 'var(--muted)' }}>{yearTotals.count}</td>
                  {totalCells(yearTotals)}
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {tab === 'year' && (
          <div className="table-wrap">
            <table className="table-dense">
              <thead>
                <tr>
                  <th>{t('columns.year')}</th>
                  <th style={right}>{t('columns.weeks')}</th>
                  <th style={right}>{t('columns.hours')}</th>
                  <th style={right}>{t('columns.overtime')}</th>
                  <th style={right}>{t('columns.gross')}</th>
                  <th style={right}>{t('columns.retention')}</th>
                  <th style={right}>{t('columns.net')}</th>
                </tr>
              </thead>
              <tbody>
                {byYear.map(y => (
                  <tr key={y.year} style={{ opacity: y.count === 0 ? 0.4 : 1 }}>
                    <td>
                      <Link href={`/accounting/payroll/tecnico/${techId}?year=${y.year}&tab=month`}
                        style={{ color: 'var(--amber)', fontWeight: 600 }}>{y.year}</Link>
                    </td>
                    <td style={{ ...right, color: 'var(--muted)' }}>{y.count}</td>
                    {totalCells(y)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 12, lineHeight: 1.5 }}>{t('note')}</p>
      </div>
    </>
  );
}
