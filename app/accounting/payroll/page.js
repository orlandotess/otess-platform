export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { supabaseServer as supabase } from '../../../lib/supabase';
import { getCurrentProfile } from '../../../lib/supabase-server';
import { prMonthRange, prYearRange } from '../../../lib/hours';
import { indexRates, rateOn } from '../../../lib/technicianRates';
import { payDateForWeek } from '../../../lib/payrollRetention';
import { fetchPayrollData, computePayrollWeeks, isRealWeekAdjustment } from '../../../lib/payrollCompute';
import Sidebar from '../../Sidebar';
import Link from 'next/link';
import PayrollClient from './PayrollCliente';
import { getTranslations, getLocale } from 'next-intl/server';

// Anchored to Puerto Rico's fixed UTC-4 offset via UTC methods (matches
// /admin/timesheet) so the week boundary doesn't depend on the server's own
// timezone — using local Date methods here rolled the week over 4 hours
// early relative to PR time whenever the server wasn't running in PR time.
function getWeekRange(offset = 0) {
  const now = new Date(Date.now() - 4 * 60 * 60 * 1000);
  const day = now.getUTCDay();
  const daysSinceWed = (day + 4) % 7;
  const weekStart = new Date(now);
  weekStart.setUTCDate(now.getUTCDate() - daysSinceWed + (offset * 7));
  weekStart.setUTCHours(0, 0, 0, 0);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekStart.getUTCDate() + 6);
  weekEnd.setUTCHours(23, 59, 59, 999);
  return { weekStart, weekEnd };
}

