export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { Fragment } from 'react';
import { descuentoGuardado } from '../../../lib/tax';
import { supabaseServer as supabase } from '../../../lib/supabase';
import Sidebar from '../../Sidebar';
import BackLink from '../../components/BackLink';
import Link from 'next/link';
import EstimateActions from './EstimateActions';
import MaterialSummary from '../../MaterialSummary';
import { displayTitle } from '../../../lib/lineItemTitle';
import { getTranslations } from 'next-intl/server';

// Materials added by the cable/tubo calculator collapse into one client-facing
// row by being saved as one parent item + accessory rows (parent_item_id),
// combined by default — see the "single" branch below, which already rolls
// an item's children into its own row. Items without a title, or whose title
// doesn't repeat for that area, always render on their own with their real
// quantity/price — only an actual repeated *top-level* title collapses here.
// Calculator items are excluded from this title-based path entirely: since
// only the parent is a top-level row, two separate calculator runs that
// happen to share a title/area would otherwise merge and silently drop each
// other's accessories (this path never looks at children).
function groupItemsForDisplay(items) {
  const rows = items ?? [];
  const titleCounts = new Map();
  for (const item of rows) {
    if (!item.title || item.from_calculator) continue;
    const key = `${item.area || ''}|||${item.title}`;
    titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
  }

  const groups = new Map();
  const display = [];
  for (const item of rows) {
    const key = (item.title && !item.from_calculator) ? `${item.area || ''}|||${item.title}` : null;
    if (!key || titleCounts.get(key) === 1) { display.push({ kind: 'single', item }); continue; }
    let group = groups.get(key);
    if (!group) {
      group = { kind: 'group', key, title: item.title, area: item.area, type: item.type, tax_rate: item.tax_rate, photo_signed_url: item.photo_signed_url ?? null, parts: [], line_total: 0, tax_amount: 0, supplier_total: 0, description_override: '' };
      groups.set(key, group);
      display.push(group);
    }
    if (!group.description_override && item.group_description?.trim()) group.description_override = item.group_description.trim();
    group.parts.push(`${item.quantity}x ${item.description}`);
    group.line_total += Number(item.line_total) || 0;
    group.tax_amount += Number(item.tax_amount) || 0;
    if (item.supplier_price != null) group.supplier_total += (Number(item.supplier_price) || 0) * (Number(item.quantity) || 0);
  }
  return display;
}

// Buckets the already-consolidated display rows into area sections, in the
// order each area first appears — mirrors ProposalDocument.js's groupByArea()
// so estimates render the same "Área / Área Total" sectioned layout.
function groupDisplayByArea(displayItems, generalLabel) {
  const areas = [];
  for (const entry of displayItems) {
    const name = (entry.kind === 'group' ? entry.area : entry.item.area) || generalLabel;
    let area = areas.find(a => a.name === name);
    if (!area) { area = { name, entries: [] }; areas.push(area); }
    area.entries.push(entry);
  }
  return areas;
}
// A parent's line_total/tax_amount already reflects its own price only; its
// accessories' own rows are summed in separately here. Bundled accessories
// don't need special-casing — their line_total/tax_amount were already
// persisted as 0 at save time (see EstimateForm.js's itemLineTotal), so
// summing them in unconditionally is safe either way.
function entryTotal(entry) {
  if (entry.kind === 'group') return entry.line_total + entry.tax_amount;
  const own = Number(entry.item.line_total) + Number(entry.item.tax_amount);
  const childrenTotal = (entry.item.children ?? []).reduce((s, c) => s + Number(c.line_total) + Number(c.tax_amount), 0);
  return own + childrenTotal;
}

