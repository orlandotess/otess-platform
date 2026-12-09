import Link from 'next/link';

// Pestañas del detalle de cliente a las que se puede regresar.
const CLIENT_TABS = ['jobs', 'invoices', 'proposals', 'estimates'];

// Botón de regresar de las páginas de detalle (estimado, propuesta, factura,
// trabajo). Si se llegó desde la ficha del cliente (?from=cliente&tab=...),
// regresa al cliente con esa pestaña abierta; si no, a la lista general.
// Enlaces fijos en vez de router.back(): funciona aunque el documento se abra
// en una pestaña nueva, desde un enlace o después de editarlo.
export default function BackLink({ searchParams, clientId, clientName, clientTab, listHref, listLabel }) {
  const fromClient = searchParams?.from === 'cliente' && clientId;
  const tab = CLIENT_TABS.includes(searchParams?.tab) ? searchParams.tab : clientTab;
  const href = fromClient ? `/clientes/${clientId}?tab=${tab}` : listHref;
  const label = fromClient ? (clientName ?? listLabel) : listLabel;
  return (
    <div style={{ marginBottom: 12 }}>
      <Link href={href} className="btn btn-ghost btn-sm">← {label}</Link>
    </div>
  );
}
