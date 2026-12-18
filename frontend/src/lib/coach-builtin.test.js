// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  S: null,
  user: null,
  isGuest: () => true,
  config: { allow_guest: true, signed_in: false },
  coachLocal: null,
  mobile: false,
  apiCalls: [],
  askConsentCalls: 0,
}))

vi.mock('./demo.js', () => ({ DEMO: false, DEMO_SEEDED: 'gym_demo_seeded_v1', REPO: '' }))
vi.mock('./mobile.js', () => ({ get MOBILE() { return mocks.mobile }, readJsonFile: async () => null, writeJsonFile: async () => {} }))
vi.mock('./api.js', () => ({
  api: vi.fn(async (path, opts) => {
    mocks.apiCalls.push({ path, opts })
    throw new Error('Unexpected API call in guest built-in mode: ' + path)
  })
}))
vi.mock('../store/useStore.js', () => ({
  useStore: {
    getState: () => ({
      S: mocks.S,
      user: mocks.user,
      isGuest: mocks.isGuest,
      config: mocks.config,
      coachLocal: mocks.coachLocal,
      update: fn => fn(mocks.S),
    })
  }
}))
vi.mock('../store/useUI.js', () => ({ useUI: { getState: () => ({ toast: vi.fn() }) } }))
vi.mock('../components/CoachConsentSheet.jsx', () => ({
  askAiConsent: vi.fn(async () => {
    mocks.askConsentCalls++
    return true
  })
}))

const builtin = await import('./coach-builtin.js')
const coachApi = await import('./coach-api.js')
const { consentTarget, _resetAiConsent } = await import('./coach-consent.js')
const { validateProposal, coachAvailable, CONSENT_VERSION } = await import('./coach.js')

const sampleS = (over = {}) => ({
  unit: 'kg',
  lang: 'en',
  customEx: [],
  bodyweight: [{ d: '2026-10-01', w: 80 }, { d: '2026-10-10', w: 79.4 }],
  targetW: 77,
  exWeights: {},
  dayPlan: {},
  routines: [
    {
      id: 'r1',
      name: 'Full body A',
      emoji: '💪',
      prog: 'linear',
      ex: [
        { id: '0025', sets: 3, reps: 8, mode: 'reps', weight: 60, prog: 'linear' },
        { id: '0043', sets: 3, reps: 8, mode: 'reps', weight: 80, prog: 'linear' }
      ]
    }
  ],
  week: { 1: ['r1'], 3: ['r1'], 5: ['r1'] },
  workouts: [
    {
      id: 'w1',
      d: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10),
      name: 'Full body A',
      start: 1000,
      end: 1000 + 45 * 60000,
      entries: [
        {
          id: '0025',
          target: { sets: 3, reps: 8, weight: 60 },
          sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 8, done: true }, { w: 60, r: 8, done: true }]
        }
      ]
    }
  ],
  active: {
    id: 'act1',
    name: 'Full body A',
    start: Date.now() - 10 * 60000,
    entries: [
      {
        id: '0025',
        target: { sets: 3, reps: 8, weight: 60 },
        sets: [{ w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }]
      },
      {
        id: '0043',
        target: { sets: 3, reps: 8, weight: 80 },
        sets: [{ w: 80, r: 8, done: false }, { w: 80, r: 8, done: false }]
      }
    ]
  },
  coach: {
    consent: { agreedAt: '2026-10-01T00:00:00Z', version: CONSENT_VERSION },
    profile: {
      goal: 'muscle',
      experience: 'regular',
      daysPerWeek: 4,
      preferredDays: [1, 2, 4, 5],
      sessionMin: 60,
      equipment: ['barbell', 'dumbbell', 'cable'],
      limitations: '',
      likes: '',
      dislikes: '',
      notes: ''
    },
    cadence: 'off',
    log: [],
    snapshots: [],
    chat: []
  },
  ...over
})

beforeEach(() => {
  localStorage.clear()
  _resetAiConsent()
  builtin._resetBuiltin()
  mocks.S = sampleS()
  mocks.user = null
  mocks.isGuest = () => true
  mocks.config = { allow_guest: true, signed_in: false }
  mocks.coachLocal = null
  mocks.mobile = false
  mocks.apiCalls = []
  mocks.askConsentCalls = 0
})

