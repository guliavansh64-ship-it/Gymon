// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Admin from './Admin.jsx'
import AdminCoach from './AdminCoach.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  answers: {},
  requests: [],
  confirmations: [],
  sheets: [],
  toasts: [],
  navs: [],
}))

vi.mock('../lib/api.js', () => ({
  api: (path, options = {}) => {
    const key = path.split('?')[0]
    mocks.requests.push({ path: key, fullPath: path, options })
    if (key in mocks.answers) {
      const val = mocks.answers[key]
      const res = typeof val === 'function' ? val(options, path) : val
      return res instanceof Error ? Promise.reject(res) : Promise.resolve(res)
    }
    return Promise.resolve({})
  },
  remoteAuth: () => ({}),
  webauthnOK: () => false,
  createPasskey: vi.fn(),
  passkeyError: (e, fb) => e?.message || fb,
}))

vi.mock('../lib/admin-download.js', () => ({
  adminDownload: vi.fn().mockResolvedValue(true),
}))

vi.mock('../store/useStore.js', () => {
  const snap = () => ({ user: { id: 'adm', name: 'Admin', admin: true }, S: {}, refreshConfig: vi.fn().mockResolvedValue({}) })
  const useStore = selector => selector ? selector(snap()) : snap()
  useStore.getState = snap
  return { useStore }
})

vi.mock('../store/useUI.js', () => {
  const snap = () => ({
    toast: msg => mocks.toasts.push(msg),
    openSheet: render => mocks.sheets.push(render),
  })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})

vi.mock('react-router-dom', () => ({
  useNavigate: () => (...a) => mocks.navs.push(a),
  useLocation: () => ({ state: null }),
}))

vi.mock('../sheets.jsx', () => ({
  confirmSheet: opts => mocks.confirmations.push(opts),
}))

const roots = []
function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(el))
  return host
}
const settle = async (n = 3) => {
  for (let i = 0; i < n; i++) await act(() => new Promise(r => setTimeout(r, 0)))
}

afterEach(() => {
  while (roots.length) roots.pop().unmount()
  document.body.innerHTML = ''
  mocks.answers = {}
  mocks.requests = []
  mocks.confirmations = []
  mocks.sheets = []
  mocks.toasts = []
  mocks.navs = []
})

