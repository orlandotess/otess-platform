export const dynamic = 'force-dynamic';
export const revalidate = 0;

import Link from 'next/link';
import { supabaseServer as supabase } from '../../../lib/supabase';
import Sidebar from '../../Sidebar';
import BackLink from '../../components/BackLink';
import PropuestaDetailClient from './detail-client';
import { getTranslations } from 'next-intl/server';

export default async function PropuestaDetailPage(props) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const t = await getTranslations('propuestas.detailPage');
  const tBack = await getTranslations('shared.backLink');
  const { data: proposal } = await supabase
    .from('proposals')
    .select('*, clients(id, name, phone, email, company, client_type, report_name_source, client_addresses(*), client_properties(*)), proposal_options(*, proposal_line_items(*))')
    .eq('id', params.id)
    .single();

  if (proposal?.valid_until && proposal.valid_until < new Date().toISOString().split('T')[0] && ['enviada', 'vista', 'cambios_requeridos'].includes(proposal.status)) {
    await supabase.from('proposals').update({ status: 'expirada' }).eq('id', proposal.id);
    proposal.status = 'expirada';
  }

  const { data: taxRules } = await supabase.from('tax_rules').select('client_type, line_item_type, rate, effective_from');
  const { data: payments } = await supabase.from('proposal_payments').select('*').eq('proposal_id', params.id).order('sort_order');
  const { data: paymentRequests } = await supabase.from('proposal_payment_requests').select('*').eq('proposal_id', params.id);
  const { data: companyInfo } = await supabase.from('company_settings').select('*').limit(1).single();
  const rawAddr = proposal?.clients?.client_addresses?.find(a => a.is_primary) ?? proposal?.clients?.client_addresses?.[0] ?? null;
  const primaryAddress = rawAddr ? { street: rawAddr.line1, city: rawAddr.city, zip: rawAddr.zip } : null;
  const property = proposal?.property_id
    ? (proposal.clients?.client_properties ?? []).find(p => p.id === proposal.property_id) ?? null
    : null;

  if (!proposal) {
    return (
      <div className="admin-shell ds-propuestas">
        <Sidebar />
        <main className="main-content">
          <p>{t('notFound')}</p>
        </main>
      </div>
    );
  }

  // Firmar URLs de fotos
  const options = await Promise.all(
    (proposal.proposal_options ?? []).sort((a, b) => a.sort_order - b.sort_order).map(async opt => {
      const items = await Promise.all(
        (opt.proposal_line_items ?? []).sort((a, b) => a.sort_order - b.sort_order).map(async it => {
          if (!it.photo_url) return it;
          const { data } = await supabase.storage.from('Job-photos').createSignedUrl(it.photo_url, 3600);
          return { ...it, photo_signed_url: data?.signedUrl ?? null };
        })
      );
      return { ...opt, items };
    })
  );

  return (
    <div className="admin-shell ds-propuestas">
      <Sidebar />
      <main className="main-content">
        <BackLink searchParams={searchParams} clientId={proposal.client_id} clientName={proposal.clients?.name} clientTab="proposals" listHref="/propuestas" listLabel={tBack('proposals')} />
        <PropuestaDetailClient proposal={proposal} options={options} taxRules={taxRules ?? []} payments={payments ?? []} paymentRequests={paymentRequests ?? []} companyInfo={companyInfo ?? null} primaryAddress={primaryAddress} property={property} />
      </main>
    </div>
  );
}
