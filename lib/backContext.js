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
