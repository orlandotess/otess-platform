export const dynamic = 'force-dynamic';
export const revalidate = 0;
import { supabaseServer as supabase } from '../../../lib/supabase';
import Sidebar from '../../Sidebar';
import BackLink from '../../components/BackLink';
import Link from 'next/link';
import JobTabs from './JobTabs';
import JobTitleEditor from './JobTitleEditor';
import { normalizeName } from '../../../lib/normalizeName';
import { calcularIVU } from '../../../lib/tax';
import { prDayKey, payWeekStart } from '../../../lib/hours';
import { getTranslations } from 'next-intl/server';

const IMAGE_PATH = /\.(jpe?g|png|gif|webp|heic|heif)$/i;
// Note photos come off a phone camera at 5-10 MB each; a job with a dozen of
// them was pulling 30+ MB just to fill a grid of 130px tiles. Thumbnails get a
// resized render, while the lightbox and the photo annotator keep the original
// (the annotator re-uploads what it is given, so it must never see a thumbnail).
const NOTE_THUMB_WIDTH = 800;

const statusBadgeDefs = {
  estimate:    { cls: 'badge-gray',  key: 'estimate' },
  scheduled:   { cls: 'badge-blue',  key: 'scheduled' },
  in_progress: { cls: 'badge-amber', key: 'in_progress' },
  standby:     { cls: 'badge-purple', key: 'standby' },
  completed:   { cls: 'badge-green', key: 'completed' },
  cancelled:   { cls: 'badge-red',   key: 'cancelled' },
};

