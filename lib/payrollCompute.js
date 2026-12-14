// Cálculo de nómina compartido: horas por semana de pago (miércoles a martes),
// corte de 40h, correcciones por día y por semana, tarifa vigente de cada
// semana y retención con la exención anual de $500.
//
// Vivía dentro de /accounting/payroll. Se sacó aquí para que esa pantalla y la
// página de cada técnico (/accounting/payroll/tecnico/[id]) usen exactamente
// el mismo cálculo: cada pantalla con su propia copia es lo que hizo que
// Payroll y Timesheet dejaran de cuadrar.
import { computeHours, prDayKey, prYearRange, payWeekStart } from './hours';
import { indexDayOverrides, splitRegularOvertime } from './payrollOverrides';
import { rateForWeek } from './technicianRates';
import { computeRetentions, payDateForWeek } from './payrollRetention';

// Overtime is calculated per pay-week (Wed-Tue): first 40h/week are regular, the rest is overtime.
// Entries are bucketed into pay-weeks first so this works for week, month, and year views alike.
// Any day present in `techDayOverrides` (a per-day manual correction made in
// the admin Timesheet) replaces that day's raw clocked hours entirely.
//
// `techWeekAdjustments` are whole-week manual corrections (payroll_adjustments,
// keyed by that week's own period_start/period_end) — for a week view these
// exactly match the one queried week, but a month/year view spans several
// pay-weeks at once, so each one that has an adjustment must be substituted
// individually instead of trying to match a single adjustment against the
// whole month/year (which no row's period_start/period_end ever equals).
// `rangeStart`/`rangeEnd` (the queried period's own YYYY-MM-DD bounds) decide
// which window a boundary week's money belongs to: whichever one contains
// the week's own period_start (its Wednesday), in full — never split by
// day-overlap fraction, which let the same week's pay drift out of sync with
// itself once adjacent windows (e.g. every month in a year) were summed and
// compared against one whole-year call. A week's raw hours are still
// suppressed here even when its money belongs to a different window,
// otherwise the portion of its raw entries that happen to fall inside this
// window would get silently added back on top of the adjustment counted in
// full elsewhere.
// `rateForWeekStart(wsKey)` devuelve la tarifa vigente el miércoles en que
// arranca esa semana. El dinero se acumula AQUÍ, semana por semana, y no
// afuera multiplicando las horas totales por una sola tarifa: un mes o un año
// abarcan varias semanas de pago y la tarifa pudo haber cambiado en medio, así
// que el total de horas del período ya no tiene una única tarifa que aplicarle.
export function computeWeeklyOvertimeHours(techEntries, techDayOverrides = {}, techWeekAdjustments = [], rangeStart = null, rangeEnd = null, rateForWeekStart = () => 0) {
  const byWeek = {};
  const weekOf = payWeekStart;
  techEntries.forEach(e => {
    const dayKey = prDayKey(e.clocked_in_at);
    const wsKey = weekOf(dayKey);
    if (!byWeek[wsKey]) byWeek[wsKey] = {};
    if (!byWeek[wsKey][dayKey]) byWeek[wsKey][dayKey] = 0;
    byWeek[wsKey][dayKey] += computeHours(e.clocked_in_at, e.clocked_out_at, e.lunch_minutes).hours;
  });
  // Make sure override-only days (no matching raw entries) are still represented.
  Object.keys(techDayOverrides).forEach(dayKey => {
    const wsKey = weekOf(dayKey);
    if (!byWeek[wsKey]) byWeek[wsKey] = {};
    if (!(dayKey in byWeek[wsKey])) byWeek[wsKey][dayKey] = 0;
  });

  const weekAdjByStart = {};
  techWeekAdjustments.forEach(a => { weekAdjByStart[a.period_start] = a; });
  // Make sure adjustment-only weeks (no raw/day entries at all) are represented.
  Object.keys(weekAdjByStart).forEach(wsKey => { if (!byWeek[wsKey]) byWeek[wsKey] = {}; });

  let regular = 0, overtime = 0, grossOverridePay = 0, regularPay = 0, overtimePay = 0;
  // Además del total del período, el desglose semana por semana: la retención
  // necesita el bruto de CADA semana por separado (los primeros $500 del año
  // se consumen en orden de fecha de pago), y la gráfica mensual necesita
  // repartir esas mismas semanas por mes sin volver a calcular nada.
  const weeks = {};
  Object.keys(byWeek).sort().forEach(wsKey => {
    const weekAdj = weekAdjByStart[wsKey];
    const isNoOpAdj = weekAdj && weekAdj.regular_hours_override == null && weekAdj.overtime_hours_override == null && weekAdj.gross_pay_override == null;
    if (weekAdj && !isNoOpAdj) {
      const belongsHere = !rangeStart || !rangeEnd || (wsKey >= rangeStart && wsKey <= rangeEnd);
      if (belongsHere) {
        if (weekAdj.gross_pay_override !== null && weekAdj.gross_pay_override !== undefined) {
          grossOverridePay += Number(weekAdj.gross_pay_override);
          weeks[wsKey] = { regular: 0, overtime: 0, regularPay: 0, overtimePay: 0, grossOverridePay: Number(weekAdj.gross_pay_override) };
        } else {
          const adjRegular = Number(weekAdj.regular_hours_override ?? 0);
          const adjOvertime = Number(weekAdj.overtime_hours_override ?? 0);
          const adjRate = rateForWeekStart(wsKey);
          regular += adjRegular;
          overtime += adjOvertime;
          regularPay += adjRegular * adjRate;
          overtimePay += adjOvertime * adjRate * 1.5;
          weeks[wsKey] = { regular: adjRegular, overtime: adjOvertime, regularPay: adjRegular * adjRate, overtimePay: adjOvertime * adjRate * 1.5, grossOverridePay: 0 };
        }
      }
      return; // this week's raw hours are suppressed either way — see comment above
    }
    const { regular: wkRegular, overtime: wkOvertime } = splitRegularOvertime(byWeek[wsKey], techDayOverrides);
    const wkRate = rateForWeekStart(wsKey);
    regular += wkRegular;
    overtime += wkOvertime;
    regularPay += wkRegular * wkRate;
    overtimePay += wkOvertime * wkRate * 1.5;
    weeks[wsKey] = { regular: wkRegular, overtime: wkOvertime, regularPay: wkRegular * wkRate, overtimePay: wkOvertime * wkRate * 1.5, grossOverridePay: 0 };
  });
  return { regular, overtime, grossOverridePay, regularPay, overtimePay, weeks };
}

