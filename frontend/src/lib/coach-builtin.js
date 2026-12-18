// Built-in local Coach adapter for Guest / no-account browser sessions.
//
// Uses the exact same pure-ESM rule-based engine (api/coach/core/builtin-engine.js),
// payload allowlist builder (api/coach/core/payload.js), and validator pipeline
// (api/coach/core/pipeline.js) as the backend builtin adapter, running in-process
// with zero external API calls or paid keys.
import * as payloadLib from '../../../api/coach/core/payload.js'
import { ENGINE_VERSION, runBuiltin } from '../../../api/coach/core/builtin-engine.js'
import { runPipeline } from '../../../api/coach/core/pipeline.js'
import { waitingProposal } from '../../../api/coach/core/pending.js'
import { planHash } from './coach.js'
import { getLang, t } from './i18n.js'

const PENDING_DAYS = 14
const MAX_MESSAGE_LEN = 4000
const HANDLE_KEY = 'gym_coach_builtin_handle'

let pending = null
let job = null
let lastError = null
let last = null
let seq = 0

const builtinAdapter = {
  id: 'builtin',
  spawns: false,
  async check() { return { ok: true, version: ENGINE_VERSION } },
  async invoke({ prompt }) {
    try {
      const result = runBuiltin(prompt)
      return { code: 0, text: JSON.stringify(result), stderr: '', timedOut: false, spawnError: false }
    } catch (e) {
      return { code: 1, text: '', stderr: String(e?.message || e || 'builtin error'), timedOut: false, spawnError: false }
    }
  }
}

function getHandle() {
  try {
    const saved = localStorage.getItem(HANDLE_KEY)
    if (saved && saved.length === 16) return saved
  } catch { /* private mode */ }
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'
  let h = ''
  for (let i = 0; i < 16; i++) h += chars[Math.floor(Math.random() * chars.length)]
  try { localStorage.setItem(HANDLE_KEY, h) } catch { /* ignore */ }
  return h
}

async function runJob(S, kind, opts = {}) {
  if (job) {
    throw Object.assign(new Error(t('The Coach is already thinking about your training.')), { status: 409, code: 'busy', data: { code: 'busy' } })
  }
  if (kind === 'debrief' && !payloadLib.findWorkout(S, opts.workoutId)) {
    throw Object.assign(new Error(t('There’s no workout to look at yet. Log one first.')), { status: 409, code: 'noworkout', data: { code: 'noworkout' } })
  }
  const id = 'builtin-' + kind + '-' + (++seq) + '-' + Date.now().toString(36)
  job = { id, kind, state: 'running', startedAt: Date.now() }
  lastError = null
  try {
    const payload = payloadLib.build(S, {
      handle: getHandle(),
      kind,
      intake: opts.intake || null,
      note: opts.note || null,
      refine: opts.refine || null,
      previous: opts.previous || null,
      workoutId: opts.workoutId || null,
      today: opts.today || null,
      focus: opts.focus || null,
      routines: opts.routines || null,
      lang: getLang()
    })
    const attempt = await runPipeline({
      adapter: builtinAdapter,
      cfg: { provider: 'builtin' },
      kind,
      payload,
      model: null,
      timeoutMs: 10000
    })
    if (!attempt.ok) {
      const detail = attempt.detail || (Array.isArray(attempt.errors) && attempt.errors.length
        ? attempt.errors.slice(0, 3).map(String).join(' · ').slice(0, 300)
        : null)
      lastError = { errorClass: attempt.errorClass || 'internal', detail }
      last = { id, kind, outcome: 'failed', errorClass: attempt.errorClass || 'internal', at: Date.now() }
      return { job: { id } }
    }
    if (attempt.nochange) {
      pending = null
      last = { id, kind, outcome: 'nochange', errorClass: null, at: Date.now(), reading: attempt.reading }
      return { job: { id } }
    }
    const as = attempt.kind || kind
    pending = {
      id,
      kind: as,
      createdAt: Date.now(),
      expiresAt: Date.now() + PENDING_DAYS * 86400000,
      planHash: planHash(S),
      iteration: opts.iteration || 1,
      ...(kind === 'debrief' ? { workout: payloadLib.workoutMeta(S, opts.workoutId) } : {}),
      ...(as === 'ask' || as === 'adapt' ? { prev: waitingProposal(pending) } : {}),
      ...(as !== kind ? { from: kind } : {}),
      ...(kind === 'adapt' ? { activeId: opts.activeId || null, focus: payload.focus } : {}),
      ...attempt.result
    }
    last = { id, kind, outcome: 'ready', errorClass: null, at: Date.now() }
    return { job: { id } }
  } catch (e) {
    lastError = { errorClass: 'internal', detail: String(e?.message || e) }
    last = { id, kind, outcome: 'failed', errorClass: 'internal', at: Date.now() }
    return { job: { id } }
  } finally {
    job = null
  }
}

export function builtinStatus() {
  if (pending && pending.expiresAt && pending.expiresAt < Date.now()) pending = null
  return { job, pending, cap: { used: 0, limit: 0 }, lastError, last, maxMessageLen: MAX_MESSAGE_LEN }
}

export const builtinPlan = (S, intake) => runJob(S, 'create', { intake: intake || null })

export const builtinRefine = (S, text) => {
  const prevCreate = pending && pending.kind === 'create' ? pending : null
  return runJob(S, 'create', {
    refine: String(text || '').slice(0, MAX_MESSAGE_LEN),
    previous: prevCreate?.bundle || null,
    iteration: (prevCreate?.iteration || 1) + 1
  })
}

export const builtinReview = (S, note) =>
  runJob(S, 'review', { note: note ? String(note).slice(0, MAX_MESSAGE_LEN) : null })

export const builtinDebrief = (S, workoutId) =>
  runJob(S, 'debrief', { workoutId: workoutId || null })

export const builtinAsk = (S, text, today, _vitals, routines) =>
  runJob(S, 'ask', {
    note: String(text || '').slice(0, MAX_MESSAGE_LEN),
    today: today || null,
    routines: routines || null
  })

export const builtinAdapt = (S, { today, entry, reason, text, activeId } = {}) =>
  runJob(S, 'adapt', {
    today: today || null,
    focus: { entry, reason },
    activeId: typeof activeId === 'string' ? activeId : null,
    note: text ? String(text).slice(0, MAX_MESSAGE_LEN) : null
  })

export const builtinResolve = body => {
  if (!pending || (body?.id && pending.id !== body.id)) return { ok: true }
  pending = pending.kind === 'ask' || pending.kind === 'adapt' ? waitingProposal(pending.prev) : null
  return { ok: true }
}

export const builtinForget = () => {
  job = null
  pending = null
  lastError = null
  last = null
  return { ok: true }
}

export const builtinDisclosure = () => ({
  provider: 'builtin',
  providerLabel: t('Built-in Free Coach (Local)'),
  host: null,
  categories: payloadLib.DATA_CATEGORIES,
  version: 1
})

export const builtinCohort = () => ({ ok: false, enabled: false })
export const builtinSetShare = share => ({ ok: true, sharing: !!share })

export function _resetBuiltin() {
  pending = null
  job = null
  lastError = null
  last = null
  seq = 0
}