export default async function TrabajoDetail(props) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const { id } = params;
  const t = await getTranslations('trabajos.detail');
  const tBack = await getTranslations('shared.backLink');
  const statusBadge = Object.fromEntries(
    Object.entries(statusBadgeDefs).map(([k, v]) => [k, { cls: v.cls, label: t(`status.${v.key}`) }])
  );

  const [{ data: job }, { data: items }, { data: technicians }, { data: notes }, { data: checklist }, { data: checklistAreas }, { data: templates }, { data: jobTechnicians }, { data: jobContacts }, { data: scheduleDays }, { data: expenses }, { data: jobInvoices }, { data: jobTimeEntries }, { data: jobReports }, { data: planos }, { data: taxRules }, { data: technicianRates }] = await Promise.all([
    supabase.from('jobs').select('*, clients(name, email, phone, client_type, company), client_addresses(*), client_properties(*), client_contacts(*)').eq('id', id).single(),
    supabase.from('job_line_items').select('*').eq('job_id', id).order('sort_order'),
    supabase.from('technicians').select('*').order('name'),
    supabase.from('job_notes').select('*').eq('job_id', id).order('created_at', { ascending: false }),
    supabase.from('job_checklist_items').select('*').eq('job_id', id).order('sort_order'),
    supabase.from('job_checklist_areas').select('*').eq('job_id', id),
    supabase.from('checklist_templates').select('*, checklist_template_items(*)').order('name'),
    supabase.from('job_technicians').select('*, technicians(name)').eq('job_id', id),
    supabase.from('job_contacts').select('*').eq('job_id', id).order('created_at'),
    supabase.from('job_schedule_days').select('*, technicians(name)').eq('job_id', id).order('scheduled_start'),
    supabase.from('expenses').select('*').eq('job_id', id).order('expense_date', { ascending: false }),
    supabase.from('invoices').select('id, invoice_number, total, status, issued_at').eq('job_id', id).order('issued_at', { ascending: false }),
    supabase.from('time_entries').select('job_id, technician_id, clocked_in_at, clocked_out_at, lunch_minutes').eq('job_id', id).not('clocked_out_at', 'is', null),
    supabase.from('job_reports').select('*').eq('job_id', id).order('created_at', { ascending: false }),
    supabase.from('floor_plans').select('id, name, rendered_image_path').eq('job_id', id).order('updated_at', { ascending: false }),
    supabase.from('tax_rules').select('client_type, line_item_type, rate, effective_from'),
    supabase.from('technician_rates').select('*'),
  ]);

  const jobInvoiceIds = (jobInvoices ?? []).map(i => i.id);
  const { data: jobPayments } = jobInvoiceIds.length
    ? await supabase.from('payments').select('invoice_id, amount').in('invoice_id', jobInvoiceIds)
    : { data: [] };

  if (!job) return (
    <div className="admin-shell ds-trabajos">
      <Sidebar />
      <main className="main-content">
        <div className="page-header">
          <div className="page-title">{t('notFound')}</div>
          <Link href="/trabajos" className="btn btn-ghost">{t('back')}</Link>
        </div>
      </main>
    </div>
  );

  // Full lists (not just the one linked via property_id/contact_id) so the
  // job editor can offer a searchable selector over all of the client's
  // properties/contacts, not just the one currently assigned.
  const [{ data: clientProperties }, { data: clientContacts }, { data: pinnedClientNotes }] = job.client_id
    ? await Promise.all([
        supabase.from('client_properties').select('*').eq('client_id', job.client_id).order('is_primary', { ascending: false }),
        supabase.from('client_contacts').select('*').eq('client_id', job.client_id).order('is_primary', { ascending: false }),
        supabase.from('client_notes').select('*').eq('client_id', job.client_id).eq('is_pinned', true).order('created_at', { ascending: false }),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];

  // Generate signed URLs for notes with photos (1 hour expiry)
  async function signPath(rawPath, thumbWidth = null) {
    if (!rawPath) return null;
    try {
      let filePath = rawPath;
      if (rawPath.startsWith('http')) {
        const url = new URL(rawPath);
        const pathParts = url.pathname.split('/Job-photos/');
        filePath = pathParts[1];
        if (!filePath) return null;
      }
      const opts = thumbWidth && IMAGE_PATH.test(filePath)
        ? { transform: { width: thumbWidth, height: thumbWidth, resize: 'contain' } }
        : undefined;
      const { data } = await supabase.storage.from('Job-photos').createSignedUrl(filePath, 3600, opts);
      return data?.signedUrl ?? null;
    } catch {
      return null;
    }
  }

  const notesWithSignedUrls = await Promise.all(
    (notes ?? []).map(async (note) => {
      if (note.photo_urls && note.photo_urls.length > 0) {
        // Sign each photo as a set so photo_urls/thumb_urls/raw_photo_urls stay
        // index-aligned — the annotator writes back to raw_photo_urls[index].
        const signed = (await Promise.all(note.photo_urls.map(async p => {
          const full = await signPath(p);
          return full ? { full, thumb: await signPath(p, NOTE_THUMB_WIDTH) ?? full, raw: p } : null;
        }))).filter(Boolean);
        return { ...note, photo_urls: signed.map(x => x.full), thumb_urls: signed.map(x => x.thumb), photo_url: signed[0]?.full ?? null, thumb_url: signed[0]?.thumb ?? null, raw_photo_urls: signed.map(x => x.raw), raw_photo_url: note.photo_url };
      }
      if (!note.photo_url) return note;
      const signedUrl = await signPath(note.photo_url);
      return { ...note, photo_url: signedUrl, thumb_url: await signPath(note.photo_url, NOTE_THUMB_WIDTH) ?? signedUrl, raw_photo_url: note.photo_url };
    })
  );

  const itemsWithSignedUrls = await Promise.all(
    (items ?? []).map(async (item) => ({ ...item, photo_signed_url: await signPath(item.photo_url) }))
  );

  const checklistWithSignedUrls = await Promise.all(
    (checklist ?? []).map(async (item) => {
      if (item.photo_urls && item.photo_urls.length > 0) {
        const signedUrls = (await Promise.all(item.photo_urls.map(p => signPath(p)))).filter(Boolean);
        return { ...item, photo_signed_urls: signedUrls, photo_signed_url: signedUrls[0] ?? null };
      }
      return { ...item, photo_signed_url: await signPath(item.photo_url) };
    })
  );

  const checklistAreasWithSignedUrls = await Promise.all(
    (checklistAreas ?? []).map(async (area) => ({ ...area, photo_signed_url: await signPath(area.photo_url) }))
  );

  const expensesWithSignedUrls = await Promise.all(
    (expenses ?? []).map(async (exp) => ({ ...exp, receipt_signed_url: await signPath(exp.receipt_url) }))
  );

  const pinnedClientNotesWithSignedUrls = await Promise.all(
    (pinnedClientNotes ?? []).map(async (note) => {
      if (note.photo_urls && note.photo_urls.length > 0) {
        const signed = (await Promise.all(note.photo_urls.map(async p => {
          const full = await signPath(p);
          return full ? { full, thumb: await signPath(p, NOTE_THUMB_WIDTH) ?? full } : null;
        }))).filter(Boolean);
        return { ...note, photo_urls: signed.map(x => x.full), thumb_urls: signed.map(x => x.thumb), photo_url: signed[0]?.full ?? null, thumb_url: signed[0]?.thumb ?? null };
      }
      if (!note.photo_url) return note;
      const pinnedSigned = await signPath(note.photo_url);
      return { ...note, photo_url: pinnedSigned, thumb_url: await signPath(note.photo_url, NOTE_THUMB_WIDTH) ?? pinnedSigned };
    })
  );

  const planosWithThumbs = await Promise.all(
    (planos ?? []).map(async (p) => {
      const { data } = await supabase.storage.from('floor-plans').createSignedUrl(p.rendered_image_path, 3600);
      return { ...p, thumbUrl: data?.signedUrl ?? null };
    })
  );

  // Para costear la mano de obra de este trabajo hace falta el contexto de la
  // SEMANA COMPLETA de cada técnico que trabajó en él: el corte de las 40 horas
  // que dispara el overtime es semanal, y mirando solo las horas de este
  // trabajo la frontera caería en el sitio equivocado. Se consulta aparte
  // porque el rango y los técnicos salen de la consulta anterior.
  const jobEntries = jobTimeEntries ?? [];
  let weekTimeEntries = jobEntries;
  let weekDayOverrides = [];
  if (jobEntries.length > 0) {
    const days = jobEntries.map(e => prDayKey(e.clocked_in_at)).sort();
    const firstWeek = payWeekStart(days[0]);
    const lastWeek = payWeekStart(days[days.length - 1]);
    // Un día de margen por cada lado para no cortar un fichaje nocturno.
    const from = new Date(firstWeek + 'T00:00:00');
    from.setDate(from.getDate() - 1);
    const to = new Date(lastWeek + 'T00:00:00');
    to.setDate(to.getDate() + 8);
    const techIds = [...new Set(jobEntries.map(e => e.technician_id).filter(Boolean))];
    const [{ data: ctxEntries }, { data: ctxOverrides }] = await Promise.all([
      supabase.from('time_entries')
        .select('job_id, technician_id, clocked_in_at, clocked_out_at, lunch_minutes')
        .in('technician_id', techIds)
        .gte('clocked_in_at', from.toISOString())
        .lte('clocked_in_at', to.toISOString())
        .not('clocked_out_at', 'is', null),
      supabase.from('daily_hour_overrides')
        .select('technician_id, work_date, regular_hours_override, overtime_hours_override')
        .in('technician_id', techIds)
        .gte('work_date', from.toISOString().slice(0, 10))
        .lte('work_date', to.toISOString().slice(0, 10)),
    ]);
    if (ctxEntries?.length) weekTimeEntries = ctxEntries;
    weekDayOverrides = ctxOverrides ?? [];
  }

  // OTESS is the office/admin account — only gets administrative jobs, never
  // shows up as an assignable field technician.
  const assignableTechnicians = (technicians ?? []).filter(t => normalizeName(t.name) !== 'otess');

  const clientType = job.clients?.client_type ?? 'final';
  const ivu = calcularIVU(items ?? [], clientType, taxRules ?? [], { fecha: job.created_at });
  const productCat = ivu.categorias.find(c => c.codigo === 'product');
  const laborCat = ivu.categorias.find(c => c.codigo === 'labor');
  const reembolsoCat = ivu.categorias.find(c => c.codigo === 'reembolso');
  const subProd = productCat.base + reembolsoCat.base;
  const taxProd = productCat.impuesto + reembolsoCat.impuesto;
  const subLabor = laborCat.base;
  const taxLabor = laborCat.impuesto;
  const total = ivu.total;
  const b = statusBadge[job.status] ?? statusBadge.estimate;

  return (
    <div className="admin-shell ds-trabajos">
      <Sidebar />
      <main className="main-content">
        <BackLink searchParams={searchParams} clientId={job.client_id} clientName={job.clients?.name} clientTab="jobs" listHref="/trabajos" listLabel={tBack('jobs')} />
        <div className="page-header">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <JobTitleEditor jobId={job.id} title={job.title} />
              {job.job_number && <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--amber)', fontFamily: 'monospace', background: 'var(--amber-tint)', padding: '4px 10px', borderRadius: 8 }}>{job.job_number}</span>}
            </div>
            <span className={`badge ${b.cls}`} style={{ marginTop: 6, display: 'inline-block' }}>{b.label}</span>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Link href={`/estimados/nueva?job=${job.id}`} className="btn btn-ghost">{t('createEstimate')}</Link>
            <Link href={`/ordenes-cambio/nuevo?job=${job.id}`} className="btn btn-ghost">{t('changeOrder')}</Link>
            <Link href={`/facturas/nueva?job=${job.id}`} className="btn btn-amber">{t('createInvoice')}</Link>
          </div>
        </div>

        <JobTabs
          job={job}
          items={itemsWithSignedUrls}
          technicians={assignableTechnicians}
          technicianRates={technicianRates ?? []}
          weekTimeEntries={weekTimeEntries}
          weekDayOverrides={weekDayOverrides}
          notes={notesWithSignedUrls}
          checklist={checklistWithSignedUrls}
          checklistAreas={checklistAreasWithSignedUrls}
          templates={templates ?? []}
          clientType={clientType}
          taxRules={taxRules ?? []}
          totals={{ subProd, taxProd, subLabor, taxLabor, total }}
          jobTechnicians={jobTechnicians ?? []}
          jobContacts={jobContacts ?? []}
          clientProperties={clientProperties ?? []}
          clientContacts={clientContacts ?? []}
          scheduleDays={scheduleDays ?? []}
          expenses={expensesWithSignedUrls}
          invoices={jobInvoices ?? []}
          payments={jobPayments ?? []}
          timeEntries={jobTimeEntries ?? []}
          reports={jobReports ?? []}
          planos={planosWithThumbs}
          pinnedClientNotes={pinnedClientNotesWithSignedUrls}
        />
      </main>
    </div>
  );
}
