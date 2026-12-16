'use client';
import { useState, useRef, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { supabase } from '../../../lib/supabase';
import { useRouter, useSearchParams } from 'next/navigation';
import { afterDeleteHref } from '../../../lib/backContext';
import { useTranslations, useLocale } from 'next-intl';
import PhotoAnnotator from '../../PhotoAnnotator';
import LineItemRow from '../../LineItemRow';
import LineItemPicker from '../../LineItemPicker';
import CableCalculator from '../../CableCalculator';
import PlanImportModal from '../../PlanImportModal';
import TaxBreakdown from '../../TaxBreakdown';
import { calcularIVU } from '../../../lib/tax';
import { exportPurchaseListCSV } from '../../purchaseListCsv';
import MaterialSummary from '../../MaterialSummary';
import { normalizeForSummary } from '../../../lib/materialSummary';
import { generatePurchaseOrders } from '../../../lib/generatePurchaseOrders';
import { buildMapsLinks, isMapsUrl } from '../../../lib/mapsLinks';
import { isoToLocalInput, localInputToIso, formatDatePR, formatDateTimePR } from '../../../lib/datetimeLocal';
import { computeHours, getJobScheduleWindow, prDayKey } from '../../../lib/hours';
import { indexRates, rateOn } from '../../../lib/technicianRates';
import { splitEntriesRegularOvertime } from '../../../lib/payrollOverrides';
import { useJobChecklist } from '../../../lib/useJobChecklist';

import { uploadJobPhoto } from '../../../lib/uploadJobPhoto';
import ThumbImg from '../../components/ThumbImg';
import ClientLink from '../../components/ClientLink';
import { contactRoleSuffix } from '../../../lib/contactRoles';
// Thumbnails of note photos are served resized (see the same constant in
// page.js) — the lightbox and the annotator still get the original.
const NOTE_THUMB_WIDTH = 800;
const THUMB_TRANSFORM = { transform: { width: NOTE_THUMB_WIDTH, height: NOTE_THUMB_WIDTH, resize: 'contain' } };
const SUPABASE_URL = 'https://zisidorwdhrttmdppnbj.supabase.co';

const statusOptions = [
  { value: 'estimate', key: 'estimate' },
  { value: 'scheduled', key: 'scheduled' },
  { value: 'in_progress', key: 'inProgress' },
  { value: 'standby', key: 'standby' },
  { value: 'completed', key: 'completed' },
  { value: 'cancelled', key: 'cancelled' },
];

// Bucket name for job_line_items with no `area` set — matches the sentinel
// ProposalDocument.js/estimados use ('General'), scoped to Trabajos' own label.
const SIN_AREA = 'Sin área';

// Groups persisted job_line_items into area sections, in sort_order — same
// grouping estimados/[id]/page.js and ProposalDocument.js use for display.
// Accessories (parent_item_id children) are nested under their parent's own
// `children` array instead of appearing as their own top-level row.
function groupLineItemsByArea(items) {
  const childrenByParent = new Map();
  items.forEach(it => {
    if (!it.parent_item_id) return;
    if (!childrenByParent.has(it.parent_item_id)) childrenByParent.set(it.parent_item_id, []);
    childrenByParent.get(it.parent_item_id).push(it);
  });
  const areas = [];
  items.filter(it => !it.parent_item_id).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).forEach(it => {
    const name = it.area || SIN_AREA;
    let area = areas.find(a => a.name === name);
    if (!area) { area = { name, items: [] }; areas.push(area); }
    const children = (childrenByParent.get(it.id) ?? []).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    area.items.push({ ...it, children });
  });
  return areas;
}

const expenseCategories = [
  { value: 'materiales', key: 'materiales' },
  { value: 'gasolina', key: 'gasolina' },
  { value: 'herramientas', key: 'herramientas' },
  { value: 'subcontratista', key: 'subcontratista' },
  { value: 'oficina', key: 'oficina' },
  { value: 'parking', key: 'parking' },
  { value: 'equipos', key: 'equipos' },
  { value: 'meals', key: 'meals' },
  { value: 'suscripciones', key: 'suscripciones' },
  { value: 'otro', key: 'otro' },
];

