export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { notFound } from 'next/navigation';
import { supabaseServer as supabase } from '../../../../../lib/supabase';
import { payWeekStart } from '../../../../../lib/hours';
import { indexRates, currentRate, rateForWeek, todayPRKey } from '../../../../../lib/technicianRates';
import { payDateForWeek } from '../../../../../lib/payrollRetention';
import { fetchPayrollData, computePayrollWeeks, isRealWeekAdjustment } from '../../../../../lib/payrollCompute';
import Sidebar from '../../../../Sidebar';
import Link from 'next/link';
import TechPayrollClient from './TechPayrollClient';
import { getTranslations } from 'next-intl/server';

// Cuántos años hacia atrás se ofrecen en el selector y en la pestaña "Año",
// igual que el selector de año de /accounting/payroll.
const YEARS_BACK = 2;

const addDays = (key, n) => {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

// Todos los pagos de un técnico: semana por semana, por mes y por año.
//
// Los números salen de lib/payrollCompute.js, el mismo cálculo que usa la
// tabla de /accounting/payroll, así que una semana tiene aquí exactamente las
// mismas horas, bruto y retención que allá. Se calcula sobre todos los años
// que se ofrecen a la vez, porque la retención de una semana depende de cuánto
// de los $500 exentos se consumió antes en ese año.
export default async function TechnicianPayrollPage(props) {
  const { id } = await props.params;
  const searchParams = await props.searchParams;
  const t = await getTranslations('accounting.payrollTech');

  const { data: tech } = await supabase.from('technicians').select('*').eq('id', id).maybeSingle();
  if (!tech) notFound();

  const today = todayPRKey();
  const currentYear = parseInt(today.slice(0, 4));
  const requestedYear = parseInt(searchParams?.year ?? currentYear);
  const selectedYear = Number.isFinite(requestedYear) ? requestedYear : currentYear;
  const fromYear = Math.min(currentYear - YEARS_BACK, selectedYear);
  const toYear = Math.max(currentYear, selectedYear);

  const { entries, adjustments, dayOverrides, rateRows } = await fetchPayrollData(supabase, { fromYear, toYear, technicianId: tech.id });
  const ratesByTech = indexRates(rateRows);
  const { yearByTech, retentionByWeek } = computePayrollWeeks({ techs: [tech], entries, adjustments, dayOverrides, ratesByTech });

  const adjByWeek = {};
  adjustments.forEach(a => { adjByWeek[a.period_start] = a; });
  const currentWeekStart = payWeekStart(today);

  const weeks = Object.entries(yearByTech[tech.id].applied)
    .map(([wsKey, w]) => {
      const payDate = payDateForWeek(wsKey);
      const adj = adjByWeek[wsKey];
      const ret = retentionByWeek[`${tech.id}|${wsKey}`] ?? { retention: 0, exempt: 0 };
      const gross = w.regularPay + w.overtimePay + w.grossOverridePay;
      return {
        weekStart: wsKey,
        weekEnd: addDays(wsKey, 6),
        payDate,
        rate: rateForWeek(ratesByTech, tech.id, wsKey, tech.hourly_rate),
        regular: w.regular,
        overtime: w.overtime,
        regularPay: w.regularPay,
        overtimePay: w.overtimePay,
        grossOverride: w.grossOverridePay > 0,
        gross,
        exempt: ret.exempt,
        retention: ret.retention,
        net: gross - ret.retention,
        adjusted: isRealWeekAdjustment(adj),
        paid: !!adj?.paid,
        // Para el enlace a la vista semanal de /accounting/payroll, que
        // navega por desplazamiento desde la semana actual.
        weekOffset: Math.round(daysBetween(currentWeekStart, wsKey) / 7),
      };
    })
    // Solo los años que se ofrecen (por año de fecha de pago), y fuera las
    // semanas vacías que deja una corrección por día puesta en cero.
    .filter(w => {
      const y = parseInt(w.payDate.slice(0, 4));
      return y >= fromYear && y <= toYear && (w.gross !== 0 || w.regular + w.overtime > 0 || w.adjusted);
    })
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1));

  const years = [];
  for (let y = toYear; y >= fromYear; y--) years.push(y);

  return (
    <div className="admin-shell">
      <Sidebar />
      <main className="main-content main-content-wide">
        <div className="page-header">
          <div>
            <div className="page-title">{tech.name}</div>
            <p style={{ color: 'var(--muted)', fontSize: 14, marginTop: 4 }}>{t('subtitle')}</p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Link href="/accounting/payroll/historial" className="btn btn-amber">📜 {t('history')}</Link>
            <Link href={`/accounting/payroll?view=year&year=${selectedYear}`} className="btn btn-ghost">← {t('back')}</Link>
          </div>
        </div>

        <TechPayrollClient
          key={`${tech.id}_${selectedYear}`}
          techId={tech.id}
          currentRate={currentRate(ratesByTech, tech.id, tech.hourly_rate)}
          weeks={weeks}
          years={years}
          selectedYear={selectedYear}
          today={today}
          initialTab={['week', 'month', 'year'].includes(searchParams?.tab) ? searchParams.tab : 'week'}
        />
      </main>
    </div>
  );
}