export default async function AccountingPayroll(props) {
  const searchParams = await props.searchParams;
  const t = await getTranslations('accounting.payroll');
  const locale = await getLocale();
  const dateLocale = locale === 'en' ? 'en-US' : 'es-PR';
  const view = searchParams?.view ?? 'month';
  const year = parseInt(searchParams?.year ?? new Date().getFullYear());
  const month = searchParams?.month !== undefined ? parseInt(searchParams.month) : new Date().getMonth();
  const weekOffset = parseInt(searchParams?.week ?? '0');

  // Solo hacen falta los bordes del período: las entradas se consultan por año
  // completo (ver abajo) y cada semana se atribuye al período de su miércoles,
  // así que ya no hay que recortar la consulta al período exacto.
  let periodStart, periodEnd;
  if (view === 'week') {
    const { weekStart, weekEnd } = getWeekRange(weekOffset);
    periodStart = weekStart.toISOString().slice(0, 10);
    periodEnd = weekEnd.toISOString().slice(0, 10);
  } else if (view === 'month') {
    const r = prMonthRange(year, month);
    periodStart = r.periodStart;
    periodEnd = r.periodEnd;
  } else {
    const r = prYearRange(year);
    periodStart = r.periodStart;
    periodEnd = r.periodEnd;
  }

  // Se consulta el AÑO COMPLETO que cubre el período, no solo el período.
  // La retención lo obliga: los primeros $500 del año de cada técnico van
  // exentos y se consumen en orden de fecha de pago, así que para saber
  // cuánta exención le queda a la semana que se está mirando hay que conocer
  // todas las semanas anteriores de ese año. De paso, trabajar sobre el año
  // entero deja que cada semana se atribuya completa al período de su
  // miércoles — igual que hace el dashboard — en vez de partirse por días
  // cuando cruza un fin de mes, que era la razón por la que las dos pantallas
  // no cuadraban mes a mes.
  // Cubre el año del período y también el del selector (`year`), que en vista
  // semanal pueden ser distintos: la gráfica de barras es siempre la de `year`.
  // fetchPayrollData ensancha 14 días por cada lado para las semanas que
  // cruzan el cambio de año.
  const fromYear = Math.min(parseInt(periodStart.slice(0, 4)), year);
  const toYear = Math.max(parseInt(periodEnd.slice(0, 4)), year);

  const [{ data: technicians }, { entries: ents, adjustments: adjs, dayOverrides: dayOvs, rateRows }, { data: paidWeeks }] = await Promise.all([
    supabase.from('technicians').select('*').order('name'),
    fetchPayrollData(supabase, { fromYear, toYear }),
    // Las semanas ya marcadas como pagadas, de todos los tiempos: el
    // formulario de tarifa las usa para no dejar fechar una vigencia dentro
    // de una semana cuyo cheque ya salió.
    supabase.from('payroll_adjustments').select('technician_id, period_start').eq('paid', true),
  ]);

  const techs = technicians ?? [];
  const ratesByTech = indexRates(rateRows);
  const currentProfile = await getCurrentProfile();
  const paidWeeksByTech = {};
  (paidWeeks ?? []).forEach(w => { (paidWeeksByTech[w.technician_id] ??= []).push(w.period_start); });
  const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].map(key => t(`months.${key}`));
  const currentYear = new Date().getFullYear();
  const years = [currentYear, currentYear - 1, currentYear - 2];
  const fmt = n => `$${Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtH = h => `${Number(h).toFixed(1)}h`;

  // Una pasada por técnico sobre el AÑO completo (ver lib/payrollCompute.js).
  // De ahí sale todo: el desglose por semana alimenta la retención (que
  // necesita el año entero) y la gráfica mensual, y el período que se está
  // mirando es un filtro sobre esas mismas semanas — nunca un cálculo aparte
  // que pudiera discrepar.
  const { yearByTech, retentionByWeek } = computePayrollWeeks({ techs, entries: ents, adjustments: adjs, dayOverrides: dayOvs, ratesByTech });

  // Una semana pertenece al período en que se PAGA (el viernes), no al del
  // miércoles en que arrancó. Es como el Historial ya agrupaba sus meses
  // (usa fridayDate), y es lo que hace que el dinero y su retención caigan
  // siempre juntos: la exención de los $500 se consume por año de fecha de
  // pago. Atribuyendo por miércoles, la semana del 31 dic 2025 — que paga el
  // 9 de enero — se caía de todas las vistas de 2026 y se llevaba consigo la
  // exención que había consumido.
  //
  // En la vista de SEMANA, en cambio, el período ES la semana de trabajo
  // (miércoles a martes, igual que el Timesheet): se filtra por la propia
  // semana. Filtrar ahí por fecha de pago metía la semana ANTERIOR — la que
  // paga el viernes que cae dentro de este miércoles-martes — mientras el
  // rótulo anunciaba la fecha de pago de la semana actual, así que las horas
  // nunca cuadraban con las del Timesheet.
  const inPeriod = wsKey => {
    if (view === 'week') return wsKey === periodStart;
    const pd = payDateForWeek(wsKey);
    return pd >= periodStart && pd <= periodEnd;
  };

  const techStats = techs.map(tech => {
    const { raw, applied, adjustments: techWeekAdjustments } = yearByTech[tech.id];

    let rawRegular = 0, rawOvertime = 0;
    Object.entries(raw).forEach(([wsKey, w]) => {
      if (!inPeriod(wsKey)) return;
      rawRegular += w.regular; rawOvertime += w.overtime;
    });

    let regularHours = 0, overtimeHours = 0, grossOverridePay = 0, regularPay = 0, overtimePay = 0, retention = 0;
    Object.entries(applied).forEach(([wsKey, w]) => {
      if (!inPeriod(wsKey)) return;
      regularHours += w.regular; overtimeHours += w.overtime;
      regularPay += w.regularPay; overtimePay += w.overtimePay;
      grossOverridePay += w.grossOverridePay;
      retention += retentionByWeek[`${tech.id}|${wsKey}`]?.retention ?? 0;
    });

    const hasOverride = techWeekAdjustments.some(a => inPeriod(a.period_start) && isRealWeekAdjustment(a));

    const grossPay = grossOverridePay + regularPay + overtimePay;

    // La tarifa que se muestra en la columna es la vigente al CIERRE del
    // período. En vista de semana es la única que aplicó; en mes o año pudo
    // haber cambiado en medio, y para eso está rateVaried — el dinero de cada
    // semana ya se calculó con la suya, así que enseñar una sola como si
    // hubiera regido todo el período sería mentir sobre el total de al lado.
    const rateAtPeriodEnd = rateOn(ratesByTech, tech.id, periodEnd, tech.hourly_rate);
    const rateVaried = (ratesByTech[tech.id] ?? []).some(r => r.effective_from > periodStart && r.effective_from <= periodEnd);

    return {
      ...tech,
      hourly_rate: rateAtPeriodEnd,
      rateVaried,
      regularHours,
      overtimeHours,
      regularHoursRaw: rawRegular,
      overtimeHoursRaw: rawOvertime,
      totalHours: regularHours + overtimeHours,
      regularPay, overtimePay, grossPay, retention,
      netPay: grossPay - retention,
      hasOverride,
    };
  });

  const totalGross = techStats.reduce((a, row) => a + row.grossPay, 0);
  const totalRetention = techStats.reduce((a, row) => a + row.retention, 0);
  const totalNet = techStats.reduce((a, row) => a + row.netPay, 0);
  const totalHours = techStats.reduce((a, row) => a + row.totalHours, 0);

  // La gráfica sale de las MISMAS semanas ya calculadas, repartidas por el mes
  // de su miércoles. Antes se recalculaba aparte a partir de las horas crudas
  // por tarifa, sin el corte de 40h y sin los ajustes manuales, así que la
  // barra de un mes podía quedar muy por debajo de la tabla de esta misma
  // página (julio: $2,764 en la barra contra $6,095 en la tabla).
  const monthlyPayroll = months.map((m, i) => {
    let gross = 0, retention = 0;
    techs.forEach(tech => {
      Object.entries(yearByTech[tech.id].applied).forEach(([wsKey, w]) => {
        const pd = new Date(payDateForWeek(wsKey) + 'T00:00:00');
        if (pd.getFullYear() !== year || pd.getMonth() !== i) return;
        gross += w.regularPay + w.overtimePay + w.grossOverridePay;
        retention += retentionByWeek[`${tech.id}|${wsKey}`]?.retention ?? 0;
      });
    });
    return { name: m.slice(0, 3), gross, net: gross - retention, idx: i };
  });

  const { weekStart, weekEnd } = getWeekRange(weekOffset);
  const fmtDate = d => new Date(d).toLocaleDateString(dateLocale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

  return (
    <div className="admin-shell">
      <Sidebar />
      <main className="main-content main-content-wide">
        <div className="page-header">
          <div>
            <div className="page-title">{t('title')}</div>
            <p style={{ color: 'var(--muted)', fontSize: 14, marginTop: 4 }}>
              {view === 'week' ? `${fmtDate(weekStart)} — ${fmtDate(weekEnd)}` :
               view === 'month' ? `${months[month]} ${year}` : t('yearLabel', { year })}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Link href="/accounting/payroll/historial" className="btn btn-amber">📜 {t('history')}</Link>
            <Link href="/accounting" className="btn btn-ghost">← {t('dashboard')}</Link>
          </div>
        </div>

        {/* View selector */}
        <div className="card" style={{ marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('view')}</label>
              <div style={{ display: 'flex', gap: 6 }}>
                {[['week', t('viewWeek')], ['month', t('viewMonth')], ['year', t('viewYear')]].map(([v, l]) => (
                  <Link key={v} href={`/accounting/payroll?view=${v}&year=${year}&month=${month}`}
                    className={`btn ${v === view ? 'btn-primary' : 'btn-ghost'}`} style={{ padding: '6px 14px', fontSize: 13 }}>
                    {l}
                  </Link>
                ))}
              </div>
            </div>
            {view === 'week' && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('week')}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Link href={`/accounting/payroll?view=week&week=${weekOffset - 1}`} className="btn btn-ghost" style={{ padding: '6px 12px', fontSize: 13 }}>← {t('previous')}</Link>
                  {weekOffset !== 0 && <Link href="/accounting/payroll?view=week" className="btn btn-ghost" style={{ padding: '6px 12px', fontSize: 13 }}>{t('current')}</Link>}
                  {weekOffset < 0 && <Link href={`/accounting/payroll?view=week&week=${weekOffset + 1}`} className="btn btn-ghost" style={{ padding: '6px 12px', fontSize: 13 }}>{t('next')} →</Link>}
                </div>
              </div>
            )}
            {(view === 'month' || view === 'year') && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('year')}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  {years.map(y => (
                    <Link key={y} href={`/accounting/payroll?view=${view}&year=${y}&month=${month}`}
                      className={`btn ${y === year ? 'btn-primary' : 'btn-ghost'}`} style={{ padding: '6px 14px', fontSize: 13 }}>
                      {y}
                    </Link>
                  ))}
                </div>
              </div>
            )}
            {view === 'month' && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>{t('month')}</label>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {months.map((m, i) => (
                    <Link key={i} href={`/accounting/payroll?view=month&year=${year}&month=${i}`}
                      className={`btn ${i === month ? 'btn-primary' : 'btn-ghost'}`} style={{ padding: '6px 10px', fontSize: 12 }}>
                      {m.slice(0, 3)}
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Summary stats */}
        <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginBottom: 20 }}>
          <div className="stat-card">
            <div className="stat-label">{t('totalHours')}</div>
            <div className="stat-value">{fmtH(totalHours)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">{t('grossPay')}</div>
            <div className="stat-value" style={{ color: 'var(--navy)' }}>{fmt(totalGross)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">{t('retention')}</div>
            <div className="stat-value" style={{ color: 'var(--warn)' }}>{fmt(totalRetention)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">{t('netPay')}</div>
            <div className="stat-value" style={{ color: 'var(--ok)' }}>{fmt(totalNet)}</div>
          </div>
        </div>

        <PayrollClient
          key={`${view}_${periodStart}_${periodEnd}`}
          techStats={techStats}
          monthlyPayroll={monthlyPayroll}
          view={view}
          year={year}
          months={months}
          periodStart={periodStart}
          periodEnd={periodEnd}
          allTechnicians={techs}
          currentProfile={currentProfile}
          paidWeeksByTech={paidWeeksByTech}
        />
      </main>
    </div>
  );
}