// A parent whose accessories are bundled into its price (the calculator's
// default) is quoted as one lot: entryTotal() above already rolls the children
// in, so showing the parent's own quantity and unit price beside that total
// reads as a contradiction ("76 x $12.36" next to a $1,169 row). Those two
// columns render as "—", the same way a repeated-title group does.
function isBundle(item) {
  return (item.children ?? []).length > 0 && item.combine_price !== false;
}
// Cost for a bundle is the whole lot's cost — parent plus every accessory —
// mirroring the group branch's supplier_total rather than a single unit cost.
function bundleSupplierTotal(item) {
  return [item, ...(item.children ?? [])].reduce(
    (s, i) => s + (i.supplier_price != null ? (Number(i.supplier_price) || 0) * (Number(i.quantity) || 0) : 0),
    0,
  );
}

export default async function EstimaDetail(props) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const { id } = params;
  const t = await getTranslations('estimados.detail');
  const tBack = await getTranslations('shared.backLink');

  const { data: est } = await supabase
    .from('estimates')
    .select('*, client_id, clients(name, email, phone, company, client_type, client_addresses(*), client_properties(*)), jobs!estimates_job_id_fkey(id, title, client_properties(*)), solicitudes!estimates_solicitud_id_fkey(id, solicitud_number, title)')
    .eq('id', id)
    .single();

  if (!est) return <div style={{ padding: 40 }}>{t('notFound')}</div>;

  const { data: rawItems } = await supabase.from('estimate_line_items').select('*').eq('estimate_id', id).order('sort_order');
  const { data: scheduledEmails } = await supabase.from('scheduled_invoice_emails').select('id, to_email, send_at').eq('estimate_id', id).eq('status', 'pending').order('send_at');
  const items = await Promise.all(
    (rawItems ?? []).map(async it => {
      if (!it.photo_url) return it;
      const { data } = await supabase.storage.from('Job-photos').createSignedUrl(it.photo_url, 3600);
      return { ...it, photo_signed_url: data?.signedUrl ?? null };
    })
  );
  // Fotos escogidas de las notas de la solicitud al crear el estimado.
  const estPhotoUrls = (await Promise.all((est.photo_urls ?? []).map(async p => {
    const { data } = await supabase.storage.from('Job-photos').createSignedUrl(p, 3600);
    if (!data?.signedUrl) return null;
    return { url: data.signedUrl, kind: /\.pdf$/i.test(p) ? 'pdf' : /\.(mp4|mov|webm|avi)$/i.test(p) ? 'video' : 'image' };
  }))).filter(Boolean);
  const topLevelItems = items.filter(it => !it.parent_item_id);
  const childrenByParentId = new Map();
  for (const it of items) {
    if (!it.parent_item_id) continue;
    if (!childrenByParentId.has(it.parent_item_id)) childrenByParentId.set(it.parent_item_id, []);
    childrenByParentId.get(it.parent_item_id).push(it);
  }
  const displayItems = groupItemsForDisplay(topLevelItems);
  for (const entry of displayItems) {
    if (entry.kind === 'single') entry.item.children = childrenByParentId.get(entry.item.id) ?? [];
  }
  const generalLabel = t('general');
  const displayAreas = groupDisplayByArea(displayItems, generalLabel);
  const multiArea = displayAreas.length > 1 || (displayAreas[0]?.name && displayAreas[0].name !== generalLabel);

  const { data: clientContacts } = est.client_id
    ? await supabase.from('client_contacts').select('id, name, email, job_title, roles').eq('client_id', est.client_id)
    : { data: [] };

  const primaryAddr = est.clients?.client_addresses?.find(a => a.is_primary) ?? est.clients?.client_addresses?.[0];
  const clientProperties = est.clients?.client_properties ?? [];
  const property = est.property_id
    ? clientProperties.find(p => p.id === est.property_id) ?? null
    : est.jobs?.client_properties ?? null;

  const billToName = est.bill_to === 'company' && est.clients?.company
    ? est.clients.company
    : est.clients?.name;

  const statusLabel = { draft: t('status.draft'), sent: t('status.sent'), accepted: t('status.accepted'), cancelled: t('status.cancelled'), converted: t('status.converted') };
  const statusCls = { draft: 'badge-gray', sent: 'badge-blue', accepted: 'badge-green', cancelled: 'badge-red', converted: 'badge-amber' };

  return (
    <div className="admin-shell ds-estimados">
      <Sidebar />
      <main className="main-content">
        <BackLink searchParams={searchParams} clientId={est.client_id} clientName={est.clients?.name} clientTab="estimates" listHref="/estimados" listLabel={tBack('estimates')} />
        <div className="page-header">
          <div>
            <div className="page-title">{est.estimate_number}</div>
            {est.title && <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--muted)', marginTop: 2 }}>{est.title}</div>}
            <span className={`badge ${statusCls[est.status]}`} style={{ marginTop: 6, display: 'inline-block' }}>
              {statusLabel[est.status]}
            </span>
            {est.solicitudes && (
              <Link href={`/solicitudes/${est.solicitudes.id}`} style={{ marginLeft: 10, fontSize: 13, color: 'var(--amber)', fontWeight: 600 }}>
                {t('fromSolicitud', { number: est.solicitudes.solicitud_number ?? est.solicitudes.title })}
              </Link>
            )}
          </div>
          <EstimateActions
            estimateId={id}
            status={est.status}
            clientId={est.client_id}
            clientEmail={est.clients?.email}
            estimateNumber={est.estimate_number}
            title={est.title ?? ''}
            clientName={est.clients?.name}
            clientCompany={est.clients?.company}
            billTo={est.bill_to ?? 'person'}
            clientProperties={clientProperties}
            propertyId={est.property_id ?? null}
            initialProperty={property}
            terms={est.terms ?? ''}
            notes={est.notes ?? ''}
            items={items ?? []}
            clientContacts={clientContacts ?? []}
            convertedToJobId={est.converted_to_job_id ?? null}
            solicitudId={est.solicitud_id ?? null}
            jobId={est.job_id ?? null}
            photoUrls={est.photo_urls ?? []}
            archivedAt={est.archived_at ?? null}
            scheduledEmails={scheduledEmails ?? []}
          />
        </div>

        <div className="card" id="estimate-doc" style={{ marginBottom: 20, fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif" }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 32 }}>
            <div>
              <img src="/otess-logo.png" alt="OTESS" className="brand-logo-light" style={{ width: 130, height: 'auto', display: 'block' }} />
              <img src="/otess-logo-blanco.png" alt="OTESS" className="brand-logo-dark" style={{ width: 130, height: 'auto', display: 'block' }} />
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 8 }}>OT Electrical & Security Solutions</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Calle 56, #2D8 Lomas de Carolina</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Carolina, PR 00987</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>(787) 513-8352 · info@otesspr.com</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 32, fontWeight: 900, color: 'var(--navy)', letterSpacing: -1 }}>{t('estimateTitle')}</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--amber)', fontFamily: 'monospace' }}>{est.estimate_number}</div>
              {est.title && <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--navy)', marginTop: 4 }}>{est.title}</div>}
              <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 8 }}>{t('dateLabel')} <strong>{est.issued_at}</strong></div>
              {est.valid_until && <div style={{ fontSize: 13, color: 'var(--muted)' }}>{t('validUntilLabel')} <strong>{est.valid_until}</strong></div>}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: property ? '1fr 1fr' : '1fr', gap: 16, marginBottom: 28 }}>
            <div style={{ background: 'var(--surface-2)', borderRadius: 10, padding: '16px 20px' }}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--muted)', marginBottom: 8, textTransform: 'uppercase' }}>{t('preparedFor')}</div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{billToName}</div>
              {est.bill_to !== 'company' && est.clients?.company && (
                <div style={{ color: 'var(--muted)', fontSize: 14 }}>{est.clients.company}</div>
              )}
              {primaryAddr && (
                <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>
                  {primaryAddr.line1}, {primaryAddr.city} {primaryAddr.zip}
                </div>
              )}
              {est.clients?.email && <div style={{ color: 'var(--muted)', fontSize: 13 }}>{est.clients.email}</div>}
              {est.clients?.phone && <div style={{ color: 'var(--muted)', fontSize: 13 }}>{est.clients.phone}</div>}
              {est.clients?.client_type === 'b2b' && (
                <span className="badge badge-blue" style={{ marginTop: 6, display: 'inline-block' }}>{t('b2bBadge')}</span>
              )}
            </div>

            {property && (
              <div style={{ background: 'var(--surface-2)', borderRadius: 10, padding: '16px 20px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--muted)', marginBottom: 8, textTransform: 'uppercase' }}>{t('serviceProperty')}</div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>{property.name}</div>
                {property.street && <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>{property.street}</div>}
                {property.city && <div style={{ color: 'var(--muted)', fontSize: 13 }}>{property.city}{property.zip ? `, PR ${property.zip}` : ''}</div>}
              </div>
            )}
          </div>

          {displayAreas.map(area => (
          <div key={area.name} style={{ marginBottom: 24 }}>
            {multiArea && (
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--navy)', marginBottom: 10 }}>📍 {area.name}</div>
            )}
          <table style={{ marginBottom: multiArea ? 8 : 0 }}>
            <thead>
              <tr style={{ background: 'var(--navy-fill)' }}>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'left', fontSize: 11 }}>{t('table.description')}</th>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'center', fontSize: 11 }}>{t('table.type')}</th>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'right', fontSize: 11 }}>{t('table.qty')}</th>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'right', fontSize: 11 }}>{t('table.price')}</th>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'right', fontSize: 11 }}>{t('table.tax')}</th>
                <th style={{ color: '#fff', padding: '10px 14px', textAlign: 'right', fontSize: 11 }}>{t('table.total')}</th>
              </tr>
            </thead>
            <tbody>
              {area.entries.map(entry => entry.kind === 'group' ? (
                <tr key={entry.key} style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                  <td style={{ padding: '12px 14px', fontWeight: 500 }}>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                      <div style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 6, background: 'var(--surface-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                        {entry.photo_signed_url ? <img src={entry.photo_signed_url} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <span>{entry.type === 'labor' ? '🔧' : '📦'}</span>}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, marginBottom: 2 }}>{entry.title}</div>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{entry.description_override || entry.parts.join(', ')}</div>
                      </div>
                    </div>
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                    <span className={`badge ${entry.type === 'labor' ? 'badge-amber' : 'badge-gray'}`} style={{ fontSize: 10 }}>
                      {entry.type === 'labor' ? t('table.laborType') : t('table.productType')}
                    </span>
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)' }}>—</td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)' }}>
                    —
                    <div data-html2canvas-ignore="true" style={{ fontSize: 10, color: 'var(--warn)' }}>{t('cost')} ${entry.supplier_total.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</div>
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)', fontSize: 12 }}>
                    {entry.tax_rate === 0 ? t('exempt') : `${(entry.tax_rate * 100).toFixed(1)}%`}
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 700 }}>${(entry.line_total + entry.tax_amount).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                </tr>
              ) : (
                <Fragment key={entry.item.id}>
                <tr style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                  <td style={{ padding: '12px 14px', fontWeight: 500 }}>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                      <div style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 6, background: 'var(--surface-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                        {entry.item.photo_signed_url ? <img src={entry.item.photo_signed_url} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <span>{entry.item.type === 'labor' ? '🔧' : '📦'}</span>}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        {displayTitle(entry.item.title, entry.item.group_description?.trim() || entry.item.description) && <div style={{ fontWeight: 700, marginBottom: 2 }}>{entry.item.title}</div>}
                        <div style={{ whiteSpace: 'pre-wrap' }}>{entry.item.group_description?.trim() || entry.item.description}</div>
                        {entry.item.note?.trim() && <div style={{ fontSize: 12, color: 'var(--muted)', fontStyle: 'italic', fontWeight: 400, whiteSpace: 'pre-wrap', marginTop: 3 }}>{entry.item.note}</div>}
                        {childrenByParentId.get(entry.item.id)?.length > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 400, marginTop: 2 }}>
                            {t('accessoriesIncluded', { count: childrenByParentId.get(entry.item.id).length })}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                    <span className={`badge ${entry.item.type === 'labor' ? 'badge-amber' : 'badge-gray'}`} style={{ fontSize: 10 }}>
                      {entry.item.type === 'labor' ? t('table.laborType') : t('table.productType')}
                    </span>
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)' }}>{isBundle(entry.item) ? '—' : entry.item.quantity}</td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)' }}>
                    {isBundle(entry.item) ? (
                      <>
                        —
                        {bundleSupplierTotal(entry.item) > 0 && (
                          <div data-html2canvas-ignore="true" style={{ fontSize: 10, color: 'var(--warn)' }}>{t('cost')} ${bundleSupplierTotal(entry.item).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</div>
                        )}
                      </>
                    ) : (
                      <>
                        {entry.item.msrp != null && (
                          <div data-html2canvas-ignore="true" style={{ fontSize: 10, color: 'var(--muted)', textDecoration: 'line-through' }}>${Number(entry.item.msrp).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</div>
                        )}
                        ${Number(entry.item.unit_price).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                        {entry.item.supplier_price != null && (
                          <div data-html2canvas-ignore="true" style={{ fontSize: 10, color: 'var(--warn)' }}>{t('cost')} ${Number(entry.item.supplier_price).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</div>
                        )}
                      </>
                    )}
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', color: 'var(--muted)', fontSize: 12 }}>
                    {entry.item.tax_rate === 0 ? t('exempt') : `${(entry.item.tax_rate * 100).toFixed(1)}%`}
                  </td>
                  <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 700 }}>${entryTotal(entry).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                </tr>
                {/* Bundled accessories (the default — "Combinar precios" on) stay off this
                    client-facing document entirely: their cost is already folded into
                    entryTotal() above, but the itemized list is kept internal until the
                    estimate is approved (see "Editar líneas" for the full breakdown). */}
                {entry.item.combine_price === false && (childrenByParentId.get(entry.item.id) ?? []).map(child => (
                  <tr key={child.id} style={{ background: 'var(--surface-2)', breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                    <td style={{ padding: '8px 14px 8px 46px', fontWeight: 400, fontSize: 12.5 }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                        <div style={{ width: 28, height: 28, flexShrink: 0, borderRadius: 6, background: 'var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                          {child.photo_signed_url ? <img src={child.photo_signed_url} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <span style={{ fontSize: 11 }}>{child.type === 'labor' ? '🔧' : '📦'}</span>}
                        </div>
                        <div>
                          <div style={{ whiteSpace: 'pre-wrap' }}>{child.description}</div>
                          {child.note?.trim() && <div style={{ fontSize: 11.5, color: 'var(--muted)', fontStyle: 'italic', whiteSpace: 'pre-wrap', marginTop: 3 }}>{child.note}</div>}
                        </div>
                      </div>
                    </td>
                    <td />
                    <td style={{ padding: '8px 14px', textAlign: 'right', color: 'var(--muted)', fontSize: 12.5 }}>{child.quantity}</td>
                    <td style={{ padding: '8px 14px', textAlign: 'right', color: 'var(--muted)', fontSize: 12.5 }}>${Number(child.unit_price).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                    <td />
                    <td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 600, fontSize: 12.5 }}>${(Number(child.line_total) + Number(child.tax_amount)).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                  </tr>
                ))}
                </Fragment>
              ))}
            </tbody>
          </table>
          {multiArea && (
            <div style={{ textAlign: 'right', fontWeight: 700, fontSize: 13, color: 'var(--muted)' }}>
              {t('areaTotal', { area: area.name, total: `$${area.entries.reduce((s, e) => s + entryTotal(e), 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` })}
            </div>
          )}
          </div>
          ))}

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <div style={{ width: 320 }}>
              {descuentoGuardado(est).modo === 'before_tax' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 14, borderBottom: '1px solid var(--border)' }}>
                    <span style={{ color: 'var(--muted)' }}>{t('totals.subtotalBeforeDiscount')}</span>
                    <span>${(descuentoGuardado(est).subtotalBruto).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 14, borderBottom: '1px solid var(--border)' }}>
                    <span style={{ color: 'var(--muted)' }}>{t('totals.discount')}{est.discount_type === 'percent' ? ` (${Number(est.discount_value)}%)` : ''}</span>
                    <span>-${(descuentoGuardado(est).monto).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                  </div>
                  {est.discount_note && (
                    <p style={{ fontSize: 12, color: 'var(--muted)', fontStyle: 'italic', textAlign: 'right', margin: '4px 0 0' }}>{est.discount_note}</p>
                  )}
                </>
              )}
              {[
                { label: t('totals.subtotalProducts'), value: est.subtotal_products },
                { label: t('totals.taxProducts'), value: est.tax_products },
                { label: t('totals.subtotalLabor'), value: est.subtotal_labor },
                { label: t('totals.taxLabor', { rate: est.clients?.client_type === 'b2b' ? '4%' : '11.5%' }), value: est.tax_labor },
              ].map(row => (
                <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 14, borderBottom: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--muted)' }}>{row.label}</span>
                  <span>${Number(row.value).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                </div>
              ))}
              {descuentoGuardado(est).modo === 'after_tax' && (
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 14, borderBottom: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--muted)' }}>{t('totals.discount')}{est.discount_type === 'percent' ? ` (${Number(est.discount_value)}%)` : ''}</span>
                  <span>-${(descuentoGuardado(est).monto).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                </div>
              )}
              {descuentoGuardado(est).modo === 'after_tax' && est.discount_note && (
                <p style={{ fontSize: 12, color: 'var(--muted)', fontStyle: 'italic', textAlign: 'right', margin: '4px 0 0' }}>{est.discount_note}</p>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0', fontSize: 20, fontWeight: 900, color: 'var(--navy)' }}>
                <span>{t('totals.total')}</span>
                <span>${Number(est.total).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
              </div>
            </div>
          </div>

          {est.notes && (
            <div style={{ marginTop: 24, padding: '14px 18px', background: 'var(--surface-2)', borderRadius: 10, fontSize: 13, color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>
              <strong style={{ color: 'var(--navy)' }}>{t('notesLabel')}</strong> {est.notes}
            </div>
          )}

          {estPhotoUrls.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <strong style={{ color: 'var(--navy)', display: 'block', marginBottom: 8, fontSize: 13 }}>{t('photosLabel')}</strong>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {estPhotoUrls.map(({ url, kind }, i) => (
                  <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                    {kind === 'image' ? <img src={url} alt="" style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8, border: '1.5px solid var(--border)' }} />
                      : <span style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8, border: '1.5px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 40, textDecoration: 'none' }}>{kind === 'pdf' ? '📄' : '🎥'}</span>}
                  </a>
                ))}
              </div>
            </div>
          )}

          {est.terms && (
            <div style={{ marginTop: 16, padding: '14px 18px', background: 'var(--surface-2)', borderRadius: 10, fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
              <strong style={{ color: 'var(--navy)', display: 'block', marginBottom: 8, fontSize: 13 }}>{t('termsTitle')}</strong>
              {est.terms.split('\n').map((line, i) => line.trim() ? <p key={i} style={{ margin: '0 0 8px' }}>{line}</p> : null)}
            </div>
          )}
        </div>

        <MaterialSummary items={items ?? []} docNumber={est.estimate_number} style={{ marginBottom: 20 }} />
      </main>
    </div>
  );
}
