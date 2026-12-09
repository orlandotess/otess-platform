'use client';
import { useState, useEffect, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { useRouter, useSearchParams } from 'next/navigation';
import { withBackContext } from '../../lib/backContext';
import Sidebar from '../Sidebar';
import LineItemRow from '../LineItemRow';
import CableCalculator from '../CableCalculator';
import PlanImportModal from '../PlanImportModal';
import { useTranslations } from 'next-intl';

import { uploadJobPhoto } from '../../lib/uploadJobPhoto';
function emptyItem(parentKey = null, itemType = 'labor') {
  return {
    key: Math.random().toString(36).slice(2),
    parentKey,
    item_type: itemType,
    title: '',
    description: '',
    note: '',
    quantity: 1,
    msrp: '',
    unit_price: '',
    supplier_price: '',
    exempt: false,
    catalog_item_id: null,
    saveToCatalog: true,
    discount: '',
    vendor: '',
    combinePrice: true, // only meaningful for parent (non-accessory) items
    from_calculator: false,
    photoFile: null,
    photoPreview: null,
    existingPhotoPath: null,
  };
}
function emptyArea(name) {
  return { key: Math.random().toString(36).slice(2), name, items: [emptyItem()] };
}
function emptyOption(name, t) {
  return {
    key: Math.random().toString(36).slice(2),
    name,
    description: '',
    is_recommended: false,
    areas: [emptyArea(t('area', { n: 1 }))],
  };
}

// Rebuilds the local {areas: [{name, items}]} builder shape from the flat
// proposal_line_items rows an option was loaded with — same parent_item_id
// grouping ProposalDocument.js's groupByArea() uses for display, so edit
// mode reconstructs exactly what's on screen.
function itemsToAreas(items, t) {
  const topLevel = (items ?? []).filter(it => !it.parent_item_id).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const areas = [];
  topLevel.forEach(parent => {
    const name = parent.area || t('generalArea');
    let area = areas.find(a => a.name === name);
    if (!area) { area = { key: Math.random().toString(36).slice(2), name, items: [] }; areas.push(area); }
    const parentKey = Math.random().toString(36).slice(2);
    area.items.push({
      key: parentKey,
      parentKey: null,
      item_type: parent.item_type,
      title: parent.title ?? '',
      description: parent.description,
      note: parent.note ?? '',
      quantity: parent.quantity,
      msrp: parent.msrp ?? '',
      unit_price: parent.unit_price ?? '',
      supplier_price: parent.supplier_price ?? '',
      exempt: !!parent.exempt_reason,
      discount: parent.discount_amount ?? '',
      vendor: parent.vendor ?? '',
      catalog_item_id: parent.catalog_item_id ?? null,
      combinePrice: parent.combine_price !== false,
      from_calculator: !!parent.from_calculator,
      photoFile: null,
      photoPreview: parent.photo_signed_url ?? null,
      existingPhotoPath: parent.photo_url ?? null,
    });
    const children = (items ?? []).filter(c => c.parent_item_id === parent.id).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    children.forEach(child => {
      area.items.push({
        key: Math.random().toString(36).slice(2),
        parentKey,
        item_type: child.item_type,
        description: child.description,
        note: child.note ?? '',
        quantity: child.quantity,
        msrp: child.msrp ?? '',
        unit_price: child.unit_price ?? '',
        supplier_price: child.supplier_price ?? '',
        exempt: !!child.exempt_reason,
        discount: child.discount_amount ?? '',
        vendor: child.vendor ?? '',
        catalog_item_id: child.catalog_item_id ?? null,
        from_calculator: !!child.from_calculator,
        photoFile: null,
        photoPreview: child.photo_signed_url ?? null,
        existingPhotoPath: child.photo_url ?? null,
      });
    });
  });
  return areas.length ? areas : [emptyArea(t('area', { n: 1 }))];
}

export default function PropuestaForm({ initialData = null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientIdParam = searchParams.get('client');
  const isEdit = !!initialData;
  const t = useTranslations('propuestas.form');

  const [clients, setClients] = useState([]);
  const [catalogItems, setCatalogItems] = useState([]);
  const [clientSearch, setClientSearch] = useState('');
  const [showClientDropdown, setShowClientDropdown] = useState(false);
  const [selectedClient, setSelectedClient] = useState(initialData ? {
    id: initialData.proposal.client_id,
    name: initialData.proposal.clients?.name,
    company: initialData.proposal.clients?.company,
    client_type: initialData.proposal.clients?.client_type,
  } : null);
  const [properties, setProperties] = useState([]);
  const [propertyId, setPropertyId] = useState(initialData?.proposal.property_id ?? '');
  const [propertyMode, setPropertyMode] = useState(initialData?.proposal.property_id ? 'existing' : 'none'); // none | existing | new
  const [newProperty, setNewProperty] = useState({ name: '', street: '', city: '', state: 'PR', zip: '' });
  const [proposalNumber, setProposalNumber] = useState(initialData?.proposal.proposal_number ?? '');
  const [title, setTitle] = useState(initialData?.proposal.title ?? '');
  const [preparedBy, setPreparedBy] = useState(initialData?.proposal.prepared_by ?? '');
  const [introNote, setIntroNote] = useState(initialData?.proposal.intro_note ?? '');
  const [projectDescription, setProjectDescription] = useState(initialData?.proposal.project_description ?? '');
  const [requiresSignature, setRequiresSignature] = useState(initialData?.proposal.requires_signature ?? false);
  const [taxClientType, setTaxClientType] = useState(initialData?.proposal.tax_client_type ?? 'final');
  const [discountType, setDiscountType] = useState(initialData?.proposal.discount_type ?? 'amount');
  const [discountValue, setDiscountValue] = useState(initialData?.proposal.discount_value ?? '');
  const [discountNote, setDiscountNote] = useState(initialData?.proposal.discount_note ?? '');
  // 'after_tax' solo en propuestas que ya tenían descuento antes del 2026-11-08.
  // Borrar el descuento las pasa a la regla nueva (antes del IVU) — ver
  // lib/tax.js:modoDescuento.
  const [discountApplies, setDiscountApplies] = useState(initialData?.proposal.discount_applies ?? null);
  const [paymentSchedule, setPaymentSchedule] = useState(
    (initialData?.payments ?? []).map(p => ({
      key: Math.random().toString(36).slice(2),
      label: p.label,
      basis: p.basis,
      percent: p.percent,
      due_trigger: p.due_trigger ?? '',
    }))
  );

  function addPayment() {
    setPaymentSchedule(prev => [...prev, { key: Math.random().toString(36).slice(2), label: t('paymentLabel', { n: prev.length + 1 }), basis: 'parts', percent: '', due_trigger: '' }]);
  }
  function updatePayment(key, field, value) {
    setPaymentSchedule(prev => prev.map(p => p.key === key ? { ...p, [field]: value } : p));
  }
  function removePayment(key) {
    setPaymentSchedule(prev => prev.filter(p => p.key !== key));
  }
  const vendorOptions = [...new Set(catalogItems.map(i => i.vendor).filter(Boolean))];
  const [areaMenuOpen, setAreaMenuOpen] = useState(null);
  const [cableCalcTarget, setCableCalcTarget] = useState(null); // { optKey, areaKey } — which area the calculator adds into, or null when closed
  const [planImportTarget, setPlanImportTarget] = useState(null); // { optKey, areaKey } — which area a floor plan's list lands in, or null when closed
  const [dragItem, setDragItem] = useState(null); // { areaKey, itemKey } — the item group currently being dragged
  const [dragArea, setDragArea] = useState(null); // { optKey, areaKey } — area currently being dragged, for reordering areas
  const [selectedItemKeys, setSelectedItemKeys] = useState(new Set()); // parent item keys selected for bulk actions
  const [multiOption, setMultiOption] = useState((initialData?.options?.length ?? 0) > 1);
  const [options, setOptions] = useState(() => {
    if (!initialData?.options?.length) return [emptyOption(t('defaultOptionName'), t)];
    return initialData.options.slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map(opt => ({
      key: Math.random().toString(36).slice(2),
      name: opt.name,
      description: opt.description ?? '',
      is_recommended: opt.is_recommended,
      areas: itemsToAreas(opt.items, t),
    }));
  });
  const [coverPhoto, setCoverPhoto] = useState(null);
  const [coverPreview, setCoverPreview] = useState(initialData?.proposal.cover_photo_signed_url ?? null);
  const [existingCoverPath, setExistingCoverPath] = useState(initialData?.proposal.cover_photo_url ?? null);
  const [terms, setTerms] = useState(initialData?.proposal.terms ?? t('defaultTerms'));
  const [validUntil, setValidUntil] = useState(initialData?.proposal.valid_until ?? new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    supabase.from('clients').select('id, name, client_type').order('name').then(({ data }) => setClients(data ?? []));
    supabase.from('catalog_items').select('*').order('item_code').then(({ data }) => setCatalogItems(data ?? []));
    if (!isEdit) {
      supabase.auth.getSession().then(async ({ data: { session } }) => {
        if (!session) return;
        // profiles.id doesn't always match auth.users.id in this app — look up by email.
        const { data: profile } = await supabase.from('profiles').select('name').eq('email', session.user.email).single();
        if (profile?.name) setPreparedBy(profile.name);
      });
    }
  }, []);

  useEffect(() => {
    if (!selectedClient?.id) { setProperties([]); return; }
    supabase.from('client_properties').select('*').eq('client_id', selectedClient.id).order('is_primary', { ascending: false })
      .then(({ data }) => setProperties(data ?? []));
  }, [selectedClient?.id]);

  useEffect(() => {
    if (!isEdit && clientIdParam && clients.length) {
      const match = clients.find(c => c.id === clientIdParam);
      if (match) {
        setSelectedClient(match);
        setTaxClientType(match.client_type === 'b2b' ? 'b2b' : 'final');
      }
    }
  }, [clientIdParam, clients]);

  function toggleMultiOption() {
    setMultiOption(m => {
      const next = !m;
      if (next && options.length === 1) {
        setOptions([{ ...options[0], name: t('basicOptionName') }, emptyOption(t('premiumOptionName'), t)]);
      }
      return next;
    });
  }
  function addOption() { setOptions(prev => [...prev, emptyOption(t('option', { n: prev.length + 1 }), t)]); }
  function removeOption(key) { setOptions(prev => prev.filter(o => o.key !== key)); }
  function updateOption(key, field, value) { setOptions(prev => prev.map(o => o.key === key ? { ...o, [field]: value } : o)); }
  function setRecommended(key) { setOptions(prev => prev.map(o => ({ ...o, is_recommended: o.key === key }))); }

  function addArea(optKey) {
    setOptions(prev => prev.map(o => o.key === optKey ? { ...o, areas: [...o.areas, emptyArea(t('area', { n: o.areas.length + 1 }))] } : o));
  }
  function removeArea(optKey, areaKey) {
    setOptions(prev => prev.map(o => o.key === optKey ? { ...o, areas: o.areas.filter(a => a.key !== areaKey) } : o));
  }
  function updateAreaName(optKey, areaKey, name) {
    setOptions(prev => prev.map(o => o.key === optKey ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, name } : a) } : o));
  }

  function addItem(optKey, areaKey, itemType = 'labor') {
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: [...a.items, emptyItem(null, itemType)] } : a) }
      : o));
  }
  // Used by the cable/tubo calculator — merges a prefilled item (from the
  // modal's onAdd) into a specific area instead of appending a blank one.
  // The calculator's own `area` field is dropped since grouping here already
  // happens by area, not by a per-item field.
  //
  // The calculator emits one onAdd call per material in a single "Agregar
  // línea" click, tagging each with a 0-based `groupIndex` and the batch's
  // `groupCount`. A batch of two or more lands as one independent parent line
  // — described by the material group's title, quantity 1, priced at the sum
  // of the lot — with every material, the first one included, hanging off it
  // as an accessory. That is exactly how a proposal already prices a bundle
  // (see ProposalDocument.js): a combined parent carries the money and its
  // children print as an itemized "N adjuntos incluidos" list with no prices
  // of their own, so nothing about the existing structure has to change.
  const calculatorGroupKey = useRef(null);
  function addPrefilledItem(optKey, areaKey, { area, groupIndex, groupCount, group_description, title, ...item }) {
    // A single-material run has nothing to group: it lands as its own line,
    // exactly the way it always did.
    const grouped = groupCount > 1;
    // The calculator's title names the lot, not any one material, which is why
    // it has never landed on a line. A caller that sends no groupCount at all
    // (the floor-plan import) is naming the line itself, so its title stays.
    const lineTitle = groupCount === undefined ? (title || '') : '';
    if (grouped && groupIndex === 0) calculatorGroupKey.current = Math.random().toString(36).slice(2);
    const parentKey = grouped ? calculatorGroupKey.current : null;
    const lotValue = (parseFloat(item.quantity) || 0) * (parseFloat(item.unit_price) || 0);

    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => {
          if (a.key !== areaKey) return a;
          const items = [...a.items];
          if (grouped && groupIndex === 0) {
            items.push({
              ...emptyItem(null, 'product'),
              key: parentKey,
              description: (group_description || title || item.description || '').trim(),
              quantity: 1,
              unit_price: 0, // accumulated below, one material per onAdd call
              combinePrice: true,
              from_calculator: true,
            });
          }
          items.push({
            ...emptyItem(parentKey, 'product'), ...item,
            title: lineTitle,
            // Only a line the catalog does not already own may be turned into
            // a catalog item on save.
            saveToCatalog: !item.catalog_item_id,
            from_calculator: groupCount !== undefined,
          });
          return { ...a, items: parentKey
            ? items.map(it => it.key === parentKey
                ? { ...it, unit_price: (parseFloat(it.unit_price) || 0) + lotValue }
                : it)
            : items };
        }) }
      : o));
  }
  // Accessories are inserted right after the last item already belonging to
  // their parent's group, so they stay visually grouped under it.
  function addAccessory(optKey, areaKey, parentKey) {
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => {
          if (a.key !== areaKey) return a;
          let insertAt = a.items.findIndex(it => it.key === parentKey);
          const parentType = a.items[insertAt]?.item_type || 'product';
          for (let i = insertAt + 1; i < a.items.length; i++) {
            if (a.items[i].parentKey === parentKey) insertAt = i;
            else break;
          }
          const items = [...a.items];
          items.splice(insertAt + 1, 0, emptyItem(parentKey, parentType));
          return { ...a, items };
        }) }
      : o));
  }
  function removeItem(optKey, areaKey, itemKey) {
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.filter(it => it.key !== itemKey && it.parentKey !== itemKey) } : a) }
      : o));
  }
  // Moves a parent item + its trailing accessory block (contiguous in the
  // items array, linked by parentKey) from one area to another, or reorders
  // it within the same area. beforeItemKey is where to insert — null appends
  // at the end of the target area.
  function moveItemGroup(optKey, fromAreaKey, itemKey, toAreaKey, beforeItemKey) {
    setOptions(prev => prev.map(o => {
      if (o.key !== optKey) return o;
      const fromArea = o.areas.find(a => a.key === fromAreaKey);
      if (!fromArea) return o;
      const startIdx = fromArea.items.findIndex(it => it.key === itemKey);
      if (startIdx === -1) return o;
      let endIdx = startIdx;
      while (endIdx + 1 < fromArea.items.length && fromArea.items[endIdx + 1].parentKey === itemKey) endIdx++;
      const block = fromArea.items.slice(startIdx, endIdx + 1);
      const blockKeys = new Set(block.map(it => it.key));
      if (beforeItemKey && blockKeys.has(beforeItemKey)) return o; // dropped onto itself/its own accessory

      const afterRemoval = o.areas.map(a => a.key === fromAreaKey
        ? { ...a, items: a.items.filter(it => !blockKeys.has(it.key)) }
        : a);
      const afterInsert = afterRemoval.map(a => {
        if (a.key !== toAreaKey) return a;
        const items = [...a.items];
        const insertIdx = beforeItemKey ? items.findIndex(it => it.key === beforeItemKey) : -1;
        items.splice(insertIdx === -1 ? items.length : insertIdx, 0, ...block);
        return { ...a, items };
      });
      return { ...o, areas: afterInsert };
    }));
  }
  // Reorders the areas array within one option by moving draggedKey to targetKey's position.
  function moveArea(optKey, draggedKey, targetKey) {
    if (draggedKey === targetKey) return;
    setOptions(prev => prev.map(o => {
      if (o.key !== optKey) return o;
      const fromIdx = o.areas.findIndex(a => a.key === draggedKey);
      const toIdx = o.areas.findIndex(a => a.key === targetKey);
      if (fromIdx === -1 || toIdx === -1) return o;
      const areas = [...o.areas];
      const [moved] = areas.splice(fromIdx, 1);
      areas.splice(toIdx, 0, moved);
      return { ...o, areas };
    }));
  }

  function toggleItemSelection(itemKey) {
    setSelectedItemKeys(prev => {
      const next = new Set(prev);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  }
  function clearSelection() { setSelectedItemKeys(new Set()); }

  // Deletes every selected parent item (+ its accessories), wherever it is.
  function bulkDeleteSelected() {
    setOptions(prev => prev.map(o => ({
      ...o,
      areas: o.areas.map(a => ({
        ...a,
        items: a.items.filter(it => !selectedItemKeys.has(it.key) && !selectedItemKeys.has(it.parentKey)),
      })),
    })));
    clearSelection();
  }
  // Moves every selected item group (within a single option) to the end of
  // the given area, preserving each group's internal parent+accessory order.
  function bulkMoveSelectedToArea(optKey, toAreaKey) {
    setOptions(prev => prev.map(o => {
      if (o.key !== optKey) return o;
      const blocks = [];
      const areasAfterRemoval = o.areas.map(a => {
        const remaining = [];
        let i = 0;
        while (i < a.items.length) {
          const it = a.items[i];
          if (!it.parentKey && selectedItemKeys.has(it.key)) {
            let j = i + 1;
            const block = [it];
            while (j < a.items.length && a.items[j].parentKey === it.key) { block.push(a.items[j]); j++; }
            blocks.push(block);
            i = j;
          } else {
            remaining.push(it);
            i++;
          }
        }
        return { ...a, items: remaining };
      });
      const areasAfterInsert = areasAfterRemoval.map(a => a.key === toAreaKey ? { ...a, items: [...a.items, ...blocks.flat()] } : a);
      return { ...o, areas: areasAfterInsert };
    }));
    clearSelection();
  }
  function updateItem(optKey, areaKey, itemKey, field, value) {
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.map(it => it.key === itemKey ? { ...it, [field]: value } : it) } : a) }
      : o));
  }
  async function applyCatalogItemPhoto(optKey, areaKey, itemKey, match) {
    const current = options.find(o => o.key === optKey)?.areas.find(a => a.key === areaKey)?.items.find(it => it.key === itemKey);
    if (!current || current.photoFile || current.existingPhotoPath || !match.photo_url) return;
    const { data } = await supabase.storage.from('Job-photos').createSignedUrl(match.photo_url, 3600);
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.map(it => it.key === itemKey && !it.photoFile && !it.existingPhotoPath ? { ...it, existingPhotoPath: match.photo_url, photoPreview: data?.signedUrl ?? it.photoPreview } : it) } : a) }
      : o));
  }
  function handleCatalogSelect(optKey, areaKey, itemKey, value) {
    const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
    if (match) {
      setOptions(prev => prev.map(o => o.key === optKey
        ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.map(it => it.key === itemKey ? {
              ...it, description: match.description, unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '',
              vendor: it.vendor || match.vendor || '', title: it.title || match.name || '',
            } : it) } : a) }
        : o));
      applyCatalogItemPhoto(optKey, areaKey, itemKey, match);
    } else {
      updateItem(optKey, areaKey, itemKey, 'description', value);
    }
  }
  function handleTitleCatalogSelect(optKey, areaKey, itemKey, value) {
    const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
    if (match) {
      setOptions(prev => prev.map(o => o.key === optKey
        ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.map(it => it.key === itemKey ? {
              ...it, title: match.name || match.item_code, description: it.description || match.description,
              unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '',
              vendor: it.vendor || match.vendor || '',
            } : it) } : a) }
        : o));
      applyCatalogItemPhoto(optKey, areaKey, itemKey, match);
    } else {
      updateItem(optKey, areaKey, itemKey, 'title', value);
    }
  }
  function handleItemPhoto(optKey, areaKey, itemKey, file) {
    if (!file) return;
    setOptions(prev => prev.map(o => o.key === optKey
      ? { ...o, areas: o.areas.map(a => a.key === areaKey ? { ...a, items: a.items.map(it => it.key === itemKey ? {
            ...it, photoFile: file, photoPreview: URL.createObjectURL(file), existingPhotoPath: null,
          } : it) } : a) }
      : o));
  }

  // Accessories only carry their own weight in the total when their parent
  // has opted out of "Combinar precio" — otherwise the parent's own price is
  // assumed to already include them (today's default/legacy behavior).
  function itemLineTotal(it, area) {
    if (it.parentKey) {
      const parent = area?.items.find(p => p.key === it.parentKey);
      if (!parent || parent.combinePrice !== false) return 0;
    }
    return (parseFloat(it.quantity) || 0) * (parseFloat(it.unit_price) || 0) - (parseFloat(it.discount) || 0);
  }
  function areaTotal(area) {
    return area.items.reduce((s, it) => s + itemLineTotal(it, area), 0);
  }
  function optionTotal(opt) {
    return opt.areas.reduce((sum, a) => sum + areaTotal(a), 0);
  }
  const fmt = n => `$${(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  function handleCoverPhoto(file) {
    if (!file) return;
    setCoverPhoto(file);
    setCoverPreview(URL.createObjectURL(file));
    setExistingCoverPath(null);
  }

  async function uploadItemPhoto(it, optionId, sortOrder) {
    if (!it.photoFile) return it.existingPhotoPath ?? null;
    const ext = it.photoFile.name.split('.').pop();
    const path = `proposals/${optionId}/${Date.now()}-${sortOrder}.${ext}`;
    const { path: finalPath, error: upErr } = await uploadJobPhoto(path, it.photoFile);
    return upErr ? null : finalPath;
  }

  async function handleSave() {
    if (!selectedClient || !title.trim()) { setError(t('errors.clientAndTitleRequired')); return; }
    if (isEdit && !proposalNumber.trim()) { setError(t('errors.proposalNumberRequired')); return; }
    if (propertyMode === 'new' && !newProperty.name.trim()) { setError(t('errors.propertyNameRequired')); return; }
    setSaving(true); setError('');

    let proposal;
    if (isEdit) {
      const { data: current } = await supabase.from('proposals').select('status').eq('id', initialData.proposal.id).single();
      if (!current || !['borrador', 'enviada', 'vista', 'cambios_requeridos'].includes(current.status)) {
        setError(t('errors.notEditable'));
        setSaving(false);
        return;
      }
    }

    let resolvedPropertyId = null;
    if (propertyMode === 'existing' && propertyId) {
      resolvedPropertyId = propertyId;
    } else if (propertyMode === 'new') {
      const { data: newProp, error: propErr } = await supabase.from('client_properties').insert([{
        client_id: selectedClient.id,
        name: newProperty.name.trim(),
        street: newProperty.street || null,
        city: newProperty.city || null,
        state: newProperty.state || null,
        zip: newProperty.zip || null,
        is_primary: properties.length === 0,
      }]).select().single();
      if (propErr) { setError(propErr.message); setSaving(false); return; }
      resolvedPropertyId = newProp.id;
    }

    let coverPath = existingCoverPath;
    if (coverPhoto) {
      const ext = coverPhoto.name.split('.').pop();
      const subidaCover = await uploadJobPhoto(`proposals/covers/${Date.now()}.${ext}`, coverPhoto);
      coverPath = subidaCover.path ?? existingCoverPath;
    }

    if (isEdit) {
      const { data: updated, error: err } = await supabase.from('proposals').update({
        proposal_number: proposalNumber.trim(),
        client_id: selectedClient.id,
        property_id: resolvedPropertyId,
        title: title.trim(),
        prepared_by: preparedBy.trim() || null,
        intro_note: introNote.trim() || null,
        project_description: projectDescription.trim() || null,
        requires_signature: requiresSignature,
        tax_client_type: taxClientType,
        cover_photo_url: coverPath,
        terms: terms.trim() || null,
        valid_until: validUntil || null,
        discount_type: discountValue ? discountType : null,
        discount_value: discountValue ? (parseFloat(discountValue) || 0) : null,
        discount_note: discountNote.trim() || null,
        discount_applies: discountValue ? discountApplies : null,
      }).eq('id', initialData.proposal.id).select().single();
      if (err) { setError(err.message); setSaving(false); return; }
      proposal = updated;

      const { data: existingOptions } = await supabase.from('proposal_options').select('id').eq('proposal_id', proposal.id);
      const optionIds = (existingOptions ?? []).map(o => o.id);
      if (optionIds.length) {
        await supabase.from('proposal_line_items').delete().in('option_id', optionIds);
        await supabase.from('proposal_options').delete().eq('proposal_id', proposal.id);
      }
      await supabase.from('proposal_payments').delete().eq('proposal_id', proposal.id);
    } else {
      const { data: last } = await supabase.from('proposals').select('proposal_number').order('created_at', { ascending: false }).limit(1).single();
      let nextNum = 1001;
      if (last?.proposal_number) {
        const n = parseInt(last.proposal_number.replace('PROP-', ''));
        if (!isNaN(n)) nextNum = n + 1;
      }

      const { data: created, error: err } = await supabase.from('proposals').insert([{
        proposal_number: `PROP-${nextNum}`,
        client_id: selectedClient.id,
        property_id: resolvedPropertyId,
        title: title.trim(),
        prepared_by: preparedBy.trim() || null,
        intro_note: introNote.trim() || null,
        project_description: projectDescription.trim() || null,
        requires_signature: requiresSignature,
        status: 'borrador',
        tax_client_type: taxClientType,
        cover_photo_url: coverPath,
        terms: terms.trim() || null,
        valid_until: validUntil || null,
        discount_type: discountValue ? discountType : null,
        discount_value: discountValue ? (parseFloat(discountValue) || 0) : null,
        discount_note: discountNote.trim() || null,
        discount_applies: discountValue ? discountApplies : null,
      }]).select().single();
      if (err) { setError(err.message); setSaving(false); return; }
      proposal = created;
    }

    // Ítems marcados "☑ Guardar en catálogo" se crean en catalog_items aquí,
    // mismo criterio que /catalogo e InvoiceForm.js: código = título, nombre
    // en blanco. Si ya existe un ítem con ese código+tipo se reusa. Una línea
    // que ya trae catalog_item_id se salta: viene del catálogo, y crearla nuevo
    // metería el nombre del producto en item_code como duplicado
    // (migrations/2026-09-07e-line-item-catalog-link.sql). No bloquea el
    // guardado si falla.
    for (const opt of options) {
      for (const area of opt.areas) {
        for (const it of area.items) {
          if (!it.saveToCatalog || it.catalog_item_id || it.parentKey) continue;
          if (it.item_type !== 'labor' && it.item_type !== 'product') continue;
          const code = (it.title || '').trim();
          if (!code || !it.description.trim()) continue;
          const { data: existing } = await supabase.from('catalog_items').select('id').eq('type', it.item_type).ilike('item_code', code).maybeSingle();
          if (existing) continue;
          const { data: createdCatalogItem } = await supabase.from('catalog_items').insert([{
            type: it.item_type, item_code: code, description: it.description.trim(),
            price: parseFloat(it.unit_price) || 0,
            msrp: it.msrp !== '' ? parseFloat(it.msrp) : null,
            supplier_price: it.supplier_price !== '' ? parseFloat(it.supplier_price) : null,
            vendor: it.vendor || null,
            tax_category: it.item_type,
          }]).select().single();
          if (createdCatalogItem) setCatalogItems(prev => [...prev, createdCatalogItem]);
        }
      }
    }

    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      const { data: optRow, error: optErr } = await supabase.from('proposal_options').insert([{
        proposal_id: proposal.id,
        name: opt.name.trim() || t('option', { n: i + 1 }),
        description: opt.description.trim() || null,
        is_recommended: opt.is_recommended,
        sort_order: i,
      }]).select().single();
      if (optErr) { setError(optErr.message); setSaving(false); return; }

      // Parents are inserted first so their DB ids can be attached to their
      // accessories' parent_item_id in a second pass.
      let sortOrder = 0;
      const keyToId = {};
      for (const area of opt.areas) {
        const parents = area.items.filter(it => !it.parentKey && it.description.trim());
        for (const it of parents) {
          const photoPath = await uploadItemPhoto(it, optRow.id, sortOrder);
          const { data: row } = await supabase.from('proposal_line_items').insert([{
            option_id: optRow.id,
            area: area.name,
            parent_item_id: null,
            item_type: it.item_type,
            title: it.title.trim() || null,
            description: it.description.trim(),
            note: it.note?.trim() || null,
            quantity: parseFloat(it.quantity) || 1,
            msrp: it.msrp !== '' ? parseFloat(it.msrp) : null,
            unit_price: parseFloat(it.unit_price) || 0,
            supplier_price: it.supplier_price !== '' ? parseFloat(it.supplier_price) : null,
            exempt_reason: it.exempt ? 'Exento' : null,
            discount_amount: it.discount !== '' ? parseFloat(it.discount) : null,
            vendor: it.vendor || null,
            catalog_item_id: it.catalog_item_id || null,
            combine_price: it.combinePrice !== false,
            from_calculator: !!it.from_calculator,
            photo_url: photoPath,
            sort_order: sortOrder++,
          }]).select().single();
          if (row) keyToId[it.key] = row.id;
        }
      }
      for (const area of opt.areas) {
        const children = area.items.filter(it => it.parentKey && it.description.trim() && keyToId[it.parentKey]);
        for (const it of children) {
          const photoPath = await uploadItemPhoto(it, optRow.id, sortOrder);
          // Same field shape as a parent — only zeroed out in practice when
          // "Combinar precio" is on, since the price inputs stay hidden and
          // it.unit_price/it.msrp/it.supplier_price never leave their emptyItem() defaults.
          await supabase.from('proposal_line_items').insert([{
            option_id: optRow.id,
            area: area.name,
            parent_item_id: keyToId[it.parentKey],
            item_type: it.item_type,
            description: it.description.trim(),
            note: it.note?.trim() || null,
            quantity: parseFloat(it.quantity) || 1,
            msrp: it.msrp !== '' ? parseFloat(it.msrp) : null,
            unit_price: parseFloat(it.unit_price) || 0,
            supplier_price: it.supplier_price !== '' ? parseFloat(it.supplier_price) : null,
            exempt_reason: it.exempt ? 'Exento' : null,
            discount_amount: it.discount !== '' ? parseFloat(it.discount) : null,
            vendor: it.vendor || null,
            catalog_item_id: it.catalog_item_id || null,
            from_calculator: !!it.from_calculator,
            photo_url: photoPath,
            sort_order: sortOrder++,
          }]);
        }
      }
    }

    const paymentsToInsert = paymentSchedule
      .filter(p => p.label.trim() && p.percent !== '')
      .map((p, idx) => ({
        proposal_id: proposal.id,
        label: p.label.trim(),
        basis: p.basis,
        percent: parseFloat(p.percent) || 0,
        due_trigger: p.due_trigger.trim() || null,
        sort_order: idx,
      }));
    if (paymentsToInsert.length) await supabase.from('proposal_payments').insert(paymentsToInsert);

    setSaving(false);
    router.push(withBackContext(`/propuestas/${proposal.id}`, searchParams));
  }

  return (
    <div className="admin-shell ds-propuestas">
      <Sidebar />
      <main className="main-content">
        <div className="page-header"><div className="page-title">{isEdit ? t('editTitle') : t('newTitle')}</div></div>

        {error && <p style={{ color: 'var(--warn)', fontSize: 14, marginBottom: 12 }}>{error}</p>}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 840 }}>

          <div className="card">
            <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 16 }}>{t('generalInfo')}</p>

            <div className="form-group" style={{ position: 'relative' }}>
              <label>{t('client')}</label>
              {selectedClient ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)' }}>
                  <span style={{ flex: 1, fontWeight: 600 }}>{selectedClient.name}</span>
                  <button type="button" onClick={() => { setSelectedClient(null); setPropertyId(''); setPropertyMode('none'); setNewProperty({ name: '', street: '', city: '', state: 'PR', zip: '' }); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontWeight: 700 }}>{t('change')}</button>
                </div>
              ) : (
                <div style={{ position: 'relative' }}>
                  <input value={clientSearch} onChange={e => { setClientSearch(e.target.value); setShowClientDropdown(true); }}
                    onFocus={() => setShowClientDropdown(true)} placeholder={t('searchClientPlaceholder')} />
                  {showClientDropdown && (
                    <>
                      <div style={{ position: 'fixed', inset: 0, zIndex: 10 }} onClick={() => setShowClientDropdown(false)} />
                      <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, background: 'var(--surface)', border: '1.5px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', zIndex: 11, maxHeight: 220, overflowY: 'auto' }}>
                        {clients.filter(c => c.name.toLowerCase().includes(clientSearch.toLowerCase())).map(c => (
                          <div key={c.id} onClick={() => { setSelectedClient(c); setTaxClientType(c.client_type === 'b2b' ? 'b2b' : 'final'); setClientSearch(''); setShowClientDropdown(false); setPropertyId(''); setPropertyMode('none'); setNewProperty({ name: '', street: '', city: '', state: 'PR', zip: '' }); }}
                            style={{ padding: '10px 16px', cursor: 'pointer', fontSize: 14, borderBottom: '1px solid var(--border)' }}>
                            {c.name}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {isEdit && (
              <div className="form-group">
                <label>{t('proposalNumber')}</label>
                <input value={proposalNumber} onChange={e => setProposalNumber(e.target.value)} placeholder={t('proposalNumberPlaceholder')} style={{ maxWidth: 200 }} />
              </div>
            )}

            <div className="form-group">
              <label>{t('proposalTitle')}</label>
              <input value={title} onChange={e => setTitle(e.target.value)} placeholder={t('proposalTitlePlaceholder')} />
            </div>

            <div className="form-group">
              <label>{t('preparedBy')}</label>
              <input value={preparedBy} onChange={e => setPreparedBy(e.target.value)} placeholder={t('preparedByPlaceholder')} style={{ maxWidth: 300 }} />
            </div>

            <div className="form-group">
              <label>{t('clientNote')}</label>
              <textarea value={introNote} onChange={e => setIntroNote(e.target.value)} placeholder={t('clientNotePlaceholder')} />
            </div>

            <div className="form-group">
              <label>{t('projectDescription')}</label>
              <textarea value={projectDescription} onChange={e => setProjectDescription(e.target.value)} placeholder={t('projectDescriptionPlaceholder')} />
            </div>

            <div className="form-group">
              <label>{t('coverPhoto')}</label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', border: '1.5px dashed var(--border)', borderRadius: 8, cursor: 'pointer' }}>
                {coverPreview ? (
                  <img src={coverPreview} style={{ width: 60, height: 40, objectFit: 'cover', borderRadius: 6 }} />
                ) : <span style={{ fontSize: 20 }}>🖼️</span>}
                <span style={{ fontSize: 13, color: 'var(--muted)' }}>{coverPreview ? t('changeCoverPhoto') : t('uploadCoverPhoto')}</span>
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => handleCoverPhoto(e.target.files?.[0])} />
              </label>
            </div>

            <div className="form-group">
              <label>{t('validUntil')}</label>
              <input type="date" value={validUntil} onChange={e => setValidUntil(e.target.value)} style={{ maxWidth: 200 }} />
            </div>

            <div className="form-group">
              <label>{t('taxClientType')}</label>
              <select value={taxClientType} onChange={e => setTaxClientType(e.target.value)} style={{ maxWidth: 240 }}>
                <option value="final">{t('taxFinalOption')}</option>
                <option value="b2b">{t('taxB2bOption')}</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: 24, marginTop: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                <input type="checkbox" checked={requiresSignature} onChange={e => setRequiresSignature(e.target.checked)} />
                {t('requiresSignature')}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                <input type="checkbox" checked={multiOption} onChange={toggleMultiOption} />
                {t('multiOptionToggle')}
              </label>
            </div>
          </div>

          {selectedClient && (
            <div className="card">
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 16 }}>{t('propertySection')}</p>
              <div className="form-group">
                <label>{t('workAddress')}</label>
                <select
                  value={propertyMode === 'existing' ? propertyId : (propertyMode === 'new' ? '__new__' : '')}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === '__new__') { setPropertyMode('new'); setPropertyId(''); }
                    else if (v === '') { setPropertyMode('none'); setPropertyId(''); }
                    else { setPropertyMode('existing'); setPropertyId(v); }
                  }}>
                  <option value="">{t('noProperty')}</option>
                  {properties.map(p => <option key={p.id} value={p.id}>{p.name}{p.is_primary ? ' ★' : ''}</option>)}
                  <option value="__new__">{t('newPropertyOption')}</option>
                </select>
              </div>
              {propertyMode === 'new' && (
                <>
                  <div className="form-group">
                    <label>{t('propertyName')}</label>
                    <input value={newProperty.name} onChange={e => setNewProperty(p => ({ ...p, name: e.target.value }))} placeholder={t('propertyNamePlaceholder')} />
                  </div>
                  <div className="form-group">
                    <label>{t('addressLabel')}</label>
                    <input value={newProperty.street} onChange={e => setNewProperty(p => ({ ...p, street: e.target.value }))} placeholder={t('addressPlaceholder')} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 80px', gap: 10 }}>
                    <div className="form-group">
                      <label>{t('city')}</label>
                      <input value={newProperty.city} onChange={e => setNewProperty(p => ({ ...p, city: e.target.value }))} placeholder={t('cityPlaceholder')} />
                    </div>
                    <div className="form-group">
                      <label>{t('state')}</label>
                      <input value={newProperty.state} onChange={e => setNewProperty(p => ({ ...p, state: e.target.value }))} placeholder={t('statePlaceholder')} />
                    </div>
                    <div className="form-group">
                      <label>{t('zip')}</label>
                      <input value={newProperty.zip} onChange={e => setNewProperty(p => ({ ...p, zip: e.target.value }))} placeholder={t('zipPlaceholder')} />
                    </div>
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}>{t('propertySavedNote')}</p>
                </>
              )}
            </div>
          )}

          {selectedItemKeys.size > 0 && (() => {
            const optionsWithSelection = options.filter(o => o.areas.some(a => a.items.some(it => !it.parentKey && selectedItemKeys.has(it.key))));
            const singleOption = optionsWithSelection.length === 1 ? optionsWithSelection[0] : null;
            return (
              <div style={{ position: 'sticky', top: 0, zIndex: 15, display: 'flex', alignItems: 'center', gap: 12, background: 'var(--navy-fill)', color: '#fff', borderRadius: 10, padding: '10px 16px', marginBottom: 14 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('selectedCount', { count: selectedItemKeys.size })}</span>
                {singleOption ? (
                  <select onChange={e => { if (e.target.value) bulkMoveSelectedToArea(singleOption.key, e.target.value); }} value=""
                    style={{ fontSize: 12.5, padding: '4px 8px', borderRadius: 6 }}>
                    <option value="">{t('moveToArea')}</option>
                    {singleOption.areas.map(a => <option key={a.key} value={a.key}>{a.name}</option>)}
                  </select>
                ) : (
                  <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>{t('multiSelectionWarning')}</span>
                )}
                <button type="button" onClick={bulkDeleteSelected} style={{ background: 'none', border: '1px solid rgba(255,255,255,0.4)', color: '#fff', borderRadius: 6, padding: '4px 10px', fontSize: 12.5, cursor: 'pointer' }}>{t('bulkDelete')}</button>
                <button type="button" onClick={clearSelection} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontSize: 12.5, marginLeft: 'auto' }}>{t('cancelSelection')}</button>
              </div>
            );
          })()}

          {options.map((opt, optIndex) => (
            <div key={opt.key} className="card" style={{ border: opt.is_recommended ? '2px solid var(--amber)' : undefined }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
                {multiOption ? (
                  <input value={opt.name} onChange={e => updateOption(opt.key, 'name', e.target.value)}
                    style={{ fontWeight: 700, fontSize: 15, border: 'none', background: 'none', color: 'var(--navy)', padding: 0 }} />
                ) : (
                  <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('proposalContent')}</p>
                )}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {multiOption && (
                    <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: opt.is_recommended ? 'var(--amber)' : 'var(--muted)', fontWeight: 600 }}>
                      <input type="radio" checked={opt.is_recommended} onChange={() => setRecommended(opt.key)} /> {t('recommended')}
                    </label>
                  )}
                  {multiOption && options.length > 1 && (
                    <button type="button" onClick={() => removeOption(opt.key)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 16 }}>×</button>
                  )}
                </div>
              </div>
              {multiOption && (
                <input value={opt.description} onChange={e => updateOption(opt.key, 'description', e.target.value)}
                  placeholder={t('optionDescriptionPlaceholder')} style={{ marginBottom: 14 }} />
              )}

              {/* Áreas */}
              {opt.areas.map((area, areaIndex) => (
                <div key={area.key}
                  onDragOver={e => { if (dragItem || dragArea) e.preventDefault(); }}
                  onDrop={e => {
                    e.preventDefault();
                    if (dragArea && dragArea.optKey === opt.key) { moveArea(opt.key, dragArea.areaKey, area.key); setDragArea(null); }
                    else if (dragItem) { moveItemGroup(opt.key, dragItem.areaKey, dragItem.itemKey, area.key, null); setDragItem(null); }
                  }}
                  style={{ background: 'var(--surface-2)', border: (dragItem || dragArea) ? '1px dashed var(--border-strong)' : '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 12, opacity: dragArea?.optKey === opt.key && dragArea?.areaKey === area.key ? 0.4 : 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                      <span
                        draggable
                        onDragStart={() => setDragArea({ optKey: opt.key, areaKey: area.key })}
                        onDragEnd={() => setDragArea(null)}
                        title={t('dragAreaTitle')}
                        style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 15, userSelect: 'none', flexShrink: 0 }}
                      >⠿</span>
                      <input value={area.name} onChange={e => updateAreaName(opt.key, area.key, e.target.value)}
                        style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', border: 'none', background: 'none', padding: 0, flex: 1, minWidth: 0 }} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--muted)' }}>{t('areaTotal', { name: area.name, amount: fmt(areaTotal(area)) })}</span>
                      <div style={{ position: 'relative' }}>
                        <button type="button" onClick={() => setAreaMenuOpen(o => o === area.key ? null : area.key)}
                          style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 16, padding: '2px 6px' }}>⋮</button>
                        {areaMenuOpen === area.key && (
                          <>
                            <div style={{ position: 'fixed', inset: 0, zIndex: 19 }} onClick={() => setAreaMenuOpen(null)} />
                            <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 20, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: 4, minWidth: 160, whiteSpace: 'nowrap' }}>
                              <button type="button" disabled={opt.areas.length <= 1}
                                onClick={() => { removeArea(opt.key, area.key); setAreaMenuOpen(null); }}
                                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '8px 10px', fontSize: 12.5, cursor: opt.areas.length <= 1 ? 'default' : 'pointer', borderRadius: 6, color: opt.areas.length <= 1 ? 'var(--muted)' : 'var(--warn)' }}>
                                {t('deleteArea')}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {area.items.map((it, itemIndex) => (
                    it.parentKey ? (() => {
                      const parent = area.items.find(p => p.key === it.parentKey);
                      const showPricing = parent?.combinePrice === false;
                      return (
                        <LineItemRow
                          key={it.key}
                          isAccessory
                          showPricing={showPricing}
                          description={it.description}
                          onDescriptionChange={v => updateItem(opt.key, area.key, it.key, 'description', v)}
                          note={it.note}
                          onNoteChange={v => updateItem(opt.key, area.key, it.key, 'note', v)}
                          catalogOptions={catalogItems.filter(c => !c.internal_only)}
                          datalistId={`cat-${optIndex}-${areaIndex}-${itemIndex}`}
                          quantity={it.quantity}
                          onQuantityChange={v => updateItem(opt.key, area.key, it.key, 'quantity', v)}
                          msrp={it.msrp}
                          onMsrpChange={v => updateItem(opt.key, area.key, it.key, 'msrp', v)}
                          unitPrice={it.unit_price}
                          onUnitPriceChange={v => updateItem(opt.key, area.key, it.key, 'unit_price', v)}
                          supplierPrice={it.supplier_price}
                          onSupplierPriceChange={v => updateItem(opt.key, area.key, it.key, 'supplier_price', v)}
                          photoUrl={it.photoPreview}
                          onPhotoSelect={file => handleItemPhoto(opt.key, area.key, it.key, file)}
                          fmt={fmt}
                          actions={
                            <button type="button" onClick={() => removeItem(opt.key, area.key, it.key)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 15 }}>×</button>
                          }
                        />
                      );
                    })() : (
                      <div key={it.key}
                        onDragOver={e => { if (dragItem) e.preventDefault(); }}
                        onDrop={e => { e.preventDefault(); e.stopPropagation(); if (dragItem) { moveItemGroup(opt.key, dragItem.areaKey, dragItem.itemKey, area.key, it.key); setDragItem(null); } }}
                        style={{ opacity: dragItem?.itemKey === it.key ? 0.4 : 1 }}
                      >
                        <LineItemRow
                          type={it.item_type}
                          onTypeChange={v => updateItem(opt.key, area.key, it.key, 'item_type', v)}
                          title={it.title}
                          onTitleChange={v => handleTitleCatalogSelect(opt.key, area.key, it.key, v)}
                          description={it.description}
                          onDescriptionChange={v => handleCatalogSelect(opt.key, area.key, it.key, v)}
                          note={it.note}
                          onNoteChange={v => updateItem(opt.key, area.key, it.key, 'note', v)}
                          catalogOptions={catalogItems.filter(c => c.type === it.item_type && !c.internal_only)}
                          datalistId={`cat-${optIndex}-${areaIndex}-${itemIndex}`}
                          quantity={it.quantity}
                          onQuantityChange={v => updateItem(opt.key, area.key, it.key, 'quantity', v)}
                          msrp={it.msrp}
                          onMsrpChange={v => updateItem(opt.key, area.key, it.key, 'msrp', v)}
                          unitPrice={it.unit_price}
                          onUnitPriceChange={v => updateItem(opt.key, area.key, it.key, 'unit_price', v)}
                          supplierPrice={it.supplier_price}
                          onSupplierPriceChange={v => updateItem(opt.key, area.key, it.key, 'supplier_price', v)}
                          exempt={it.exempt}
                          onExemptChange={v => updateItem(opt.key, area.key, it.key, 'exempt', v)}
                          saveToCatalog={it.saveToCatalog}
                          onSaveToCatalogChange={v => updateItem(opt.key, area.key, it.key, 'saveToCatalog', v)}
                          discount={it.discount}
                          onDiscountChange={v => updateItem(opt.key, area.key, it.key, 'discount', v)}
                          vendor={it.vendor}
                          onVendorChange={v => updateItem(opt.key, area.key, it.key, 'vendor', v)}
                          vendorOptions={vendorOptions}
                          photoUrl={it.photoPreview}
                          onPhotoSelect={file => handleItemPhoto(opt.key, area.key, it.key, file)}
                          fmt={fmt}
                          actions={
                            <>
                              <input type="checkbox" checked={selectedItemKeys.has(it.key)} onChange={() => toggleItemSelection(it.key)}
                                title={t('selectForBulkTitle')} style={{ marginRight: 2, cursor: 'pointer' }} />
                              <span
                                draggable
                                onDragStart={() => setDragItem({ areaKey: area.key, itemKey: it.key })}
                                onDragEnd={() => setDragItem(null)}
                                title={t('dragToMoveTitle')}
                                style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 15, padding: '0 4px', userSelect: 'none' }}
                              >⠿</span>
                              <button type="button" onClick={() => removeItem(opt.key, area.key, it.key)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 16 }}>×</button>
                            </>
                          }
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginLeft: 32, marginBottom: 8, marginTop: -4 }}>
                          <button type="button" onClick={() => addAccessory(opt.key, area.key, it.key)}
                            style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 11, padding: 0 }}>
                            {t('addAccessory')}
                          </button>
                          {area.items.some(child => child.parentKey === it.key) && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--muted)', cursor: 'pointer' }}
                              title={t('combineAccessoryPricesTooltip')}>
                              <input type="checkbox" checked={it.combinePrice !== false}
                                onChange={e => updateItem(opt.key, area.key, it.key, 'combinePrice', e.target.checked)} />
                              {t('combineAccessoryPrices')}
                            </label>
                          )}
                        </div>
                      </div>
                    )
                  ))}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => addItem(opt.key, area.key, 'product')}>{t('addProduct')}</button>
                    <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => addItem(opt.key, area.key, 'labor')}>{t('addLabor')}</button>
                    <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => setCableCalcTarget({ optKey: opt.key, areaKey: area.key })}>{t('calculateCable')}</button>
                    <button type="button" className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => setPlanImportTarget({ optKey: opt.key, areaKey: area.key })}>{t('importFromPlan')}</button>
                  </div>
                </div>
              ))}
              <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px' }} onClick={() => addArea(opt.key)}>{t('addArea')}</button>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                <span style={{ fontWeight: 800, fontSize: 15, color: 'var(--navy)' }}>{t('totalSale', { amount: fmt(optionTotal(opt)) })}</span>
              </div>
            </div>
          ))}

          {multiOption && (
            <button type="button" className="btn btn-ghost" onClick={addOption} style={{ justifyContent: 'center' }}>{t('addOption')}</button>
          )}

          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('paymentScheduleTitle')}</p>
              <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px' }} onClick={addPayment}>{t('addPayment')}</button>
            </div>
            {paymentSchedule.length === 0 && <p style={{ fontSize: 12.5, color: 'var(--muted)' }}>{t('noPaymentsNote')}</p>}
            {paymentSchedule.map(p => (
              <div key={p.key} style={{ display: 'grid', gridTemplateColumns: '1fr 100px 70px 1fr 32px', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <input value={p.label} onChange={e => updatePayment(p.key, 'label', e.target.value)} placeholder={t('paymentLabelPlaceholder')} style={{ fontSize: 13 }} />
                <select value={p.basis} onChange={e => updatePayment(p.key, 'basis', e.target.value)} style={{ fontSize: 12 }}>
                  <option value="parts">{t('basisPartsOption')}</option>
                  <option value="labor">{t('basisLaborOption')}</option>
                  <option value="subtotal">{t('basisSubtotalOption')}</option>
                </select>
                <input type="number" value={p.percent} onChange={e => updatePayment(p.key, 'percent', e.target.value)} placeholder={t('percentPlaceholder')} style={{ fontSize: 13 }} min="0" max="100" />
                <input value={p.due_trigger} onChange={e => updatePayment(p.key, 'due_trigger', e.target.value)} placeholder={t('dueTriggerPlaceholder')} style={{ fontSize: 12 }} />
                <button type="button" onClick={() => removePayment(p.key)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 16 }}>×</button>
              </div>
            ))}
          </div>

          <div className="card">
            <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 4 }}>{t('discountCardTitle')}</p>
            <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 16 }}>{t('discountCardSubtitle')}</p>
            <div className="form-row">
              <div className="form-group" style={{ maxWidth: 110 }}>
                <label>{t('discountTypeLabel')}</label>
                <select value={discountType} onChange={e => setDiscountType(e.target.value)}>
                  <option value="amount">$</option>
                  <option value="percent">%</option>
                </select>
              </div>
              <div className="form-group">
                <label>{discountType === 'percent' ? t('percentageLabel') : t('amountLabel')}</label>
                <input type="number" min="0" step="0.01" value={discountValue}
                  onChange={e => { setDiscountValue(e.target.value); if (!(parseFloat(e.target.value) > 0)) setDiscountApplies(null); }} placeholder="0.00" />
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>{t('discountNoteLabel')}</label>
              <input value={discountNote} onChange={e => setDiscountNote(e.target.value)}
                placeholder={t('discountNotePlaceholder')} />
            </div>
          </div>

          <div className="card">
            <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 16 }}>{t('termsTitle')}</p>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <textarea value={terms} onChange={e => setTerms(e.target.value)} placeholder={t('termsPlaceholder')} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn btn-primary" disabled={saving} onClick={handleSave} style={{ flex: 1, justifyContent: 'center' }}>
              {saving ? t('saving') : isEdit ? t('saveChanges') : t('saveProposal')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => router.back()}>{t('cancel')}</button>
          </div>
        </div>
        {cableCalcTarget && (
          <CableCalculator
            vendorOptions={vendorOptions}
            catalogItems={catalogItems}
            onAdd={item => { addPrefilledItem(cableCalcTarget.optKey, cableCalcTarget.areaKey, item); setCableCalcTarget(null); }}
            onClose={() => setCableCalcTarget(null)}
          />
        )}
        {/* A floor plan's item list, one line per article. It sends no
            groupCount, which is what tells addPrefilledItem these are lines in
            their own right and not one lot to be bundled under a header. */}
        {planImportTarget && (
          <PlanImportModal
            catalogItems={catalogItems}
            clientId={selectedClient?.id || null}
            onAdd={item => addPrefilledItem(planImportTarget.optKey, planImportTarget.areaKey, item)}
            onClose={() => setPlanImportTarget(null)}
          />
        )}
      </main>
    </div>
  );
}