describe('built-in local Coach adapter (guest & free mode)', () => {
  it('never asks for third-party consent when provider is builtin', () => {
    expect(consentTarget({ provider: 'builtin', providerLabel: 'Built-in Free Coach (Local)', host: null }, 'builtin')).toBeNull()
    expect(coachApi.coachVia()).toBe('builtin')
  })

  it('coachAvailable allows guest sessions and mobile builtin by default, and blocks signed-in sessions when coach is null', () => {
    expect(coachAvailable({ allow_guest: true, signed_in: false }, null)).toBe(true)
    expect(coachAvailable({ allow_guest: true, signed_in: true, coach: null }, { id: 'u1' })).toBe(false)
    expect(coachAvailable({ allow_guest: true, signed_in: true, coach: { enabled: true } }, { id: 'u1' })).toBe(true)
    expect(coachAvailable(null, null, { mobile: true })).toBe(true)
    expect(coachAvailable(null, null, { mobile: true, coachMode: 'builtin' })).toBe(true)
    expect(coachAvailable({ coach: { enabled: false } }, { id: 'u1' }, { mobile: true, coachMode: 'builtin' })).toBe(true)
    expect(coachAvailable(null, null, { mobile: true, coachMode: 'off' })).toBe(false)
    expect(coachAvailable(null, null, { mobile: true, coachMode: 'server' })).toBe(false)
  })

  it('runs plan creation, refinement, and resolution cleanly via coach-api without calling /api/coach/*', async () => {
    expect(await coachApi.ensureAiConsent()).toBe(true)
    expect(mocks.askConsentCalls).toBe(0)

    const disc = await coachApi.disclosure()
    expect(disc.provider).toBe('builtin')

    const start = await coachApi.requestPlan(mocks.S.coach.profile)
    expect(start.job.id).toMatch(/^builtin-create-/)

    const st = await coachApi.coachStatus()
    expect(st.job).toBeNull()
    expect(st.pending.kind).toBe('create')
    expect(Object.keys(st.pending.bundle.week)).toHaveLength(4)
    expect(validateProposal(st.pending)).toBe(true)

    // Refine the pending plan
    await coachApi.refinePlan('Make sessions shorter and add more core work')
    const st2 = await coachApi.coachStatus()
    expect(st2.pending.kind).toBe('create')
    expect(st2.pending.iteration).toBe(2)
    expect(Object.keys(st2.pending.bundle.week)).toHaveLength(4)

    await coachApi.resolvePending({ id: st2.pending.id, accepted: ['plan'] })
    expect((await coachApi.coachStatus()).pending).toBeNull()
    expect(mocks.apiCalls).toEqual([])
  })

  it('runs review, debrief, ask (preserving pending prev), and adapt in guest mode with zero network calls', async () => {
    // Review with explicit user note
    await coachApi.requestReview('Add more core work')
    let st = await coachApi.coachStatus()
    expect(st.pending.kind).toBe('review')
    expect(st.pending.changes.length).toBeGreaterThan(0)
    expect(validateProposal(st.pending)).toBe(true)

    // Ask while review is pending -> preserves review in prev and restores it on resolve
    const reviewId = st.pending.id
    await coachApi.askCoach('How long should I rest between sets?')
    st = await coachApi.coachStatus()
    expect(st.pending.kind).toBe('ask')
    expect(st.pending.answer).toMatch(/minutes|seconds/i)
    await coachApi.resolvePending({ id: st.pending.id, accepted: ['ask'] })
    st = await coachApi.coachStatus()
    expect(st.pending.id).toBe(reviewId)
    await coachApi.resolvePending({ id: reviewId, dismissed: true })

    // Debrief
    await coachApi.requestDebrief('w1')
    st = await coachApi.coachStatus()
    expect(st.pending.kind).toBe('debrief')
    expect(st.pending.score).toBeGreaterThanOrEqual(1)
    expect(st.pending.score).toBeLessThanOrEqual(10)
    await coachApi.resolvePending({ id: st.pending.id, accepted: ['debrief'] })

    // Adapt mid-workout
    await coachApi.requestAdapt({ entry: 0, reason: 'pain', text: 'shoulder pinches' })
    st = await coachApi.coachStatus()
    expect(st.pending.kind).toBe('adapt')
    expect(st.pending.changes.length).toBeGreaterThan(0)
    await coachApi.resolvePending({ id: st.pending.id, accepted: ['a0'] })

    // Cohort & forget & cadence no-ops
    expect(await coachApi.cohortStats()).toEqual({ ok: false, enabled: false })
    expect(await coachApi.setCohortShare(true)).toEqual({ ok: true, sharing: true })
    await coachApi.recheckCadence()
    expect(await coachApi.adoptCadence()).toBe(false)
    await coachApi.forgetCoach()
    expect((await coachApi.coachStatus()).pending).toBeNull()
    expect(mocks.apiCalls).toEqual([])
  })

  it('rejects debrief with 409 noworkout when there are no logged workouts', async () => {
    mocks.S = sampleS({ workouts: [] })
    await expect(coachApi.requestDebrief(null)).rejects.toMatchObject({ status: 409, code: 'noworkout' })
    expect(mocks.apiCalls).toEqual([])
  })

  it('routes mobile builtin and unpaired mobile sessions to builtin without /api/coach/* calls or consent prompts', async () => {
    mocks.mobile = true
    mocks.user = null
    mocks.coachLocal = null
    expect(coachApi.coachVia()).toBe('builtin')
    expect(await coachApi.ensureAiConsent()).toBe(true)
    expect(mocks.askConsentCalls).toBe(0)

    // Even when paired to a server, explicit builtin mode stays local
    mocks.user = { id: 'u1', name: 'Ana' }
    mocks.coachLocal = { mode: 'builtin' }
    expect(coachApi.coachVia()).toBe('builtin')
    await coachApi.askCoach('How much should I rest?')
    const st = await coachApi.coachStatus()
    expect(st.pending.kind).toBe('ask')
    expect(mocks.apiCalls).toEqual([])
    expect(mocks.askConsentCalls).toBe(0)
  })
})
