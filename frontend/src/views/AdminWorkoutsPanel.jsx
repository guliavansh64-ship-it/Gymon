import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'

const DEFAULT_DIFFICULTIES = [
  { id: 'beginner', name: 'Beginner' },
  { id: 'intermediate', name: 'Intermediate' },
  { id: 'advanced', name: 'Advanced' },
]

function emptyWorkout(goals) {
  return {
    id: null,
    title: '',
    description: '',
    goal: goals?.[0]?.id || 'strength',
    difficulty: 'intermediate',
    durationWeeks: 4,
    daysPerWeek: 3,
    targetMuscles: '',
    exercises: [],
    schedule: [],
    enabled: true,
  }
}

function workoutToForm(w) {
  return {
    id: w.id,
    title: w.title || '',
    description: w.description || '',
    goal: w.goal || 'strength',
    difficulty: w.difficulty || 'intermediate',
    durationWeeks: Number(w.durationWeeks) || 4,
    daysPerWeek: Number(w.daysPerWeek) || 3,
    targetMuscles: Array.isArray(w.targetMuscles) ? w.targetMuscles.join(', ') : '',
    exercises: (w.exercises || []).map(ex => ({
      id: ex.id || ex.exerciseId || '',
      name: ex.name || ex.id || ex.exerciseId || '',
      sets: Number(ex.sets) || 3,
      reps: String(ex.reps ?? '10'),
      restSec: Number(ex.restSec ?? 60),
      notes: ex.notes || '',
    })),
    schedule: (w.schedule || []).map((d, idx) => ({
      day: Number(d.day) || idx + 1,
      title: d.title || d.label || adminT('Day {0}', idx + 1),
      restDay: !!d.restDay,
      notes: d.notes || '',
      exercises: (d.exercises || []).map(ex => ({
        id: ex.id || ex.exerciseId || '',
        name: ex.name || ex.id || ex.exerciseId || '',
        sets: Number(ex.sets) || 3,
        reps: String(ex.reps ?? '10'),
        restSec: Number(ex.restSec ?? 60),
        notes: ex.notes || '',
      })),
    })),
    enabled: w.enabled !== false,
  }
}

function emptyProgram(goals) {
  return {
    id: null,
    name: '',
    goal: goals?.[0]?.id || 'strength',
    difficulty: 'intermediate',
    weeks: 4,
    description: '',
    workoutIds: [],
    enabled: true,
  }
}

function programToForm(p) {
  return {
    id: p.id,
    name: p.name || '',
    goal: p.goal || 'strength',
    difficulty: p.difficulty || 'intermediate',
    weeks: Number(p.weeks) || 4,
    description: p.description || '',
    workoutIds: Array.isArray(p.workoutIds) ? [...p.workoutIds] : [],
    enabled: p.enabled !== false,
  }
}