export default function JobTabs({ job, items, technicians, notes, checklist, checklistAreas = [], templates, clientType, taxRules = [], totals, jobTechnicians = [], jobContacts = [], clientProperties = [], clientContacts = [], scheduleDays: initialScheduleDays = [], expenses: initialExpenses = [], invoices = [], payments = [], timeEntries = [], reports: initialReports = [], planos = [], pinnedClientNotes = [], technicianRates = [], weekTimeEntries = [], weekDayOverrides = [] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations('trabajos.jobTabs');
  const tPurchaseListCsv = useTranslations('shared.purchaseListCsv');
  const locale = useLocale();
  const dateLocale = locale === 'en' ? 'en-US' : 'es-PR';
  const translatedStatusOptions = useMemo(() => statusOptions.map(o => ({ ...o, label: t(`status.${o.key}`) })), [t]);
  const translatedExpenseCategories = useMemo(() => expenseCategories.map(c => ({ ...c, label: t(`expenseCategories.${c.key}`) })), [t]);
  const fmt = n => `$${Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
  const [tab, setTab] = useState('info');
  const [status, setStatus] = useState(job.status);
  const [billTo, setBillTo] = useState(job.bill_to ?? 'person');
  const [assignedTechs, setAssignedTechs] = useState(jobTechnicians);
  const [addingTechs, setAddingTechs] = useState([]);
  const [savingTech, setSavingTech] = useState(false);
  const [generatingPO, setGeneratingPO] = useState(false);

  async function generarOrdenCompra() {
    setGeneratingPO(true);
    try {
      const normalized = lineItems.map(it => ({
        id: it.id,
        description: it.description,
        quantity: it.quantity,
        unit_price: it.unit_price,
        supplier_price: it.supplier_price,
        vendor: it.vendor,
        isProduct: it.type === 'product',
      }));
      const { orders, reason } = await generatePurchaseOrders(normalized, {
        sourceType: 'job',
        sourceId: job.id,
        sourceLabel: `${job.job_number} — ${job.title}`,
      });
      if (reason === 'no-items') {
        alert(t('alerts.noItemsForPO'));
      } else {
        alert(t('alerts.poGenerated', { count: orders.length }));
        router.push('/compras');
      }
    } catch (err) {
      alert(t('alerts.poGenerateError', { error: err.message }));
    } finally {
      setGeneratingPO(false);
    }
  }

  function toggleAddingTech(techId) {
    setAddingTechs(prev => prev.includes(techId) ? prev.filter(id => id !== techId) : [...prev, techId]);
  }

  async function addTechnicians(techIds) {
    const ids = techIds.filter(id => id && !assignedTechs.some(at => at.technician_id === id));
    if (!ids.length) return;
    setSavingTech(true);
    // Say so when the insert fails. Swallowing the error only cleared the
    // selection, which reads as "this job won't let me assign anybody" --
    // keep the picks in place instead, so the retry is one click away.
    const { data, error } = await supabase.from('job_technicians').insert(ids.map(technician_id => ({ job_id: job.id, technician_id }))).select('*, technicians(name)');
    setSavingTech(false);
    if (error) {
      alert(t('alerts.assignTechError', { error: error.message }));
      return;
    }
    setAssignedTechs(prev => [...prev, ...(data ?? [])]);
    ids.forEach(techId => {
      fetch('/api/trabajos/notify-assignment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id, technicianId: techId }),
      }).catch(() => {});
    });
    setAddingTechs([]);
  }

  async function removeTechnician(rowId) {
    // Drop the row from the panel only once the delete landed, or a failed
    // one hides the technician until the next page load brings them back.
    const { error } = await supabase.from('job_technicians').delete().eq('id', rowId);
    if (error) {
      alert(t('alerts.removeTechError', { error: error.message }));
      return;
    }
    setAssignedTechs(prev => prev.filter(row => row.id !== rowId));
  }
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingNumber, setEditingNumber] = useState(false);
  const [jobNumber, setJobNumber] = useState(job.job_number ?? '');
  const [savingNumber, setSavingNumber] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [schedStart, setSchedStart] = useState(isoToLocalInput(job.scheduled_start));
  const [schedEnd, setSchedEnd] = useState(isoToLocalInput(job.scheduled_end));
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [editingDetails, setEditingDetails] = useState(false);
  const [titleForm, setTitleForm] = useState(job.title ?? '');
  const [descForm, setDescForm] = useState(job.description ?? '');
  const [savingDetails, setSavingDetails] = useState(false);
  const [editingClient, setEditingClient] = useState(false);
  const [allClients, setAllClients] = useState([]);
  const [clientPickerSearch, setClientPickerSearch] = useState('');
  const [savingClient, setSavingClient] = useState(false);

  useEffect(() => {
    if (editingClient && allClients.length === 0) {
      supabase.from('clients').select('id, name, client_type, company').order('name').then(({ data }) => setAllClients(data ?? []));
    }
  }, [editingClient]);

  async function saveClientChange(newClientId) {
    if (!newClientId || newClientId === job.client_id) { setEditingClient(false); return; }
    setSavingClient(true);
    await supabase.from('jobs').update({
      client_id: newClientId,
      bill_to: 'person',
      property_id: null, property_name: null, street: null, city: null, state: null, zip: null,
    }).eq('id', job.id);
    if (assignedContacts.length) {
      await supabase.from('job_contacts').delete().eq('job_id', job.id);
      setAssignedContacts([]);
      setEditingContactId(null);
      setContactDraft({ contact_id: '', name: '', phone: '', email: '', cargo: '' });
    }
    setSavingClient(false);
    setEditingClient(false);
    setClientPickerSearch('');
    router.refresh();
  }

  const [assignedContacts, setAssignedContacts] = useState(jobContacts);
  const [contactDraft, setContactDraft] = useState({ contact_id: '', name: '', phone: '', email: '', cargo: '' });
  const [editingContactId, setEditingContactId] = useState(null);
  const [savingContact, setSavingContact] = useState(false);
  const [editingProperty, setEditingProperty] = useState(false);
  const [propertySearch, setPropertySearch] = useState('');
  const [propertyForm, setPropertyForm] = useState({ property_id: job.property_id ?? '', property_name: job.property_name ?? '', street: job.street ?? '', city: job.city ?? '', state: job.state ?? 'PR', zip: job.zip ?? '' });
  const [savingProperty, setSavingProperty] = useState(false);
  const [showNewProperty, setShowNewProperty] = useState(false);

  function contactLabel(c) { return [c.name, contactRoleSuffix(c), c.phone].filter(Boolean).join(' — '); }
  function pickExistingContact(contactId) {
    const c = clientContacts.find(c => c.id === contactId);
    if (c) setContactDraft(d => ({ ...d, contact_id: c.id, name: c.name ?? '', phone: c.phone ?? '', email: c.email ?? '', cargo: d.cargo || c.job_title || '' }));
    else setContactDraft(d => ({ ...d, contact_id: '' }));
  }
  async function addContact() {
    if (!contactDraft.name.trim()) return;
    setSavingContact(true);
    if (editingContactId) {
      const payload = {
        contact_id: contactDraft.contact_id || null,
        name: contactDraft.name.trim(),
        phone: contactDraft.phone.trim() || null,
        email: contactDraft.email.trim() || null,
        cargo: contactDraft.cargo.trim() || null,
      };
      await supabase.from('job_contacts').update(payload).eq('id', editingContactId);
      setAssignedContacts(prev => prev.map(c => c.id === editingContactId ? { ...c, ...payload } : c));
      setEditingContactId(null);
    } else {
      const { data } = await supabase.from('job_contacts').insert([{
        job_id: job.id,
        contact_id: contactDraft.contact_id || null,
        name: contactDraft.name.trim(),
        phone: contactDraft.phone.trim() || null,
        email: contactDraft.email.trim() || null,
        cargo: contactDraft.cargo.trim() || null,
      }]).select().single();
      if (data) setAssignedContacts(prev => [...prev, data]);
    }
    setContactDraft({ contact_id: '', name: '', phone: '', email: '', cargo: '' });
    setSavingContact(false);
  }
  function editContact(rowId) {
    const c = assignedContacts.find(c => c.id === rowId);
    if (!c) return;
    setContactDraft({ contact_id: c.contact_id ?? '', name: c.name ?? '', phone: c.phone ?? '', email: c.email ?? '', cargo: c.cargo ?? '' });
    setEditingContactId(rowId);
  }
  function cancelEditContact() {
    setEditingContactId(null);
    setContactDraft({ contact_id: '', name: '', phone: '', email: '', cargo: '' });
  }
  async function removeContact(rowId) {
    await supabase.from('job_contacts').delete().eq('id', rowId);
    setAssignedContacts(prev => prev.filter(c => c.id !== rowId));
    if (editingContactId === rowId) cancelEditContact();
  }

  function propertyLabel(p) { return `${p.name}${p.city ? ' — ' + p.city : ''}`; }
  function handlePropertySearchChange(value) {
    setPropertySearch(value);
    const match = clientProperties.find(p => propertyLabel(p) === value);
    if (match) setPropertyForm({ property_id: match.id, property_name: match.name ?? '', street: match.street ?? '', city: match.city ?? '', state: match.state ?? 'PR', zip: match.zip ?? '' });
  }

  async function saveDetails() {
    setSavingDetails(true);
    await supabase.from('jobs').update({
      title: titleForm.trim() || job.title,
      description: descForm.trim() || null,
    }).eq('id', job.id);
    setSavingDetails(false);
    setEditingDetails(false);
    router.refresh();
  }


  async function saveProperty() {
    setSavingProperty(true);
    await supabase.from('jobs').update({
      property_id: propertyForm.property_id || null,
      property_name: propertyForm.property_name.trim() || null,
      street: propertyForm.street.trim() || null,
      city: propertyForm.city.trim() || null,
      state: propertyForm.state.trim() || null,
      zip: propertyForm.zip.trim() || null,
    }).eq('id', job.id);
    setSavingProperty(false);
    setEditingProperty(false);
    setShowNewProperty(false);
    router.refresh();
  }

  async function saveJobNumber() {
    if (!jobNumber.trim()) return;
    setSavingNumber(true);
    await supabase.from('jobs').update({ job_number: jobNumber.trim() }).eq('id', job.id);
    setSavingNumber(false);
    setEditingNumber(false);
    router.refresh();
  }

  async function saveSchedule() {
    if (schedStart && schedEnd && computeHours(localInputToIso(schedStart), localInputToIso(schedEnd)).invalid) {
      setScheduleError(t('errors.endBeforeStart'));
      return;
    }
    setScheduleError('');
    setSavingSchedule(true);
    await supabase.from('jobs').update({
      scheduled_start: localInputToIso(schedStart),
      scheduled_end: localInputToIso(schedEnd),
    }).eq('id', job.id);
    setSavingSchedule(false);
    setEditingSchedule(false);
    router.refresh();
  }

  // Extra work days — a job can span multiple (possibly non-consecutive) days,
  // each with its own time range and technician, beyond the primary scheduled_start/end above.
  const [scheduleDays, setScheduleDays] = useState(initialScheduleDays);
  const [addingDay, setAddingDay] = useState(false);
  const [newDay, setNewDay] = useState({ start: '', end: '', technician_ids: [], lunch_minutes: 0 });
  const [savingDay, setSavingDay] = useState(false);
  const [newDayError, setNewDayError] = useState('');
  const [editingDayId, setEditingDayId] = useState(null);
  const [editDayForm, setEditDayForm] = useState({ start: '', end: '', technician_ids: [], lunch_minutes: 0 });
  const [savingEditDay, setSavingEditDay] = useState(false);
  const [editDayError, setEditDayError] = useState('');

  function toggleNewDayTechnician(techId) {
    setNewDay(d => ({
      ...d,
      technician_ids: d.technician_ids.includes(techId)
        ? d.technician_ids.filter(id => id !== techId)
        : [...d.technician_ids, techId],
    }));
  }

  async function addScheduleDay() {
    if (!newDay.start) return;
    const isBadDate = v => v && Number.isNaN(new Date(v).getTime());
    if (isBadDate(newDay.start) || isBadDate(newDay.end)) {
      setNewDayError(t('errors.invalidDate'));
      return;
    }
    if (newDay.end && computeHours(localInputToIso(newDay.start), localInputToIso(newDay.end), newDay.lunch_minutes).invalid) {
      setNewDayError(t('errors.endBeforeStartLunch'));
      return;
    }
    setNewDayError('');
    setSavingDay(true);
    // Any failure (bad date, network, RLS) must surface as an error and release the
    // button — before, a throw here left it stuck on "Guardando…" with nothing saved.
    try {
      // One row per selected technician so each tech's hours count toward the day/grand totals;
      // falls back to a single unassigned row when no technician is picked.
      const techIds = newDay.technician_ids.length > 0 ? newDay.technician_ids : [null];
      const rows = techIds.map(techId => ({
        job_id: job.id,
        scheduled_start: localInputToIso(newDay.start),
        scheduled_end: localInputToIso(newDay.end),
        technician_id: techId,
        lunch_minutes: newDay.lunch_minutes ?? 0,
      }));
      const { data, error } = await supabase.from('job_schedule_days').insert(rows).select('*, technicians(name)');
      if (error) throw error;
      setScheduleDays(prev => [...prev, ...(data ?? [])].sort((a, b) => new Date(a.scheduled_start) - new Date(b.scheduled_start)));
      newDay.technician_ids.forEach(techId => {
        fetch('/api/trabajos/notify-assignment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: job.id, technicianId: techId }),
        }).catch(() => {});
      });
      setNewDay({ start: '', end: '', technician_ids: [], lunch_minutes: 0 });
      setAddingDay(false);
    } catch (err) {
      setNewDayError(t('errors.saveDayFailed', { message: err?.message || String(err) }));
    } finally {
      setSavingDay(false);
    }
  }

  async function removeScheduleDay(dayId) {
    await supabase.from('job_schedule_days').delete().eq('id', dayId);
    setScheduleDays(prev => prev.filter(d => d.id !== dayId));
  }

  async function updateDayLunch(dayId, minutes) {
    setScheduleDays(prev => prev.map(d => d.id === dayId ? { ...d, lunch_minutes: minutes } : d));
    await supabase.from('job_schedule_days').update({ lunch_minutes: minutes }).eq('id', dayId);
  }

  function startEditDay(d) {
    setEditingDayId(d.id);
    setEditDayForm({
      start: isoToLocalInput(d.scheduled_start),
      end: isoToLocalInput(d.scheduled_end),
      technician_ids: d.technician_id ? [d.technician_id] : [],
      lunch_minutes: d.lunch_minutes ?? 0,
    });
    setEditDayError('');
  }

  function toggleEditDayTechnician(techId) {
    setEditDayForm(f => ({
      ...f,
      technician_ids: f.technician_ids.includes(techId)
        ? f.technician_ids.filter(id => id !== techId)
        : [...f.technician_ids, techId],
    }));
  }

  // Empleados que ya tienen OTRA fila de este trabajo a la misma hora de inicio
  // que el día que se edita: no se pueden volver a marcar, para no duplicarles
  // el día ni contarles horas de más.
  function techsAlreadyOnDay(dayId, startLocal) {
    if (!startLocal) return new Set();
    const startMs = new Date(localInputToIso(startLocal)).getTime();
    return new Set(scheduleDays
      .filter(o => o.id !== dayId && o.technician_id && new Date(o.scheduled_start).getTime() === startMs)
      .map(o => o.technician_id));
  }

  function cancelEditDay() {
    setEditingDayId(null);
    setEditDayError('');
  }

  async function saveEditDay(dayId) {
    if (!editDayForm.start) return;
    const endIso = editDayForm.end ? localInputToIso(editDayForm.end) : null;
    if (endIso && computeHours(localInputToIso(editDayForm.start), endIso, editDayForm.lunch_minutes).invalid) {
      setEditDayError(t('errors.endBeforeStartLunch'));
      return;
    }
    setEditDayError('');
    setSavingEditDay(true);
    // Igual que al agregar un día: una fila por empleado. Esta fila se queda con
    // su empleado si sigue marcado (si no, con el primero marcado, o sin asignar),
    // y cada empleado extra recibe su propia fila con la misma hora y almuerzo.
    // Se saltan los que ya tienen otra fila a esa hora, para no duplicarlos.
    const original = scheduleDays.find(d => d.id === dayId);
    const taken = techsAlreadyOnDay(dayId, editDayForm.start);
    const chosen = editDayForm.technician_ids.filter(id => !taken.has(id));
    const keep = original?.technician_id && chosen.includes(original.technician_id) ? original.technician_id : (chosen[0] ?? null);
    const extra = chosen.filter(id => id !== keep);
    const base = {
      scheduled_start: localInputToIso(editDayForm.start),
      scheduled_end: endIso,
      lunch_minutes: editDayForm.lunch_minutes,
    };
    const { data, error } = await supabase.from('job_schedule_days').update({ ...base, technician_id: keep }).eq('id', dayId).select('*, technicians(name)').single();
    let added = [];
    if (!error && extra.length > 0) {
      const { data: inserted, error: insErr } = await supabase.from('job_schedule_days')
        .insert(extra.map(techId => ({ job_id: job.id, ...base, technician_id: techId })))
        .select('*, technicians(name)');
      if (insErr) setEditDayError(t('scheduleDays.addTechniciansError', { error: insErr.message }));
      added = inserted ?? [];
    }
    if (error) {
      setEditDayError(t('scheduleDays.saveError', { error: error.message }));
      setSavingEditDay(false);
      return;
    }
    setScheduleDays(prev => [...prev.map(d => d.id === dayId ? data : d), ...added].sort((a, b) => new Date(a.scheduled_start) - new Date(b.scheduled_start)));
    // Aviso solo a quien se acaba de agregar a este día, no a quien ya estaba.
    const notify = [keep, ...added.map(r => r.technician_id)].filter(id => id && id !== original?.technician_id);
    notify.forEach(techId => {
      fetch('/api/trabajos/notify-assignment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id, technicianId: techId }),
      }).catch(() => {});
    });
    setEditingDayId(null);
    setSavingEditDay(false);
  }

  // Line items state — grouped into area sections for display/editing, but
  // each item still persists individually to job_line_items as before.
  const [lineItems, setLineItems] = useState(items);
  const [extraAreas, setExtraAreas] = useState(() => items.length ? [] : [{ name: 'Área 1' }]);
  const [areaMenuOpen, setAreaMenuOpen] = useState(null);
  const [renamingArea, setRenamingArea] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragLineItem, setDragLineItem] = useState(null);
  const [addingLineFor, setAddingLineFor] = useState(null); // area name currently showing the add-line form, or null
  const [addingAccessoryFor, setAddingAccessoryFor] = useState(null); // parent item id currently showing the accessory add-form, or null
  const [newLine, setNewLine] = useState({ type: 'labor', tax_category: 'labor', title: '', description: '', note: '', quantity: 1, unit_price: '', msrp: '', supplier_price: '', exempt: false, vendor: '', warranty_expires_at: null, photoFile: null, photoPreview: null, existingPhotoPath: null });
  const [catalogItems, setCatalogItems] = useState([]);
  const [cableCalcTarget, setCableCalcTarget] = useState(null); // area name currently targeted, or null
  const [planImportTarget, setPlanImportTarget] = useState(null); // area name a floor plan's list lands in, or null
  const [showLineMenu, setShowLineMenu] = useState(false);

  const derivedAreas = groupLineItemsByArea(lineItems);
  const displayAreas = [
    ...derivedAreas,
    ...extraAreas.filter(ea => !derivedAreas.some(d => d.name === ea.name)).map(ea => ({ name: ea.name, items: [] })),
  ];
  function addExtraArea() {
    setExtraAreas(prev => [...prev, { name: `Área ${derivedAreas.length + prev.length + 1}` }]);
  }
  function startRenameArea(area) { setRenamingArea(area.name); setRenameDraft(area.name); }
  async function commitRenameArea(area) {
    const newName = renameDraft.trim();
    setRenamingArea(null);
    if (!newName || newName === area.name) return;
    if (area.items.length > 0) {
      const q = supabase.from('job_line_items').update({ area: newName }).eq('job_id', job.id);
      await (area.name === SIN_AREA ? q.is('area', null) : q.eq('area', area.name));
      setLineItems(prev => prev.map(i => (area.name === SIN_AREA ? !i.area : i.area === area.name) ? { ...i, area: newName } : i));
    } else {
      setExtraAreas(prev => prev.map(a => a.name === area.name ? { ...a, name: newName } : a));
    }
  }
  function removeExtraArea(name) {
    setExtraAreas(prev => prev.filter(a => a.name !== name));
  }
  // Moving a top-level item drags its accessories along with it.
  async function moveLineItemToArea(item, toAreaName) {
    const newArea = toAreaName === SIN_AREA ? null : toAreaName;
    if ((item.area || null) === newArea) return;
    const ids = [item.id, ...lineItems.filter(i => i.parent_item_id === item.id).map(i => i.id)];
    setLineItems(prev => prev.map(i => ids.includes(i.id) ? { ...i, area: newArea } : i));
    await supabase.from('job_line_items').update({ area: newArea }).in('id', ids);
  }

  useEffect(() => {
    supabase.from('catalog_items').select('*').order('item_code').then(({ data }) => setCatalogItems(data ?? []));
  }, []);

  const vendorOptions = [...new Set(catalogItems.map(i => i.vendor).filter(Boolean))];
  // An accessory only carries its own weight in the total when its parent has
  // opted out of "Combinar precio" — otherwise the parent's own price is
  // assumed to already include it.
  function itemLineTotal(it) {
    if (it.parent_item_id) {
      const parent = lineItems.find(p => p.id === it.parent_item_id);
      if (!parent || parent.combine_price !== false) return 0;
    }
    return (parseFloat(it.quantity) || 0) * (parseFloat(it.unit_price) || 0);
  }
  // calcularIVU/TaxBreakdown sum quantity*unit_price directly with no
  // parent/child awareness, so bundled accessories need their price zeroed
  // out here before they're fed in.
  const lineItemsForTax = lineItems.map(it => it.parent_item_id && itemLineTotal(it) === 0 ? { ...it, unit_price: 0 } : it);
  // A bundled accessory brings its quantity to the material summary — the
  // warehouse pulls it either way — but its money already sits in its parent's
  // price, exactly as itemLineTotal() treats it, so the summary totals what
  // the job actually bills.
  const summaryItems = normalizeForSummary(lineItems);
  async function toggleCombinePrice(item, checked) {
    setLineItems(prev => prev.map(i => i.id === item.id ? { ...i, combine_price: checked } : i));
    await supabase.from('job_line_items').update({ combine_price: checked }).eq('id', item.id);
  }

  async function applyNewLineCatalogPhoto(match) {
    if (newLine.photoFile || newLine.existingPhotoPath || !match.photo_url) return;
    const { data } = await supabase.storage.from('Job-photos').createSignedUrl(match.photo_url, 3600);
    setNewLine(l => l.photoFile || l.existingPhotoPath ? l : { ...l, existingPhotoPath: match.photo_url, photoPreview: data?.signedUrl ?? l.photoPreview });
  }
  function handleLineDescriptionSelect(value) {
    const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
    if (match) {
      setNewLine(l => ({ ...l, type: match.type, tax_category: match.tax_category, description: match.description, unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '', vendor: l.vendor || match.vendor || '', title: l.title || match.name || '' }));
      applyNewLineCatalogPhoto(match);
    } else {
      setNewLine(l => ({ ...l, description: value }));
    }
  }
  function handleLineTitleSelect(value) {
    const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
    if (match) {
      setNewLine(l => ({ ...l, type: match.type, tax_category: match.tax_category, title: match.name || match.item_code, description: l.description || match.description, unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '', vendor: l.vendor || match.vendor || '' }));
      applyNewLineCatalogPhoto(match);
    } else {
      setNewLine(l => ({ ...l, title: value }));
    }
  }

  // The calculator's own `area` field is dropped since grouping here already
  // happens structurally, by area section — the item is added to whichever
  // area's "Calcular cable/tubo" button was clicked.
  function addPrefilledLineItem({ area, ...item }, areaName) {
    setNewLine(l => ({ ...l, type: 'product', tax_category: 'product', ...item }));
    setAddingLineFor(areaName);
  }
  // A floor plan's list, straight into the job. The other three forms merge a
  // prefilled line into a draft they will save later; this tab has no draft —
  // its lines are rows from the moment they are added — so the whole import is
  // one insert, not twelve that would each race the previous state update.
  const [importingPlan, setImportingPlan] = useState(false);
  async function addLinesFromPlan(lines, areaName) {
    if (lines.length === 0) return;
    setImportingPlan(true);
    const { data, error } = await supabase.from('job_line_items').insert(
      lines.map((line, i) => ({
        job_id: job.id,
        type: 'product',
        tax_category: 'product',
        title: line.title?.trim() || null,
        description: line.description.trim(),
        quantity: parseFloat(line.quantity) || 1,
        unit_price: parseFloat(line.unit_price) || 0,
        msrp: line.msrp !== '' && line.msrp != null ? parseFloat(line.msrp) : null,
        supplier_price: line.supplier_price !== '' && line.supplier_price != null ? parseFloat(line.supplier_price) : null,
        exempt_reason: null,
        area: areaName && areaName !== SIN_AREA ? areaName : null,
        vendor: line.vendor || null,
        catalog_item_id: line.catalog_item_id || null,
        sort_order: lineItems.length + i,
      }))
    ).select();
    setImportingPlan(false);
    if (error) { alert(t('lineItems.importPlanFailed', { error: error.message })); return; }
    setLineItems(prev => [...prev, ...(data ?? [])]);
  }

  const [savingLine, setSavingLine] = useState(false);
  const [editingLineId, setEditingLineId] = useState(null);
  const [editLineForm, setEditLineForm] = useState({});

  function startEditLine(item) {
    setEditingLineId(item.id);
    setEditLineForm({
      type: item.type,
      tax_category: item.tax_category ?? item.type,
      title: item.title ?? '',
      description: item.description,
      note: item.note ?? '',
      quantity: item.quantity,
      unit_price: item.unit_price,
      msrp: item.msrp ?? '',
      supplier_price: item.supplier_price ?? '',
      exempt: !!item.exempt_reason,
      vendor: item.vendor ?? '',
      warranty_expires_at: item.warranty_expires_at ?? null,
      photoFile: null,
      photoPreview: item.photo_signed_url ?? null,
      existingPhotoPath: item.photo_url ?? null,
    });
  }

  function handleEditLinePhoto(file) {
    if (!file) return;
    setEditLineForm(f => ({ ...f, photoFile: file, existingPhotoPath: null, photoPreview: URL.createObjectURL(file) }));
  }

  async function applyEditLineCatalogPhoto(match) {
    if (editLineForm.photoFile || editLineForm.existingPhotoPath || !match.photo_url) return;
    const { data } = await supabase.storage.from('Job-photos').createSignedUrl(match.photo_url, 3600);
    setEditLineForm(f => f.photoFile || f.existingPhotoPath ? f : { ...f, existingPhotoPath: match.photo_url, photoPreview: data?.signedUrl ?? f.photoPreview });
  }

  function handleNewLinePhoto(file) {
    if (!file) return;
    setNewLine(l => ({ ...l, photoFile: file, existingPhotoPath: null, photoPreview: URL.createObjectURL(file) }));
  }

  async function saveEditLine(id) {
    setSavingLine(true);
    let photoPath = editLineForm.existingPhotoPath ?? null;
    let photoSignedUrl = editLineForm.photoPreview ?? null;
    if (editLineForm.photoFile) {
      const ext = editLineForm.photoFile.name.split('.').pop();
      const path = `${job.id}/${Date.now()}.${ext}`;
      const { path: finalPath, error: upErr } = await uploadJobPhoto(path, editLineForm.photoFile);
      if (!upErr) {
        photoPath = finalPath;
        const { data: signed } = await supabase.storage.from('Job-photos').createSignedUrl(finalPath, 3600);
        photoSignedUrl = signed?.signedUrl ?? null;
      }
    }
    await supabase.from('job_line_items').update({
      type: editLineForm.type,
      tax_category: editLineForm.tax_category || editLineForm.type,
      title: editLineForm.title?.trim() || null,
      description: editLineForm.description.trim(),
      note: editLineForm.note?.trim() || null,
      quantity: parseFloat(editLineForm.quantity) || 1,
      unit_price: parseFloat(editLineForm.unit_price) || 0,
      msrp: editLineForm.msrp !== '' ? parseFloat(editLineForm.msrp) : null,
      supplier_price: editLineForm.supplier_price !== '' ? parseFloat(editLineForm.supplier_price) : null,
      exempt_reason: editLineForm.exempt ? 'Exento' : null,
      vendor: editLineForm.vendor || null,
      warranty_expires_at: editLineForm.warranty_expires_at || null,
      photo_url: photoPath,
    }).eq('id', id);
    setLineItems(prev => prev.map(i => i.id === id ? {
      ...i,
      type: editLineForm.type,
      tax_category: editLineForm.tax_category || editLineForm.type,
      title: editLineForm.title?.trim() || null,
      description: editLineForm.description.trim(),
      note: editLineForm.note?.trim() || null,
      quantity: parseFloat(editLineForm.quantity) || 1,
      unit_price: parseFloat(editLineForm.unit_price) || 0,
      msrp: editLineForm.msrp !== '' ? parseFloat(editLineForm.msrp) : null,
      supplier_price: editLineForm.supplier_price !== '' ? parseFloat(editLineForm.supplier_price) : null,
      exempt_reason: editLineForm.exempt ? 'Exento' : null,
      vendor: editLineForm.vendor || null,
      warranty_expires_at: editLineForm.warranty_expires_at || null,
      photo_url: photoPath, photo_signed_url: photoSignedUrl,
    } : i));
    setEditingLineId(null);
    setSavingLine(false);
  }

  async function addLineItem() {
    if (!newLine.description.trim()) return;
    setSavingLine(true);
    let photoPath = newLine.existingPhotoPath ?? null;
    if (newLine.photoFile) {
      const ext = newLine.photoFile.name.split('.').pop();
      const path = `${job.id}/${Date.now()}.${ext}`;
      const { path: finalPath, error: upErr } = await uploadJobPhoto(path, newLine.photoFile);
      if (!upErr) photoPath = finalPath;
    }
    const { data } = await supabase.from('job_line_items').insert([{
      job_id: job.id,
      type: newLine.type,
      tax_category: newLine.tax_category || newLine.type,
      title: newLine.title.trim() || null,
      description: newLine.description.trim(),
      note: newLine.note?.trim() || null,
      quantity: parseFloat(newLine.quantity) || 1,
      unit_price: parseFloat(newLine.unit_price) || 0,
      msrp: newLine.msrp !== '' ? parseFloat(newLine.msrp) : null,
      supplier_price: newLine.supplier_price !== '' ? parseFloat(newLine.supplier_price) : null,
      exempt_reason: newLine.exempt ? 'Exento' : null,
      area: addingLineFor && addingLineFor !== SIN_AREA ? addingLineFor : null,
      vendor: newLine.vendor || null,
      warranty_expires_at: newLine.warranty_expires_at || null,
      photo_url: photoPath,
      sort_order: lineItems.length,
    }]).select().single();
    if (data) setLineItems(prev => [...prev, { ...data, photo_signed_url: newLine.photoPreview }]);
    setNewLine({ type: 'labor', tax_category: 'labor', title: '', description: '', note: '', quantity: 1, unit_price: '', msrp: '', supplier_price: '', exempt: false, vendor: '', warranty_expires_at: null, photoFile: null, photoPreview: null, existingPhotoPath: null });
    setAddingLineFor(null);
    setSavingLine(false);
  }

  async function deleteLineItem(itemId) {
    await supabase.from('job_line_items').delete().eq('id', itemId);
    setLineItems(prev => prev.filter(i => i.id !== itemId && i.parent_item_id !== itemId));
  }

  async function addAccessoryLine(parent) {
    if (!newLine.description.trim()) return;
    setSavingLine(true);
    let photoPath = newLine.existingPhotoPath ?? null;
    if (newLine.photoFile) {
      const ext = newLine.photoFile.name.split('.').pop();
      const path = `${job.id}/${Date.now()}.${ext}`;
      const { path: finalPath, error: upErr } = await uploadJobPhoto(path, newLine.photoFile);
      if (!upErr) photoPath = finalPath;
    }
    const { data } = await supabase.from('job_line_items').insert([{
      job_id: job.id,
      type: parent.type, tax_category: parent.tax_category || parent.type,
      description: newLine.description.trim(),
      note: newLine.note?.trim() || null,
      quantity: parseFloat(newLine.quantity) || 1, unit_price: parseFloat(newLine.unit_price) || 0,
      msrp: newLine.msrp !== '' ? parseFloat(newLine.msrp) : null,
      supplier_price: newLine.supplier_price !== '' ? parseFloat(newLine.supplier_price) : null,
      exempt_reason: newLine.exempt ? 'Exento' : null,
      area: parent.area || null,
      parent_item_id: parent.id,
      photo_url: photoPath,
      sort_order: lineItems.length,
    }]).select().single();
    if (data) setLineItems(prev => [...prev, { ...data, photo_signed_url: newLine.photoPreview }]);
    setNewLine({ type: 'labor', tax_category: 'labor', title: '', description: '', note: '', quantity: 1, unit_price: '', msrp: '', supplier_price: '', exempt: false, vendor: '', warranty_expires_at: null, photoFile: null, photoPreview: null, existingPhotoPath: null });
    setAddingAccessoryFor(null);
    setSavingLine(false);
  }

  // Alta directa desde el catálogo (LineItemPicker) — se guarda de una vez,
  // igual que addLineItem, en vez de pasar por el formulario "+ Agregar línea".
  async function addLineItemFromCatalog(catalogItem, areaName) {
    setSavingLine(true);
    let photoPath = null, photoSignedUrl = null;
    if (catalogItem.photo_url) {
      const { data: signed } = await supabase.storage.from('Job-photos').createSignedUrl(catalogItem.photo_url, 3600);
      photoPath = catalogItem.photo_url;
      photoSignedUrl = signed?.signedUrl ?? null;
    }
    const { data } = await supabase.from('job_line_items').insert([{
      job_id: job.id,
      type: catalogItem.type,
      tax_category: catalogItem.tax_category,
      title: catalogItem.name || null,
      description: catalogItem.description,
      quantity: 1,
      unit_price: catalogItem.price ?? 0,
      msrp: catalogItem.msrp ?? null,
      supplier_price: catalogItem.supplier_price ?? null,
      exempt_reason: null,
      area: areaName && areaName !== SIN_AREA ? areaName : null,
      vendor: catalogItem.vendor || null,
      photo_url: photoPath,
      sort_order: lineItems.length,
    }]).select().single();
    if (data) setLineItems(prev => [...prev, { ...data, photo_signed_url: photoSignedUrl }]);
    setSavingLine(false);
  }

  // Notes state
  const [notesList, setNotesList] = useState(notes);
  const [noteText, setNoteText] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [notePhase, setNotePhase] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({});
  const [noteError, setNoteError] = useState('');
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const [editingNoteTitle, setEditingNoteTitle] = useState('');
  const [editingNotePhase, setEditingNotePhase] = useState('');
  const fileRef = useRef();
  const [pendingPhotos, setPendingPhotos] = useState([]);
  const [pendingPhotoPreviews, setPendingPhotoPreviews] = useState([]);

  // Reports state — client-facing selections of notes/photos grouped by phase
  const [reportsList, setReportsList] = useState(initialReports);
  const [showReportModal, setShowReportModal] = useState(false);
  const [editingReportId, setEditingReportId] = useState(null);
  const [reportTitle, setReportTitle] = useState('');
  const [reportNoteIds, setReportNoteIds] = useState([]);
  const [reportVisitDate, setReportVisitDate] = useState('');
  const [reportPersonnel, setReportPersonnel] = useState('');
  const [reportSummary, setReportSummary] = useState('');
  const [reportObservations, setReportObservations] = useState('');
  const [reportRecommendations, setReportRecommendations] = useState('');
  const [reportPreparedBy, setReportPreparedBy] = useState('');
  const [reportPhaseFilter, setReportPhaseFilter] = useState('all');
  const [savingReport, setSavingReport] = useState(false);
  const [emailingReportId, setEmailingReportId] = useState(null);
  const [reportEmailTo, setReportEmailTo] = useState('');
  const [reportEmailCc, setReportEmailCc] = useState([]);
  const [reportEmailCcExtra, setReportEmailCcExtra] = useState('');
  const [sendingReport, setSendingReport] = useState(false);

  // Expenses state — job-tied costs (material dañado, viaje extra, permisos, etc.)
  // that aren't already captured as a job_line_item / invoice line.
  const [expensesList, setExpensesList] = useState(initialExpenses);
  const [addingExpense, setAddingExpense] = useState(false);
  const [newExpense, setNewExpense] = useState({ category: 'materiales', description: '', vendor: '', amount: '', expense_date: new Date().toISOString().slice(0, 10), photoFile: null, photoPreview: null });
  const [savingExpense, setSavingExpense] = useState(false);

  function handleExpensePhoto(file) {
    if (!file) return;
    setNewExpense(e => ({ ...e, photoFile: file, photoPreview: URL.createObjectURL(file) }));
  }

  async function addExpense() {
    if (!newExpense.description.trim() || !newExpense.amount) return;
    setSavingExpense(true);
    let receiptPath = null;
    if (newExpense.photoFile) {
      const ext = newExpense.photoFile.name.split('.').pop();
      const path = `${job.id}/expenses/${Date.now()}.${ext}`;
      const { path: finalPath, error: upErr } = await uploadJobPhoto(path, newExpense.photoFile);
      if (!upErr) receiptPath = finalPath;
    }
    const { data } = await supabase.from('expenses').insert([{
      job_id: job.id,
      category: newExpense.category,
      description: newExpense.description.trim(),
      vendor: newExpense.vendor.trim() || null,
      amount: parseFloat(newExpense.amount) || 0,
      expense_date: newExpense.expense_date,
      receipt_url: receiptPath,
    }]).select().single();
    if (data) setExpensesList(prev => [{ ...data, receipt_signed_url: newExpense.photoPreview }, ...prev]);
    setNewExpense({ category: 'materiales', description: '', vendor: '', amount: '', expense_date: new Date().toISOString().slice(0, 10), photoFile: null, photoPreview: null });
    setAddingExpense(false);
    setSavingExpense(false);
  }

  async function deleteExpense(expenseId) {
    await supabase.from('expenses').delete().eq('id', expenseId);
    setExpensesList(prev => prev.filter(e => e.id !== expenseId));
  }

  const totalExpenses = expensesList.reduce((a, e) => a + Number(e.amount ?? 0), 0);

  // Lightbox state — { urls: [], index: 0, noteId }
  const [lightbox, setLightbox] = useState(null);
  const [annotatingIdx, setAnnotatingIdx] = useState(null);
  const [annotatingExisting, setAnnotatingExisting] = useState(null);

  // Checklist state — shared with Crew App via useJobChecklist so the two
  // never drift out of sync (add/edit/delete/reorder/sub-items all live there).
  const {
    checklistItems, setChecklistItems,
    groupedMap, childrenByParent,
    completedCount, realCount, progress,
    newGroupName, setNewGroupName, addingGroup, setAddingGroup, addGroup,
    groupMenuOpen, setGroupMenuOpen, renameGroup, deleteGroup, duplicateGroup,
    dragGroup, setDragGroup, dragOverGroup, setDragOverGroup, reorderGroups,
    areaPhotos, areaPhotoInputRef, pendingPhotoAreaKey, uploadingAreaPhotoKey,
    triggerAreaPhotoUpload, handleAreaPhotoFile, removeAreaPhoto,
    newItemText, setNewItemText, addingItemGroup, setAddingItemGroup, addItemToGroup,
    itemMenuOpen, setItemMenuOpen,
    editingItemId, setEditingItemId, editingItemText, setEditingItemText, startEditItem, saveEditItem,
    toggleItem, deleteItem, duplicateItem,
    dragItem, setDragItem, reorderItems,
    itemPhotoInputRef, pendingPhotoItemId, uploadingItemPhotoId,
    triggerItemPhotoUpload, handleItemPhotoFile, removeItemPhoto,
    expandedItems, setExpandedItems, toggleExpand,
    addingSubItemFor, setAddingSubItemFor, newSubItemText, setNewSubItemText, addSubItem,
    dragSubItem, setDragSubItem, reorderSubItems,
    assigningTechFor, setAssigningTechFor, assignItemTechnician,
  } = useJobChecklist(job.id, checklist, checklistAreas);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(null);

  async function updateStatus(val) {
    setStatus(val);
    await supabase.from('jobs').update({ status: val }).eq('id', job.id);
    router.refresh();
  }

  async function updateBillTo(val) {
    setBillTo(val);
    await supabase.from('jobs').update({ bill_to: val }).eq('id', job.id);
    router.refresh();
  }

  async function deleteJob() {
    setDeleting(true);
    await supabase.from('job_line_items').delete().eq('job_id', job.id);
    await supabase.from('job_notes').delete().eq('job_id', job.id);
    await supabase.from('job_checklist_items').delete().eq('job_id', job.id);
    await supabase.from('expenses').delete().eq('job_id', job.id);
    await supabase.from('jobs').delete().eq('id', job.id);
    window.location.replace(afterDeleteHref('/trabajos', job.client_id, 'jobs', searchParams));
  }

  function handleFileSelect(e) {
    const files = Array.from(e.target.files || []).filter(f => !f.type.startsWith('video/'));
    if (!files.length) return;
    setPendingPhotos(prev => [...prev, ...files]);
    setPendingPhotoPreviews(prev => [...prev, ...files.map(f => URL.createObjectURL(f))]);
  }

  async function saveNote(e) {
    e.preventDefault();
    if (!noteText.trim() && pendingPhotos.length === 0) return;
    setSavingNote(true);
    setNoteError('');

    const uploadedPaths = [];
    const failedNames = [];
    if (pendingPhotos.length > 0) {
      setUploadingPhoto(true);
      for (let i = 0; i < pendingPhotos.length; i++) {
        const file = pendingPhotos[i];
        const ext = file.name.split('.').pop();
        const path = `${job.id}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
        const { path: finalPath, error } = await uploadJobPhoto(path, file, {
          onProgress: pct => setUploadProgress(prev => ({ ...prev, [i]: pct })),
        });
        if (!error) uploadedPaths.push(finalPath);
        else failedNames.push(error.code === 'unsupported_image' ? `${file.name} (${error.message})` : file.name);
      }
      setUploadingPhoto(false);
    }

    const { data: newNote } = await supabase.from('job_notes').insert([{
      job_id: job.id,
      note: noteText.trim() || null,
      title: noteTitle.trim() || null,
      phase_number: notePhase !== '' ? parseInt(notePhase, 10) : null,
      photo_url: uploadedPaths[0] ?? null,
      photo_urls: uploadedPaths.length > 0 ? uploadedPaths : null,
    }]).select().single();

    if (newNote) {
      const signedUrls = await Promise.all(uploadedPaths.map(async p => {
        const { data } = await supabase.storage.from('Job-photos').createSignedUrl(p, 3600);
        return data?.signedUrl ?? null;
      }));
      const thumbUrls = await Promise.all(uploadedPaths.map(async (p, i) => {
        const { data } = await supabase.storage.from('Job-photos').createSignedUrl(p, 3600, THUMB_TRANSFORM);
        return data?.signedUrl ?? signedUrls[i] ?? null;
      }));
      setNotesList(prev => [{
        ...newNote,
        photo_urls: uploadedPaths.length > 0 ? signedUrls : null,
        photo_url: signedUrls[0] ?? null,
        thumb_urls: uploadedPaths.length > 0 ? thumbUrls : null,
        thumb_url: thumbUrls[0] ?? null,
        raw_photo_urls: uploadedPaths.length > 0 ? uploadedPaths : null,
        raw_photo_url: uploadedPaths[0] ?? null,
      }, ...prev]);
    }
    if (failedNames.length > 0) {
      setNoteError(t('notes.uploadFailed', { files: failedNames.join(', ') }));
    }
    setNoteText(''); setNoteTitle(''); setNotePhase(''); setPendingPhotos([]); setPendingPhotoPreviews([]); setUploadProgress({}); setSavingNote(false);
  }

  function handleAnnotateSave(blob) {
    if (annotatingIdx === null) return;
    const file = new File([blob], pendingPhotos[annotatingIdx].name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' });
    const newUrl = URL.createObjectURL(blob);
    setPendingPhotos(prev => prev.map((f, i) => i === annotatingIdx ? file : f));
    setPendingPhotoPreviews(prev => prev.map((u, i) => i === annotatingIdx ? newUrl : u));
    setAnnotatingIdx(null);
  }

  async function handleAnnotateExistingSave(blob) {
    if (!annotatingExisting) return;
    const { noteId, path } = annotatingExisting;
    const { error } = await uploadJobPhoto(path, blob, { upsert: true, contentType: 'image/jpeg' });
    if (!error) {
      const { data } = await supabase.storage.from('Job-photos').createSignedUrl(path, 3600);
      const signedUrl = data?.signedUrl ?? null;
      // Re-sign the thumbnail too, or the grid keeps showing the pre-annotation
      // render while the lightbox shows the marked-up original.
      const { data: thumbData } = await supabase.storage.from('Job-photos').createSignedUrl(path, 3600, THUMB_TRANSFORM);
      const thumbUrl = thumbData?.signedUrl ?? signedUrl;
      setNotesList(prev => prev.map(n => {
        if (n.id !== noteId) return n;
        if (annotatingExisting.isGallery) {
          const newUrls = [...n.photo_urls];
          newUrls[annotatingExisting.galleryIdx] = signedUrl;
          const newThumbs = [...(n.thumb_urls ?? n.photo_urls)];
          newThumbs[annotatingExisting.galleryIdx] = thumbUrl;
          return { ...n, photo_urls: newUrls, photo_url: newUrls[0], thumb_urls: newThumbs, thumb_url: newThumbs[0] };
        }
        return { ...n, photo_url: signedUrl, thumb_url: thumbUrl };
      }));
    }
    setAnnotatingExisting(null);
  }

  async function deleteNote(noteId) {
    await supabase.from('job_notes').delete().eq('id', noteId);
    setNotesList(prev => prev.filter(n => n.id !== noteId));
  }

  async function toggleNotePin(noteId, pinned) {
    setNotesList(prev => prev.map(n => n.id === noteId ? { ...n, is_pinned: !pinned } : n));
    await supabase.from('job_notes').update({ is_pinned: !pinned }).eq('id', noteId);
  }

  async function saveNoteEdit(noteId) {
    const text = editingNoteText.trim() || null;
    const title = editingNoteTitle.trim() || null;
    const phase_number = editingNotePhase !== '' ? parseInt(editingNotePhase, 10) : null;
    await supabase.from('job_notes').update({ note: text, title, phase_number }).eq('id', noteId);
    setNotesList(prev => prev.map(n => n.id === noteId ? { ...n, note: text, title, phase_number } : n));
    setEditingNoteId(null);
    setEditingNoteText('');
    setEditingNoteTitle('');
    setEditingNotePhase('');
  }

  function openNewReport() {
    setEditingReportId(null);
    setReportTitle('');
    setReportNoteIds([]);
    setReportVisitDate(new Date().toISOString().slice(0, 10));
    setReportPersonnel(assignedTechs.map(at => at.technicians?.name).filter(Boolean).join(', '));
    setReportSummary('');
    setReportObservations('');
    setReportRecommendations('');
    setReportPreparedBy('');
    setReportPhaseFilter('all');
    setShowReportModal(true);
  }

  function openEditReport(report) {
    setEditingReportId(report.id);
    setReportTitle(report.title);
    setReportNoteIds(report.note_ids ?? []);
    setReportVisitDate(report.visit_date ?? '');
    setReportPersonnel(report.personnel ?? '');
    setReportSummary(report.summary ?? '');
    setReportObservations(report.observations ?? '');
    setReportRecommendations(report.recommendations ?? '');
    setReportPreparedBy(report.prepared_by ?? '');
    setReportPhaseFilter('all');
    setShowReportModal(true);
  }

  function toggleReportNoteSelection(noteId) {
    setReportNoteIds(prev => prev.includes(noteId) ? prev.filter(id => id !== noteId) : [...prev, noteId]);
  }

  async function saveReport() {
    if (!reportTitle.trim()) return;
    setSavingReport(true);
    const fields = {
      title: reportTitle.trim(),
      note_ids: reportNoteIds,
      visit_date: reportVisitDate || null,
      personnel: reportPersonnel.trim() || null,
      summary: reportSummary.trim() || null,
      observations: reportObservations.trim() || null,
      recommendations: reportRecommendations.trim() || null,
      prepared_by: reportPreparedBy.trim() || null,
    };
    if (editingReportId) {
      const { data } = await supabase.from('job_reports')
        .update({ ...fields, updated_at: new Date().toISOString() })
        .eq('id', editingReportId).select().single();
      if (data) setReportsList(prev => prev.map(r => r.id === editingReportId ? data : r));
    } else {
      const { data } = await supabase.from('job_reports')
        .insert([{ job_id: job.id, ...fields }])
        .select().single();
      if (data) setReportsList(prev => [data, ...prev]);
    }
    setSavingReport(false);
    setShowReportModal(false);
  }

  async function deleteReport(reportId) {
    if (!confirm(t('reports.deleteConfirm'))) return;
    await supabase.from('job_reports').delete().eq('id', reportId);
    setReportsList(prev => prev.filter(r => r.id !== reportId));
  }

  function openReportEmail(report) {
    setEmailingReportId(report.id);
    setReportEmailTo(report.sent_to || job.clients?.email || '');
    const contactEmails = new Set(clientContacts.filter(c => c.email).map(c => c.email));
    const savedCc = report.sent_cc ?? [];
    setReportEmailCc(savedCc.filter(e => contactEmails.has(e)));
    setReportEmailCcExtra(savedCc.filter(e => !contactEmails.has(e)).join(', '));
  }

  function toggleReportCcContact(email) {
    setReportEmailCc(prev => prev.includes(email) ? prev.filter(e => e !== email) : [...prev, email]);
  }

  async function sendReportEmail(e) {
    e.preventDefault();
    setSendingReport(true);
    const extraCc = reportEmailCcExtra.split(',').map(s => s.trim()).filter(Boolean);
    const cc = [...new Set([...reportEmailCc, ...extraCc])];
    const res = await fetch('/api/send-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportId: emailingReportId, toEmail: reportEmailTo, cc }),
    });
    const data = await res.json();
    setSendingReport(false);
    if (data.success) {
      setReportsList(prev => prev.map(r => r.id === emailingReportId ? { ...r, sent_at: new Date().toISOString(), sent_to: reportEmailTo, sent_cc: cc.length ? cc : null } : r));
      setEmailingReportId(null);
    } else {
      alert(t('alerts.genericError', { error: data.error }));
    }
  }

  async function applyTemplate(template) {
    const its = template.checklist_template_items?.sort((a, b) => a.sort_order - b.sort_order) ?? [];
    const toInsert = its.map((it, idx) => ({
      job_id: job.id, description: it.description,
      sort_order: checklistItems.length + idx,
    }));
    const { data } = await supabase.from('job_checklist_items').insert(toInsert).select();
    if (data) setChecklistItems(prev => [...prev, ...data]);
    setShowTemplates(false);
  }

  const MARGIN_ALERT_THRESHOLD = 20; // margen % por debajo del cual se resalta el trabajo

  const profitability = (() => {
    const facturado = invoices.reduce((a, i) => a + Number(i.total ?? 0), 0);
    const invoiceIds = new Set(invoices.map(i => i.id));
    const cobrado = payments.filter(p => invoiceIds.has(p.invoice_id)).reduce((a, p) => a + Number(p.amount ?? 0), 0);
    const pendiente = Math.max(facturado - cobrado, 0);

    const materialesCosto = lineItems.reduce((a, it) => {
      if (it.supplier_price == null) return a;
      return a + Number(it.quantity ?? 0) * Number(it.supplier_price ?? 0);
    }, 0);

    const fallbackRateById = {};
    technicians.forEach(t => { fallbackRateById[t.id] = Number(t.hourly_rate ?? 0); });
    const ratesByTech = indexRates(technicianRates);
    // Costo entrada por entrada, con la tarifa vigente el día trabajado, para
    // que un trabajo viejo no se recostee solo cuando a alguien le suban la
    // paga. Un trabajo largo puede abarcar un cambio de tarifa, así que la
    // tarifa que se enseña en la fila es la efectiva (costo ÷ horas) y no una
    // de las dos, que no cuadraría con el costo de al lado.
    //
    // El reparto entre regular y overtime se hace sobre las semanas COMPLETAS
    // de cada técnico (weekTimeEntries), no sobre las horas de este trabajo:
    // el corte de 40h es semanal. Después se cuentan solo las entradas de este
    // trabajo. Así la prima de 1.5x cae donde de verdad se causó, y el costo
    // aquí cuadra con el de Rentabilidad.
    const contextEntries = weekTimeEntries.length > 0 ? weekTimeEntries : timeEntries;
    const splits = splitEntriesRegularOvertime(contextEntries, weekDayOverrides);
    const hoursByTech = {};
    const costByTech = {};
    contextEntries.forEach((e, i) => {
      if (e.job_id !== job.id) return;
      const { regular, overtime } = splits[i];
      const hrs = regular + overtime;
      if (hrs <= 0) return;
      const rate = rateOn(ratesByTech, e.technician_id, prDayKey(e.clocked_in_at), fallbackRateById[e.technician_id]);
      hoursByTech[e.technician_id] = (hoursByTech[e.technician_id] ?? 0) + hrs;
      costByTech[e.technician_id] = (costByTech[e.technician_id] ?? 0) + regular * rate + overtime * rate * 1.5;
    });
    const laborRows = Object.entries(hoursByTech).map(([techId, hours]) => {
      const tech = technicians.find(t => t.id === techId);
      const cost = costByTech[techId] ?? 0;
      return { techId, name: tech?.name ?? 'Técnico', hours, rate: hours > 0 ? cost / hours : 0, cost };
    }).sort((a, b) => b.cost - a.cost);
    const manoDeObraCosto = laborRows.reduce((a, r) => a + r.cost, 0);
    const totalHoras = laborRows.reduce((a, r) => a + r.hours, 0);

    const gananciaNeta = cobrado - materialesCosto - manoDeObraCosto - totalExpenses;
    const margenPct = cobrado > 0 ? (gananciaNeta / cobrado) * 100 : null;

    return { facturado, cobrado, pendiente, materialesCosto, laborRows, manoDeObraCosto, totalHoras, gastos: totalExpenses, gananciaNeta, margenPct };
  })();

  function hoursBetween(start, end, lunchMinutes = 0) {
    return computeHours(start, end, lunchMinutes).hours;
  }
  function formatHours(totalHours) {
    const h = Math.floor(totalHours);
    const m = Math.round((totalHours - h) * 60);
    if (h > 0 && m > 0) return `${h}h ${m}min`;
    if (h > 0) return `${h}h`;
    return `${m}min`;
  }
  const scheduleDayGroups = (() => {
    const map = {};
    scheduleDays.forEach(d => {
      const key = formatDatePR(d.scheduled_start, {}, 'en-CA');
      if (!map[key]) map[key] = [];
      map[key].push(d);
    });
    return Object.keys(map).sort().map(key => ({
      key,
      entries: map[key],
      totalHours: map[key].reduce((sum, d) => sum + hoursBetween(d.scheduled_start, d.scheduled_end, d.lunch_minutes), 0),
    }));
  })();
  const primaryDateKey = job.scheduled_start ? formatDatePR(job.scheduled_start, {}, 'en-CA') : null;
  const additionalDaysCount = scheduleDayGroups.filter(g => g.key !== primaryDateKey).length;
  const totalDaysCount = (primaryDateKey ? 1 : 0) + additionalDaysCount;
  const scheduleWindow = getJobScheduleWindow(job, scheduleDays);
  const primaryScheduleHours = scheduleWindow.primaryHours;
  const grandTotalHours = scheduleWindow.totalHours;
  const hoursByTechForDays = (() => {
    const map = {};
    scheduleDays.forEach(d => {
      const name = d.technicians?.name ?? '— Sin asignar —';
      map[name] = (map[name] ?? 0) + hoursBetween(d.scheduled_start, d.scheduled_end, d.lunch_minutes);
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  })();

  const sortedNotesList = [...notesList].sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));

  const tabStyle = (t) => ({
    padding: '10px 20px', fontWeight: tab === t ? 700 : 500,
    color: tab === t ? 'var(--navy)' : 'var(--muted)', cursor: 'pointer',
    background: 'none', border: 'none',
    borderBottom: tab === t ? '2px solid var(--navy)' : '2px solid transparent', fontSize: 14,
  });

  return (
    <div>
      {pinnedClientNotes.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          {pinnedClientNotes.map(n => (
            <div key={n.id} className="card" style={{ marginBottom: 10, border: '1.5px solid var(--amber)', background: 'var(--amber-tint)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--navy)', fontWeight: 700, marginBottom: n.note || n.photo_url ? 8 : 0 }}>
                <span title={t('pinnedNote.pinnedTitle')}>📌</span> {t('pinnedNote.label')}
              </div>
              {n.note && <p style={{ fontSize: 14, color: 'var(--text)', margin: 0, whiteSpace: 'pre-wrap', marginBottom: n.photo_url ? 10 : 0 }}>{n.note}</p>}
              {n.photo_urls && n.photo_urls.length > 1 ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {n.photo_urls.map((url, idx) => {
                    const isVideo = /\.(mp4|mov|webm|avi)(\?|$)/i.test(url);
                    const isPdf = /\.pdf(\?|$)/i.test(url);
                    if (isPdf) return (
                      <a key={idx} href={url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: 'var(--surface)', borderRadius: 8, textDecoration: 'none', border: '1.5px solid var(--border)', fontSize: 12, fontWeight: 600, color: 'var(--navy)' }}>📄 {t('photoGallery.pdfBadge')}</a>
                    );
                    return isVideo ? (
                      <video key={idx} src={url} controls style={{ width: 90, height: 90, objectFit: 'cover', borderRadius: 8, background: '#000' }} />
                    ) : (
                      <ThumbImg key={idx} src={n.thumb_urls?.[idx]} fallback={url} alt={t('pinnedNote.photoAlt')} onClick={() => setLightbox({ urls: n.photo_urls, index: idx, noteId: null })}
                        style={{ width: 90, height: 90, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in' }} />
                    );
                  })}
                </div>
              ) : n.photo_url && (() => {
                const isVideo = /\.(mp4|mov|webm|avi)(\?|$)/i.test(n.photo_url);
                const isPdf = /\.pdf(\?|$)/i.test(n.photo_url);
                if (isPdf) return (
                  <a href={n.photo_url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: 'var(--surface)', borderRadius: 8, textDecoration: 'none', border: '1.5px solid var(--border)', fontSize: 12, fontWeight: 600, color: 'var(--navy)', width: 'fit-content' }}>📄 {t('photoGallery.viewPdf')}</a>
                );
                return isVideo ? (
                  <video src={n.photo_url} controls style={{ maxWidth: 260, maxHeight: 160, borderRadius: 8, background: '#000' }} />
                ) : (
                  <ThumbImg src={n.thumb_url} fallback={n.photo_url} alt={t('pinnedNote.photoAlt')} onClick={() => setLightbox({ urls: [n.photo_url], index: 0, noteId: null })}
                    style={{ maxWidth: 260, maxHeight: 160, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in' }} />
                );
              })()}
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', borderBottom: '1.5px solid var(--border)', marginBottom: 20, background: 'var(--surface)', borderRadius: '12px 12px 0 0', padding: '0 8px' }}>
        <button style={tabStyle('info')} onClick={() => setTab('info')}>📋 {t('tabs.info')}</button>
        <button style={tabStyle('notes')} onClick={() => setTab('notes')}>
          📸 {t('tabs.notes')} {notesList.length > 0 && <span style={{ background: 'var(--amber)', color: 'var(--navy)', borderRadius: 20, padding: '1px 7px', fontSize: 11, marginLeft: 6 }}>{notesList.length}</span>}
        </button>
        <button style={tabStyle('checklist')} onClick={() => setTab('checklist')}>
          ✅ {t('tabs.checklist')} {realCount > 0 && <span style={{ background: progress === 100 ? 'var(--ok-tint)' : 'var(--bg)', color: progress === 100 ? 'var(--ok)' : 'var(--muted)', borderRadius: 20, padding: '1px 7px', fontSize: 11, marginLeft: 6 }}>{completedCount}/{realCount}</span>}
        </button>
        <button style={tabStyle('reports')} onClick={() => setTab('reports')}>
          📄 {t('tabs.reports')} {reportsList.length > 0 && <span style={{ background: 'var(--amber)', color: 'var(--navy)', borderRadius: 20, padding: '1px 7px', fontSize: 11, marginLeft: 6 }}>{reportsList.length}</span>}
        </button>
        <button style={tabStyle('rentabilidad')} onClick={() => setTab('rentabilidad')}>
          💰 {t('tabs.rentabilidad')} {profitability.margenPct != null && profitability.margenPct < MARGIN_ALERT_THRESHOLD && (
            <span style={{ background: 'var(--danger-tint)', color: 'var(--warn)', borderRadius: 20, padding: '1px 7px', fontSize: 11, marginLeft: 6 }}>⚠</span>
          )}
        </button>
      </div>

      {/* ─── INFO TAB ─── */}
      {tab === 'info' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: 20 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('info.client.title')}</p>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <a href={`/clientes/${job.client_id}`} style={{ color: 'var(--amber)', fontSize: 13, fontWeight: 600 }}>{t('info.client.viewClient')} →</a>
                  {!editingClient && (
                    <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setEditingClient(true)}>✏️ {t('common.edit')}</button>
                  )}
                </div>
              </div>
              {editingClient ? (
                <div>
                  <input list="job-client-picker-datalist" value={clientPickerSearch} onChange={e => setClientPickerSearch(e.target.value)}
                    placeholder={t('info.client.searchPlaceholder')} style={{ marginBottom: 8 }} />
                  <datalist id="job-client-picker-datalist">
                    {allClients.map(c => <option key={c.id} value={`${c.name}${c.client_type === 'b2b' ? ' (B2B)' : ''}`} />)}
                  </datalist>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-primary" style={{ fontSize: 13, padding: '6px 14px' }} disabled={savingClient} onClick={() => {
                      const match = allClients.find(c => `${c.name}${c.client_type === 'b2b' ? ' (B2B)' : ''}` === clientPickerSearch);
                      saveClientChange(match?.id);
                    }}>{savingClient ? t('common.saving') : t('common.save')}</button>
                    <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 14px' }} onClick={() => { setEditingClient(false); setClientPickerSearch(''); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}><ClientLink clientId={job.client_id} name={job.clients?.name} /></div>
                  <span className={`badge ${job.clients?.client_type === 'b2b' ? 'badge-blue' : 'badge-gray'}`} style={{ marginBottom: 12, display: 'inline-block' }}>
                    {job.clients?.client_type === 'b2b' ? 'B2B' : t('info.client.finalConsumer')}
                  </span>
                  {(job.clients?.phone || job.clients?.email) && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                      {job.clients?.phone && <a href={`tel:${job.clients.phone}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', background: 'var(--ok-tint)', color: 'var(--ok)', borderRadius: 8, fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>📞 {job.clients.phone}</a>}
                      {job.clients?.email && <a href={`mailto:${job.clients.email}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', background: 'var(--info-tint)', color: 'var(--info)', borderRadius: 8, fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>✉️ {job.clients.email}</a>}
                    </div>
                  )}
                </>
              )}
              {job.clients?.company && (
                <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                  <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 8 }}>{t('info.client.billTo')}</p>
                  <div style={{ display: 'flex', gap: 14 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                      <input type="radio" name="bill_to" checked={billTo === 'person'} onChange={() => updateBillTo('person')} />
                      {job.clients.name}
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                      <input type="radio" name="bill_to" checked={billTo === 'company'} onChange={() => updateBillTo('company')} />
                      {job.clients.company}
                    </label>
                  </div>
                </div>
              )}

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 14 }}>👤 {t('info.contacts.title')}</p>
              {assignedContacts.length === 0 ? (
                <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 12 }}>{t('info.contacts.none')}</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                  {assignedContacts.map(c => (
                    <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: c.id === editingContactId ? 'var(--amber-tint)' : 'var(--surface-2)', borderRadius: 8 }}>
                      <div>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</span>
                        {c.cargo && <span style={{ fontSize: 13, color: 'var(--muted)' }}> — {c.cargo}</span>}
                        {(c.phone || c.email) && (
                          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{[c.phone, c.email].filter(Boolean).join(' · ')}</div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        <button onClick={() => editContact(c.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13 }}>✏️ {t('common.edit')}</button>
                        <button onClick={() => removeContact(c.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--warn)', fontSize: 14 }}>✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {editingContactId && (
                <p style={{ fontSize: 12.5, color: 'var(--amber)', fontWeight: 600, marginBottom: 10 }}>{t('info.contacts.editingHint')}</p>
              )}
              {clientContacts.length > 0 && (
                <div className="form-group" style={{ marginBottom: 10 }}>
                  <label>{t('info.contacts.selectExisting')}</label>
                  <select value={contactDraft.contact_id} onChange={e => pickExistingContact(e.target.value)}>
                    <option value="">{t('info.contacts.selectPlaceholder')}</option>
                    {clientContacts.map(c => <option key={c.id} value={c.id}>{contactLabel(c)}</option>)}
                  </select>
                </div>
              )}
              <div className="form-group" style={{ marginBottom: 10 }}>
                <label>{t('common.name')}</label>
                <input value={contactDraft.name} onChange={e => setContactDraft(d => ({ ...d, name: e.target.value }))} placeholder={t('info.contacts.namePlaceholder')} />
              </div>
              <div className="form-group" style={{ marginBottom: 10 }}>
                <label>{t('common.phone')}</label>
                <input value={contactDraft.phone} onChange={e => setContactDraft(d => ({ ...d, phone: e.target.value }))} placeholder="787-000-0000" />
              </div>
              <div className="form-group" style={{ marginBottom: 10 }}>
                <label>{t('common.email')}</label>
                <input type="email" value={contactDraft.email} onChange={e => setContactDraft(d => ({ ...d, email: e.target.value }))} placeholder="contacto@email.com" />
              </div>
              <div className="form-group" style={{ marginBottom: 10 }}>
                <label>{t('info.contacts.role')}</label>
                <input value={contactDraft.cargo} onChange={e => setContactDraft(d => ({ ...d, cargo: e.target.value }))} placeholder={t('info.contacts.rolePlaceholder')} />
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="btn btn-primary" onClick={addContact} disabled={!contactDraft.name.trim() || savingContact}>
                  {savingContact ? t('common.saving') : editingContactId ? `💾 ${t('info.contacts.saveChanges')}` : `+ ${t('info.contacts.addContact')}`}
                </button>
                {editingContactId && <button className="btn btn-ghost" onClick={cancelEditContact}>{t('common.cancel')}</button>}
              </div>
            </div>

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>📍 {t('info.property.title')}</p>
                {!editingProperty && (
                  <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => {
                    setPropertyForm({ property_id: job.property_id ?? '', property_name: job.property_name ?? '', street: job.street ?? '', city: job.city ?? '', state: job.state ?? 'PR', zip: job.zip ?? '' });
                    setPropertySearch('');
                    setShowNewProperty(false);
                    setEditingProperty(true);
                  }}>✏️ {t('common.edit')}</button>
                )}
              </div>
              {editingProperty ? (
                <div>
                  {clientProperties.length > 0 && !showNewProperty && (
                    <div className="form-group" style={{ marginBottom: 10 }}>
                      <label>{t('info.property.clientProperty')}</label>
                      {propertyForm.property_id ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'var(--surface-2)' }}>
                          <span style={{ flex: 1, fontWeight: 600 }}>{propertyLabel(clientProperties.find(p => p.id === propertyForm.property_id) ?? { name: propertyForm.property_name })}</span>
                          <button type="button" onClick={() => { setPropertyForm(f => ({ ...f, property_id: '' })); setPropertySearch(''); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, fontWeight: 700 }}>{t('info.property.change')}</button>
                        </div>
                      ) : (
                        <>
                          <input list="job-property-datalist" value={propertySearch} onChange={e => handlePropertySearchChange(e.target.value)} placeholder={t('info.property.searchPlaceholder')} />
                          <datalist id="job-property-datalist">
                            {clientProperties.map(p => <option key={p.id} value={propertyLabel(p)} />)}
                          </datalist>
                          <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px', marginTop: 8 }} onClick={() => setShowNewProperty(true)}>+ {t('info.property.addNew')}</button>
                        </>
                      )}
                    </div>
                  )}
                  {(clientProperties.length === 0 || showNewProperty || propertyForm.property_id) && (
                    <>
                      {clientProperties.length > 0 && showNewProperty && (
                        <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px', marginBottom: 12 }} onClick={() => setShowNewProperty(false)}>‹ {t('info.property.useExisting')}</button>
                      )}
                      <div className="form-group" style={{ marginBottom: 10 }}>
                        <label>{t('info.property.propertyName')}</label>
                        <input value={propertyForm.property_name} onChange={e => setPropertyForm(f => ({ ...f, property_name: e.target.value }))} placeholder={t('info.property.propertyNamePlaceholder')} />
                      </div>
                      <div className="form-group" style={{ marginBottom: 10 }}>
                        <label>{t('info.property.streetLabel')}</label>
                        <input value={propertyForm.street} onChange={e => setPropertyForm(f => ({ ...f, street: e.target.value }))} placeholder={t('info.property.streetPlaceholder')} />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 80px', gap: 10, marginBottom: 10 }}>
                        <div className="form-group">
                          <label>{t('info.property.city')}</label>
                          <input value={propertyForm.city} onChange={e => setPropertyForm(f => ({ ...f, city: e.target.value }))} placeholder="San Juan" />
                        </div>
                        <div className="form-group">
                          <label>{t('info.property.state')}</label>
                          <input value={propertyForm.state} onChange={e => setPropertyForm(f => ({ ...f, state: e.target.value }))} placeholder="PR" />
                        </div>
                        <div className="form-group">
                          <label>{t('info.property.zip')}</label>
                          <input value={propertyForm.zip} onChange={e => setPropertyForm(f => ({ ...f, zip: e.target.value }))} placeholder="00901" />
                        </div>
                      </div>
                    </>
                  )}
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn btn-primary" onClick={saveProperty} disabled={savingProperty}>{savingProperty ? t('common.saving') : `💾 ${t('common.save')}`}</button>
                    <button className="btn btn-ghost" onClick={() => { setEditingProperty(false); setShowNewProperty(false); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              ) : (job.street || job.city || job.property_name) ? (
                <div>
                  {job.property_name && <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>{job.property_name}</div>}
                  {/* A pasted Maps URL is one long unbroken string: showing it raw stretches
                      the page sideways and pushes the status/delete controls off-screen.
                      The "open location" button below already links to it. */}
                  {job.street && !isMapsUrl(job.street) && <div style={{ fontSize: 14, color: 'var(--muted)', overflowWrap: 'anywhere' }}>{job.street}</div>}
                  {job.city && <div style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 10 }}>{job.city}{job.state ? `, ${job.state}` : ''}{job.zip ? ` ${job.zip}` : ''}</div>}
                  {(job.street || job.city) && (() => {
                    const links = buildMapsLinks(job.street, job.city, job.state, job.zip);
                    if (links.direct) {
                      return (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <a href={links.direct} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: '#4285F4', color: '#fff', borderRadius: 8, fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>🗺️ {t('info.property.openLocation')}</a>
                        </div>
                      );
                    }
                    return (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <a href={links.google} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: '#4285F4', color: '#fff', borderRadius: 8, fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>🗺️ Google Maps</a>
                        <a href={links.apple} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: '#000', color: '#fff', borderRadius: 8, fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>🍎 Apple Maps</a>
                        <a href={links.waze} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: '#33CCFF', color: '#fff', borderRadius: 8, fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>🚗 Waze</a>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('info.property.none')}</p>
              )}
            </div>
            </div>

            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('info.details.title')}</p>
                <div style={{ display: 'flex', border: '1.5px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                  {!editingDetails && (
                    <button style={{ fontSize: 12, padding: '5px 10px', background: 'none', border: 'none', borderRight: '1.5px solid var(--border)', cursor: 'pointer', color: 'var(--navy)', fontWeight: 600 }} onClick={() => setEditingDetails(true)}>✏️ {t('info.details.editTitleDesc')}</button>
                  )}
                  {!editingNumber && (
                    <button style={{ fontSize: 12, padding: '5px 10px', background: 'none', border: 'none', borderRight: '1.5px solid var(--border)', cursor: 'pointer', color: 'var(--navy)', fontWeight: 600 }} onClick={() => setEditingNumber(true)}>✏️ {t('info.details.editJobNumber')}</button>
                  )}
                  {!editingSchedule && (
                    <button style={{ fontSize: 12, padding: '5px 10px', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--navy)', fontWeight: 600 }} onClick={() => setEditingSchedule(true)}>✏️ {t('info.details.editDates')}</button>
                  )}
                </div>
              </div>
              {editingDetails && (
                <div style={{ marginBottom: 12, padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8 }}>
                  <div className="form-group" style={{ marginBottom: 10 }}>
                    <label>{t('info.details.jobTitle')}</label>
                    <input value={titleForm} onChange={e => setTitleForm(e.target.value)} placeholder={t('info.details.jobTitle')} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 10 }}>
                    <label>{t('info.details.description')}</label>
                    <textarea value={descForm} onChange={e => setDescForm(e.target.value)} placeholder={t('info.details.descriptionPlaceholder')} rows={3} />
                  </div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn btn-primary" onClick={saveDetails} disabled={savingDetails}>{savingDetails ? t('common.saving') : `💾 ${t('common.save')}`}</button>
                    <button className="btn btn-ghost" onClick={() => { setEditingDetails(false); setTitleForm(job.title ?? ''); setDescForm(job.description ?? ''); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              )}
              {editingNumber && (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8 }}>
                  <input value={jobNumber} onChange={e => setJobNumber(e.target.value)} placeholder="JOB-1001" style={{ flex: 1, padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'monospace' }} />
                  <button className="btn btn-primary" style={{ fontSize: 12, padding: '6px 12px' }} onClick={saveJobNumber} disabled={savingNumber}>{savingNumber ? '...' : '💾'}</button>
                  <button className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px' }} onClick={() => setEditingNumber(false)}>✕</button>
                </div>
              )}
              {job.description && <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 12 }}>{job.description}</p>}
              {editingSchedule ? (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                    <div className="form-group">
                      <label>{t('common.start')}</label>
                      <input type="datetime-local" value={schedStart} onChange={e => setSchedStart(e.target.value)} />
                    </div>
                    <div className="form-group">
                      <label>{t('common.end')}</label>
                      <input type="datetime-local" value={schedEnd} onChange={e => setSchedEnd(e.target.value)} />
                    </div>
                  </div>
                  {scheduleError && <p style={{ color: 'var(--warn)', fontSize: 13, marginBottom: 10 }}>⚠️ {scheduleError}</p>}
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn btn-primary" onClick={saveSchedule} disabled={savingSchedule}>
                      {savingSchedule ? t('common.saving') : `💾 ${t('common.save')}`}
                    </button>
                    <button className="btn btn-ghost" onClick={() => { setEditingSchedule(false); setScheduleError(''); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {job.scheduled_start && (
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>{t('common.start')}</div>
                        <div style={{ fontSize: 14 }}>{new Date(scheduleWindow.start).toLocaleString(dateLocale, { timeZone: 'America/Puerto_Rico', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                      </div>
                    )}
                    {job.scheduled_end && (
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>{t('common.end')}</div>
                        <div style={{ fontSize: 14 }}>{new Date(scheduleWindow.end).toLocaleString(dateLocale, { timeZone: 'America/Puerto_Rico', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                      </div>
                    )}
                    {!job.scheduled_start && !job.scheduled_end && (
                      <p style={{ color: 'var(--muted)', fontSize: 13, gridColumn: '1/-1' }}>{t('info.details.noScheduledDate')}</p>
                    )}
                  </div>
                  {job.scheduled_start && job.scheduled_end && (
                    computeHours(job.scheduled_start, job.scheduled_end).invalid ? (
                      <div style={{ marginTop: 10, display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--warn-tint, #fef2f2)', borderRadius: 8, padding: '6px 12px' }}>
                        <span style={{ fontSize: 13 }}>⚠️</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--warn)' }}>{t('info.details.endBeforeStartWarning')}</span>
                      </div>
                    ) : (
                      <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--bg)', borderRadius: 8, padding: '6px 12px' }}>
                          <span style={{ fontSize: 13 }}>{scheduleDays.length > 0 ? '🗓️' : '⏱'}</span>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{formatHours(primaryScheduleHours)} {scheduleDays.length > 0 ? t('info.details.firstVisit') : t('info.details.ofWork')}</span>
                        </div>
                        {scheduleDays.length > 0 && (
                          <>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--bg)', borderRadius: 8, padding: '6px 12px' }}>
                              <span style={{ fontSize: 13 }}>⏱</span>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{t('info.details.totalHours', { hours: formatHours(grandTotalHours) })}</span>
                            </div>
                            {additionalDaysCount > 0 && (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--bg)', borderRadius: 8, padding: '6px 12px' }}>
                                <span style={{ fontSize: 13 }}>📅</span>
                                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{t('info.details.additionalDays', { count: additionalDaysCount })}</span>
                              </div>
                            )}
                            {totalDaysCount > 0 && (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--bg)', borderRadius: 8, padding: '6px 12px' }}>
                                <span style={{ fontSize: 13 }}>📆</span>
                                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{t('info.details.totalDays', { count: totalDaysCount })}</span>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )
                  )}
                </div>
              )}
              {job.notes && (
                <div style={{ marginTop: 12, padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8, fontSize: 13, color: 'var(--muted)' }}>
                  <strong style={{ color: 'var(--navy)' }}>{t('info.details.notesLabel')}:</strong> {job.notes}
                </div>
              )}
            </div>

            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('scheduleDays.title')}</p>
              </div>

              {scheduleDays.length === 0 && !addingDay && (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('scheduleDays.emptyHint')}</p>
              )}

              {scheduleDays.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: addingDay ? 14 : 0 }}>
                  {scheduleDayGroups.map(group => (
                    <div key={group.key}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
                          {formatDatePR(group.entries[0].scheduled_start, { weekday: 'short', month: 'short', day: 'numeric' })}
                        </div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>{t('scheduleDays.groupTotal', { hours: formatHours(group.totalHours) })}</div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {group.entries.map(d => (
                          editingDayId === d.id ? (
                            <div key={d.id} style={{ padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8 }}>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 10 }}>
                                <div className="form-group">
                                  <label>{t('common.start')}</label>
                                  <input type="datetime-local" value={editDayForm.start} onChange={e => setEditDayForm(f => ({ ...f, start: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                  <label>{t('common.end')}</label>
                                  <input type="datetime-local" value={editDayForm.end} onChange={e => setEditDayForm(f => ({ ...f, end: e.target.value }))} />
                                </div>
                              </div>
                              <div className="form-group" style={{ marginBottom: 12 }}>
                                <label>{t('scheduleDays.techniciansMultiHint')}</label>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                  {(() => {
                                    const taken = techsAlreadyOnDay(d.id, editDayForm.start);
                                    return technicians.map(tech => {
                                      const already = taken.has(tech.id);
                                      const checked = !already && editDayForm.technician_ids.includes(tech.id);
                                      return (
                                        <label key={tech.id} className={already ? undefined : 'hover-lift'} title={already ? t('scheduleDays.alreadyOnDay') : undefined}
                                          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: checked ? 'var(--navy-fill)' : 'var(--surface)', color: checked ? '#fff' : 'var(--navy)', border: '1.5px solid var(--border)', borderRadius: 20, fontSize: 13, cursor: already ? 'not-allowed' : 'pointer', userSelect: 'none', opacity: already ? 0.55 : 1 }}>
                                          <input type="checkbox" checked={checked} disabled={already} onChange={() => toggleEditDayTechnician(tech.id)} style={{ margin: 0 }} />
                                          {tech.name}
                                          {already && <span style={{ fontSize: 11, color: 'var(--muted)' }}>· {t('scheduleDays.alreadyOnDay')}</span>}
                                        </label>
                                      );
                                    });
                                  })()}
                                  {technicians.length === 0 && <p style={{ color: 'var(--muted)', fontSize: 12 }}>{t('scheduleDays.noTechnicians')}</p>}
                                </div>
                              </div>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                                <div className="form-group">
                                  <label>{t('common.lunch')}</label>
                                  <select value={editDayForm.lunch_minutes} onChange={e => setEditDayForm(f => ({ ...f, lunch_minutes: parseInt(e.target.value) }))}>
                                    <option value={0}>{t('common.noLunch')}</option>
                                    <option value={30}>30 min</option>
                                    <option value={45}>45 min</option>
                                    <option value={60}>60 min</option>
                                  </select>
                                </div>
                              </div>
                              {editDayError && <p style={{ color: 'var(--warn)', fontSize: 13, marginBottom: 10 }}>⚠️ {editDayError}</p>}
                              <div style={{ display: 'flex', gap: 10 }}>
                                <button className="btn btn-primary" onClick={() => saveEditDay(d.id)} disabled={savingEditDay || !editDayForm.start}>{savingEditDay ? t('common.saving') : `💾 ${t('common.save')}`}</button>
                                <button className="btn btn-ghost" onClick={cancelEditDay}>{t('common.cancel')}</button>
                              </div>
                            </div>
                          ) : (
                            <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8 }}>
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 600 }}>
                                  {formatDateTimePR(d.scheduled_start, { hour: '2-digit', minute: '2-digit' })}
                                  {d.scheduled_end && ` – ${formatDateTimePR(d.scheduled_end, { hour: '2-digit', minute: '2-digit' })}`}
                                  {d.scheduled_end && (
                                    computeHours(d.scheduled_start, d.scheduled_end, d.lunch_minutes).invalid
                                      ? <span style={{ color: 'var(--warn)', fontWeight: 700 }} title={t('scheduleDays.invalidRangeTitle')}> (⚠️ {t('scheduleDays.reviewShort')})</span>
                                      : <span style={{ color: 'var(--muted)', fontWeight: 500 }}> ({formatHours(hoursBetween(d.scheduled_start, d.scheduled_end, d.lunch_minutes))})</span>
                                  )}
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{d.technicians?.name ?? t('common.unassigned')}</div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <select value={d.lunch_minutes ?? 0} onChange={e => updateDayLunch(d.id, parseInt(e.target.value))}
                                  style={{ fontSize: 12, padding: '4px 6px', border: '1.5px solid var(--border)', borderRadius: 6, color: 'var(--muted)' }}>
                                  <option value={0}>🍽️ {t('common.noLunch')}</option>
                                  <option value={30}>🍽️ 30 min</option>
                                  <option value={45}>🍽️ 45 min</option>
                                  <option value={60}>🍽️ 60 min</option>
                                </select>
                                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 8px' }} onClick={() => startEditDay(d)}>✏️</button>
                                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 8px', color: 'var(--warn)' }} onClick={() => removeScheduleDay(d.id)}>🗑</button>
                              </div>
                            </div>
                          )
                        ))}
                      </div>
                    </div>
                  ))}
                  {hoursByTechForDays.length > 1 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                      {hoursByTechForDays.map(([name, hours]) => (
                        <div key={name} style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', background: 'var(--bg)', borderRadius: 8, padding: '4px 10px' }}>
                          {name}: {formatHours(hours)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {!addingDay && (
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px', marginTop: scheduleDays.length > 0 ? 14 : 0 }} onClick={() => setAddingDay(true)}>+ {t('scheduleDays.addDay')}</button>
              )}

              {addingDay && (
                <div style={{ padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 10 }}>
                    <div className="form-group">
                      <label>{t('common.start')}</label>
                      <input type="datetime-local" value={newDay.start} onChange={e => setNewDay(d => ({ ...d, start: e.target.value }))} />
                    </div>
                    <div className="form-group">
                      <label>{t('common.end')}</label>
                      <input type="datetime-local" value={newDay.end} onChange={e => setNewDay(d => ({ ...d, end: e.target.value }))} />
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 12 }}>
                    <label>{t('common.lunch')}</label>
                    <select value={newDay.lunch_minutes} onChange={e => setNewDay(d => ({ ...d, lunch_minutes: parseInt(e.target.value) }))}>
                      <option value={0}>{t('common.noLunch')}</option>
                      <option value={30}>30 min</option>
                      <option value={45}>45 min</option>
                      <option value={60}>60 min</option>
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom: 12 }}>
                    <label>{t('scheduleDays.techniciansMultiHint')}</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {technicians.map(tech => {
                        const checked = newDay.technician_ids.includes(tech.id);
                        return (
                          <label key={tech.id} className="hover-lift" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: checked ? 'var(--navy-fill)' : 'var(--surface)', color: checked ? '#fff' : 'var(--navy)', border: '1.5px solid var(--border)', borderRadius: 20, fontSize: 13, cursor: 'pointer', userSelect: 'none' }}>
                            <input type="checkbox" checked={checked} onChange={() => toggleNewDayTechnician(tech.id)} style={{ margin: 0 }} />
                            {tech.name}
                          </label>
                        );
                      })}
                      {technicians.length === 0 && <p style={{ color: 'var(--muted)', fontSize: 12 }}>{t('scheduleDays.noTechnicians')}</p>}
                    </div>
                  </div>
                  {newDayError && <p style={{ color: 'var(--warn)', fontSize: 13, marginBottom: 10 }}>⚠️ {newDayError}</p>}
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn btn-primary" onClick={addScheduleDay} disabled={savingDay || !newDay.start}>{savingDay ? t('common.saving') : `💾 ${t('common.save')}`}</button>
                    <button className="btn btn-ghost" onClick={() => { setAddingDay(false); setNewDayError(''); setNewDay({ start: '', end: '', technician_ids: [], lunch_minutes: 0 }); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              )}
            </div>

            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('lineItems.title')}</p>
                <div style={{ position: 'relative' }}>
                  <button onClick={() => setShowLineMenu(o => !o)}
                    style={{ background: 'none', border: '1.5px solid var(--border)', borderRadius: 8, cursor: 'pointer', color: 'var(--navy)', fontSize: 18, lineHeight: 1, padding: '4px 10px' }}>⋯</button>
                  {showLineMenu && (
                    <>
                      <div style={{ position: 'fixed', inset: 0, zIndex: 98 }} onClick={() => setShowLineMenu(false)} />
                      <div style={{ position: 'absolute', right: 0, top: 34, background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid var(--border)', zIndex: 99, minWidth: 200, overflow: 'hidden' }}>
                        <button onClick={() => { exportPurchaseListCSV(lineItems, job.job_number, tPurchaseListCsv); setShowLineMenu(false); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>📦 {t('lineItems.purchaseList')}</button>
                        <button disabled={generatingPO} onClick={() => { generarOrdenCompra(); setShowLineMenu(false); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>{generatingPO ? `⏳ ${t('lineItems.generatingPO')}` : `🛒 ${t('lineItems.generatePO')}`}</button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {displayAreas.map((area, areaIndex) => {
                const areaLineTotal = area.items.reduce((s, it) => s + itemLineTotal(it) + (it.children ?? []).reduce((cs, c) => cs + itemLineTotal(c), 0), 0);
                return (
                  <div key={area.name}
                    onDragOver={e => { if (dragLineItem) e.preventDefault(); }}
                    onDrop={e => { e.preventDefault(); if (dragLineItem) { moveLineItemToArea(dragLineItem, area.name); setDragLineItem(null); } }}
                    style={{ background: 'var(--surface-2)', border: dragLineItem ? '1px dashed var(--border-strong)' : '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 10 }}>
                      {renamingArea === area.name ? (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flex: 1 }}>
                          <input autoFocus value={renameDraft} onChange={e => setRenameDraft(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') commitRenameArea(area); if (e.key === 'Escape') setRenamingArea(null); }}
                            style={{ fontWeight: 700, fontSize: 13, flex: 1 }} />
                          <button type="button" onClick={() => commitRenameArea(area)} className="btn btn-primary" style={{ padding: '4px 8px', fontSize: 11 }}>✓</button>
                          <button type="button" onClick={() => setRenamingArea(null)} className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }}>✕</button>
                        </div>
                      ) : (
                        <>
                          <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', margin: 0 }}>{area.name}</p>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--muted)' }}>{t('lineItems.areaTotal', { area: area.name, total: fmt(areaLineTotal) })}</span>
                            <div style={{ position: 'relative' }}>
                              <button type="button" onClick={() => setAreaMenuOpen(o => o === area.name ? null : area.name)}
                                style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 16, padding: '2px 6px' }}>⋮</button>
                              {areaMenuOpen === area.name && (
                                <>
                                  <div style={{ position: 'fixed', inset: 0, zIndex: 19 }} onClick={() => setAreaMenuOpen(null)} />
                                  <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 20, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: 4, minWidth: 170, whiteSpace: 'nowrap' }}>
                                    <button type="button" onClick={() => { startRenameArea(area); setAreaMenuOpen(null); }}
                                      style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '8px 10px', fontSize: 12.5, cursor: 'pointer', borderRadius: 6, color: 'var(--navy)' }}>
                                      ✏️ {t('lineItems.renameArea')}
                                    </button>
                                    {area.items.length === 0 && (
                                      <button type="button" disabled={displayAreas.length <= 1}
                                        onClick={() => { removeExtraArea(area.name); setAreaMenuOpen(null); }}
                                        style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '8px 10px', fontSize: 12.5, cursor: displayAreas.length <= 1 ? 'default' : 'pointer', borderRadius: 6, color: displayAreas.length <= 1 ? 'var(--muted)' : 'var(--warn)' }}>
                                        🗑 {t('lineItems.deleteArea')}
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    <div style={{ marginBottom: 10 }}>
                      <LineItemPicker catalogOptions={catalogItems} onSelect={item => addLineItemFromCatalog(item, area.name)} placeholder={t('lineItems.catalogSearchPlaceholder')} />
                    </div>

                    {area.items.length === 0 && addingLineFor !== area.name && (
                      <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 8 }}>{t('lineItems.noLinesInArea')}</p>
                    )}

                    {area.items.map(it => (
                      editingLineId === it.id ? (
                        <LineItemRow
                          key={it.id}
                          type={editLineForm.type}
                          onTypeChange={v => setEditLineForm(f => ({ ...f, type: v, tax_category: v === 'fee' ? (f.tax_category || 'labor') : v }))}
                          title={editLineForm.title}
                          onTitleChange={value => {
                            const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
                            if (match) { setEditLineForm(f => ({ ...f, type: match.type, tax_category: match.tax_category, title: match.name || match.item_code, description: f.description || match.description, unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '' })); applyEditLineCatalogPhoto(match); }
                            else setEditLineForm(f => ({ ...f, title: value }));
                          }}
                          description={editLineForm.description}
                          onDescriptionChange={value => {
                            const match = catalogItems.find(c => `${c.item_code} — ${c.description}` === value);
                            if (match) { setEditLineForm(f => ({ ...f, type: match.type, tax_category: match.tax_category, description: match.description, unit_price: match.price ?? '', msrp: match.msrp ?? '', supplier_price: match.supplier_price ?? '', title: f.title || match.name || '' })); applyEditLineCatalogPhoto(match); }
                            else setEditLineForm(f => ({ ...f, description: value }));
                          }}
                          note={editLineForm.note}
                          onNoteChange={v => setEditLineForm(f => ({ ...f, note: v }))}
                          catalogOptions={catalogItems.filter(c => c.type === editLineForm.type)}
                          datalistId="job-catalog-edit"
                          quantity={editLineForm.quantity}
                          onQuantityChange={v => setEditLineForm(f => ({ ...f, quantity: v }))}
                          msrp={editLineForm.msrp}
                          onMsrpChange={v => setEditLineForm(f => ({ ...f, msrp: v }))}
                          unitPrice={editLineForm.unit_price}
                          onUnitPriceChange={v => setEditLineForm(f => ({ ...f, unit_price: v }))}
                          supplierPrice={editLineForm.supplier_price}
                          onSupplierPriceChange={v => setEditLineForm(f => ({ ...f, supplier_price: v }))}
                          exempt={editLineForm.exempt}
                          onExemptChange={v => setEditLineForm(f => ({ ...f, exempt: v }))}
                          vendor={editLineForm.vendor}
                          onVendorChange={v => setEditLineForm(f => ({ ...f, vendor: v }))}
                          vendorOptions={vendorOptions}
                          warrantyExpiresAt={editLineForm.warranty_expires_at}
                          onWarrantyExpiresAtChange={v => setEditLineForm(f => ({ ...f, warranty_expires_at: v }))}
                          photoUrl={editLineForm.photoPreview}
                          onPhotoSelect={handleEditLinePhoto}
                          fmt={fmt}
                          actions={
                            <>
                              <button onClick={() => saveEditLine(it.id)} disabled={savingLine} className="btn btn-primary" style={{ padding: '4px 8px', fontSize: 11 }}>💾</button>
                              <button onClick={() => setEditingLineId(null)} className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }}>✕</button>
                            </>
                          }
                        />
                      ) : (
                        <div key={it.id}>
                          <LineItemRow
                            viewMode
                            type={it.type}
                            title={it.title}
                            description={it.description}
                            note={it.note}
                            quantity={it.quantity}
                            msrp={it.msrp}
                            unitPrice={it.unit_price}
                            supplierPrice={it.supplier_price}
                            exempt={!!it.exempt_reason}
                            warrantyExpiresAt={it.warranty_expires_at}
                            photoUrl={it.photo_signed_url}
                            fmt={fmt}
                            actions={
                              <>
                                <span
                                  draggable
                                  onDragStart={() => setDragLineItem(it)}
                                  onDragEnd={() => setDragLineItem(null)}
                                  title={t('lineItems.dragToMoveArea')}
                                  style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 15, padding: '0 4px', userSelect: 'none' }}
                                >⠿</span>
                                <button onClick={() => startEditLine(it)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, padding: '2px 6px' }}>✏️</button>
                                <button onClick={() => deleteLineItem(it.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 14, padding: '2px 6px' }}>×</button>
                              </>
                            }
                          />
                          {(it.children ?? []).map(child => (
                            editingLineId === child.id ? (
                              <LineItemRow
                                key={child.id}
                                isAccessory
                                showPricing={it.combine_price === false}
                                description={editLineForm.description}
                                onDescriptionChange={v => setEditLineForm(f => ({ ...f, description: v }))}
                                note={editLineForm.note}
                                onNoteChange={v => setEditLineForm(f => ({ ...f, note: v }))}
                                catalogOptions={catalogItems}
                                datalistId={`job-catalog-child-edit`}
                                quantity={editLineForm.quantity}
                                onQuantityChange={v => setEditLineForm(f => ({ ...f, quantity: v }))}
                                msrp={editLineForm.msrp}
                                onMsrpChange={v => setEditLineForm(f => ({ ...f, msrp: v }))}
                                unitPrice={editLineForm.unit_price}
                                onUnitPriceChange={v => setEditLineForm(f => ({ ...f, unit_price: v }))}
                                supplierPrice={editLineForm.supplier_price}
                                onSupplierPriceChange={v => setEditLineForm(f => ({ ...f, supplier_price: v }))}
                                photoUrl={editLineForm.photoPreview}
                                onPhotoSelect={handleEditLinePhoto}
                                fmt={fmt}
                                actions={
                                  <>
                                    <button onClick={() => saveEditLine(child.id)} disabled={savingLine} className="btn btn-primary" style={{ padding: '4px 8px', fontSize: 11 }}>💾</button>
                                    <button onClick={() => setEditingLineId(null)} className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }}>✕</button>
                                  </>
                                }
                              />
                            ) : (
                              <LineItemRow
                                key={child.id}
                                isAccessory
                                viewMode
                                showPricing={it.combine_price === false}
                                description={child.description}
                                note={child.note}
                                quantity={child.quantity}
                                msrp={child.msrp}
                                unitPrice={child.unit_price}
                                supplierPrice={child.supplier_price}
                                photoUrl={child.photo_signed_url}
                                fmt={fmt}
                                actions={
                                  <>
                                    <button onClick={() => startEditLine(child)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 13 }}>✏️</button>
                                    <button onClick={() => deleteLineItem(child.id)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 15 }}>×</button>
                                  </>
                                }
                              />
                            )
                          ))}
                          {addingAccessoryFor === it.id && (
                            <LineItemRow
                              isAccessory
                              showPricing={it.combine_price === false}
                              description={newLine.description}
                              onDescriptionChange={v => setNewLine(l => ({ ...l, description: v }))}
                              note={newLine.note}
                              onNoteChange={v => setNewLine(l => ({ ...l, note: v }))}
                              catalogOptions={catalogItems}
                              datalistId="job-catalog-accessory-new"
                              quantity={newLine.quantity}
                              onQuantityChange={v => setNewLine(l => ({ ...l, quantity: v }))}
                              msrp={newLine.msrp}
                              onMsrpChange={v => setNewLine(l => ({ ...l, msrp: v }))}
                              unitPrice={newLine.unit_price}
                              onUnitPriceChange={v => setNewLine(l => ({ ...l, unit_price: v }))}
                              supplierPrice={newLine.supplier_price}
                              onSupplierPriceChange={v => setNewLine(l => ({ ...l, supplier_price: v }))}
                              photoUrl={newLine.photoPreview}
                              onPhotoSelect={handleNewLinePhoto}
                              fmt={fmt}
                              actions={
                                <>
                                  <button onClick={() => addAccessoryLine(it)} disabled={savingLine} style={{ background: 'var(--navy-fill)', color: '#fff', border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
                                    {savingLine ? '...' : '✓'}
                                  </button>
                                  <button onClick={() => setAddingAccessoryFor(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 15 }}>✕</button>
                                </>
                              }
                            />
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginLeft: 32, marginBottom: 8, marginTop: -4 }}>
                            <button type="button" onClick={() => setAddingAccessoryFor(it.id)}
                              style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 11, padding: 0 }}>
                              + {t('lineItems.accessory')}
                            </button>
                            {it.children?.length > 0 && (
                              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--muted)', cursor: 'pointer' }}
                                title={t('lineItems.combinePriceHint')}>
                                <input type="checkbox" checked={it.combine_price !== false}
                                  onChange={e => toggleCombinePrice(it, e.target.checked)} />
                                {t('lineItems.combinePrice')}
                              </label>
                            )}
                          </div>
                        </div>
                      )
                    ))}

                    {addingLineFor === area.name && (
                      <LineItemRow
                        type={newLine.type}
                        onTypeChange={v => setNewLine(l => ({ ...l, type: v, tax_category: v === 'fee' ? (l.tax_category || 'labor') : v }))}
                        title={newLine.title}
                        onTitleChange={handleLineTitleSelect}
                        description={newLine.description}
                        onDescriptionChange={handleLineDescriptionSelect}
                        note={newLine.note}
                        onNoteChange={v => setNewLine(l => ({ ...l, note: v }))}
                        catalogOptions={catalogItems.filter(c => c.type === newLine.type)}
                        datalistId={`job-catalog-${areaIndex}`}
                        quantity={newLine.quantity}
                        onQuantityChange={v => setNewLine(l => ({ ...l, quantity: v }))}
                        msrp={newLine.msrp}
                        onMsrpChange={v => setNewLine(l => ({ ...l, msrp: v }))}
                        unitPrice={newLine.unit_price}
                        onUnitPriceChange={v => setNewLine(l => ({ ...l, unit_price: v }))}
                        supplierPrice={newLine.supplier_price}
                        onSupplierPriceChange={v => setNewLine(l => ({ ...l, supplier_price: v }))}
                        exempt={newLine.exempt}
                        onExemptChange={v => setNewLine(l => ({ ...l, exempt: v }))}
                        vendor={newLine.vendor}
                        onVendorChange={v => setNewLine(l => ({ ...l, vendor: v }))}
                        vendorOptions={vendorOptions}
                        warrantyExpiresAt={newLine.warranty_expires_at}
                        onWarrantyExpiresAtChange={v => setNewLine(l => ({ ...l, warranty_expires_at: v }))}
                        photoUrl={newLine.photoPreview}
                        onPhotoSelect={handleNewLinePhoto}
                        fmt={fmt}
                        actions={
                          <>
                            <button onClick={addLineItem} disabled={savingLine} style={{ background: 'var(--navy-fill)', color: '#fff', border: 'none', borderRadius: 6, padding: '6px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                              {savingLine ? '...' : '✓'}
                            </button>
                            <button onClick={() => setAddingLineFor(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 16 }}>✕</button>
                          </>
                        }
                      />
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => setAddingLineFor(area.name)}>+ {t('lineItems.addLine')}</button>
                      <button className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} onClick={() => setCableCalcTarget(area.name)}>🧮 {t('lineItems.calculateCable')}</button>
                      <button className="btn btn-ghost" style={{ fontSize: 11.5, padding: '5px 10px' }} disabled={importingPlan} onClick={() => setPlanImportTarget(area.name)}>{t('lineItems.importFromPlan')}</button>
                    </div>
                  </div>
                );
              })}
              <button className="btn btn-ghost" style={{ fontSize: 12, padding: '6px 12px' }} onClick={addExtraArea}>+ {t('lineItems.addArea')}</button>
            </div>

            <MaterialSummary items={summaryItems} docNumber={job.job_number} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card">
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 14 }}>{t('status.title')}</p>
              <select value={status} onChange={e => updateStatus(e.target.value)} style={{ width: '100%', padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit' }}>
                {translatedStatusOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>

              <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 14 }}>{t('technicians.assignedTitle')}</p>
              {assignedTechs.length === 0 ? (
                <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 12 }}>{t('technicians.none')}</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                  {assignedTechs.map(at => (
                    <div key={at.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{at.technicians?.name}</span>
                      <button onClick={() => removeTechnician(at.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--warn)', fontSize: 14 }}>✕</button>
                    </div>
                  ))}
                </div>
              )}
              {(() => {
                const available = technicians.filter(tech => !assignedTechs.some(at => at.technician_id === tech.id));
                if (available.length === 0) return null;
                return (
                  <div>
                    <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 8 }}>{t('technicians.selectHint')}</p>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                      {available.map(tech => {
                        const checked = addingTechs.includes(tech.id);
                        return (
                          <label key={tech.id} className="hover-lift" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: checked ? 'var(--navy-fill)' : 'var(--surface)', color: checked ? '#fff' : 'var(--navy)', border: '1.5px solid var(--border)', borderRadius: 20, fontSize: 13, cursor: 'pointer', userSelect: 'none' }}>
                            <input type="checkbox" checked={checked} onChange={() => toggleAddingTech(tech.id)} style={{ margin: 0 }} />
                            {tech.name}
                          </label>
                        );
                      })}
                    </div>
                    <button onClick={() => addTechnicians(addingTechs)} disabled={addingTechs.length === 0 || savingTech} className="btn btn-primary" style={{ fontSize: 13, padding: '8px 14px', width: '100%', justifyContent: 'center' }}>
                      {savingTech ? '...' : t('technicians.assignSelected', { count: addingTechs.length })}
                    </button>
                  </div>
                );
              })()}
              </div>
            </div>
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('planos.title')}</p>
                <a href={`/planos/nuevo`} style={{ color: 'var(--amber)', fontSize: 13, fontWeight: 600 }}>+ {t('planos.newPlano')}</a>
              </div>
              {planos.length === 0 ? (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('planos.none')}</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {planos.map(p => (
                    <a key={p.id} href={`/planos/${p.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8, textDecoration: 'none', color: 'inherit' }}>
                      {p.thumbUrl
                        ? <img src={p.thumbUrl} alt={p.name} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, flexShrink: 0 }} />
                        : <div style={{ width: 40, height: 40, borderRadius: 6, background: 'var(--border)', flexShrink: 0 }} />}
                      <span style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
            <div className="card">
              <TaxBreakdown
                lineas={lineItemsForTax} clientType={clientType} taxRules={taxRules} fecha={job.created_at} title={t('taxSummary.title')}
                note={clientType === 'b2b' && <div style={{ background: 'var(--info-tint)', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: 'var(--info)', fontWeight: 600 }}>{t('taxSummary.b2bNote')}</div>}
              />
            </div>
            <button className="btn btn-ghost" style={{ color: 'var(--warn)', borderColor: 'var(--warn)', width: '100%', justifyContent: 'center' }} onClick={() => setShowDelete(true)}>
              🗑 {t('info.deleteJob')}
            </button>
          </div>
        </div>
      )}

      {/* ─── NOTES & PHOTOS TAB ─── */}
      {tab === 'notes' && (
        <div style={{ maxWidth: 700 }}>
          <div className="card" style={{ marginBottom: 20 }}>
            <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 14 }}>{t('notes.addTitle')}</p>
            <form onSubmit={saveNote}>
              <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
                <input value={noteTitle} onChange={e => setNoteTitle(e.target.value)} placeholder={t('notes.titleOptional')}
                  style={{ flex: 1, padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontWeight: 600, outline: 'none' }} />
                <input type="number" value={notePhase} onChange={e => setNotePhase(e.target.value)} placeholder={t('notes.phasePlaceholder')}
                  style={{ width: 100, padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, outline: 'none' }} />
              </div>
              <div className="form-group" style={{ marginBottom: 12 }}>
                <textarea value={noteText} onChange={e => setNoteText(e.target.value)} placeholder={t('notes.writeNotePlaceholder')} rows={3}
                  style={{ width: '100%', padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical' }} />
              </div>
              {pendingPhotoPreviews.length > 0 && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                  {pendingPhotoPreviews.map((preview, idx) => (
                    <div key={idx} style={{ position: 'relative', display: 'inline-block' }}>
                      <img src={preview} alt="preview" onClick={() => setAnnotatingIdx(idx)} style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 10, cursor: 'pointer' }} />
                      <button type="button" onClick={() => setAnnotatingIdx(idx)}
                        style={{ position: 'absolute', bottom: 4, left: 4, background: 'rgba(0,0,0,0.6)', color: '#fff', border: 'none', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}>✏️ {t('notes.markPhoto')}</button>
                      {uploadingPhoto && (
                        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: 'rgba(0,0,0,0.55)', borderRadius: '0 0 10px 10px', padding: '4px 6px' }}>
                          <div style={{ background: 'rgba(255,255,255,0.3)', borderRadius: 20, height: 5, overflow: 'hidden' }}>
                            <div style={{ background: 'var(--amber)', height: '100%', width: `${uploadProgress[idx] ?? 0}%`, transition: 'width 0.2s' }} />
                          </div>
                          <div style={{ color: '#fff', fontSize: 10, fontWeight: 700, textAlign: 'center', marginTop: 2 }}>{uploadProgress[idx] ?? 0}%</div>
                        </div>
                      )}
                      {!uploadingPhoto && (
                        <button type="button" onClick={() => {
                          setPendingPhotos(prev => prev.filter((_, i) => i !== idx));
                          setPendingPhotoPreviews(prev => prev.filter((_, i) => i !== idx));
                        }}
                          style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(0,0,0,0.6)', color: '#fff', border: 'none', borderRadius: '50%', width: 24, height: 24, cursor: 'pointer', fontSize: 14 }}>×</button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {noteError && (
                <div style={{ background: 'var(--danger-tint)', border: '1px solid var(--warn)', color: 'var(--warn)', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 12 }}>
                  ⚠️ {noteError}
                </div>
              )}
              <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple onChange={handleFileSelect} style={{ display: 'none' }} />
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-ghost" onClick={() => fileRef.current?.click()}>📷 {t('notes.photo')}{pendingPhotos.length > 0 ? ` (${pendingPhotos.length})` : ''}</button>
                <button type="submit" className="btn btn-primary" disabled={savingNote || uploadingPhoto} style={{ flex: 1, justifyContent: 'center' }}>
                  {uploadingPhoto ? t('notes.uploading') : savingNote ? t('common.saving') : `💾 ${t('common.save')}`}
                </button>
              </div>
            </form>
          </div>
          <div className="card" style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>
                💸 {t('expenses.title')} {expensesList.length > 0 && <span style={{ color: 'var(--muted)', fontWeight: 600 }}>— {fmt(totalExpenses)}</span>}
              </p>
              {!addingExpense && (
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setAddingExpense(true)}>+ {t('expenses.addExpense')}</button>
              )}
            </div>

            {addingExpense && (
              <div style={{ padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8, marginBottom: expensesList.length > 0 ? 14 : 0 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                  <div className="form-group">
                    <label>{t('expenses.category')}</label>
                    <select value={newExpense.category} onChange={e => setNewExpense(f => ({ ...f, category: e.target.value }))}>
                      {translatedExpenseCategories.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label>{t('expenses.date')}</label>
                    <input type="date" value={newExpense.expense_date} onChange={e => setNewExpense(f => ({ ...f, expense_date: e.target.value }))} />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom: 10 }}>
                  <label>{t('expenses.description')}</label>
                  <input value={newExpense.description} onChange={e => setNewExpense(f => ({ ...f, description: e.target.value }))} placeholder={t('expenses.descriptionPlaceholder')} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                  <div className="form-group">
                    <label>{t('expenses.vendor')}</label>
                    <input value={newExpense.vendor} onChange={e => setNewExpense(f => ({ ...f, vendor: e.target.value }))} placeholder={t('expenses.vendorPlaceholder')} />
                  </div>
                  <div className="form-group">
                    <label>{t('expenses.amount')}</label>
                    <input type="number" step="0.01" value={newExpense.amount} onChange={e => setNewExpense(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" />
                  </div>
                </div>
                {newExpense.photoPreview && (
                  <img src={newExpense.photoPreview} alt={t('expenses.receiptAlt')} style={{ width: 100, height: 100, objectFit: 'cover', borderRadius: 8, marginBottom: 10 }} />
                )}
                <div style={{ display: 'flex', gap: 10 }}>
                  <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
                    📷 {t('expenses.receipt')}
                    <input type="file" accept="image/*" onChange={e => handleExpensePhoto(e.target.files?.[0])} style={{ display: 'none' }} />
                  </label>
                  <button className="btn btn-primary" onClick={addExpense} disabled={savingExpense || !newExpense.description.trim() || !newExpense.amount}>
                    {savingExpense ? t('common.saving') : `💾 ${t('common.save')}`}
                  </button>
                  <button className="btn btn-ghost" onClick={() => setAddingExpense(false)}>{t('common.cancel')}</button>
                </div>
              </div>
            )}

            {expensesList.length === 0 && !addingExpense ? (
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('expenses.none')}</p>
            ) : expensesList.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {expensesList.map(e => (
                  <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {e.receipt_signed_url && (
                        <img src={e.receipt_signed_url} alt={t('expenses.receiptAlt')} onClick={() => setLightbox({ urls: [e.receipt_signed_url], index: 0, noteId: null })} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in' }} />
                      )}
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{e.description}</div>
                        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {translatedExpenseCategories.find(c => c.value === e.category)?.label ?? e.category}{e.vendor ? ` · ${e.vendor}` : ''} · {e.expense_date}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ fontWeight: 700, fontSize: 14 }}>{fmt(e.amount)}</span>
                      <button onClick={() => deleteExpense(e.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 14 }}>🗑</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {sortedNotesList.length === 0 ? (
            <div className="empty"><p>{t('notes.emptyList')}</p></div>
          ) : sortedNotesList.map(n => (
            <div key={n.id} className="card" style={{ marginBottom: 12, ...(n.is_pinned ? { border: '1.5px solid var(--amber)', background: 'var(--amber-tint)' } : {}) }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: n.photo_url || n.note ? 10 : 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
                  {n.is_pinned && <span title={t('notes.pinnedTitle')}>📌</span>}
                  {n.phase_number != null && <span style={{ background: 'var(--navy-fill)', color: '#fff', borderRadius: 20, padding: '2px 9px', fontSize: 11, fontWeight: 700 }}>{t('notes.phaseLabel', { number: n.phase_number })}</span>}
                  {n.author_name && <>{n.author_name} · </>}
                  {formatDateTimePR(n.created_at, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => toggleNotePin(n.id, n.is_pinned)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: n.is_pinned ? 'var(--amber)' : 'var(--muted)', fontSize: 15 }} title={n.is_pinned ? t('notes.unpin') : t('notes.pin')}>
                    📌
                  </button>
                  {editingNoteId !== n.id && (
                    <button onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.note ?? ''); setEditingNoteTitle(n.title ?? ''); setEditingNotePhase(n.phase_number != null ? String(n.phase_number) : ''); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 15 }}>✏️</button>
                  )}
                  <button onClick={() => deleteNote(n.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 16 }}>🗑</button>
                </div>
              </div>
              {n.photo_urls && n.photo_urls.length > 1 ? (
                <div style={{ display: 'grid', gridTemplateColumns: n.photo_urls.length === 2 ? '1fr 1fr' : 'repeat(3, 1fr)', gap: 8, marginBottom: n.note ? 10 : 0 }}>
                  {n.photo_urls.map((url, idx) => {
                    const isVideo = /\.(mp4|mov|webm|avi)(\?|$)/i.test(url);
                    const isPdf = /\.pdf(\?|$)/i.test(url);
                    if (isPdf) return (
                      <a key={idx} href={url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: 130, background: 'var(--surface-2)', borderRadius: 8, textDecoration: 'none', border: '1.5px solid var(--border)' }}>
                        <span style={{ fontSize: 32 }}>📄</span>
                        <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>{t('photoGallery.viewPdf')}</span>
                      </a>
                    );
                    return isVideo ? (
                      <video key={idx} src={url} controls style={{ width: '100%', height: 130, objectFit: 'cover', borderRadius: 8, background: '#000' }} />
                    ) : (
                      <ThumbImg key={idx} src={n.thumb_urls?.[idx]} fallback={url} alt={t('notes.jobPhotoAlt')} onClick={() => setLightbox({ urls: n.photo_urls, index: idx, noteId: n.id })}
                        style={{ width: '100%', height: 130, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in' }} />
                    );
                  })}
                </div>
              ) : n.photo_url && (() => {
                const isVideo = /\.(mp4|mov|webm|avi)(\?|$)/i.test(n.photo_url);
                const isPdf = /\.pdf(\?|$)/i.test(n.photo_url);
                if (isPdf) return (
                  <a href={n.photo_url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', background: 'var(--surface-2)', borderRadius: 10, textDecoration: 'none', border: '1.5px solid var(--border)', marginBottom: n.note ? 10 : 0 }}>
                    <span style={{ fontSize: 28 }}>📄</span>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--navy)' }}>{t('photoGallery.viewPdfDocument')}</span>
                  </a>
                );
                return isVideo ? (
                  <video src={n.photo_url} controls style={{ width: '100%', maxHeight: 300, borderRadius: 10, marginBottom: n.note ? 10 : 0, background: '#000' }} />
                ) : (
                  <ThumbImg src={n.thumb_url} fallback={n.photo_url} alt={t('notes.jobPhotoAlt')} onClick={() => setLightbox({ urls: [n.photo_url], index: 0, noteId: n.id })}
                    style={{ width: '100%', maxHeight: 300, objectFit: 'cover', borderRadius: 10, marginBottom: n.note ? 10 : 0, cursor: 'zoom-in' }} />
                );
              })()}
              {editingNoteId === n.id ? (
                <div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <input value={editingNoteTitle} onChange={e => setEditingNoteTitle(e.target.value)} placeholder={t('notes.titleOptional')}
                      style={{ flex: 1, padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontWeight: 600, outline: 'none' }} />
                    <input type="number" value={editingNotePhase} onChange={e => setEditingNotePhase(e.target.value)} placeholder={t('notes.phasePlaceholder')}
                      style={{ width: 90, padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, outline: 'none' }} />
                  </div>
                  <textarea autoFocus value={editingNoteText} onChange={e => setEditingNoteText(e.target.value)} rows={3}
                    style={{ width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical', marginBottom: 8 }} />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-primary" style={{ fontSize: 13, padding: '5px 12px' }} onClick={() => saveNoteEdit(n.id)}>{t('common.save')}</button>
                    <button className="btn btn-ghost" style={{ fontSize: 13, padding: '5px 12px' }} onClick={() => { setEditingNoteId(null); setEditingNoteText(''); setEditingNoteTitle(''); setEditingNotePhase(''); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              ) : (
                <>
                  {n.title && <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--navy)', margin: '0 0 4px' }}>{n.title}</p>}
                  {n.note && <p style={{ fontSize: 14, color: 'var(--text)', margin: 0, whiteSpace: 'pre-wrap' }}>{n.note}</p>}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ─── REPORTS TAB ─── */}
      {tab === 'reports' && (
        <div style={{ maxWidth: 700 }}>
          <div className="card" style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{t('reports.title')}</p>
              <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={openNewReport}>+ {t('reports.newReport')}</button>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 13, margin: 0 }}>{t('reports.description')}</p>
          </div>

          {reportsList.length === 0 ? (
            <div className="empty"><p>{t('reports.emptyList')}</p></div>
          ) : reportsList.map(r => (
            <div key={r.id} className="card" style={{ marginBottom: 12 }}>
              <p style={{ fontWeight: 700, fontSize: 14, color: 'var(--navy)', margin: '0 0 4px' }}>{r.title}</p>
              <p style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}>
                {t('reports.noteCount', { count: (r.note_ids ?? []).length })} ·{' '}
                {r.sent_at ? t('reports.sentTo', { to: r.sent_to, date: formatDatePR(r.sent_at) }) : t('reports.notSent')}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                <a className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 12px' }} href={`/reporte/${r.id}`} target="_blank" rel="noopener noreferrer">👁 {t('common.view')}</a>
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 12px' }} onClick={() => openEditReport(r)}>✏️ {t('common.edit')}</button>
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 12px' }} onClick={() => openReportEmail(r)}>📧 {t('common.send')}</button>
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 12px', color: 'var(--warn)' }} onClick={() => deleteReport(r.id)}>🗑 {t('common.delete')}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ─── CHECKLIST TAB ─── */}
      {tab === 'checklist' && (
        <div style={{ maxWidth: 700 }}>
          <input ref={itemPhotoInputRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={handleItemPhotoFile} />
          <input ref={areaPhotoInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleAreaPhotoFile} />
          {realCount > 0 && (
            <div className="card" style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{t('checklist.progress')}</span>
                <span style={{ fontWeight: 700, color: progress === 100 ? 'var(--ok)' : 'var(--navy)' }}>{progress}%</span>
              </div>
              <div style={{ background: 'var(--border)', borderRadius: 50, height: 8 }}>
                <div style={{ background: progress === 100 ? 'var(--ok)' : 'var(--amber)', borderRadius: 50, height: 8, width: `${progress}%`, transition: 'width 0.3s' }} />
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>{t('checklist.completedOf', { completed: completedCount, total: realCount })}</div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
            <button className="btn btn-primary" onClick={() => setAddingGroup(true)} style={{ whiteSpace: 'nowrap' }}>+ {t('checklist.newGroup')}</button>
            <button className="btn btn-ghost" onClick={() => setShowTemplates(!showTemplates)} style={{ whiteSpace: 'nowrap' }}>📋 {t('checklist.template')}</button>
          </div>

          {addingGroup && (
            <div className="card" style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
              <input autoFocus value={newGroupName} onChange={e => setNewGroupName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && addGroup()}
                placeholder={t('checklist.groupNamePlaceholder')} style={{ flex: 1, padding: '10px 14px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none' }} />
              <button className="btn btn-primary" onClick={addGroup}>{t('checklist.create')}</button>
              <button className="btn btn-ghost" onClick={() => { setAddingGroup(false); setNewGroupName(''); }}>{t('common.cancel')}</button>
            </div>
          )}

          {showTemplates && (
            <div className="card" style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>{t('checklist.templatesHeading')}</p>
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setShowTemplates(false)}>✕ {t('common.cancel')}</button>
              </div>
              {templates.length === 0
                ? <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('checklist.noTemplates')} <a href="/admin/plantillas" style={{ color: 'var(--amber)' }}>{t('checklist.createOne')} →</a></p>
                : templates.map(tpl => (
                  <div key={tpl.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{tpl.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>{t('checklist.itemCount', { count: tpl.checklist_template_items?.length ?? 0 })}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button className="btn btn-primary" style={{ fontSize: 12, padding: '5px 12px' }} onClick={() => { applyTemplate(tpl); setShowTemplates(false); }}>{t('checklist.apply')}</button>
                      <div style={{ position: 'relative' }}>
                        <button onClick={() => setTemplateMenuOpen(templateMenuOpen === tpl.id ? null : tpl.id)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 20, lineHeight: 1, padding: '2px 6px' }}>⋮</button>
                        {templateMenuOpen === tpl.id && (
                          <>
                            <div style={{ position: 'fixed', inset: 0, zIndex: 98 }} onClick={() => setTemplateMenuOpen(null)} />
                            <div style={{ position: 'absolute', right: 0, top: 28, background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid var(--border)', zIndex: 99, minWidth: 160, overflow: 'hidden' }}>
                              <button onClick={() => { applyTemplate(tpl); setShowTemplates(false); setTemplateMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>✅ {t('checklist.apply')}</button>
                              <button onClick={() => { setShowTemplates(false); setTemplateMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>✕ {t('common.cancel')}</button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              }
            </div>
          )}

          {Object.keys(groupedMap).length === 0 && (
            <div className="card empty"><p>{t('checklist.emptyHint')}</p></div>
          )}

          {Object.entries(groupedMap).map(([groupKey, groupItems]) => {
            const groupName = groupKey === '__none__' ? null : groupKey;
            const realItems = groupItems.filter(i => !i.__placeholder);
            return (
              <div key={groupKey} className="card"
                onDragOver={e => { e.preventDefault(); if (dragItem || dragGroup) setDragOverGroup(groupKey); }}
                onDragLeave={() => setDragOverGroup(prev => prev === groupKey ? null : prev)}
                onDrop={e => {
                  e.preventDefault();
                  if (dragItem) reorderItems(groupKey, dragItem.id, null);
                  else if (dragGroup) reorderGroups(dragGroup, groupKey);
                  setDragItem(null); setDragGroup(null); setDragOverGroup(null);
                }}
                style={{ marginBottom: 16, outline: dragOverGroup === groupKey ? '2px dashed var(--amber)' : 'none', outlineOffset: 2 }}>
                <div draggable
                  onDragStart={() => setDragGroup(groupKey)}
                  onDragEnd={() => { setDragGroup(null); setDragOverGroup(null); }}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, cursor: 'grab', opacity: dragGroup === groupKey ? 0.4 : 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--navy)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--muted)', fontSize: 14 }}>⠿</span>
                    {groupName ?? 'General'}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {uploadingAreaPhotoKey === groupKey && (
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>{t('notes.uploading')}</span>
                    )}
                    {groupName && areaPhotos[groupName]?.photo_signed_url && (
                      <img src={areaPhotos[groupName].photo_signed_url} onClick={() => setLightbox({ urls: [areaPhotos[groupName].photo_signed_url], index: 0, noteId: null })}
                        style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 6, cursor: 'pointer', flexShrink: 0 }} />
                    )}
                    <div style={{ position: 'relative' }}>
                      <button onClick={() => setGroupMenuOpen(groupMenuOpen === groupKey ? null : groupKey)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 20, lineHeight: 1, padding: '2px 6px' }}>⋮</button>
                      {groupMenuOpen === groupKey && (
                        <>
                          <div style={{ position: 'fixed', inset: 0, zIndex: 98 }} onClick={() => setGroupMenuOpen(null)} />
                          <div style={{ position: 'absolute', right: 0, top: 28, background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid var(--border)', zIndex: 99, minWidth: 160, overflow: 'hidden' }}>
                            <button onClick={() => renameGroup(groupName ?? 'General')} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>✏️ {t('checklist.rename')}</button>
                            <button onClick={() => duplicateGroup(groupKey)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>⧉ {t('checklist.duplicateGroup')}</button>
                            {groupName && <button onClick={() => triggerAreaPhotoUpload(groupName)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>📷 {areaPhotos[groupName]?.photo_signed_url ? t('checklist.changePhoto') : t('checklist.addPhoto')}</button>}
                            {groupName && areaPhotos[groupName]?.photo_signed_url && <button onClick={() => removeAreaPhoto(groupName)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer' }}>🗑 {t('checklist.removePhoto')}</button>}
                            {groupName && <button onClick={() => deleteGroup(groupName)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--warn)' }}>🗑 {t('checklist.deleteGroup')}</button>}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {realItems.map(item => {
                  const children = childrenByParent[item.id] ?? [];
                  const expanded = !!expandedItems[item.id];
                  return (
                  <div key={item.id}>
                    <div
                      draggable={editingItemId !== item.id}
                      onDragStart={() => setDragItem({ id: item.id, groupKey })}
                      onDragOver={e => { if (!dragItem) return; e.preventDefault(); e.stopPropagation(); setDragOverGroup(groupKey); }}
                      onDrop={e => { if (!dragItem) return; e.preventDefault(); e.stopPropagation(); reorderItems(groupKey, dragItem.id, item.id); setDragItem(null); setDragOverGroup(null); }}
                      onDragEnd={() => { setDragItem(null); setDragOverGroup(null); }}
                      style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0', borderBottom: '1px solid var(--border)', opacity: dragItem?.id === item.id ? 0.4 : 1 }}>
                      <span style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 14, marginTop: 3, flexShrink: 0 }}>⠿</span>
                      {children.length > 0 ? (
                        <button onClick={() => toggleExpand(item.id)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 18, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: 22, height: 22 }}
                          title={expanded ? t('checklist.collapse') : t('checklist.expand')}>{expanded ? '▾' : '▸'}</button>
                      ) : <span style={{ width: 22, flexShrink: 0 }} />}
                      <div onClick={() => toggleItem(item.id, item.completed)}
                        style={{ width: 24, height: 24, borderRadius: '50%', border: item.completed ? 'none' : '2px solid var(--line-strong)', background: item.completed ? 'var(--ok)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, marginTop: 1 }}>
                        {item.completed && <span style={{ color: '#fff', fontSize: 14, fontWeight: 900 }}>✓</span>}
                      </div>
                      <div style={{ flex: 1 }}>
                        {editingItemId === item.id ? (
                          <div style={{ display: 'flex', gap: 8 }}>
                            <input autoFocus value={editingItemText} onChange={e => setEditingItemText(e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') saveEditItem(item.id); if (e.key === 'Escape') setEditingItemId(null); }}
                              style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 6, fontSize: 14, fontFamily: 'inherit', outline: 'none' }} />
                            <button className="btn btn-primary" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => saveEditItem(item.id)}>{t('common.save')}</button>
                            <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setEditingItemId(null)}>{t('common.cancel')}</button>
                          </div>
                        ) : (
                          <>
                            <div style={{ fontSize: 14, fontWeight: 600, textDecoration: item.completed ? 'line-through' : 'none', color: item.completed ? 'var(--muted)' : 'var(--text)' }}>
                              {item.item_type === 'product' && <span title={t('checklist.product')} style={{ marginRight: 5 }}>📦</span>}
                              {item.item_type === 'labor' && <span title={t('checklist.labor')} style={{ marginRight: 5 }}>🔧</span>}
                              {item.description}
                              {children.length > 0 && (
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginLeft: 6 }}>
                                  ({children.filter(c => c.completed).length}/{children.length})
                                </span>
                              )}
                            </div>
                            {item.completed && item.completed_at && (
                              <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                                {item.item_type === 'product' ? t('checklist.deliveredOn') : t('checklist.completedOn')} {formatDatePR(item.completed_at)}
                              </div>
                            )}
                            {item.assigned_technician_id && (
                              <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                                🧑‍🔧 {assignedTechs.find(at => at.technician_id === item.assigned_technician_id)?.technicians?.name ?? t('common.technician')}
                              </div>
                            )}
                          </>
                        )}
                        {assigningTechFor === item.id && (
                          <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
                            <select autoFocus value={item.assigned_technician_id ?? ''}
                              onChange={e => assignItemTechnician(item.id, e.target.value || null)}
                              style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: 'inherit', outline: 'none' }}>
                              <option value="">{t('common.unassignedShort')}</option>
                              {assignedTechs.map(at => <option key={at.technician_id} value={at.technician_id}>{at.technicians?.name}</option>)}
                            </select>
                            <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setAssigningTechFor(null)}>×</button>
                          </div>
                        )}
                      </div>
                      {uploadingItemPhotoId === item.id && (
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{t('notes.uploading')}</span>
                      )}
                      {item.photo_signed_url && editingItemId !== item.id && (
                        <div style={{ position: 'relative', flexShrink: 0 }}
                          onClick={() => setLightbox({ urls: item.photo_signed_urls?.length ? item.photo_signed_urls : [item.photo_signed_url], index: 0, noteId: null })}>
                          <img src={item.photo_signed_url}
                            style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 6, cursor: 'pointer' }} />
                          {item.photo_signed_urls?.length > 1 && (
                            <span style={{ position: 'absolute', bottom: -4, right: -4, background: 'var(--navy-fill)', color: '#fff', fontSize: 9, fontWeight: 700, borderRadius: 8, padding: '1px 4px', minWidth: 14, textAlign: 'center' }}>
                              {item.photo_signed_urls.length}
                            </span>
                          )}
                        </div>
                      )}
                      {editingItemId !== item.id && (
                        <div style={{ position: 'relative' }}>
                          <button onClick={() => setItemMenuOpen(itemMenuOpen === item.id ? null : item.id)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 18, lineHeight: 1, padding: '2px 6px' }}>⋮</button>
                          {itemMenuOpen === item.id && (
                            <>
                              <div style={{ position: 'fixed', inset: 0, zIndex: 98 }} onClick={() => setItemMenuOpen(null)} />
                              <div style={{ position: 'absolute', right: 0, top: 24, background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid var(--border)', zIndex: 99, minWidth: 150, overflow: 'hidden' }}>
                                <button onClick={() => startEditItem(item)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>✏️ {t('common.edit')}</button>
                                <button onClick={() => duplicateItem(item)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>📄 {t('checklist.duplicate')}</button>
                                {!item.parent_item_id && (
                                  <button onClick={() => { setAddingSubItemFor(item.id); setItemMenuOpen(null); setExpandedItems(prev => ({ ...prev, [item.id]: true })); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>➕ {t('checklist.addSubtask')}</button>
                                )}
                                <button onClick={() => { setAssigningTechFor(item.id); setItemMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>🧑‍🔧 {item.assigned_technician_id ? t('checklist.reassignTechnician') : t('checklist.assignTechnician')}</button>
                                <button onClick={() => triggerItemPhotoUpload(item.id)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>📷 {item.photo_signed_url ? t('checklist.addMorePhotos') : t('checklist.addPhoto')}</button>
                                {item.photo_signed_url && <button onClick={() => removeItemPhoto(item.id)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>🗑 {item.photo_signed_urls?.length > 1 ? t('checklist.removePhotos') : t('checklist.removePhoto')}</button>}
                                <button onClick={() => { deleteItem(item.id); setItemMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--warn)' }}>🗑 {t('common.delete')}</button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {expanded && children.map(sub => (
                      <div key={sub.id}
                        draggable={editingItemId !== sub.id}
                        onDragStart={() => setDragSubItem({ id: sub.id, parentId: item.id })}
                        onDragOver={e => { if (!dragSubItem) return; e.preventDefault(); e.stopPropagation(); }}
                        onDrop={e => { if (!dragSubItem) return; e.preventDefault(); e.stopPropagation(); reorderSubItems(item.id, dragSubItem.id, sub.id); setDragSubItem(null); }}
                        onDragEnd={() => setDragSubItem(null)}
                        style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', marginLeft: 40, borderBottom: '1px solid var(--border)', opacity: dragSubItem?.id === sub.id ? 0.4 : 1 }}>
                        <span style={{ cursor: 'grab', color: 'var(--muted)', fontSize: 13, marginTop: 3, flexShrink: 0 }}>⠿</span>
                        <div onClick={() => toggleItem(sub.id, sub.completed)}
                          style={{ width: 20, height: 20, borderRadius: '50%', border: sub.completed ? 'none' : '2px solid var(--line-strong)', background: sub.completed ? 'var(--ok)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, marginTop: 1 }}>
                          {sub.completed && <span style={{ color: '#fff', fontSize: 12, fontWeight: 900 }}>✓</span>}
                        </div>
                        <div style={{ flex: 1 }}>
                          {editingItemId === sub.id ? (
                            <div style={{ display: 'flex', gap: 8 }}>
                              <input autoFocus value={editingItemText} onChange={e => setEditingItemText(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') saveEditItem(sub.id); if (e.key === 'Escape') setEditingItemId(null); }}
                                style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: 'inherit', outline: 'none' }} />
                              <button className="btn btn-primary" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => saveEditItem(sub.id)}>{t('common.save')}</button>
                              <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setEditingItemId(null)}>{t('common.cancel')}</button>
                            </div>
                          ) : (
                            <>
                              <div style={{ fontSize: 13, fontWeight: 500, textDecoration: sub.completed ? 'line-through' : 'none', color: sub.completed ? 'var(--muted)' : 'var(--text)' }}>
                                {sub.description}
                              </div>
                              {sub.assigned_technician_id && (
                                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                                  🧑‍🔧 {assignedTechs.find(at => at.technician_id === sub.assigned_technician_id)?.technicians?.name ?? t('common.technician')}
                                </div>
                              )}
                            </>
                          )}
                          {assigningTechFor === sub.id && (
                            <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
                              <select autoFocus value={sub.assigned_technician_id ?? ''}
                                onChange={e => assignItemTechnician(sub.id, e.target.value || null)}
                                style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: 'inherit', outline: 'none' }}>
                                <option value="">{t('common.unassignedShort')}</option>
                                {assignedTechs.map(at => <option key={at.technician_id} value={at.technician_id}>{at.technicians?.name}</option>)}
                              </select>
                              <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setAssigningTechFor(null)}>×</button>
                            </div>
                          )}
                        </div>
                        {sub.photo_signed_url && editingItemId !== sub.id && (
                          <div style={{ position: 'relative', flexShrink: 0 }}
                            onClick={() => setLightbox({ urls: sub.photo_signed_urls?.length ? sub.photo_signed_urls : [sub.photo_signed_url], index: 0, noteId: null })}>
                            <img src={sub.photo_signed_url}
                              style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 6, cursor: 'pointer' }} />
                            {sub.photo_signed_urls?.length > 1 && (
                              <span style={{ position: 'absolute', bottom: -4, right: -4, background: 'var(--navy-fill)', color: '#fff', fontSize: 9, fontWeight: 700, borderRadius: 8, padding: '1px 4px', minWidth: 14, textAlign: 'center' }}>
                                {sub.photo_signed_urls.length}
                              </span>
                            )}
                          </div>
                        )}
                        {editingItemId !== sub.id && (
                          <div style={{ position: 'relative' }}>
                            <button onClick={() => setItemMenuOpen(itemMenuOpen === sub.id ? null : sub.id)}
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 16, lineHeight: 1, padding: '2px 6px' }}>⋮</button>
                            {itemMenuOpen === sub.id && (
                              <>
                                <div style={{ position: 'fixed', inset: 0, zIndex: 98 }} onClick={() => setItemMenuOpen(null)} />
                                <div style={{ position: 'absolute', right: 0, top: 24, background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.12)', border: '1px solid var(--border)', zIndex: 99, minWidth: 150, overflow: 'hidden' }}>
                                  <button onClick={() => startEditItem(sub)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>✏️ {t('common.edit')}</button>
                                  <button onClick={() => duplicateItem(sub)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>📄 {t('checklist.duplicate')}</button>
                                  <button onClick={() => { setAssigningTechFor(sub.id); setItemMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>🧑‍🔧 {sub.assigned_technician_id ? t('checklist.reassignTechnician') : t('checklist.assignTechnician')}</button>
                                  <button onClick={() => triggerItemPhotoUpload(sub.id)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>📷 {sub.photo_signed_url ? t('checklist.addMorePhotos') : t('checklist.addPhoto')}</button>
                                  {sub.photo_signed_url && <button onClick={() => removeItemPhoto(sub.id)} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--text)' }}>🗑 {sub.photo_signed_urls?.length > 1 ? t('checklist.removePhotos') : t('checklist.removePhoto')}</button>}
                                  <button onClick={() => { deleteItem(sub.id); setItemMenuOpen(null); }} style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', textAlign: 'left', fontSize: 14, cursor: 'pointer', color: 'var(--warn)' }}>🗑 {t('common.delete')}</button>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    ))}

                    {expanded && addingSubItemFor === item.id && (
                      <div style={{ display: 'flex', gap: 8, marginLeft: 40, padding: '8px 0' }}>
                        <input autoFocus value={newSubItemText[item.id] ?? ''}
                          onChange={e => setNewSubItemText(prev => ({ ...prev, [item.id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === 'Enter') addSubItem(item); if (e.key === 'Escape') setAddingSubItemFor(null); }}
                          placeholder={t('checklist.subtaskPlaceholder')}
                          style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: 'inherit', outline: 'none' }} />
                        <button className="btn btn-primary" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => addSubItem(item)}>{t('checklist.add')}</button>
                        <button className="btn btn-ghost" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setAddingSubItemFor(null)}>×</button>
                      </div>
                    )}
                  </div>
                  );
                })}

                {addingItemGroup === groupKey ? (
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    <input autoFocus value={newItemText[groupKey] ?? ''}
                      onChange={e => setNewItemText(prev => ({ ...prev, [groupKey]: e.target.value }))}
                      onKeyDown={e => e.key === 'Enter' && addItemToGroup(groupName)}
                      placeholder={t('checklist.itemDescriptionPlaceholder')}
                      style={{ flex: 1, padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none' }} />
                    <button className="btn btn-primary" style={{ fontSize: 13, padding: '6px 12px' }} onClick={() => addItemToGroup(groupName)}>{t('checklist.add')}</button>
                    <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 12px' }} onClick={() => setAddingItemGroup(null)}>×</button>
                  </div>
                ) : (
                  <button onClick={() => setAddingItemGroup(groupKey)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, fontWeight: 600, padding: '4px 0' }}>
                    + {t('checklist.newItem')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ─── RENTABILIDAD TAB ─── */}
      {tab === 'rentabilidad' && (
        <div style={{ maxWidth: 760 }}>
          {profitability.margenPct != null && profitability.margenPct < MARGIN_ALERT_THRESHOLD && (
            <div style={{ background: 'var(--danger-tint)', color: 'var(--warn)', borderRadius: 8, padding: '10px 14px', fontSize: 13, fontWeight: 700, marginBottom: 16 }}>
              ⚠ {t('profitability.lowMargin', { pct: profitability.margenPct.toFixed(0), threshold: MARGIN_ALERT_THRESHOLD })}
            </div>
          )}

          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 12 }}>{t('profitability.billing')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.invoiced')}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy)' }}>{fmt(profitability.facturado)}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.collected')}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--ok)' }}>{fmt(profitability.cobrado)}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.pending')}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--amber)' }}>{fmt(profitability.pendiente)}</div>
              </div>
            </div>
            {invoices.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10 }}>{t('profitability.noInvoices')}</div>
            ) : (
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {invoices.map(inv => {
                  const invStatusLabel = { draft: t('profitability.invoiceStatus.draft'), sent: t('profitability.invoiceStatus.sent'), paid: t('profitability.invoiceStatus.paid'), cancelled: t('profitability.invoiceStatus.cancelled') };
                  const invStatusCls = { draft: 'badge-gray', sent: 'badge-blue', paid: 'badge-green', cancelled: 'badge-red' };
                  return (
                    <Link key={inv.id} href={`/facturas/${inv.id}`}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8, textDecoration: 'none', color: 'inherit' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 13, color: 'var(--navy)' }}>{inv.invoice_number}</span>
                        <span className={`badge ${invStatusCls[inv.status] ?? 'badge-gray'}`} style={{ fontSize: 10 }}>{invStatusLabel[inv.status] ?? inv.status}</span>
                      </span>
                      <span style={{ fontSize: 13, fontWeight: 700 }}>{fmt(inv.total)}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 12 }}>{t('profitability.costs')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.materials')}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--warn)' }}>{fmt(profitability.materialesCosto)}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.laborWithHours', { hours: formatHours(profitability.totalHoras) })}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--warn)' }}>{fmt(profitability.manoDeObraCosto)}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>{t('profitability.expenses')}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--warn)' }}>{fmt(profitability.gastos)}</div>
              </div>
            </div>
          </div>

          {profitability.laborRows.length > 0 && (
            <div className="card" style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 12 }}>{t('profitability.laborByTechnician')}</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase' }}>
                    <th style={{ paddingBottom: 8 }}>{t('common.technician')}</th>
                    <th style={{ paddingBottom: 8 }}>{t('profitability.hours')}</th>
                    <th style={{ paddingBottom: 8 }}>{t('profitability.rateHr')}</th>
                    <th style={{ paddingBottom: 8, textAlign: 'right' }}>{t('profitability.cost')}</th>
                  </tr>
                </thead>
                <tbody>
                  {profitability.laborRows.map(r => (
                    <tr key={r.techId} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 0' }}>{r.name}</td>
                      <td style={{ padding: '8px 0' }}>{formatHours(r.hours)}</td>
                      <td style={{ padding: '8px 0' }}>{fmt(r.rate)}</td>
                      <td style={{ padding: '8px 0', textAlign: 'right', fontWeight: 700 }}>{fmt(r.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card" style={{ background: 'var(--bg)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>{t('profitability.netProfit')}</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: profitability.gananciaNeta >= 0 ? 'var(--ok)' : 'var(--warn)' }}>
                {fmt(profitability.gananciaNeta)} {profitability.margenPct != null ? `(${profitability.margenPct.toFixed(0)}%)` : ''}
              </div>
            </div>
          </div>
        </div>
      )}

      {annotatingIdx !== null && pendingPhotoPreviews[annotatingIdx] && (
        <PhotoAnnotator
          imageUrl={pendingPhotoPreviews[annotatingIdx]}
          onSave={handleAnnotateSave}
          onCancel={() => setAnnotatingIdx(null)}
        />
      )}

      {annotatingExisting && (
        <PhotoAnnotator
          imageUrl={annotatingExisting.url}
          onSave={handleAnnotateExistingSave}
          onCancel={() => setAnnotatingExisting(null)}
        />
      )}

      {/* Lightbox with carousel */}
      {lightbox && (
        <div onClick={() => setLightbox(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, cursor: 'zoom-out' }}>
          <button onClick={() => setLightbox(null)} style={{ position: 'absolute', top: 20, right: 24, background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: 28, borderRadius: '50%', width: 44, height: 44, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2 }}>×</button>

          {lightbox.noteId && (
            <button onClick={e => {
              e.stopPropagation();
              const note = notesList.find(n => n.id === lightbox.noteId);
              const isGallery = note.raw_photo_urls && note.raw_photo_urls.length > 1;
              setAnnotatingExisting({
                noteId: lightbox.noteId,
                url: lightbox.urls[lightbox.index],
                path: isGallery ? note.raw_photo_urls[lightbox.index] : note.raw_photo_url,
                isGallery,
                galleryIdx: lightbox.index,
              });
            }}
              style={{ position: 'absolute', top: 20, left: 24, background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, borderRadius: 20, padding: '10px 18px', cursor: 'pointer', zIndex: 2 }}>✏️ {t('common.edit')}</button>
          )}

          {lightbox.urls.length > 1 && (
            <div style={{ position: 'absolute', top: 24, left: '50%', transform: 'translateX(-50%)', color: '#fff', fontSize: 14, fontWeight: 600, background: 'rgba(255,255,255,0.15)', padding: '4px 14px', borderRadius: 20 }}>
              {lightbox.index + 1} / {lightbox.urls.length}
            </div>
          )}

          {lightbox.urls.length > 1 && lightbox.index > 0 && (
            <button onClick={e => { e.stopPropagation(); setLightbox(l => ({ ...l, index: l.index - 1 })); }}
              style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: 26, borderRadius: '50%', width: 48, height: 48, cursor: 'pointer', zIndex: 2 }}>‹</button>
          )}

          <img src={lightbox.urls[lightbox.index]} alt={t('lightbox.fullImageAlt')} onClick={e => e.stopPropagation()} style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: 8, boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }} />

          {lightbox.urls.length > 1 && lightbox.index < lightbox.urls.length - 1 && (
            <button onClick={e => { e.stopPropagation(); setLightbox(l => ({ ...l, index: l.index + 1 })); }}
              style={{ position: 'absolute', right: 16, top: '50%', transform: 'translateY(-50%)', background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: 26, borderRadius: '50%', width: 48, height: 48, cursor: 'pointer', zIndex: 2 }}>›</button>
          )}
        </div>
      )}

      {showDelete && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 28, width: 380 }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy)', marginBottom: 12 }}>{t('deleteModal.title')}</h2>
            <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 24 }}>{t('deleteModal.permanentWarning')}</p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-ghost" onClick={deleteJob} disabled={deleting}
                style={{ flex: 1, justifyContent: 'center', background: 'var(--danger-tint)', color: 'var(--warn)', border: 'none' }}>
                {deleting ? t('deleteModal.deleting') : `🗑 ${t('deleteModal.confirm')}`}
              </button>
              <button className="btn btn-ghost" onClick={() => setShowDelete(false)} style={{ flex: 1, justifyContent: 'center' }}>{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {showReportModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 28, width: 480, maxHeight: '85vh', overflowY: 'auto' }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy)', marginBottom: 16 }}>{editingReportId ? t('reportModal.editTitle') : t('reportModal.newTitle')}</h2>
            <div className="form-group" style={{ marginBottom: 16 }}>
              <label>{t('reportModal.reportTitle')}</label>
              <input value={reportTitle} onChange={e => setReportTitle(e.target.value)} placeholder={t('reportModal.reportTitlePlaceholder')} autoFocus />
            </div>
            <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
              <div className="form-group" style={{ flex: 1 }}>
                <label>{t('reportModal.visitDate')}</label>
                <input type="date" value={reportVisitDate} onChange={e => setReportVisitDate(e.target.value)} />
              </div>
              <div className="form-group" style={{ flex: 2 }}>
                <label>{t('reportModal.personnel')}</label>
                <input value={reportPersonnel} onChange={e => setReportPersonnel(e.target.value)} placeholder={t('reportModal.personnelPlaceholder')} />
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 16 }}>
              <label>{t('reportModal.summary')}</label>
              <textarea value={reportSummary} onChange={e => setReportSummary(e.target.value)} rows={4} placeholder={t('reportModal.summaryPlaceholder')}
                style={{ width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical' }} />
            </div>
            <p style={{ fontWeight: 700, fontSize: 12, color: 'var(--navy)', marginBottom: 8 }}>{t('reportModal.selectNotesHint')}</p>
            {notesList.length === 0 ? (
              <p style={{ color: 'var(--muted)', fontSize: 13 }}>{t('reportModal.noNotesYet')}</p>
            ) : (() => {
              const groups = {};
              [...notesList]
                .sort((a, b) => (a.phase_number ?? Infinity) - (b.phase_number ?? Infinity) || new Date(b.created_at) - new Date(a.created_at))
                .forEach(n => {
                  const key = n.phase_number != null ? t('notes.phaseLabel', { number: n.phase_number }) : t('reportModal.noPhase');
                  if (!groups[key]) groups[key] = [];
                  groups[key].push(n);
                });
              const groupEntries = Object.entries(groups);
              const visibleEntries = reportPhaseFilter === 'all' ? groupEntries : groupEntries.filter(([label]) => label === reportPhaseFilter);
              return (
                <>
                  {groupEntries.length > 1 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                      <button type="button" onClick={() => setReportPhaseFilter('all')}
                        style={{ fontSize: 11, fontWeight: 700, padding: '4px 11px', borderRadius: 20, border: 'none', cursor: 'pointer', background: reportPhaseFilter === 'all' ? 'var(--navy-fill)' : 'var(--surface-2)', color: reportPhaseFilter === 'all' ? '#fff' : 'var(--muted)' }}>
                        {t('reportModal.allPhases')}
                      </button>
                      {groupEntries.map(([label]) => (
                        <button key={label} type="button" onClick={() => setReportPhaseFilter(label)}
                          style={{ fontSize: 11, fontWeight: 700, padding: '4px 11px', borderRadius: 20, border: 'none', cursor: 'pointer', background: reportPhaseFilter === label ? 'var(--navy-fill)' : 'var(--surface-2)', color: reportPhaseFilter === label ? '#fff' : 'var(--muted)' }}>
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {visibleEntries.map(([label, notesInGroup]) => (
                    <div key={label} style={{ marginBottom: 14 }}>
                      <p style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 6 }}>{label}</p>
                      {notesInGroup.map(n => {
                        const thumbUrls = n.photo_urls && n.photo_urls.length > 0 ? n.photo_urls : (n.photo_url ? [n.photo_url] : []);
                        const isVideo = url => /\.(mp4|mov|webm|avi)(\?|$)/i.test(url);
                        const isPdf = url => /\.pdf(\?|$)/i.test(url);
                        if (editingNoteId === n.id) {
                          return (
                            <div key={n.id} style={{ padding: '8px 0', textTransform: 'none' }}>
                              <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                                <input value={editingNoteTitle} onChange={e => setEditingNoteTitle(e.target.value)} placeholder={t('notes.titleOptional')}
                                  style={{ flex: 1, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontWeight: 600, outline: 'none' }} />
                                <input type="number" value={editingNotePhase} onChange={e => setEditingNotePhase(e.target.value)} placeholder={t('notes.phasePlaceholder')}
                                  style={{ width: 80, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, outline: 'none' }} />
                              </div>
                              <textarea autoFocus value={editingNoteText} onChange={e => setEditingNoteText(e.target.value)} rows={2}
                                style={{ width: '100%', padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none', resize: 'vertical', marginBottom: 6 }} />
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" className="btn btn-primary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => saveNoteEdit(n.id)}>{t('common.save')}</button>
                                <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => { setEditingNoteId(null); setEditingNoteText(''); setEditingNoteTitle(''); setEditingNotePhase(''); }}>{t('common.cancel')}</button>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <div key={n.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', textTransform: 'none' }}>
                            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', flex: 1 }}>
                              <input type="checkbox" checked={reportNoteIds.includes(n.id)} onChange={() => toggleReportNoteSelection(n.id)} style={{ marginTop: 3 }} />
                              {thumbUrls.length > 0 && (
                                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                                  {thumbUrls.slice(0, 3).map((url, idx) => (
                                    isPdf(url) ? (
                                      <div key={idx} style={{ width: 40, height: 40, borderRadius: 6, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>📄</div>
                                    ) : isVideo(url) ? (
                                      <video key={idx} src={url} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, background: '#000' }} />
                                    ) : (
                                      <img key={idx} src={url} alt="" style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border)' }} />
                                    )
                                  ))}
                                </div>
                              )}
                              <span style={{ fontSize: 13 }}>
                                {n.title && <strong>{n.title}</strong>}
                                {n.title && n.note ? ' — ' : ''}
                                {n.note && <span style={{ color: 'var(--muted)' }}>{n.note.slice(0, 60)}{n.note.length > 60 ? '…' : ''}</span>}
                              </span>
                            </label>
                            <button type="button" onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.note ?? ''); setEditingNoteTitle(n.title ?? ''); setEditingNotePhase(n.phase_number != null ? String(n.phase_number) : ''); }}
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 13, flexShrink: 0 }}>✏️</button>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </>
              );
            })()}
            <div className="form-group" style={{ marginTop: 16, marginBottom: 16 }}>
              <label>{t('reportModal.observations')}</label>
              <textarea value={reportObservations} onChange={e => setReportObservations(e.target.value)} rows={3} placeholder={t('reportModal.observationsPlaceholder')}
                style={{ width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical' }} />
            </div>
            <div className="form-group" style={{ marginBottom: 16 }}>
              <label>{t('reportModal.recommendations')}</label>
              <textarea value={reportRecommendations} onChange={e => setReportRecommendations(e.target.value)} rows={3} placeholder={t('reportModal.recommendationsPlaceholder')}
                style={{ width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', resize: 'vertical' }} />
            </div>
            <div className="form-group" style={{ marginBottom: 16 }}>
              <label>{t('reportModal.preparedBy')}</label>
              <input value={reportPreparedBy} onChange={e => setReportPreparedBy(e.target.value)} placeholder={t('reportModal.preparedByPlaceholder')} />
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
              <button className="btn btn-primary" disabled={savingReport || !reportTitle.trim()} onClick={saveReport} style={{ flex: 1, justifyContent: 'center' }}>
                {savingReport ? t('common.saving') : `💾 ${t('reportModal.saveReport')}`}
              </button>
              <button className="btn btn-ghost" onClick={() => setShowReportModal(false)}>{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {emailingReportId && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 28, width: 420, maxHeight: '85vh', overflowY: 'auto' }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy)', marginBottom: 16 }}>{t('emailModal.title')}</h2>
            <form onSubmit={sendReportEmail}>
              <div className="form-group" style={{ marginBottom: 16 }}>
                <label>{t('emailModal.clientEmail')}</label>
                <input type="email" required value={reportEmailTo} onChange={e => setReportEmailTo(e.target.value)} autoFocus />
              </div>

              {clientContacts.filter(c => c.email).length > 0 && (
                <div className="form-group" style={{ marginBottom: 16 }}>
                  <label>{t('emailModal.cc')}</label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, border: '1.5px solid var(--border)', borderRadius: 8, padding: '10px 12px' }}>
                    {clientContacts.filter(c => c.email).map(c => (
                      <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                        <input type="checkbox" checked={reportEmailCc.includes(c.email)} onChange={() => toggleReportCcContact(c.email)} />
                        <span style={{ fontWeight: 600 }}>{c.name}</span>
                        <span style={{ color: 'var(--muted)' }}>{c.email}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="form-group" style={{ marginBottom: 20 }}>
                <label>{t('emailModal.extraCc')}</label>
                <input value={reportEmailCcExtra} onChange={e => setReportEmailCcExtra(e.target.value)} placeholder="correo1@ejemplo.com, correo2@ejemplo.com" />
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button type="submit" className="btn btn-primary" disabled={sendingReport} style={{ flex: 1, justifyContent: 'center' }}>
                  {sendingReport ? t('emailModal.sending') : `📤 ${t('common.send')}`}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setEmailingReportId(null)}>{t('common.cancel')}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {cableCalcTarget && (
        <CableCalculator
          vendorOptions={vendorOptions}
          catalogItems={catalogItems}
          onAdd={item => { addPrefilledLineItem(item, cableCalcTarget); setCableCalcTarget(null); }}
          onClose={() => setCableCalcTarget(null)}
        />
      )}
      {planImportTarget && (
        <PlanImportModal
          catalogItems={catalogItems}
          clientId={job.client_id || null}
          jobId={job.id}
          onAddAll={lines => addLinesFromPlan(lines, planImportTarget)}
          onClose={() => setPlanImportTarget(null)}
        />
      )}
    </div>
  );
}
