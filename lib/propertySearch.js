// Texto buscable de una propiedad: nombre, calle y ciudad. Lo usan las lupas
// de las listas para que se pueda buscar un documento por su propiedad.
export function propertySearchText(p) {
  return p ? [p.name, p.street, p.city].filter(Boolean).join(' ') : '';
}

// Devuelve { [property_id]: texto } para los ids dados. Consulta en lotes de
// 200 para no pasarse del largo de URL ni del límite de 1,000 filas.
export async function fetchPropertySearchTextById(supabase, ids) {
  const unique = [...new Set((ids ?? []).filter(Boolean))];
  const out = {};
  for (let i = 0; i < unique.length; i += 200) {
    const { data } = await supabase
      .from('client_properties')
      .select('id, name, street, city')
      .in('id', unique.slice(i, i + 200));
    (data ?? []).forEach(p => { out[p.id] = propertySearchText(p); });
  }
  return out;
}

// Devuelve { [client_id]: texto de todas sus propiedades }, paginando de 1,000
// en 1,000 porque abarca la tabla completa.
export async function fetchPropertySearchTextByClient(supabase) {
  const out = {};
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from('client_properties')
      .select('client_id, name, street, city')
      .order('id')
      .range(from, from + 999);
    (data ?? []).forEach(p => {
      out[p.client_id] = [out[p.client_id], propertySearchText(p)].filter(Boolean).join(' ');
    });
    if (!data || data.length < 1000) break;
  }
  return out;
}