export default function AdminWorkoutsPanel({ tick = 0 }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [tab, setTab] = useState('workouts')
  const [filters, setFilters] = useState({ q: '', goal: '', difficulty: '', enabled: '' })
  const [workouts, setWorkouts] = useState([])
  const [programs, setPrograms] = useState([])
  const [goals, setGoals] = useState([])
  const [difficulties, setDifficulties] = useState(DEFAULT_DIFFICULTIES)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [wEditor, setWEditor] = useState(null)
  const [wSaving, setWSaving] = useState(false)
  const [wErr, setWErr] = useState('')

  const [pEditor, setPEditor] = useState(null)
  const [pSaving, setPSaving] = useState(false)
  const [pErr, setPErr] = useState('')

  // Quick exercise picker for workout builder
  const [exQuery, setExQuery] = useState('')
  const [exHits, setExHits] = useState([])
  const [exSearching, setExSearching] = useState(false)
  const [targetDayIdx, setTargetDayIdx] = useState(-1) // -1 = main exercises list, >=0 = schedule day index

  const buildFilterQs = useCallback(() => {
    const qs = new URLSearchParams()
    if (filters.q.trim()) qs.set('q', filters.q.trim())
    if (filters.goal) qs.set('goal', filters.goal)
    if (filters.difficulty) qs.set('difficulty', filters.difficulty)
    if (filters.enabled !== '') qs.set('enabled', filters.enabled)
    return qs.toString()
  }, [filters])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const qs = buildFilterQs()
      const suffix = qs ? `?${qs}` : ''
      const [wRes, pRes] = await Promise.all([
        api('/api/admin/workouts' + suffix),
        api('/api/admin/programs' + suffix),
      ])
      setWorkouts(Array.isArray(wRes?.items) ? wRes.items : [])
      setPrograms(Array.isArray(pRes?.items) ? pRes.items : [])
      const nextGoals = wRes?.goals || pRes?.goals || []
      const nextDiffs = wRes?.difficulties || pRes?.difficulties || DEFAULT_DIFFICULTIES
      if (nextGoals.length) setGoals(nextGoals)
      if (nextDiffs.length) setDifficulties(nextDiffs)
    } catch (e) {
      setError(e?.message || adminT('Failed to load workouts and programs'))
    } finally {
      setLoading(false)
    }
  }, [buildFilterQs])

  useEffect(() => {
    const timer = setTimeout(() => { loadAll() }, filters.q ? 220 : 0)
    return () => clearTimeout(timer)
  }, [loadAll, tick, filters.q])

  useEffect(() => {
    if (!wEditor) return
    let alive = true
    setExSearching(true)
    const timer = setTimeout(() => {
      api('/api/admin/exercises?q=' + encodeURIComponent(exQuery.trim()) + '&limit=20')
        .then(r => { if (alive) setExHits(Array.isArray(r?.items) ? r.items : []) })
        .catch(() => { if (alive) setExHits([]) })
        .finally(() => { if (alive) setExSearching(false) })
    }, 200)
    return () => { alive = false; clearTimeout(timer) }
  }, [wEditor, exQuery])

  const attachExercise = ex => {
    const entry = { id: ex.id, name: ex.name, sets: 3, reps: '10', restSec: 60, notes: '' }
    setWEditor(prev => {
      if (!prev) return prev
      if (targetDayIdx >= 0 && prev.schedule[targetDayIdx]) {
        const nextSched = prev.schedule.map((d, i) => i === targetDayIdx
          ? { ...d, exercises: [...d.exercises, entry] }
          : d)
        return { ...prev, schedule: nextSched }
      }
      return { ...prev, exercises: [...prev.exercises, entry] }
    })
  }

  const updateExerciseRow = (dayIdx, rowIdx, patch) => {
    setWEditor(prev => {
      if (!prev) return prev
      if (dayIdx < 0) {
        return { ...prev, exercises: prev.exercises.map((r, i) => i === rowIdx ? { ...r, ...patch } : r) }
      }
      return {
        ...prev,
        schedule: prev.schedule.map((d, di) => di === dayIdx
          ? { ...d, exercises: d.exercises.map((r, i) => i === rowIdx ? { ...r, ...patch } : r) }
          : d),
      }
    })
  }

  const moveExerciseRow = (dayIdx, rowIdx, dir) => {
    setWEditor(prev => {
      if (!prev) return prev
      const reorder = list => {
        const next = [...list]
        const to = rowIdx + dir
        if (to < 0 || to >= next.length) return next
        const [item] = next.splice(rowIdx, 1)
        next.splice(to, 0, item)
        return next
      }
      if (dayIdx < 0) return { ...prev, exercises: reorder(prev.exercises) }
      return {
        ...prev,
        schedule: prev.schedule.map((d, di) => di === dayIdx ? { ...d, exercises: reorder(d.exercises) } : d),
      }
    })
  }

  const removeExerciseRow = (dayIdx, rowIdx) => {
    setWEditor(prev => {
      if (!prev) return prev
      if (dayIdx < 0) return { ...prev, exercises: prev.exercises.filter((_, i) => i !== rowIdx) }
      return {
        ...prev,
        schedule: prev.schedule.map((d, di) => di === dayIdx
          ? { ...d, exercises: d.exercises.filter((_, i) => i !== rowIdx) }
          : d),
      }
    })
  }

  const saveWorkout = async e => {
    e.preventDefault()
    if (!wEditor) return
    setWErr('')
    if (!wEditor.title.trim()) { setWErr(adminT('Workout title is required.')); return }

    const mapEx = ex => ({
      id: ex.id,
      name: ex.name,
      sets: Math.max(1, Math.min(50, Math.round(Number(ex.sets) || 3))),
      reps: String(ex.reps || '10').trim() || '10',
      restSec: Math.max(0, Math.min(600, Math.round(Number(ex.restSec) || 60))),
      notes: (ex.notes || '').trim(),
    })

    const payload = {
      ...(wEditor.id ? { id: wEditor.id } : {}),
      title: wEditor.title.trim(),
      description: wEditor.description.trim(),
      goal: wEditor.goal || 'strength',
      difficulty: wEditor.difficulty || 'intermediate',
      durationWeeks: Math.max(1, Math.min(104, Math.round(Number(wEditor.durationWeeks) || 4))),
      daysPerWeek: Math.max(1, Math.min(7, Math.round(Number(wEditor.daysPerWeek) || 3))),
      targetMuscles: wEditor.targetMuscles.split(',').map(s => s.trim()).filter(Boolean),
      exercises: wEditor.exercises.map(mapEx),
      schedule: wEditor.schedule.map((d, idx) => ({
        day: idx + 1,
        title: (d.title || '').trim() || adminT('Day {0}', idx + 1),
        restDay: !!d.restDay,
        notes: (d.notes || '').trim(),
        exercises: d.exercises.map(mapEx),
      })),
      enabled: !!wEditor.enabled,
    }

    setWSaving(true)
    try {
      await api('/api/admin/workouts', { method: 'POST', body: JSON.stringify(payload) })
      toast(wEditor.id ? adminT('Workout template updated') : adminT('Workout template created'))
      setWEditor(null)
      await loadAll()
    } catch (e2) {
      setWErr(e2?.message || adminT('Could not save workout'))
    } finally {
      setWSaving(false)
    }
  }

  const deleteWorkout = w => confirmSheet({
    title: adminT('Delete workout "{0}"?', w.title),
    message: adminT('This removes the workout template and unlinks it from any training programs.'),
    confirmText: adminT('Delete'),
    danger: true,
    onConfirm: () => api(`/api/admin/workouts/${encodeURIComponent(w.id)}`, { method: 'DELETE' })
      .then(() => { toast(adminT('Workout deleted')); loadAll() })
      .catch(e => toast(e?.message || adminT('Could not delete workout'))),
  })

  const saveProgram = async e => {
    e.preventDefault()
    if (!pEditor) return
    setPErr('')
    if (!pEditor.name.trim()) { setPErr(adminT('Program name is required.')); return }
    const payload = {
      ...(pEditor.id ? { id: pEditor.id } : {}),
      name: pEditor.name.trim(),
      goal: pEditor.goal || 'strength',
      difficulty: pEditor.difficulty || 'intermediate',
      weeks: Math.max(1, Math.min(104, Math.round(Number(pEditor.weeks) || 4))),
      description: pEditor.description.trim(),
      workoutIds: pEditor.workoutIds,
      enabled: !!pEditor.enabled,
    }
    setPSaving(true)
    try {
      await api('/api/admin/programs', { method: 'POST', body: JSON.stringify(payload) })
      toast(pEditor.id ? adminT('Training program updated') : adminT('Training program created'))
      setPEditor(null)
      await loadAll()
    } catch (e2) {
      setPErr(e2?.message || adminT('Could not save program'))
    } finally {
      setPSaving(false)
    }
  }

  const deleteProgram = p => confirmSheet({
    title: adminT('Delete program "{0}"?', p.name),
    message: adminT('This deletes the training program definition. Linked workout templates remain saved.'),
    confirmText: adminT('Delete'),
    danger: true,
    onConfirm: () => api(`/api/admin/programs/${encodeURIComponent(p.id)}`, { method: 'DELETE' })
      .then(() => { toast(adminT('Program deleted')); loadAll() })
      .catch(e => toast(e?.message || adminT('Could not delete program'))),
  })

  const diffOpts = difficulties.map(d => typeof d === 'string' ? { id: d, name: d } : d)
  const workoutTitleById = Object.fromEntries(workouts.map(w => [w.id, w.title]))

  return <div className="list" style={{ gap: 12 }}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('Workouts & Training Programs')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Build structured workout templates from catalogue exercises and bundle them into multi-week training programs.')}
          </div>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Button type="button" size="sm" variant="primary" icon="plus" onClick={() => {
            if (tab === 'programs') { setPErr(''); setPEditor(emptyProgram(goals)) }
            else { setWErr(''); setTargetDayIdx(-1); setWEditor(emptyWorkout(goals)) }
          }}>
            {tab === 'programs' ? adminT('New program') : adminT('New workout')}
          </Button>
          <Button type="button" size="sm" icon="reset" onClick={loadAll}>{adminT('Refresh')}</Button>
        </div>
      </div>

      <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <button type="button" className={'chip' + (tab === 'workouts' ? ' on' : '')} aria-pressed={tab === 'workouts'} onClick={() => setTab('workouts')}>
          {adminT('Workout Templates')} ({workouts.length})
        </button>
        <button type="button" className={'chip' + (tab === 'programs' ? ' on' : '')} aria-pressed={tab === 'programs'} onClick={() => setTab('programs')}>
          {adminT('Training Programs')} ({programs.length})
        </button>
      </div>

      {(goals.length > 0 || diffOpts.length > 0) && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {goals.filter(g => g.enabled !== false).map(g => (
            <span key={g.id} className="adm-pill" title={g.description}>{g.name || g.id}</span>
          ))}
          {diffOpts.map(d => (
            <span key={d.id} className="adm-pill acc">{adminT(d.name || d.id)}</span>
          ))}
        </div>
      )}
    </div>

    {tab === 'workouts' && wEditor && createPortal((
      <form className="card adm-editor-dialog" role="dialog" aria-modal="true" onSubmit={saveWorkout} style={{ borderColor: 'var(--acc)' }}>
        <div className="row between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{wEditor.id ? adminT('Edit workout: {0}', wEditor.title || wEditor.id) : adminT('Create workout template')}</h3>
          <Button type="button" size="sm" icon="xmark" onClick={() => setWEditor(null)}>{adminT('Close')}</Button>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '2 1 220px' }}>
            <label>{adminT('Title')}</label>
            <TextField value={wEditor.title} maxLength={160} onChange={e => setWEditor(p => ({ ...p, title: e.target.value }))} placeholder={adminT('e.g. Upper Body Strength A')} />
          </div>
          <div className="adm-field" style={{ flex: '1 1 140px' }}>
            <label>{adminT('Goal')}</label>
            <select className="adm-select" value={wEditor.goal} onChange={e => setWEditor(p => ({ ...p, goal: e.target.value }))}>
              {(goals.length ? goals : [{ id: 'strength', name: 'Strength' }]).map(g => <option key={g.id} value={g.id}>{g.name || g.id}</option>)}
            </select>
          </div>
          <div className="adm-field" style={{ flex: '1 1 140px' }}>
            <label>{adminT('Difficulty')}</label>
            <select className="adm-select" value={wEditor.difficulty} onChange={e => setWEditor(p => ({ ...p, difficulty: e.target.value }))}>
              {diffOpts.map(d => <option key={d.id} value={d.id}>{adminT(d.name || d.id)}</option>)}
            </select>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '1 1 120px' }}>
            <label>{adminT('Duration (weeks)')}</label>
            <TextField type="number" min="1" max="104" value={wEditor.durationWeeks} onChange={e => setWEditor(p => ({ ...p, durationWeeks: e.target.value }))} />
          </div>
          <div className="adm-field" style={{ flex: '1 1 120px' }}>
            <label>{adminT('Days per week')}</label>
            <TextField type="number" min="1" max="7" value={wEditor.daysPerWeek} onChange={e => setWEditor(p => ({ ...p, daysPerWeek: e.target.value }))} />
          </div>
          <div className="adm-field" style={{ flex: '2 1 200px' }}>
            <label>{adminT('Target muscles (comma-separated)')}</label>
            <TextField value={wEditor.targetMuscles} onChange={e => setWEditor(p => ({ ...p, targetMuscles: e.target.value }))} placeholder={adminT('e.g. chest, back, shoulders')} />
          </div>
        </div>

        <div className="adm-field">
          <label>{adminT('Description')}</label>
          <TextArea rows={2} value={wEditor.description} onChange={e => setWEditor(p => ({ ...p, description: e.target.value }))} />
        </div>

        <div className="row between" style={{ marginBottom: 12 }}>
          <span className="small" style={{ fontWeight: 600 }}>{adminT('Enabled')}</span>
          <Switch checked={wEditor.enabled} aria-label={adminT('Workout enabled')} onChange={v => setWEditor(p => ({ ...p, enabled: v }))} />
        </div>

        {/* Exercise lookup & picker */}
        <div style={{ padding: 12, borderRadius: 12, background: 'var(--surface-2)', marginBottom: 12 }}>
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <div className="adm-group-t" style={{ margin: 0 }}>{adminT('Quick catalogue exercise picker')}</div>
            <select
              className="adm-select"
              style={{ width: 'auto', minHeight: 36, padding: '6px 32px 6px 10px' }}
              aria-label={adminT('Target section for added exercise')}
              value={targetDayIdx}
              onChange={e => setTargetDayIdx(Number(e.target.value))}
            >
              <option value={-1}>{adminT('Add to: Main workout exercises')}</option>
              {wEditor.schedule.map((d, i) => (
                <option key={i} value={i}>{adminT('Add to: {0}', d.title || adminT('Day {0}', i + 1))}</option>
              ))}
            </select>
          </div>
          <div className="adm-search" style={{ background: 'var(--surface)' }}>
            <Icon name="magnifier" />
            <input
              value={exQuery}
              onChange={e => setExQuery(e.target.value)}
              placeholder={adminT('Search catalogue exercises to attach…')}
              aria-label={adminT('Search catalogue exercises')}
            />
            {exQuery && <button type="button" className="adm-search-clear" aria-label={adminT('Clear search')} onClick={() => setExQuery('')}><Icon name="xmark" /></button>}
          </div>
          {exSearching && <div className="dim small">{adminT('Searching…')}</div>}
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {exHits.slice(0, 12).map(ex => (
              <button key={ex.id} type="button" className="chip nocap" onClick={() => attachExercise(ex)}>
                <Icon name="plus" /> {ex.name} <span className="dim">({ex.equipment})</span>
              </button>
            ))}
          </div>
        </div>

        {/* Main Workout Exercises */}
        <div className="adm-group-t">{adminT('Workout exercises ({0})', wEditor.exercises.length)}</div>
        {!wEditor.exercises.length && <div className="adm-empty">{adminT('No exercises attached yet. Pick exercises above.')}</div>}
        {wEditor.exercises.map((row, idx) => (
          <ExerciseRowEditor
            key={`${row.id}-${idx}`}
            row={row}
            idx={idx}
            total={wEditor.exercises.length}
            onChange={patch => updateExerciseRow(-1, idx, patch)}
            onMove={dir => moveExerciseRow(-1, idx, dir)}
            onRemove={() => removeExerciseRow(-1, idx)}
          />
        ))}

        {/* Schedule Days */}
        <div style={{ borderTop: 'var(--hair) solid var(--sep)', paddingTop: 12, marginTop: 12 }}>
          <div className="row between" style={{ marginBottom: 8 }}>
            <div className="adm-group-t" style={{ margin: 0 }}>{adminT('Schedule days ({0})', wEditor.schedule.length)}</div>
            <Button
              type="button"
              size="xs"
              icon="plus"
              onClick={() => setWEditor(p => ({
                ...p,
                schedule: [...p.schedule, { day: p.schedule.length + 1, title: adminT('Day {0}', p.schedule.length + 1), restDay: false, notes: '', exercises: [] }],
              }))}
            >
              {adminT('Add day')}
            </Button>
          </div>
          {wEditor.schedule.map((d, di) => (
            <div key={di} style={{ padding: 10, borderRadius: 12, background: 'var(--surface-2)', marginBottom: 8 }}>
              <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <TextField
                  style={{ flex: '1 1 180px', background: 'var(--surface)' }}
                  value={d.title}
                  onChange={e => setWEditor(p => ({ ...p, schedule: p.schedule.map((item, i) => i === di ? { ...item, title: e.target.value } : item) }))}
                  placeholder={adminT('Day label')}
                />
                <div className="row" style={{ gap: 8 }}>
                  <span className="small dim">{adminT('Rest day')}</span>
                  <Switch checked={d.restDay} aria-label={adminT('Rest day')} onChange={v => setWEditor(p => ({ ...p, schedule: p.schedule.map((item, i) => i === di ? { ...item, restDay: v } : item) }))} />
                  <Button type="button" size="xs" variant="danger" onClick={() => setWEditor(p => ({ ...p, schedule: p.schedule.filter((_, i) => i !== di) }))}>
                    {adminT('Remove')}
                  </Button>
                </div>
              </div>
              <TextField
                style={{ background: 'var(--surface)', marginBottom: 6 }}
                value={d.notes}
                onChange={e => setWEditor(p => ({ ...p, schedule: p.schedule.map((item, i) => i === di ? { ...item, notes: e.target.value } : item) }))}
                placeholder={adminT('Day notes (optional)')}
              />
              {!d.restDay && d.exercises.map((row, ri) => (
                <ExerciseRowEditor
                  key={`${row.id}-${ri}`}
                  row={row}
                  idx={ri}
                  total={d.exercises.length}
                  onChange={patch => updateExerciseRow(di, ri, patch)}
                  onMove={dir => moveExerciseRow(di, ri, dir)}
                  onRemove={() => removeExerciseRow(di, ri)}
                />
              ))}
            </div>
          ))}
        </div>

        {wErr && <div className="adm-result bad" role="alert">{wErr}</div>}
        <div className="adm-actions">
          <Button type="submit" variant="primary" disabled={wSaving}>{wSaving ? adminT('Saving…') : adminT('Save workout')}</Button>
          <Button type="button" onClick={() => setWEditor(null)}>{adminT('Cancel')}</Button>
        </div>
      </form>
    ), document.body)}

    {tab === 'programs' && pEditor && createPortal((
      <form className="card adm-editor-dialog" role="dialog" aria-modal="true" onSubmit={saveProgram} style={{ borderColor: 'var(--acc)' }}>
        <div className="row between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{pEditor.id ? adminT('Edit program: {0}', pEditor.name || pEditor.id) : adminT('Create training program')}</h3>
          <Button type="button" size="sm" icon="xmark" onClick={() => setPEditor(null)}>{adminT('Close')}</Button>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="adm-field" style={{ flex: '2 1 220px' }}>
            <label>{adminT('Program name')}</label>
            <TextField value={pEditor.name} maxLength={160} onChange={e => setPEditor(p => ({ ...p, name: e.target.value }))} placeholder={adminT('e.g. 12-Week Hypertrophy Block')} />
          </div>
          <div className="adm-field" style={{ flex: '1 1 130px' }}>
            <label>{adminT('Goal')}</label>
            <select className="adm-select" value={pEditor.goal} onChange={e => setPEditor(p => ({ ...p, goal: e.target.value }))}>
              {(goals.length ? goals : [{ id: 'strength', name: 'Strength' }]).map(g => <option key={g.id} value={g.id}>{g.name || g.id}</option>)}
            </select>
          </div>
          <div className="adm-field" style={{ flex: '1 1 130px' }}>
            <label>{adminT('Difficulty')}</label>
            <select className="adm-select" value={pEditor.difficulty} onChange={e => setPEditor(p => ({ ...p, difficulty: e.target.value }))}>
              {diffOpts.map(d => <option key={d.id} value={d.id}>{adminT(d.name || d.id)}</option>)}
            </select>
          </div>
          <div className="adm-field" style={{ flex: '1 1 110px' }}>
            <label>{adminT('Weeks')}</label>
            <TextField type="number" min="1" max="104" value={pEditor.weeks} onChange={e => setPEditor(p => ({ ...p, weeks: e.target.value }))} />
          </div>
        </div>

        <div className="adm-field">
          <label>{adminT('Description')}</label>
          <TextArea rows={2} value={pEditor.description} onChange={e => setPEditor(p => ({ ...p, description: e.target.value }))} />
        </div>

        <div className="row between" style={{ marginBottom: 10 }}>
          <span className="small" style={{ fontWeight: 600 }}>{adminT('Enabled')}</span>
          <Switch checked={pEditor.enabled} aria-label={adminT('Program enabled')} onChange={v => setPEditor(p => ({ ...p, enabled: v }))} />
        </div>

        <div className="adm-group-t">{adminT('Included workout templates ({0})', pEditor.workoutIds.length)}</div>
        {!workouts.length && <div className="adm-empty">{adminT('Create workout templates first to attach them to a program.')}</div>}
        <div className="list" style={{ marginBottom: 10 }}>
          {workouts.map(w => {
            const checked = pEditor.workoutIds.includes(w.id)
            return (
              <label key={w.id} className="item" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => setPEditor(p => ({
                    ...p,
                    workoutIds: checked ? p.workoutIds.filter(id => id !== w.id) : [...p.workoutIds, w.id],
                  }))}
                />
                <div className="grow">
                  <div className="tt">{w.title}</div>
                  <div className="ss">{w.goal} · {adminT(w.difficulty)} · {adminT('{0} wks', w.durationWeeks)}</div>
                </div>
              </label>
            )
          })}
        </div>

        {pErr && <div className="adm-result bad" role="alert">{pErr}</div>}
        <div className="adm-actions">
          <Button type="submit" variant="primary" disabled={pSaving}>{pSaving ? adminT('Saving…') : adminT('Save program')}</Button>
          <Button type="button" onClick={() => setPEditor(null)}>{adminT('Cancel')}</Button>
        </div>
      </form>
    ), document.body)}

    <div className="card">
      <div className="adm-search">
        <Icon name="magnifier" />
        <input
          value={filters.q}
          onChange={e => setFilters(p => ({ ...p, q: e.target.value }))}
          placeholder={adminT('Search workouts or programs')}
          aria-label={adminT('Search workouts or programs')}
        />
        {filters.q && <button type="button" className="adm-search-clear" aria-label={adminT('Clear search')} onClick={() => setFilters(p => ({ ...p, q: '' }))}><Icon name="xmark" /></button>}
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '8px 0 12px' }}>
        <select className="adm-select" style={{ flex: '1 1 140px' }} aria-label={adminT('Filter by goal')} value={filters.goal} onChange={e => setFilters(p => ({ ...p, goal: e.target.value }))}>
          <option value="">{adminT('All goals')}</option>
          {goals.map(g => <option key={g.id} value={g.id}>{g.name || g.id}</option>)}
        </select>
        <select className="adm-select" style={{ flex: '1 1 130px' }} aria-label={adminT('Filter by difficulty')} value={filters.difficulty} onChange={e => setFilters(p => ({ ...p, difficulty: e.target.value }))}>
          <option value="">{adminT('All difficulties')}</option>
          {diffOpts.map(d => <option key={d.id} value={d.id}>{adminT(d.name || d.id)}</option>)}
        </select>
        <select className="adm-select" style={{ flex: '1 1 120px' }} aria-label={adminT('Filter by status')} value={filters.enabled} onChange={e => setFilters(p => ({ ...p, enabled: e.target.value }))}>
          <option value="">{adminT('All statuses')}</option>
          <option value="true">{adminT('Enabled')}</option>
          <option value="false">{adminT('Disabled')}</option>
        </select>
      </div>

      {error && <div className="adm-result bad" role="alert"><b>{adminT('Could not load')}</b>{error}</div>}
      {loading && <div className="adm-empty">{adminT('Loading…')}</div>}

      {tab === 'workouts' && !loading && (
        !workouts.length
          ? <div className="adm-empty">{adminT('No workout templates yet.')}</div>
          : <div className="list">
            {workouts.map(w => (
              <div key={w.id} className="item" style={{ alignItems: 'flex-start', opacity: w.enabled === false ? 0.6 : 1 }}>
                <div className="grow">
                  <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span>{w.title}</span>
                    <span className="adm-pill acc">{w.goal}</span>
                    <span className="adm-pill">{adminT(w.difficulty || 'intermediate')}</span>
                    <span className={'adm-pill ' + (w.enabled !== false ? 'ok' : 'bad')}>
                      {w.enabled !== false ? adminT('enabled') : adminT('disabled')}
                    </span>
                  </div>
                  <div className="ss">
                    {adminT('{0} weeks · {1} days/week', w.durationWeeks, w.daysPerWeek)} · {adminT('{0} exercises', (w.exercises || []).length)} · {adminT('{0} schedule days', (w.schedule || []).length)}
                  </div>
                  {w.description && <div className="dim small" style={{ marginTop: 2 }}>{w.description}</div>}
                </div>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <Button type="button" size="xs" icon="pencil" onClick={() => { setWErr(''); setTargetDayIdx(-1); setWEditor(workoutToForm(w)) }}>{adminT('Edit')}</Button>
                  <Button type="button" size="xs" variant="danger" icon="trash" onClick={() => deleteWorkout(w)}>{adminT('Delete')}</Button>
                </div>
              </div>
            ))}
          </div>
      )}

      {tab === 'programs' && !loading && (
        !programs.length
          ? <div className="adm-empty">{adminT('No training programs yet.')}</div>
          : <div className="list">
            {programs.map(p => (
              <div key={p.id} className="item" style={{ alignItems: 'flex-start', opacity: p.enabled === false ? 0.6 : 1 }}>
                <div className="grow">
                  <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span>{p.name}</span>
                    <span className="adm-pill acc">{p.goal}</span>
                    <span className="adm-pill">{adminT(p.difficulty || 'intermediate')}</span>
                    <span className={'adm-pill ' + (p.enabled !== false ? 'ok' : 'bad')}>
                      {p.enabled !== false ? adminT('enabled') : adminT('disabled')}
                    </span>
                  </div>
                  <div className="ss">
                    {adminT('{0} weeks', p.weeks)} · {adminT('{0} workouts', (p.workoutIds || []).length)}
                    {(p.workoutIds || []).length > 0 && (' · ' + p.workoutIds.map(id => workoutTitleById[id] || id).join(', '))}
                  </div>
                  {p.description && <div className="dim small" style={{ marginTop: 2 }}>{p.description}</div>}
                </div>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <Button type="button" size="xs" icon="pencil" onClick={() => { setPErr(''); setPEditor(programToForm(p)) }}>{adminT('Edit')}</Button>
                  <Button type="button" size="xs" variant="danger" icon="trash" onClick={() => deleteProgram(p)}>{adminT('Delete')}</Button>
                </div>
              </div>
            ))}
          </div>
      )}
    </div>
  </div>
}