function seedDefaultAnswers() {
  const day = new Date().toISOString().slice(0, 10)
  mocks.answers = {
    '/api/admin/users': { users: [{ id: 'u1', name: 'Alice', email: 'alice@example.com', emailVerified: true, workouts: 3 }], invite_only: false },
    '/api/admin/invites': { invites: [] },
    '/api/admin/overview': {
      generatedAt: Date.now(),
      range: { days: 30, from: day, to: day, bucket: 'day' },
      users: { totalProfiles: 1, enabledProfiles: 1, disabledProfiles: 0, createdInRange: 1, syncedInRange: 1, series: [] },
      workouts: { totalInRange: 3, activeSessionsNow: 0, series: [] },
      revenue: { configured: false, totalMinor: 0, byCurrency: {}, paidPayments: 0, pendingPayments: 0, failedPayments: 0 },
      subscriptions: { active: 0, trial: 0, expired: 0, upcomingExpirations: 0 },
    },
    '/api/admin/contacts': {
      summary: { total: 1, emailVerified: 1, emailUnverified: 0, emailMissing: 0, phoneVerified: 0, phoneUnverified: 0, phoneMissing: 1 },
      users: [{ id: 'u1', name: 'Alice', email: 'alice@example.com', emailVerified: true, phone: null, phoneVerified: false }],
    },
    '/api/admin/auth/overview': {
      policy: { effective: { passwordLogin: true, allowGuest: true, inviteOnly: false }, env: {}, settings: {}, system: {} },
      methods: { passkeys: { total: 1, usersWithPasskey: 1 }, password: { enabled: true, usersWithPassword: 1, pendingResets: 0 }, invites: { total: 0, unused: 0, used: 0 } },
      recentAuthEvents: [],
    },
    '/api/admin/coach': {
      disabledByEnv: false,
      enabled: false,
      envDisabled: false,
      provider: 'fixture',
      model: 'fixture',
      models: {},
      baseUrl: null,
      knownModels: null,
      caps: { perProfileDaily: 5, instanceDaily: 50 },
      community: false,
      runtime: { ok: true, version: 'fixture', error: null, needsKey: false },
      authMode: 'instance',
      boundUid: null,
      auth: { state: 'not-required' },
      unprivileged: { ok: true, dropped: false, why: 'fixture' },
      jobsToday: 12,
      lastSuccess: { at: '2026-12-13T09:00:00Z' },
      lastError: null,
      providers: [
        { id: 'anthropic', label: 'Anthropic', runtime: false, apiKey: true, http: true },
        { id: 'openai', label: 'OpenAI', runtime: false, apiKey: true, http: true },
        { id: 'codex', label: 'Codex', runtime: false, apiKey: true, http: true },
        { id: 'gemini', label: 'Gemini', runtime: false, apiKey: true, http: true },
        { id: 'fixture', label: 'Test fixture', runtime: false, apiKey: false },
      ],
      usageStats: {
        totalJobs: 12,
        succeeded: 10,
        failed: 2,
        averageMs: 840,
        byKind: { plan: { total: 8, succeeded: 7, failed: 1 }, review: { total: 4, succeeded: 3, failed: 1 } },
        recentErrors: [{ id: 'j99', kind: 'review', at: '2026-12-13T10:00:00Z', errorClass: 'timeout', detail: 'Timed out' }],
      },
      recent: [],
    },
    '/api/admin/exercises': {
      items: [{ id: 'bench', name: 'Bench Press', muscle: 'Chest', equipment: 'Barbell', difficulty: 'intermediate', category: 'strength', enabled: true, bundled: true }],
      total: 1,
      page: 1,
      pages: 1,
      attribution: { noticePath: 'catalogue/media/NOTICE.md', notice: 'Media notice' },
    },
    '/api/admin/catalogue/categories': { items: [{ id: 'strength', name: 'Strength' }] },
    '/api/admin/workouts': { items: [{ id: 'wk_1', name: 'Starter Full Body', difficulty: 'beginner', goal: 'general', daysPerWeek: 3, enabled: true, exercises: [] }] },
    '/api/admin/programs': { items: [{ id: 'prg_1', name: '4-Week Base', weeks: 4, goal: 'strength', difficulty: 'beginner', enabled: true, workoutIds: ['wk_1'] }] },
    '/api/admin/notifications/channels': {
      sms: { configured: false, enabled: false },
      email: { configured: false, enabled: false },
      in_app: { configured: true, enabled: true },
      push: { configured: true, enabled: true },
      templates: {},
      events: {},
      history: [],
    },
    '/api/admin/campaigns': { campaigns: [] },
    '/api/admin/subscriptions': { plans: [], config: { trialEnabled: true, trialDays: 7, renewalPolicy: 'manual' }, paymentGateway: { configured: false }, subscribers: [] },
    '/api/admin/payments': { payments: [], reconciliation: { count: 0, byCurrency: {} }, paymentGateway: { configured: false } },
    '/api/admin/roles': {
      roles: [{ id: 'super_admin', name: 'Super Admin', permissions: ['*'], editable: false }, { id: 'finance_manager', name: 'Finance Manager', permissions: ['payments.read'], editable: true }],
      permissions: [{ id: 'payments.read', group: 'payments', label: 'Read payments' }],
    },
    '/api/admin/admins': { admins: [{ id: 'adm_1', username: 'owner', role: 'super_admin', owner: true, enabled: true }] },
    '/api/admin/security': { alerts: [], auditSummary: {}, configPosture: {}, storage: { files: [] }, recentLogins: [], failedAttempts: [], recentRoleChanges: [], recentErrors: [] },
    '/api/admin/security/sessions': { sessions: [], currentSid: 'sid_1' },
    '/api/admin/backups': {
      health: { status: 'ok', files: [], migrations: { schemaVersion: 2 } },
      backups: [{ id: 'bkp_1', filename: 'gymon-backup-1.json', sizeBytes: 1024, checksumValid: true, createdAt: Date.now() }],
      deleteSnapshots: [],
    },
    '/api/admin/settings': {
      settings: {
        brand: { appName: 'GymOn', logoMode: 'locked', themeDefault: 'system', seasonalEnabled: true, websiteUrl: '', supportEmail: '', supportPhone: '', socialLinks: [] },
        localization: { defaultLang: 'en', availableLangs: ['en', 'it'] },
        system: { maintenanceMode: false, maintenanceMessage: '', registrationEnabled: true },
      },
      effective: {},
    },
  }
}

