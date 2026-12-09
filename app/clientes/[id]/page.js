export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { supabaseServer as supabase } from '../../../lib/supabase';
import { createSupabaseServerClient } from '../../../lib/supabase-server';
import Sidebar from '../../Sidebar';
import Link from 'next/link';
import ClientesDetail from './ClientesDetail';
import { getTranslations } from 'next-intl/server';

// Pestañas que se pueden abrir desde la URL (?tab=).
const TAB_KEYS = ['info', 'properties', 'contacts', 'schedule', 'jobs', 'invoices', 'billing', 'proposals', 'estimates', 'tickets', 'internalNotes', 'credentials'];

export default async function ClienteDetailPage(props) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const { id } = params;
  const t = await getTranslations('clientes.detailPage');

  const authClient = await createSupabaseServerClient();
  const { data: { user } } = await authClient.auth.getUser();
  let currentRole = 'tecnico';
  if (user?.email) {
    const { data: myProfile } = await supabase.from('profiles').select('role').eq('email', user.email).single();
    currentRole = myProfile?.role ?? 'tecnico';
  }

  const [{ data: client }, { data: jobs }, { data: invoices }, { data: properties }, { data: contacts }, { data: proposals }, { data: internalNotes }, { data: serviceTickets }, { data: estimates }] = await Promise.all([
    supabase.from('clients').select('*').eq('id', id).single(),
    supabase.from('jobs').select('id, job_number, title, status, scheduled_start, property_id, property_name, street, city, state, zip, contact_id, technician_id, technicians(id, name), job_technicians(technician_id, technicians(name))').eq('client_id', id).order('scheduled_start', { ascending: false }),
    supabase.from('invoices').select('id, invoice_number, total, status, issued_at, created_at, job_id, property_id').eq('client_id', id).order('created_at', { ascending: false }),
    supabase.from('client_properties').select('*').eq('client_id', id).order('is_primary', { ascending: false }),
    supabase.from('client_contacts').select('*').eq('client_id', id).order('is_primary', { ascending: false }),
    supabase.from('proposals').select('id, proposal_number, title, status, created_at, valid_until, property_id, proposal_options(id, name, proposal_line_items(id, quantity, unit_price, parent_item_id, combine_price))').eq('client_id', id).order('created_at', { ascending: false }),
    supabase.from('client_notes').select('*').eq('client_id', id).order('created_at', { ascending: false }),
    supabase.from('service_tickets').select('id, subject, status, source, created_at').eq('client_id', id).order('created_at', { ascending: false }),
    supabase.from('estimates').select('id, estimate_number, title, status, total, issued_at, created_at, archived_at, property_id').eq('client_id', id).order('created_at', { ascending: false }),
  ]);

  const invoiceIds = (invoices ?? []).map(i => i.id);
  const jobIds = (jobs ?? []).map(j => j.id);
  const propertyIds = (properties ?? []).map(p => p.id);
  const [{ data: payments }, { data: retenciones }, { data: scheduleDayRows }, { data: calendarEvents }, { data: tasks }, { data: propertyContacts }] = await Promise.all([
    invoiceIds.length ? supabase.from('payments').select('id, invoice_id, amount, paid_at').in('invoice_id', invoiceIds) : Promise.resolve({ data: [] }),
    supabase.from('retenciones').select('id, invoice_id, retencion_aplicada, fecha').eq('client_id', id),
    // Extra work days for jobs spanning multiple (possibly non-consecutive) days -
    // each renders as its own schedule entry alongside the job's main date.
    jobIds.length ? supabase.from('job_schedule_days').select('id, job_id, scheduled_start, scheduled_end, technician_id, technicians(name)').in('job_id', jobIds) : Promise.resolve({ data: [] }),
    supabase.from('calendar_events').select('id, title, notes, address, start_at, end_at, technician_id, technicians(name), calendar_event_technicians(technician_id, technicians(name))').eq('client_id', id),
    supabase.from('tasks').select('id, task_type, title, notes, due_at, technician_id, completed, technicians(name)').eq('client_id', id),
    // Extra contact <-> property links beyond a contact's own primary property_id -
    // lets one contact (e.g. a building owner) show up under multiple properties.
    propertyIds.length ? supabase.from('client_property_contacts').select('id, property_id, contact_id').in('property_id', propertyIds) : Promise.resolve({ data: [] }),
  ]);

  // Generate signed URLs for internal notes with photos (1 hour expiry) — same
  // 'Job-photos' bucket and pattern used for job_notes on the trabajo page.
  async function signPath(rawPath) {
    if (!rawPath) return null;
    const { data } = await supabase.storage.from('Job-photos').createSignedUrl(rawPath, 3600);
    return data?.signedUrl ?? null;
  }

  const internalNotesWithSignedUrls = await Promise.all(
    (internalNotes ?? []).map(async (note) => {
      if (note.photo_urls && note.photo_urls.length > 0) {
        const signedUrls = await Promise.all(note.photo_urls.map(p => signPath(p)));
        return { ...note, photo_urls: signedUrls.filter(Boolean), photo_url: signedUrls[0] ?? null };
      }
      if (!note.photo_url) return note;
      return { ...note, photo_url: await signPath(note.photo_url) };
    })
  );

  const paymentsByInvoice = {};
  (payments ?? []).forEach(p => { paymentsByInvoice[p.invoice_id] = (paymentsByInvoice[p.invoice_id] ?? 0) + Number(p.amount ?? 0); });
  const retenidoByInvoice = {};
  (retenciones ?? []).forEach(r => { if (r.invoice_id) retenidoByInvoice[r.invoice_id] = (retenidoByInvoice[r.invoice_id] ?? 0) + Number(r.retencion_aplicada ?? 0); });
  const totalRetenido = (retenciones ?? []).reduce((a, r) => a + Number(r.retencion_aplicada ?? 0), 0);

  // Same expected-net check as Cliente 360, scoped to this one client. Compared
  // per invoice (not gated on status === 'paid') so a legitimate partial payment
  // on a still-open invoice doesn't read as a mismatch: each invoice can only
  // contribute up to its own total-minus-retención toward "neto esperado", which
  // is exactly what a partial payment collects. A real variance only appears when
  // an invoice collected more than that cap - e.g. a missing/wrong retención.
  const cobrado = (invoices ?? []).reduce((a, i) => a + (paymentsByInvoice[i.id] ?? 0), 0);
  const netoEsperado = (invoices ?? []).reduce((a, i) => {
    const cobrable = Math.max(Number(i.total ?? 0) - (retenidoByInvoice[i.id] ?? 0), 0);
    return a + Math.min(paymentsByInvoice[i.id] ?? 0, cobrable);
  }, 0);
  const varianza = cobrado - netoEsperado;
  const hasVarianza = Math.abs(varianza) > 0.01;

  // What the client still owes across every invoice, net of its own payments
  // and retenciones - same per-invoice math as the "Balance de cuenta" shown
  // on individual invoice pages, just summed across all of them here.
  const balanceDeCuenta = (invoices ?? []).reduce((a, i) => {
    const remaining = Number(i.total ?? 0) - (paymentsByInvoice[i.id] ?? 0) - (retenidoByInvoice[i.id] ?? 0);
    return a + Math.max(remaining, 0);
  }, 0);

  if (!client) return (
    <div className="admin-shell ds-clientes">
      <Sidebar />
      <main className="main-content">
        <div className="page-header">
          <div className="page-title">{t('notFound')}</div>
          <Link href="/clientes" className="btn btn-ghost">← {t('back')}</Link>
        </div>
      </main>
    </div>
  );

  return (
    <div className="admin-shell ds-clientes">
      <Sidebar />
      <main className="main-content">
        <div className="page-header">
          <div>
            <div className="page-title">{client.name}</div>
            {client.company && <div style={{ color: 'var(--muted)', fontSize: 14, marginTop: 2 }}>{client.company}</div>}
            <span className={`badge ${client.client_type === 'b2b' ? 'badge-blue' : 'badge-gray'}`} style={{ marginTop: 6, display: 'inline-block' }}>
              {client.client_type === 'b2b' ? t('type.b2b') : t('type.consumerFinal')}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Link href="/clientes" className="btn btn-ghost">← {t('backToList')}</Link>
            <Link href={`/trabajos/nuevo?client=${id}`} className="btn btn-primary">🔧 {t('newJob')}</Link>
          </div>
        </div>

        <ClientesDetail
          client={client}
          jobs={jobs ?? []}
          invoices={invoices ?? []}
          payments={payments ?? []}
          retenciones={retenciones ?? []}
          scheduleDays={scheduleDayRows ?? []}
          calendarEvents={calendarEvents ?? []}
          tasks={tasks ?? []}
          properties={properties ?? []}
          contacts={contacts ?? []}
          propertyContacts={propertyContacts ?? []}
          proposals={proposals ?? []}
          estimates={estimates ?? []}
          internalNotes={internalNotesWithSignedUrls}
          serviceTickets={serviceTickets ?? []}
          currentRole={currentRole}
          initialTab={TAB_KEYS.includes(searchParams?.tab) ? searchParams.tab : 'info'}
          invoiceReconciliation={{ cobrado, netoEsperado, varianza, hasVarianza, totalRetenido, balanceDeCuenta }}
        />
      </main>
    </div>
  );
}