function ExerciseRowEditor({ row, idx, total, onChange, onMove, onRemove }) {
  return (
    <div style={{ padding: 8, borderRadius: 10, background: 'var(--surface)', border: 'var(--hair) solid var(--sep)', marginBottom: 6 }}>
      <div className="row between" style={{ gap: 8, marginBottom: 6 }}>
        <span className="small" style={{ fontWeight: 600 }}>{row.name || row.id} <span className="dim">({row.id})</span></span>
        <div className="row" style={{ gap: 4 }}>
          <Button type="button" size="xs" icon="arrowUp" disabled={idx === 0} aria-label={adminT('Move up')} onClick={() => onMove(-1)} />
          <Button type="button" size="xs" icon="arrowDown" disabled={idx >= total - 1} aria-label={adminT('Move down')} onClick={() => onMove(1)} />
          <Button type="button" size="xs" variant="danger" icon="trash" aria-label={adminT('Remove exercise')} onClick={onRemove} />
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="adm-field" style={{ flex: '1 1 70px', marginBottom: 0 }}>
          <label>{adminT('Sets')}</label>
          <TextField type="number" min="1" max="50" value={row.sets} onChange={e => onChange({ sets: e.target.value })} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 90px', marginBottom: 0 }}>
          <label>{adminT('Reps')}</label>
          <TextField value={row.reps} onChange={e => onChange({ reps: e.target.value })} placeholder="8-12" />
        </div>
        <div className="adm-field" style={{ flex: '1 1 80px', marginBottom: 0 }}>
          <label>{adminT('Rest (s)')}</label>
          <TextField type="number" min="0" max="600" value={row.restSec} onChange={e => onChange({ restSec: e.target.value })} />
        </div>
        <div className="adm-field" style={{ flex: '2 1 160px', marginBottom: 0 }}>
          <label>{adminT('Notes')}</label>
          <TextField value={row.notes} onChange={e => onChange({ notes: e.target.value })} placeholder={adminT('Optional cue')} />
        </div>
      </div>
    </div>
  )
}