// Supabase devuelve como máximo 1000 filas por consulta. Un año de marcas de
// varios técnicos (o varios años de uno solo) puede pasar de eso, y una
// consulta cortada en silencio daría una nómina más baja sin ningún aviso, así
// que se pide por páginas hasta agotar el resultado. `build` tiene que crear
// la consulta de nuevo cada vez y traer un orden estable.
const PAGE_SIZE = 1000;
async function fetchAllRows(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

// Trae lo necesario para calcular la nómina de los años `fromYear`..`toYear`
// (por año de FECHA DE PAGO). Se ensancha 14 días por cada lado: una semana se
// atribuye al período de su fecha de pago (el viernes, 9 días después del
// miércoles en que arranca), así que la semana que paga el 2 de enero arrancó
// en diciembre y hay que traerla igual. Con `technicianId` se limita a uno.
export async function fetchPayrollData(supabase, { fromYear, toYear, technicianId = null }) {
  const MS_14D = 14 * 86400000;
  const first = prYearRange(fromYear);
  const last = prYearRange(toYear);
  const queryStart = new Date(first.queryStart.getTime() - MS_14D).toISOString();
  const queryEnd = new Date(last.queryEnd.getTime() + MS_14D).toISOString();
  const startStr = new Date(new Date(first.periodStart + 'T00:00:00').getTime() - MS_14D).toISOString().slice(0, 10);
  const endStr = new Date(new Date(last.periodEnd + 'T00:00:00').getTime() + MS_14D).toISOString().slice(0, 10);
  const forTech = q => (technicianId ? q.eq('technician_id', technicianId) : q);

  const [entries, adjustments, dayOverrides, { data: rateRows, error: rateError }] = await Promise.all([
    fetchAllRows(() => forTech(supabase.from('time_entries').select('*'))
      .gte('clocked_in_at', queryStart)
      .lte('clocked_in_at', queryEnd)
      .not('clocked_out_at', 'is', null)
      .order('clocked_in_at')
      .order('id')),
    fetchAllRows(() => forTech(supabase.from('payroll_adjustments').select('*'))
      .lte('period_start', endStr)
      .gte('period_end', startStr)
      .order('id')),
    fetchAllRows(() => forTech(supabase.from('daily_hour_overrides').select('*'))
      .gte('work_date', startStr)
      .lte('work_date', endStr)
      .order('id')),
    // Sin filtro de fecha a propósito: para saber qué tarifa regía hace falta
    // la vigencia que arrancó ANTES del período, que casi nunca cae dentro del
    // rango consultado. Son pocas filas por técnico (una por cambio de tarifa).
    forTech(supabase.from('technician_rates').select('*')),
  ]);
  if (rateError) throw rateError;
  return { entries, adjustments, dayOverrides, rateRows: rateRows ?? [] };
}

// Una pasada por técnico sobre todo lo que se trajo. De aquí sale todo lo que
// muestran las pantallas de nómina: semana por semana, con y sin los ajustes
// de semana, y la retención de cada semana (que depende de las anteriores del
// año, así que se resuelve de una vez para todos).
//
// Devuelve:
//   yearByTech[techId] = { raw, applied, adjustments }
//     raw/applied: { [wsKey]: { regular, overtime, regularPay, overtimePay, grossOverridePay } }
//   retentionByWeek['techId|wsKey'] = { gross, exempt, base, retention, net }
export function computePayrollWeeks({ techs, entries, adjustments, dayOverrides, ratesByTech }) {
  const yearByTech = {};
  techs.forEach(tech => {
    const techEntries = entries.filter(e => e.technician_id === tech.id);
    const techDayOverrides = indexDayOverrides(dayOverrides, tech.id);
    const techWeekAdjustments = adjustments.filter(a => a.technician_id === tech.id);
    const rateFor = wsKey => rateForWeek(ratesByTech, tech.id, wsKey, tech.hourly_rate);
    // Dos veces: una ignorando los ajustes de semana (el total "crudo" al que
    // vuelve el editor cuando se borra la corrección) y otra aplicándolos.
    yearByTech[tech.id] = {
      raw: computeWeeklyOvertimeHours(techEntries, techDayOverrides, [], null, null, rateFor).weeks,
      applied: computeWeeklyOvertimeHours(techEntries, techDayOverrides, techWeekAdjustments, null, null, rateFor).weeks,
      adjustments: techWeekAdjustments,
    };
  });

  const retentionEvents = [];
  techs.forEach(tech => {
    Object.entries(yearByTech[tech.id].applied).forEach(([wsKey, w]) => {
      retentionEvents.push({
        key: `${tech.id}|${wsKey}`,
        technicianId: tech.id,
        payDate: payDateForWeek(wsKey),
        gross: w.regularPay + w.overtimePay + w.grossOverridePay,
        retentionOverride: adjustments.find(a => a.technician_id === tech.id && a.period_start === wsKey)?.retention_override,
      });
    });
  });
  const retentionByWeek = computeRetentions(retentionEvents);

  return { yearByTech, retentionByWeek };
}

// Un ajuste de semana que de verdad cambia algo (no la fila vacía que deja
// marcar "pagado" sin corregir horas ni bruto).
export function isRealWeekAdjustment(a) {
  return !!a && (a.regular_hours_override != null || a.overtime_hours_override != null || a.gross_pay_override != null);
}
