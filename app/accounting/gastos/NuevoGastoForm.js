'use client';
import { useState, useMemo } from 'react';
import { supabase } from '../../../lib/supabase';
import { useTranslations } from 'next-intl';

import { uploadJobPhoto } from '../../../lib/uploadJobPhoto';
const expenseCategoryDefs = [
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

function jobLabel(j) { return `${j.job_number ? j.job_number + ' — ' : ''}${j.title}`; }

export default function NuevoGastoForm({ jobs = [], onSaved, onCancel }) {
  const t = useTranslations('accounting.newGastoForm');
  const expenseCategories = useMemo(() => expenseCategoryDefs.map(c => ({ value: c.value, label: t(`expenseCategories.${c.key}`) })), [t]);
  const [jobSearch, setJobSearch] = useState('');
  const [jobId, setJobId] = useState('');
  const [form, setForm] = useState({
    category: 'materiales',
    description: '',
    vendor: '',
    amount: '',
    expense_date: new Date().toISOString().slice(0, 10),
  });
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  function handleJobSearchChange(value) {
    setJobSearch(value);
    const match = jobs.find(j => jobLabel(j) === value);
    setJobId(match ? match.id : '');
  }

  function handlePhoto(file) {
    if (!file) return;
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
  }

  async function save() {
    if (!form.description.trim() || !form.amount) return;
    setSaving(true);
    setError('');
    let receiptPath = null;
    if (photoFile) {
      const ext = photoFile.name.split('.').pop();
      const path = jobId ? `${jobId}/expenses/${Date.now()}.${ext}` : `general/${Date.now()}.${ext}`;
      const { path: finalPath, error: upErr } = await uploadJobPhoto(path, photoFile);
      if (!upErr) receiptPath = finalPath;
    }
    const { data, error: err } = await supabase.from('expenses').insert([{
      job_id: jobId || null,
      category: form.category,
      description: form.description.trim(),
      vendor: form.vendor.trim() || null,
      amount: parseFloat(form.amount) || 0,
      expense_date: form.expense_date,
      receipt_url: receiptPath,
    }]).select('*, jobs(title, job_number)').single();
    setSaving(false);
    if (err) { setError(err.message); return; }
    // La tabla enseña el recibo con URLs firmadas que arma el servidor; la fila
    // recién insertada no pasa por ahí, así que se firman aquí para que la
    // miniatura salga sin recargar la página.
    let row = data;
    if (row && receiptPath) {
      const sign = (opts) => supabase.storage.from('Job-photos').createSignedUrl(receiptPath, 3600, opts);
      const [{ data: full }, { data: thumb }] = await Promise.all([
        sign(undefined),
        sign({ transform: { width: 200, height: 200, resize: 'contain' } }),
      ]);
      row = { ...row, receipt_signed_url: full?.signedUrl ?? null, receipt_thumb_url: thumb?.signedUrl ?? full?.signedUrl ?? null };
    }
    if (row && onSaved) onSaved(row);
  }

  return (
    <div className="card" style={{ marginBottom: 20, borderLeft: '4px solid var(--amber)' }}>
      <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--navy)', marginBottom: 16 }}>{t('title')}</p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
        <div className="form-group">
          <label>{t('categoryLabel')}</label>
          <select value={form.category} onChange={e => set('category', e.target.value)}>
            {expenseCategories.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label>{t('dateLabel')}</label>
          <input type="date" value={form.expense_date} onChange={e => set('expense_date', e.target.value)} />
        </div>
        <div className="form-group" style={{ gridColumn: '1 / -1' }}>
          <label>{t('descriptionLabel')}</label>
          <input value={form.description} onChange={e => set('description', e.target.value)} placeholder={t('descriptionPlaceholder')} />
        </div>
        <div className="form-group">
          <label>{t('vendorLabel')}</label>
          <input value={form.vendor} onChange={e => set('vendor', e.target.value)} placeholder={t('vendorPlaceholder')} />
        </div>
        <div className="form-group">
          <label>{t('amountLabel')}</label>
          <input type="number" step="0.01" value={form.amount} onChange={e => set('amount', e.target.value)} placeholder="0.00" />
        </div>
        <div className="form-group" style={{ gridColumn: '1 / -1' }}>
          <label>{t('jobLabel')}</label>
          <input list="gasto-job-datalist" value={jobSearch} onChange={e => handleJobSearchChange(e.target.value)} placeholder={t('jobPlaceholder')} />
          <datalist id="gasto-job-datalist">
            {jobs.map(j => <option key={j.id} value={jobLabel(j)} />)}
          </datalist>
        </div>
      </div>

      {error && <p style={{ color: 'var(--warn)', fontSize: 13, marginBottom: 12 }}>{error}</p>}

      {photoPreview && (
        <img src={photoPreview} alt={t('receiptAlt')} style={{ width: 100, height: 100, objectFit: 'cover', borderRadius: 8, marginBottom: 12 }} />
      )}

      <div style={{ display: 'flex', gap: 10 }}>
        <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
          {t('receiptButton')}
          <input type="file" accept="image/*" onChange={e => handlePhoto(e.target.files?.[0])} style={{ display: 'none' }} />
        </label>
        <button className="btn btn-primary" onClick={save} disabled={saving || !form.description.trim() || !form.amount}>
          {saving ? t('saving') : t('save')}
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>{t('cancel')}</button>
      </div>
    </div>
  );
}
