import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'

const DIFFICULTIES = ['beginner', 'intermediate', 'advanced']
const QUICK_LANGS = ['it', 'es', 'fr', 'de', 'hi', 'pt', 'ar']

const EMPTY_FORM = {
  id: null,
  bundled: false,
  mediaAttribution: null,
  name: '',
  bodyPart: '',
  target: '',
  secondaryMuscles: '',
  equipment: 'body weight',
  category: 'strength',
  difficulty: 'intermediate',
  description: '',
  instructions: '',
  mediaStillUrl: '',
  mediaVideoUrl: '',
  enabled: true,
  translations: {},
  removedLangs: [],
}

function toLines(val) {
  if (Array.isArray(val)) return val.join('\n')
  return typeof val === 'string' ? val : ''
}

function toArray(str) {
  return String(str || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

function exerciseToForm(ex) {
  const translations = {}
  if (ex.translations && typeof ex.translations === 'object') {
    for (const [lang, entry] of Object.entries(ex.translations)) {
      if (!entry || typeof entry !== 'object') continue
      translations[lang] = {
        name: entry.name || '',
        description: entry.description || '',
        instructions: toLines(entry.instructions),
      }
    }
  }
  return {
    id: ex.id,
    bundled: !!ex.bundled,
    mediaAttribution: ex.mediaAttribution || null,
    name: ex.name || '',
    bodyPart: ex.bodyPart || '',
    target: ex.target || '',
    secondaryMuscles: Array.isArray(ex.secondaryMuscles) ? ex.secondaryMuscles.join(', ') : '',
    equipment: ex.equipment || 'body weight',
    category: ex.category || 'strength',
    difficulty: ex.difficulty || 'intermediate',
    description: ex.description || '',
    instructions: toLines(ex.instructions),
    mediaStillUrl: ex.mediaStillUrl || ex.mediaPath || '',
    mediaVideoUrl: ex.mediaVideoUrl || ex.clipPath || '',
    enabled: ex.enabled !== false,
    translations,
    removedLangs: [],
  }
}

export default function AdminExercisesPanel({ tick = 0 }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [tab, setTab] = useState('exercises')
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState({
    muscle: '',
    equipment: '',
    difficulty: '',
    category: '',
    enabled: '',
  })
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')

  const [editor, setEditor] = useState(null)
  const [saving, setSaving] = useState(false)
  const [formErr, setFormErr] = useState('')
  const [newLang, setNewLang] = useState('')

  const [categories, setCategories] = useState([])
  const [catLoading, setCatLoading] = useState(false)
  const [catError, setCatError] = useState('')
  const [catForm, setCatForm] = useState({ id: '', name: '', description: '', enabled: true })
  const [catEditorOpen, setCatEditorOpen] = useState(false)
  const [catSaving, setCatSaving] = useState(false)

  const loadExercises = useCallback(async (targetPage = page) => {
    setLoading(true)
    setError('')
    try {
      const qs = new URLSearchParams()
      if (query.trim()) qs.set('q', query.trim())
      if (filters.muscle) qs.set('muscle', filters.muscle)
      if (filters.equipment) qs.set('equipment', filters.equipment)
      if (filters.difficulty) qs.set('difficulty', filters.difficulty)
      if (filters.category) qs.set('category', filters.category)
      if (filters.enabled !== '') qs.set('enabled', filters.enabled)
      qs.set('page', String(targetPage))
      qs.set('limit', '50')
      const res = await api('/api/admin/exercises?' + qs.toString())
      setData(res)
    } catch (e) {
      setError(e?.message || adminT('Failed to load exercises'))
    } finally {
      setLoading(false)
    }
  }, [query, filters, page])

  const loadCategories = useCallback(async () => {
    setCatLoading(true)
    setCatError('')
    try {
      const res = await api('/api/admin/catalogue/categories')
      setCategories(Array.isArray(res?.items) ? res.items : [])
    } catch (e) {
      setCatError(e?.message || adminT('Failed to load categories'))
    } finally {
      setCatLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => { loadExercises(page) }, query ? 220 : 0)
    return () => clearTimeout(timer)
  }, [loadExercises, page, tick, query])

  useEffect(() => {
    if (tab === 'categories') loadCategories()
  }, [tab, tick, loadCategories])

  const setFilter = (key, val) => {
    setPage(1)
    setFilters(prev => ({ ...prev, [key]: val }))
  }

  const toggleEnabled = async ex => {
    setBusyId(ex.id)
    try {
      const res = await api(`/api/admin/exercises/${encodeURIComponent(ex.id)}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled: ex.enabled === false }),
      })
      const updated = res?.exercise
      if (updated) {
        setData(prev => prev ? {
          ...prev,
          items: (prev.items || []).map(it => it.id === updated.id ? updated : it),
        } : prev)
        if (editor?.id === updated.id) setEditor(exerciseToForm(updated))
      } else {
        await loadExercises(page)
      }
      toast(updated?.enabled !== false ? adminT('Exercise enabled') : adminT('Exercise disabled'))
    } catch (e) {
      toast(e?.message || adminT('Could not update exercise'))
    } finally {
      setBusyId('')
    }
  }

  const addTranslationLang = code => {
    const clean = String(code || '').trim().toLowerCase()
    if (!clean) return
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(clean)) {
      toast(adminT('Enter a valid language code (e.g. it, es, hi, pt-BR)'))
      return
    }
    setEditor(prev => {
      if (!prev) return prev
      if (prev.translations[clean]) return prev
      return {
        ...prev,
        removedLangs: prev.removedLangs.filter(l => l !== clean),
        translations: {
          ...prev.translations,
          [clean]: { name: '', description: '', instructions: '' },
        },
      }
    })
    setNewLang('')
  }

  const removeTranslationLang = lang => {
    setEditor(prev => {
      if (!prev) return prev
      const nextTrans = { ...prev.translations }
      delete nextTrans[lang]
      return {
        ...prev,
        translations: nextTrans,
        removedLangs: prev.id && !prev.removedLangs.includes(lang) ? [...prev.removedLangs, lang] : prev.removedLangs,
      }
    })
  }

  const saveExercise = async e => {
    e.preventDefault()
    if (!editor) return
    setFormErr('')
    if (!editor.name.trim()) { setFormErr(adminT('Exercise name is required.')); return }
    if (!editor.bodyPart.trim()) { setFormErr(adminT('Body part is required.')); return }
    if (!editor.target.trim()) { setFormErr(adminT('Target muscle is required.')); return }

    const translations = {}
    for (const [lang, entry] of Object.entries(editor.translations || {})) {
      const instr = toLines(entry.instructions).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      translations[lang] = {
        name: (entry.name || '').trim(),
        description: (entry.description || '').trim(),
        ...(instr.length ? { instructions: instr } : {}),
      }
    }
    if (editor.id) {
      for (const lang of editor.removedLangs || []) {
        if (!(lang in translations)) translations[lang] = null
      }
    }

    const payload = {
      name: editor.name.trim(),
      bodyPart: editor.bodyPart.trim(),
      target: editor.target.trim(),
      secondaryMuscles: toArray(editor.secondaryMuscles),
      equipment: editor.equipment.trim() || 'body weight',
      category: editor.category.trim() || 'strength',
      difficulty: editor.difficulty || 'intermediate',
      description: editor.description.trim(),
      instructions: editor.instructions,
      mediaStillUrl: editor.mediaStillUrl.trim() || null,
      mediaVideoUrl: editor.mediaVideoUrl.trim() || null,
      enabled: !!editor.enabled,
      translations,
    }

    setSaving(true)
    try {
      if (editor.id) {
        await api(`/api/admin/exercises/${encodeURIComponent(editor.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
        toast(adminT('Exercise updated'))
      } else {
        await api('/api/admin/exercises', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        toast(adminT('Custom exercise created'))
      }
      setEditor(null)
      await loadExercises(page)
    } catch (e2) {
      setFormErr(e2?.message || adminT('Could not save exercise'))
    } finally {
      setSaving(false)
    }
  }

  const saveCategory = async e => {
    e.preventDefault()
    if (!catForm.name.trim()) {
      toast(adminT('Category name is required'))
      return
    }
    setCatSaving(true)
    try {
      await api('/api/admin/catalogue/categories', {
        method: 'POST',
        body: JSON.stringify({
          id: catForm.id.trim() || undefined,
          name: catForm.name.trim(),
          description: catForm.description.trim(),
          enabled: !!catForm.enabled,
        }),
      })
      toast(adminT('Category saved'))
      setCatForm({ id: '', name: '', description: '', enabled: true })
      setCatEditorOpen(false)
      await Promise.all([loadCategories(), loadExercises(page)])
    } catch (e2) {
      toast(e2?.message || adminT('Could not save category'))
    } finally {
      setCatSaving(false)
    }
  }

  const toggleCategory = async cat => {
    setBusyId('cat:' + cat.id)
    try {
      await api('/api/admin/catalogue/categories', {
        method: 'POST',
        body: JSON.stringify({
          id: cat.id,
          name: cat.name,
          description: cat.description || '',
          enabled: cat.enabled === false,
        }),
      })
      toast(cat.enabled === false ? adminT('Category enabled') : adminT('Category disabled'))
      await loadCategories()
    } catch (e2) {
      toast(e2?.message || adminT('Could not update category'))
    } finally {
      setBusyId('')
    }
  }

  const filterMeta = data?.filters || {}
  const equipmentOpts = filterMeta.equipment || filterMeta.equipments || []
  const muscleOpts = filterMeta.muscles || []
  const categoryOpts = filterMeta.categories || []
  const difficultyOpts = filterMeta.difficulties || DIFFICULTIES
  const items = data?.items || []
  const totalPages = Math.max(1, Number(data?.totalPages ?? data?.pages) || 1)
  const totalCount = Number(data?.total) || 0

  return <div className="list" style={{ gap: 12 }}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('Exercise Catalogue')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Manage built-in exercise overrides, custom ADM_ exercises, multilingual translations, media links, and categories.')}
          </div>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Button type="button" size="sm" icon="plus" variant="primary" onClick={() => { setTab('exercises'); setFormErr(''); setEditor({ ...EMPTY_FORM }) }}>
            {adminT('New exercise')}
          </Button>
          <Button type="button" size="sm" icon="reset" onClick={() => tab === 'categories' ? loadCategories() : loadExercises(page)}>
            {adminT('Refresh')}
          </Button>
        </div>
      </div>

      <div className="adm-result" role="note" style={{ marginTop: 12 }}>
        <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
          <Icon name="info" style={{ flex: 'none', marginTop: 2 }} />
          <div>
            <b>{adminT('Media license & attribution notice (read-only)')}</b>
            <div className="small dim">
              {adminT('Gym visual © Aliaksandr Makatserchyk — catalogue/media/NOTICE.md. Bundled media attribution cannot be removed or modified; assets are licensed strictly for use within GymOn / openGym.')}
            </div>
          </div>
        </div>
      </div>

      <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <button type="button" className={'chip' + (tab === 'exercises' ? ' on' : '')} aria-pressed={tab === 'exercises'} onClick={() => setTab('exercises')}>
          {adminT('Exercises')} {data ? `(${totalCount})` : ''}
        </button>
        <button type="button" className={'chip' + (tab === 'categories' ? ' on' : '')} aria-pressed={tab === 'categories'} onClick={() => setTab('categories')}>
          {adminT('Categories')} {categories.length ? `(${categories.length})` : ''}
        </button>
      </div>
    </div>

    {tab === 'exercises' && editor && createPortal((
      <form className="card adm-editor-dialog" role="dialog" aria-modal="true" onSubmit={saveExercise} style={{ borderColor: 'var(--acc)' }}>
        <div className="row between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>
            {editor.id ? adminT('Edit exercise: {0}', editor.id) : adminT('Create custom exercise')}
          </h3>
          <Button type="button" size="sm" icon="xmark" onClick={() => setEditor(null)}>{adminT('Close')}</Button>
        </div>

        {editor.bundled && (
          <div className="adm-hint" style={{ marginTop: 0 }}>
            {adminT('Bundled exercise: edits are saved as server overrides without altering the underlying read-only file.')}{' '}
            {editor.mediaAttribution?.copyright ? `(${editor.mediaAttribution.copyright})` : ''}
          </div>
        )}

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '2 1 220px' }}>
            <label>{adminT('Exercise name')}</label>
            <TextField value={editor.name} maxLength={160} onChange={e => setEditor(p => ({ ...p, name: e.target.value }))} placeholder={adminT('e.g. Incline Dumbbell Press')} />
          </div>
          <div className="adm-field" style={{ flex: '1 1 150px' }}>
            <label>{adminT('Difficulty')}</label>
            <select className="adm-select" value={editor.difficulty} onChange={e => setEditor(p => ({ ...p, difficulty: e.target.value }))}>
              {DIFFICULTIES.map(d => <option key={d} value={d}>{adminT(d)}</option>)}
            </select>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '1 1 160px' }}>
            <label>{adminT('Body part')}</label>
            <TextField list="adm-ex-bodyparts" value={editor.bodyPart} maxLength={60} onChange={e => setEditor(p => ({ ...p, bodyPart: e.target.value }))} placeholder={adminT('e.g. chest')} />
            <datalist id="adm-ex-bodyparts">
              {(filterMeta.bodyParts || []).map(v => <option key={v} value={v} />)}
            </datalist>
          </div>
          <div className="adm-field" style={{ flex: '1 1 160px' }}>
            <label>{adminT('Target muscle')}</label>
            <TextField list="adm-ex-targets" value={editor.target} maxLength={60} onChange={e => setEditor(p => ({ ...p, target: e.target.value }))} placeholder={adminT('e.g. pectorals')} />
            <datalist id="adm-ex-targets">
              {(filterMeta.targets || []).map(v => <option key={v} value={v} />)}
            </datalist>
          </div>
          <div className="adm-field" style={{ flex: '1 1 160px' }}>
            <label>{adminT('Equipment')}</label>
            <TextField list="adm-ex-equipment" value={editor.equipment} maxLength={60} onChange={e => setEditor(p => ({ ...p, equipment: e.target.value }))} />
            <datalist id="adm-ex-equipment">
              {equipmentOpts.map(v => <option key={v} value={v} />)}
            </datalist>
          </div>
          <div className="adm-field" style={{ flex: '1 1 160px' }}>
            <label>{adminT('Category')}</label>
            <TextField list="adm-ex-categories" value={editor.category} maxLength={60} onChange={e => setEditor(p => ({ ...p, category: e.target.value }))} />
            <datalist id="adm-ex-categories">
              {categoryOpts.map(v => <option key={v} value={v} />)}
            </datalist>
          </div>
        </div>

        <div className="adm-field">
          <label>{adminT('Secondary muscles (comma-separated)')}</label>
          <TextField value={editor.secondaryMuscles} onChange={e => setEditor(p => ({ ...p, secondaryMuscles: e.target.value }))} placeholder={adminT('e.g. triceps, anterior deltoid')} />
        </div>

        <div className="adm-field">
          <label>{adminT('Description')}</label>
          <TextArea rows={2} value={editor.description} onChange={e => setEditor(p => ({ ...p, description: e.target.value }))} />
        </div>

        <div className="adm-field">
          <label>{adminT('Instructions (one step per line)')}</label>
          <TextArea rows={4} value={editor.instructions} onChange={e => setEditor(p => ({ ...p, instructions: e.target.value }))} placeholder={adminT('Step 1...\nStep 2...')} />
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '1 1 220px' }}>
            <label>{adminT('Media image URL (/path or https://)')}</label>
            <TextField value={editor.mediaStillUrl} onChange={e => setEditor(p => ({ ...p, mediaStillUrl: e.target.value }))} placeholder="/exercise-media/still/..." />
          </div>
          <div className="adm-field" style={{ flex: '1 1 220px' }}>
            <label>{adminT('Media video URL (/path or https://)')}</label>
            <TextField value={editor.mediaVideoUrl} onChange={e => setEditor(p => ({ ...p, mediaVideoUrl: e.target.value }))} placeholder="/exercise-media/clip/..." />
          </div>
        </div>

        <div className="row between" style={{ margin: '8px 0 12px' }}>
          <span className="small" style={{ fontWeight: 600 }}>{adminT('Enabled in catalogue')}</span>
          <Switch checked={editor.enabled} aria-label={adminT('Enabled in catalogue')} onChange={v => setEditor(p => ({ ...p, enabled: v }))} />
        </div>

        <div style={{ borderTop: 'var(--hair) solid var(--sep)', paddingTop: 12, marginTop: 8 }}>
          <div className="adm-group-t">{adminT('Multilingual translations')}</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {QUICK_LANGS.filter(l => !editor.translations[l]).map(l => (
              <button key={l} type="button" className="chip" onClick={() => addTranslationLang(l)}>+ {l.toUpperCase()}</button>
            ))}
            <input
              className="field"
              style={{ width: 120, minHeight: 36 }}
              value={newLang}
              onChange={e => setNewLang(e.target.value)}
              placeholder={adminT('Lang code')}
              aria-label={adminT('Language code')}
            />
            <Button type="button" size="sm" onClick={() => addTranslationLang(newLang)}>{adminT('Add language')}</Button>
          </div>

          {Object.entries(editor.translations).map(([lang, entry]) => (
            <div key={lang} style={{ padding: 10, borderRadius: 12, background: 'var(--surface-2)', marginBottom: 8 }}>
              <div className="row between" style={{ marginBottom: 6 }}>
                <span className="adm-pill acc">{lang.toUpperCase()}</span>
                <Button type="button" size="xs" variant="danger" onClick={() => removeTranslationLang(lang)}>{adminT('Remove')}</Button>
              </div>
              <div className="adm-field">
                <label>{adminT('Translated name ({0})', lang)}</label>
                <TextField value={entry.name} onChange={e => setEditor(p => ({
                  ...p,
                  translations: { ...p.translations, [lang]: { ...entry, name: e.target.value } },
                }))} />
              </div>
              <div className="adm-field">
                <label>{adminT('Translated description ({0})', lang)}</label>
                <TextArea rows={2} value={entry.description} onChange={e => setEditor(p => ({
                  ...p,
                  translations: { ...p.translations, [lang]: { ...entry, description: e.target.value } },
                }))} />
              </div>
              <div className="adm-field" style={{ marginBottom: 0 }}>
                <label>{adminT('Translated instructions ({0}, one step per line)', lang)}</label>
                <TextArea rows={2} value={entry.instructions} onChange={e => setEditor(p => ({
                  ...p,
                  translations: { ...p.translations, [lang]: { ...entry, instructions: e.target.value } },
                }))} />
              </div>
            </div>
          ))}
        </div>

        {formErr && <div className="adm-result bad" role="alert">{formErr}</div>}

        <div className="adm-actions">
          <Button type="submit" variant="primary" disabled={saving}>{saving ? adminT('Saving…') : adminT('Save exercise')}</Button>
          <Button type="button" onClick={() => setEditor(null)}>{adminT('Cancel')}</Button>
        </div>
      </form>
    ), document.body)}

    {tab === 'exercises' && (
      <div className="card">
        <div className="adm-search">
          <Icon name="magnifier" />
          <input
            value={query}
            onChange={e => { setPage(1); setQuery(e.target.value) }}
            placeholder={adminT('Search exercises by name, muscle, equipment or ID')}
            aria-label={adminT('Search exercises')}
          />
          {query && (
            <button type="button" className="adm-search-clear" aria-label={adminT('Clear search')} onClick={() => { setPage(1); setQuery('') }}>
              <Icon name="xmark" />
            </button>
          )}
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '8px 0 12px' }}>
          <select className="adm-select" style={{ flex: '1 1 140px' }} aria-label={adminT('Filter by muscle')} value={filters.muscle} onChange={e => setFilter('muscle', e.target.value)}>
            <option value="">{adminT('All muscles')}</option>
            {muscleOpts.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className="adm-select" style={{ flex: '1 1 140px' }} aria-label={adminT('Filter by equipment')} value={filters.equipment} onChange={e => setFilter('equipment', e.target.value)}>
            <option value="">{adminT('All equipment')}</option>
            {equipmentOpts.map(eq => <option key={eq} value={eq}>{eq}</option>)}
          </select>
          <select className="adm-select" style={{ flex: '1 1 130px' }} aria-label={adminT('Filter by difficulty')} value={filters.difficulty} onChange={e => setFilter('difficulty', e.target.value)}>
            <option value="">{adminT('All difficulties')}</option>
            {difficultyOpts.map(d => <option key={d} value={d}>{adminT(d)}</option>)}
          </select>
          <select className="adm-select" style={{ flex: '1 1 140px' }} aria-label={adminT('Filter by category')} value={filters.category} onChange={e => setFilter('category', e.target.value)}>
            <option value="">{adminT('All categories')}</option>
            {categoryOpts.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="adm-select" style={{ flex: '1 1 120px' }} aria-label={adminT('Filter by status')} value={filters.enabled} onChange={e => setFilter('enabled', e.target.value)}>
            <option value="">{adminT('All statuses')}</option>
            <option value="true">{adminT('Enabled')}</option>
            <option value="false">{adminT('Disabled')}</option>
          </select>
        </div>

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Could not load exercises')}</b>{error}</div>}
        {loading && !items.length && <div className="adm-empty">{adminT('Loading exercises…')}</div>}
        {!loading && !error && !items.length && <div className="adm-empty">{adminT('No matching exercises found.')}</div>}

        <div className="list">
          {items.map(ex => {
            const transCount = ex.translations ? Object.keys(ex.translations).length : 0
            return (
              <div key={ex.id} className="item" style={{ alignItems: 'flex-start', opacity: ex.enabled === false ? 0.6 : 1 }}>
                {ex.mediaStillUrl && (
                  <img
                    src={ex.mediaStillUrl}
                    alt=""
                    style={{ width: 44, height: 44, borderRadius: 8, objectFit: 'cover', flex: 'none', background: 'var(--surface-2)' }}
                    onError={e => { e.currentTarget.style.display = 'none' }}
                  />
                )}
                <div className="grow">
                  <div className="tt" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span>{ex.name}</span>
                    <span className={'adm-pill ' + (ex.enabled !== false ? 'ok' : 'bad')}>
                      {ex.enabled !== false ? adminT('enabled') : adminT('disabled')}
                    </span>
                    <span className={'adm-pill ' + (ex.bundled ? '' : 'acc')}>
                      {ex.bundled ? adminT('bundled') : adminT('custom')}
                    </span>
                  </div>
                  <div className="ss">
                    {ex.id} · {ex.bodyPart} → {ex.target} · {ex.equipment} · {ex.category} · {adminT(ex.difficulty || 'intermediate')}
                    {transCount > 0 ? ` · ${adminT('{0} translations', transCount)}` : ''}
                  </div>
                  {ex.mediaAttribution?.copyright && (
                    <div className="dim" style={{ fontSize: 'var(--fs-caption2)', marginTop: 2 }}>{ex.mediaAttribution.copyright}</div>
                  )}
                </div>
                <div className="row" style={{ gap: 6, flex: 'none', flexWrap: 'wrap' }}>
                  <Button type="button" size="xs" icon="pencil" onClick={() => { setFormErr(''); setEditor(exerciseToForm(ex)) }}>
                    {adminT('Edit')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={ex.enabled !== false ? 'danger' : 'primary'}
                    disabled={busyId === ex.id}
                    onClick={() => toggleEnabled(ex)}
                  >
                    {ex.enabled !== false ? adminT('Disable') : adminT('Enable')}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>

        {totalPages > 1 && (
          <div className="adm-pagination">
            <span>{adminT('Page {0} of {1} ({2} total)', page, totalPages, totalCount)}</span>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="adm-nav-btn" disabled={page <= 1 || loading} aria-label={adminT('Previous page')} onClick={() => setPage(p => Math.max(1, p - 1))}>
                <Icon name="chevronLeft" />
              </button>
              <button type="button" className="adm-nav-btn" disabled={page >= totalPages || loading} aria-label={adminT('Next page')} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>
                <Icon name="chevronRight" />
              </button>
            </div>
          </div>
        )}
      </div>
    )}

    {tab === 'categories' && (
      <>
        <div className="card">
          <div className="row between" style={{ gap: 10, marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>{adminT('Catalogue categories')}</h3>
            <Button type="button" size="sm" icon="plus" variant="primary" onClick={() => { setCatForm({ id: '', name: '', description: '', enabled: true }); setCatEditorOpen(true) }}>{adminT('Add category')}</Button>
          </div>
          {catError && <div className="adm-result bad" role="alert">{catError}</div>}
          {catLoading && !categories.length && <div className="adm-empty">{adminT('Loading categories…')}</div>}
          {!catLoading && !categories.length && <div className="adm-empty">{adminT('No categories found.')}</div>}
          <div className="list">
            {categories.map(cat => (
              <div key={cat.id} className="item">
                <div className="grow">
                  <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span>{cat.name}</span>
                    <span className="adm-pill">{cat.id}</span>
                    <span className={'adm-pill ' + (cat.enabled !== false ? 'ok' : 'bad')}>
                      {cat.enabled !== false ? adminT('enabled') : adminT('disabled')}
                    </span>
                  </div>
                  <div className="ss">
                    {adminT('{0} exercises', cat.exerciseCount ?? 0)}{cat.description ? ' · ' + cat.description : ''}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <Button type="button" size="xs" icon="pencil" onClick={() => { setCatForm({ id: cat.id, name: cat.name, description: cat.description || '', enabled: cat.enabled !== false }); setCatEditorOpen(true) }}>
                    {adminT('Edit')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={cat.enabled !== false ? 'danger' : 'primary'}
                    disabled={busyId === 'cat:' + cat.id}
                    onClick={() => toggleCategory(cat)}
                  >
                    {cat.enabled !== false ? adminT('Disable') : adminT('Enable')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
        {catEditorOpen && createPortal(<div className="adm-plan-dialog-wrap" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setCatEditorOpen(false) }}>
          <form className="adm-plan-dialog" role="dialog" aria-modal="true" aria-labelledby="adm-category-title" onSubmit={saveCategory}>
            <div className="row between" style={{ gap: 10, marginBottom: 14 }}>
              <div><h3 id="adm-category-title" style={{ margin: '0 0 3px' }}>{catForm.id ? adminT('Edit category: {0}', catForm.id) : adminT('Add category')}</h3><div className="adm-lead" style={{ margin: 0 }}>{adminT('Set a category name and optional details for the exercise catalogue.')}</div></div>
              <Button type="button" size="sm" icon="xmark" onClick={() => setCatEditorOpen(false)}>{adminT('Close')}</Button>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <div className="adm-field" style={{ flex: '1 1 160px' }}><label>{adminT('Category ID (optional slug)')}</label><TextField value={catForm.id} onChange={e => setCatForm(p => ({ ...p, id: e.target.value }))} placeholder={adminT('e.g. mobility')} /></div>
              <div className="adm-field" style={{ flex: '2 1 200px' }}><label>{adminT('Category name')}</label><TextField value={catForm.name} onChange={e => setCatForm(p => ({ ...p, name: e.target.value }))} placeholder={adminT('e.g. Mobility')} /></div>
            </div>
            <div className="adm-field"><label>{adminT('Description')}</label><TextArea rows={2} value={catForm.description} onChange={e => setCatForm(p => ({ ...p, description: e.target.value }))} /></div>
            <div className="row between" style={{ marginBottom: 10 }}><span className="small" style={{ fontWeight: 600 }}>{adminT('Enabled')}</span><Switch checked={catForm.enabled} aria-label={adminT('Category enabled')} onChange={v => setCatForm(p => ({ ...p, enabled: v }))} /></div>
            <div className="adm-actions"><Button type="submit" variant="primary" disabled={catSaving}>{catSaving ? adminT('Saving…') : adminT('Save category')}</Button><Button type="button" disabled={catSaving} onClick={() => setCatEditorOpen(false)}>{adminT('Cancel')}</Button></div>
          </form>
        </div>, document.body)}
      </>
    )}
  </div>
}
