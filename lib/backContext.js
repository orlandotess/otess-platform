// Conserva el origen "vine desde el cliente" (?from=cliente&tab=...) al pasar
// de un documento a su página de editar y de vuelta, o al crear uno nuevo
// desde la ficha del cliente, para que el botón de regresar (BackLink) siga
// llevando al cliente. searchParams: URLSearchParams o el objeto de useSearchParams().
export function withBackContext(href, searchParams) {
  if (searchParams?.get?.('from') !== 'cliente') return href;
  const tab = searchParams.get('tab');
  const sep = href.includes('?') ? '&' : '?';
  return `${href}${sep}from=cliente${tab ? `&tab=${encodeURIComponent(tab)}` : ''}`;
}

// A dónde ir después de borrar un documento: al cliente (en la pestaña de la
// que se vino) si se llegó desde su ficha; si no, a la lista general.
export function afterDeleteHref(listHref, clientId, defaultTab, searchParams) {
  if (searchParams?.get?.('from') !== 'cliente' || !clientId) return listHref;
  return `/clientes/${clientId}?tab=${encodeURIComponent(searchParams.get('tab') || defaultTab)}`;
}
