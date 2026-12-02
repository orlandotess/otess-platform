export const dynamic = "force-dynamic";
export const revalidate = 0;

import { supabaseServer as supabase } from "../../../../lib/supabase";
import { computeHours, prDayKey } from "../../../../lib/hours";
import { indexDayOverrides, splitRegularOvertime } from "../../../../lib/payrollOverrides";
import { indexRates, rateForWeek } from "../../../../lib/technicianRates";
import { computeRetentions } from "../../../../lib/payrollRetention";
import Sidebar from "../../../Sidebar";
import Link from "next/link";
import HistorialClient from "./HistorialClient";
import { getTranslations } from "next-intl/server";

// Anchored to Puerto Rico's fixed UTC-4 offset via UTC methods (matches
// /admin/timesheet and /accounting/payroll) so this doesn't depend on the
// server's own timezone.
function getWeekRange(offset = 0) {
  const now = new Date(Date.now() - 4 * 60 * 60 * 1000);
  const day = now.getUTCDay();
  const daysSinceWed = (day + 4) % 7;
  const weekStart = new Date(now);
  weekStart.setUTCDate(now.getUTCDate() - daysSinceWed + (offset * 7));
  weekStart.setUTCHours(0, 0, 0, 0);
  return weekStart;
}

export default async function PayrollHistorial() {
  const t = await getTranslations("accounting.payrollHistorial");
  const [{ data: technicians }, { data: allEntries }, { data: allAdjustments }, { data: allDayOverrides }, { data: rateRows }] = await Promise.all([
    supabase.from("technicians").select("*").order("name"),
    supabase.from("time_entries").select("*").not("clocked_out_at", "is", null).order("clocked_in_at"),
    supabase.from("payroll_adjustments").select("*").order("period_start", { ascending: false }),
    supabase.from("daily_hour_overrides").select("*"),
    supabase.from("technician_rates").select("*"),
  ]);

  const techs = technicians ?? [];
  const entries = allEntries ?? [];
  const adjustments = allAdjustments ?? [];
  const dayOverrides = allDayOverrides ?? [];
  const ratesByTech = indexRates(rateRows ?? []);

  // Build a set of all week period_start values that have activity (from entries or adjustments)
  const weekStarts = new Set();
  const nowWeekStart = getWeekRange(0);

  entries.forEach(e => {
    const d = new Date(prDayKey(e.clocked_in_at) + "T00:00:00");
    const day = d.getDay();
    const daysSinceWed = (day + 4) % 7;
    const ws = new Date(d);
    ws.setDate(d.getDate() - daysSinceWed);
    weekStarts.add(ws.toISOString().slice(0, 10));
  });
  adjustments.forEach(a => weekStarts.add(a.period_start));
  dayOverrides.forEach(o => {
    const d = new Date(o.work_date + "T00:00:00");
    const daysSinceWed = (d.getDay() + 4) % 7;
    const ws = new Date(d);
    ws.setDate(d.getDate() - daysSinceWed);
    weekStarts.add(ws.toISOString().slice(0, 10));
  });

  const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].map(key => t(`months.${key}`));

  // Build rows: one per technician per week
  const rows = [];
  [...weekStarts].sort((a, b) => new Date(b) - new Date(a)).forEach(wsStr => {
    const weekStart = new Date(wsStr + "T00:00:00");
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    const weekEndStr = weekEnd.toISOString().slice(0, 10);
    const fridayDate = new Date(weekEnd);
    fridayDate.setDate(weekEnd.getDate() + 3); // Tue (period end) + 3 = following Fri

    techs.forEach(tech => {
      const techEntries = entries.filter(e => {
        const day = prDayKey(e.clocked_in_at);
        return e.technician_id === tech.id && day >= wsStr && day <= weekEndStr;
      });

      const byDay = {};
      techEntries.forEach(e => {
        const day = prDayKey(e.clocked_in_at);
        if (!byDay[day]) byDay[day] = 0;
        byDay[day] += computeHours(e.clocked_in_at, e.clocked_out_at, e.lunch_minutes).hours;
      });

      const techDayOverrides = indexDayOverrides(dayOverrides, tech.id);
      Object.keys(techDayOverrides).forEach(day => {
        if (day >= wsStr && day <= weekEndStr && !(day in byDay)) byDay[day] = 0;
      });
      const { regular: rawRegular, overtime: rawOvertime } = splitRegularOvertime(byDay, techDayOverrides);
      // Reflect corrected per-day hours in the breakdown shown to the user too.
      Object.keys(techDayOverrides).forEach(day => {
        if (day < wsStr || day > weekEndStr) return;
        const o = techDayOverrides[day];
        byDay[day] = Number(o.regular_hours_override ?? 0) + Number(o.overtime_hours_override ?? 0);
      });

      const adj = adjustments.find(a => a.technician_id === tech.id && a.period_start === wsStr && a.period_end === weekEndStr);
      const regularHours = adj?.regular_hours_override ?? rawRegular;
      const overtimeHours = adj?.overtime_hours_override ?? rawOvertime;
      const totalHours = regularHours + overtimeHours;
      const hasGrossOverride = adj?.gross_pay_override !== null && adj?.gross_pay_override !== undefined;

      if (totalHours === 0 && !adj) return; // skip empty rows with no adjustment record

      // La tarifa que regía ESA semana, no la de hoy. Antes esta línea leía
      // technicians.hourly_rate, así que un aumento reescribía hacia atrás
      // todo el historial: la tabla mostraba lo que se le pagaría hoy por
      // esas horas en vez de lo que se le pagó.
      const rate = rateForWeek(ratesByTech, tech.id, wsStr, tech.hourly_rate);
      // A direct gross-pay override (historical backfill where hours/rate at the time are unknown) wins.
      const gross = hasGrossOverride ? Number(adj.gross_pay_override) : (regularHours * rate) + (overtimeHours * rate * 1.5);
      // La retención se resuelve abajo, sobre TODAS las filas a la vez: los
      // primeros $500 del año del técnico van exentos y se consumen en orden
      // de fecha de pago, así que una semana suelta no tiene con qué saber
      // cuánta exención le queda.

      rows.push({
        id: `${tech.id}-${wsStr}`,
        techId: tech.id,
        techName: tech.name,
        weekStart: wsStr,
        weekEnd: weekEndStr,
        payDate: fridayDate.toISOString().slice(0, 10),
        monthLabel: `${months[fridayDate.getMonth()]} ${fridayDate.getFullYear()}`,
        totalHours,
        gross,
        paid: adj?.paid ?? false,
        retentionOverride: adj?.retention_override,
        byDay,
      });
    });
  });

  // Las filas se arman de la semana más nueva a la más vieja, pero la exención
  // se consume en orden cronológico; computeRetentions ordena por fecha de
  // pago por su cuenta, así que el orden de esta lista da igual.
  const retentions = computeRetentions(rows.map(r => ({
    key: r.id, technicianId: r.techId, payDate: r.payDate, gross: r.gross,
    retentionOverride: r.retentionOverride,
  })));
  rows.forEach(r => {
    const x = retentions[r.id];
    r.exempt = x.exempt;
    r.retention = x.retention;
    r.net = x.net;
  });

  return (
    <div className="admin-shell">
      <Sidebar />
      <main className="main-content">
        <div className="page-header">
          <div>
            <div className="page-title">{t("title")}</div>
            <p style={{ color: "var(--muted)", fontSize: 14, marginTop: 4 }}>{t("subtitle")}</p>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <Link href="/accounting/payroll" className="btn btn-ghost">← {t("summary")}</Link>
          </div>
        </div>

        <HistorialClient rows={rows} technicians={techs} />
      </main>
    </div>
  );
}