describe('Admin A-to-Z Panel & Sidebar Navigation', () => {
  it('removes horizontal sliders and routes across all 18 modules cleanly via sidebar drawer', async () => {
    seedDefaultAnswers()
    const host = render(<Admin currentAdmin={{ id: 'adm_1', username: 'owner', role: 'super_admin', owner: true, permissions: ['*'] }} />)
    await settle(4)

    expect(host.querySelector('.adm-slider-bar')).toBeNull()
    expect(host.querySelector('.adm-slider-track')).toBeNull()
    expect(host.querySelector('[data-slide-tab]')).toBeNull()
    expect(host.querySelector('.adm-ov-hero')).toBeNull()
    expect(host.textContent).toContain('Subscription plans')
    expect(host.textContent).toContain('Exercise catalogue')

    const toggle = host.querySelector('.adm-drawer-toggle')
    const aside = host.querySelector('aside.adm-drawer')
    expect(toggle).toBeTruthy()
    expect(aside.className).not.toContain('open')

    await act(async () => { toggle.click() })
    expect(aside.className).toContain('open')
    await act(async () => { toggle.click() })
    expect(aside.className).not.toContain('open')

    const navOrder = [
      ['contacts', '/api/admin/contacts'],
      ['auth', '/api/admin/auth/overview'],
      ['exercises', '/api/admin/exercises'],
      ['workouts', '/api/admin/workouts'],
      ['campaigns', '/api/admin/campaigns'],
      ['subscriptions', '/api/admin/subscriptions'],
      ['payments', '/api/admin/payments'],
      ['roles', '/api/admin/roles'],
      ['security', '/api/admin/security'],
      ['backups', '/api/admin/backups'],
      ['settings', '/api/admin/settings'],
    ]

    for (const [navId, expectedPath] of navOrder) {
      await act(async () => { toggle.click() })
      expect(aside.className).toContain('open')
      const btn = host.querySelector(`[data-nav-item="${navId}"]`)
      expect(btn, `nav item ${navId}`).toBeTruthy()
      await act(async () => { btn.click() })
      await settle(3)
      expect(aside.className).not.toContain('open')
      expect(mocks.requests.some(r => r.path === expectedPath), `fetched ${expectedPath}`).toBe(true)
    }
  })

  it('AdminCoach hides OpenAI/Codex/ChatGPT providers and renders usageStats + recentErrors without secrets', async () => {
    seedDefaultAnswers()
    mocks.answers['/api/admin/coach'].enabled = true
    mocks.answers['/api/admin/coach'].provider = 'fixture'
    mocks.answers['/api/admin/coach'].auth = { state: 'set', detail: 'saved', rawKey: 'sk-should-never-appear' }
    const host = render(<AdminCoach />)
    await settle(4)

    const text = host.textContent
    expect(text).not.toContain('OpenAI')
    expect(text).not.toContain('Codex')
    expect(text).not.toContain('ChatGPT')
    expect(text).not.toContain('sk-should-never-appear')
    expect(text).toContain('Total jobs')
    expect(text).toContain('12')
    expect(text).toContain('Recent error reports')
    expect(text).toContain('The provider took longer than the job budget')
  })

  it('AdminBackupsPanel enforces RESTORE BACKUP confirmation phrase before calling restore', async () => {
    seedDefaultAnswers()
    const host = render(<Admin currentAdmin={{ id: 'adm_1', username: 'owner', role: 'super_admin', owner: true, permissions: ['*'] }} />)
    await settle(4)

    await act(async () => { host.querySelector('[data-nav-item="backups"]').click() })
    await settle(4)

    expect(host.textContent).toContain('gymon-backup-1.json')
    const restoreBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('Restore'))
    expect(restoreBtn).toBeTruthy()
    expect(restoreBtn.disabled).toBe(true)
  })
})
