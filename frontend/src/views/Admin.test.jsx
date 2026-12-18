// @vitest-environment happy-dom
// The admin drill-down (QA C16): a profile whose stored workouts hold a null or otherwise
// shapeless entry must still open, because the sheet host sits outside the route's
// ErrorBoundary — a throw here blanked the whole app and left the account un-disableable.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Admin from './Admin.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ answers: {}, sheets: [], navs: [], confirmations: [], requests: [] }))
vi.mock('../lib/api.js', () => ({
  api: (path, options = {}) => {
    const key = path.split('?')[0]
    mocks.requests.push({ path: key, options })
    return key in mocks.answers ? Promise.resolve(mocks.answers[key]) : Promise.reject(new Error('not found'))
  },
  webauthnOK: () => false,
  createPasskey: vi.fn(),
  passkeyError: (e, fb) => e?.message || fb,
}))
vi.mock('../store/useStore.js', () => {
  const snap = () => ({ user: { id: 'adm', name: 'Admin', admin: true }, S: {} })
  const useStore = selector => selector ? selector(snap()) : snap()
  useStore.getState = snap
  return { useStore }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: () => {}, openSheet: render => mocks.sheets.push(render) })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({ useNavigate: () => (...a) => mocks.navs.push(a), useLocation: () => ({ state: null }) }))
vi.mock('../sheets.jsx', () => ({ confirmSheet: options => mocks.confirmations.push(options) }))
vi.mock('./AdminCoach.jsx', () => ({ default: () => null }))

const mounted = []
function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(el))
  return host
}
const settle = () => act(() => new Promise(r => setTimeout(r, 0)))

const good = { id: 'w1', name: 'Push day', d: '2026-09-10', start: 1000, end: 61000, entries: [{ sets: [{ done: true }, { done: false }] }] }

beforeEach(() => {
  document.body.innerHTML = ''
  mocks.sheets.length = 0
  mocks.navs.length = 0
  mocks.confirmations.length = 0
  mocks.requests.length = 0
  mocks.answers = {
    '/api/admin/users': { users: [{ id: 'u1', name: 'Mallory', workouts: 2, lastSync: null, disabled: false }], invite_only: false },
    '/api/admin/invites': { invites: [] },
    '/api/admin/overview': (() => {
      const day = new Date().toISOString().slice(0, 10)
      return {
        generatedAt: Date.now(), range: { days: 30, from: day, to: day, bucket: 'day' },
        users: { totalProfiles: 1, enabledProfiles: 1, disabledProfiles: 0, createdInRange: 0, syncedInRange: 0, series: [{ from: day, to: day, signups: 0 }] },
        contacts: {},
        training: { loggedWorkouts: 0, trainingProfiles: 0, series: [{ from: day, to: day, loggedWorkouts: 0, trainingProfiles: 0 }] },
        subscriptions: { active: 0, activeTrials: 0, activeManualGrants: 0, expiringWithin7Days: 0, expiredRecords: 0, series: [{ from: day, to: day, activated: 0 }] },
        payments: { recordedPayments: 0, available: false },
        notifications: { delivered: 0, failed: 0, queued: 0 },
        operations: { storageWritable: true, auditLoggingEnabled: true, adminDataViewEnabled: false },
        overview: {
          recentUsers: [], expiring: [], activity: [], payments: [],
          revenue: { available: false, reason: 'No GymOn payment gateway is selected or configured.' },
          totals: { totalProfiles: 1, enabledProfiles: 1, disabledProfiles: 0, activeProfiles: 0, inactiveProfiles: 1, newProfiles: 0, trainingNow: 0, activeSubscribers: 0, trialUsers: 0, expiredSubscriptions: 0, expiringWithin7Days: 0, recordedPayments: 0 },
        },
      }
    })(),
    '/api/admin/audit': { enabled: true, total: 0, retention: { days: 90 }, ip_mode: 'off', events: [] },
    '/api/admin/user': {
      user: { id: 'u1', name: 'Mallory', created: '2026-09-01T00:00:00Z', disabled: false, admin: false },
      unit: 'kg', lastSync: null, routines: [], bodyweight: [],
      // What GET /api/admin/user hands over for a document written before PUT /api/data dropped
      // such entries: a null, and a bare object without entries, next to a real session.
      workouts: [null, good, {}]
    }
  }
})
afterEach(() => { act(() => { mounted.splice(0).forEach(root => root.unmount()) }) })

describe('Admin user drill-down', () => {
  it('opens a profile with malformed workout entries and still offers "Disable account"', async () => {
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[data-nav-item="users"]').click())
    const row = [...page.querySelectorAll('.item')].find(el => el.textContent.includes('Mallory'))
    expect(row).toBeTruthy()
    act(() => row.click())
    expect(mocks.sheets.length).toBe(1)
    const sheet = render(mocks.sheets[0](() => {}))
    await settle()
    const buttons = [...sheet.querySelectorAll('button')].map(b => b.textContent)
    expect(buttons).toContain('Disable account')
    // The one real session is listed; the two shapeless entries are skipped, not drawn as blanks.
    const rows = [...sheet.querySelectorAll('.list > div')]
    expect(rows.length).toBe(1)
    expect(rows[0].textContent).toContain('Push day')
    expect(rows[0].textContent).toContain('1 sets')
  })

  it('prepares a server-side snapshot and sends its one-use token only after both confirmations', async () => {
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[data-nav-item="users"]').click())
    const row = [...page.querySelectorAll('.item')].find(el => el.textContent.includes('Mallory'))
    act(() => row.click())
    const sheet = render(mocks.sheets[0](() => {}))
    await settle()

    const deleteButton = [...sheet.querySelectorAll('button')].find(button => button.textContent === 'Delete account')
    act(() => deleteButton.click())
    expect(mocks.confirmations).toHaveLength(1)
    act(() => mocks.confirmations[0].onConfirm())
    expect(mocks.confirmations).toHaveLength(2)

    mocks.answers['/api/admin/user/delete/prepare'] = { ok: true, confirmationToken: 'server-token-for-this-admin-and-target' }
    mocks.answers['/api/admin/user/delete'] = { ok: true }
    await act(async () => { await mocks.confirmations[1].onConfirm() })

    const deletionCalls = mocks.requests.filter(request => request.path === '/api/admin/user/delete/prepare' || request.path === '/api/admin/user/delete')
    expect(deletionCalls.map(request => request.path)).toEqual(['/api/admin/user/delete/prepare', '/api/admin/user/delete'])
    expect(JSON.parse(deletionCalls[0].options.body)).toEqual({ id: 'u1' })
    expect(JSON.parse(deletionCalls[1].options.body)).toEqual({ id: 'u1', confirmationToken: 'server-token-for-this-admin-and-target' })
  })
})

// The users call failing, or answering without a list, used to leave "Loading…" up for good —
// what a paired phone that had lost its pairing showed its admin, and all it showed.
describe('Admin when the users cannot be loaded', () => {
  const text = page => page.textContent
  it('an answer without a list is an error, not an endless "Loading…"', async () => {
    mocks.answers['/api/admin/users'] = {}
    const page = render(<Admin />)
    await settle()
    expect(text(page)).not.toContain('Loading…')
    expect(text(page)).toContain('Could not load the users')
    expect(text(page)).toContain('The server answered without a list of users.')
  })

  it('a failed call says why, and "Try again" loads the list once the server answers', async () => {
    delete mocks.answers['/api/admin/users']
    const page = render(<Admin />)
    await settle()
    expect(page.querySelector('[role="alert"]').textContent).toContain('not found')

    mocks.answers['/api/admin/users'] = { users: [{ id: 'u1', name: 'Mallory', workouts: 2, lastSync: null, disabled: false }], invite_only: false }
    const retry = [...page.querySelectorAll('button')].find(b => b.textContent === 'Try again')
    act(() => retry.click())
    await settle()
    expect(page.querySelector('[role="alert"]')).toBeNull()
    expect(text(page)).toContain('1 users')
    act(() => page.querySelector('[data-nav-item="users"]').click())
    expect([...page.querySelectorAll('.item')].some(el => el.textContent.includes('Mallory'))).toBe(true)
  })

  it('a list that loaded stays up when a later update fails, marked as the last one', async () => {
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[data-nav-item="users"]').click())
    delete mocks.answers['/api/admin/users']
    const refresh = page.querySelector('[aria-label="refresh"]')
    act(() => refresh.click())
    await settle()
    expect(text(page)).toContain('The last update failed')
    expect([...page.querySelectorAll('.item')].some(el => el.textContent.includes('Mallory'))).toBe(true)
  })
})

// One owner, any number of admins: only the owner sees the role buttons and the log's clear.
describe('Admin roles', () => {
  const openMallory = async () => {
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[data-nav-item="users"]').click())
    act(() => [...page.querySelectorAll('.item')].find(el => el.textContent.includes('Mallory')).click())
    const sheet = render(mocks.sheets[0](() => {}))
    await settle()
    return { page, buttons: [...sheet.querySelectorAll('button')].map(b => b.textContent) }
  }
  it('the owner can make someone an admin, and clear the log', async () => {
    mocks.answers['/api/admin/users'].users.push({ id: 'adm', name: 'Admin', admin: true, owner: true, workouts: 0 })
    mocks.answers['/api/admin/audit'] = { events: [], enabled: true, total: 0, retention: {} }
    const { page, buttons } = await openMallory()
    expect(buttons).toContain('Make admin')
    expect(page.textContent).toContain('owner')
    act(() => page.querySelector('[data-nav-item="audit"]').click())
    await settle()
    expect(page.querySelector('[aria-label="clear log"]')).toBeTruthy()
  })
  it('an admin who is not the owner gets neither', async () => {
    mocks.answers['/api/admin/users'].users.push({ id: 'adm', name: 'Admin', admin: true, owner: false, workouts: 0 })
    mocks.answers['/api/admin/audit'] = { events: [], enabled: true, total: 0, retention: {} }
    const { page, buttons } = await openMallory()
    expect(buttons).not.toContain('Make admin')
    expect(buttons).toContain('Disable account')
    act(() => page.querySelector('[data-nav-item="audit"]').click())
    await settle()
    expect(page.querySelector('[aria-label="clear log"]')).toBeNull()
  })
})

// The phone opens the dashboard from Settings › Account, whose own back steps back in history.
// A back here that pushed /settings/account sent that one straight to the dashboard again.
describe('Admin back button', () => {
  afterEach(() => window.history.replaceState(null, ''))

  it('steps back the way it came', async () => {
    window.history.replaceState({ idx: 2 }, '')
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[aria-label="Back"]').click())
    expect(mocks.navs).toEqual([[-1]])
  })

  it('opened with nothing behind it, goes up to Settings › Account', async () => {
    window.history.replaceState({ idx: 0 }, '')
    const page = render(<Admin />)
    await settle()
    act(() => page.querySelector('[aria-label="Back"]').click())
    expect(mocks.navs).toEqual([['/settings/account', { replace: true }]])
  })
})

describe('Admin sidebar navigation & standalone controls', () => {
  it('removes section slider bars/scroll arrows and switches modules cleanly via sidebar', async () => {
    mocks.answers['/api/admin/users'].users.push({ id: 'u2', name: 'Devon', workouts: 4, lastSync: null, disabled: false })
    const admin = { id: 'adm_1', username: 'owneradmin', admin: true, owner: true, standalone: true, hasPassword: false, passkeyCount: 1 }
    const page = render(<Admin admin={admin} onLogout={() => {}} />)
    await settle()

    expect(page.querySelector('.adm-slider-bar')).toBeNull()
    expect(page.querySelector('.adm-slider-track')).toBeNull()
    expect(page.querySelector('[data-slide-tab]')).toBeNull()
    expect(page.querySelector('[aria-label="Next section"]')).toBeNull()
    expect(page.querySelector('[aria-label="Previous section"]')).toBeNull()
    expect(page.querySelector('[data-active-module="overview"]')).toBeTruthy()

    // Switch to Users via sidebar item and filter cleanly inside it.
    act(() => page.querySelector('[data-nav-item="users"]').click())
    const main = page.querySelector('[data-active-module="users"]')
    expect(main).toBeTruthy()
    const filter = page.querySelector('input[aria-label="Search users"]')
    act(() => {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      desc.set.call(filter, 'dev')
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(main.querySelectorAll('.adm-user-list .item').length).toBe(1)
    expect(main.querySelector('.adm-user-list .item').textContent).toContain('Devon')

    // Switch to Invites & Portal Auth.
    act(() => page.querySelector('[data-nav-item="portal"]').click())
    expect(page.querySelector('[data-active-module="portal"]').textContent).toContain('Passkey-only')

    // Switch to Audit & Privacy.
    act(() => page.querySelector('[data-nav-item="audit"]').click())
    await settle()
    expect(page.querySelector('[data-active-module="audit"]').textContent).toContain('Activity log')
  })

  it('loads the analytics report from the protected backend and labels unavailable features honestly', async () => {
    const from = '2026-06-01'
    const to = '2026-06-30'
    mocks.answers['/api/admin/analytics'] = {
      generatedAt: Date.UTC(2026, 5, 30, 12),
      range: { days: 30, from, to, bucket: 'day' },
      users: {
        totalProfiles: 12, enabledProfiles: 11, disabledProfiles: 1, createdInRange: 3, syncedInRange: 8,
        series: [{ from, to, signups: 3 }],
      },
      contacts: { emailVerified: 6, phoneVerified: 9, bothContactsVerified: 5 },
      training: {
        loggedWorkouts: 22, trainingProfiles: 7, undatedWorkoutRecords: 1,
        series: [{ from, to, loggedWorkouts: 22, trainingProfiles: 7 }],
      },
      subscriptions: { active: 4, activeTrials: 1, activeManualGrants: 2, expiringWithin7Days: 1, createdInRange: 3, expiredRecords: 2 },
      payments: { recordedPayments: 0, verifiedRevenueMinor: null, currency: null, available: false, reason: 'No GymOn payment gateway is selected or configured.' },
      notifications: { delivered: 10, accepted: 1, pending: 0, failed: 2, unknown: 0, queued: 1, retainedRows: 13, historyLimit: 3000 },
      operations: { liveTrainingSessions: 1, storageWritable: true, auditLoggingEnabled: true, adminDataViewEnabled: false, serverBackupManaged: false },
    }
    const page = render(<Admin admin={{ id: 'adm_1', username: 'owneradmin', admin: true, owner: true, standalone: true }} />)
    await settle()
    act(() => page.querySelector('[data-nav-item="analytics"]').click())
    await settle()

    const analytics = page.querySelector('[data-active-module="analytics"]')
    expect(analytics.textContent).toContain('Usage analytics')
    expect(analytics.textContent).toContain('12')
    expect(analytics.textContent).toContain('22')
    expect(analytics.textContent).toContain('No GymOn payment gateway is selected or configured.')
    expect(analytics.textContent).toContain('Not available')
    expect(analytics.textContent).toContain('Not implemented')
    expect(analytics.textContent).toContain('The portal uses one standalone admin credential')
    expect(analytics.textContent).not.toContain('Payment successful')
  })

  it('syncs section navigation with URL hash, sidebar filter, command palette, and mobile dock', async () => {
    window.location.hash = '#/subscriptions'
    try {
      const page = render(<Admin admin={{ id: 'adm_1', username: 'owneradmin', admin: true, owner: true, standalone: true }} />)
      await settle()
      expect(page.querySelector('[data-active-module="subscriptions"]')).toBeTruthy()
      expect(page.querySelector('.adm-crumb-hash').textContent).toBe('#/subscriptions')

      // Filter sidebar modules to Analytics.
      const navFilter = page.querySelector('input[aria-label="Filter navigation modules"]')
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(navFilter, 'analytic')
        navFilter.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(page.querySelectorAll('[data-nav-item]').length).toBe(1)
      act(() => page.querySelector('[data-nav-item="analytics"]').click())
      await settle()
      expect(window.location.hash).toBe('#/analytics')
      expect(page.querySelector('[data-active-module="analytics"]')).toBeTruthy()

      // Open quick jump modal and jump to Backups.
      act(() => page.querySelector('[aria-label="Quick jump to section"]').click())
      expect(page.querySelector('[role="dialog"]')).toBeTruthy()
      act(() => page.querySelector('[data-cmd-item="backups"]').click())
      await settle()
      expect(page.querySelector('[data-active-module="backups"]')).toBeTruthy()
      expect(window.location.hash).toBe('#/backups')

      // Mobile dock quick jump & browser hashchange back-nav.
      act(() => page.querySelector('[data-dock-item="users"]').click())
      expect(window.location.hash).toBe('#/users')
      expect(page.querySelector('[data-active-module="users"]')).toBeTruthy()
      const filterRows = [...page.querySelectorAll('.adm-user-filter-row')]
      expect(filterRows.length).toBe(4)
      expect(filterRows.every(row => row.querySelectorAll('.adm-user-filter-chips .chip').length >= 4)).toBe(true)

      // Redesigned 3-line drawer toggle opens drawer, and one-finger swipe down dismisses it.
      const toggle = page.querySelector('.adm-drawer-toggle')
      expect(toggle.querySelectorAll('.adm-menu-svg path')).toHaveLength(3)
      const drawer = page.querySelector('aside.adm-drawer')
      act(() => toggle.click())
      expect(drawer.className).toContain('open')
      act(() => {
        const start = new Event('touchstart', { bubbles: true })
        start.touches = [{ clientY: 120 }]
        drawer.dispatchEvent(start)
        const end = new Event('touchend', { bubbles: true })
        end.changedTouches = [{ clientY: 220 }]
        drawer.dispatchEvent(end)
      })
      expect(drawer.className).not.toContain('open')

      act(() => {
        window.location.hash = '#/overview'
        window.dispatchEvent(new Event('hashchange'))
      })
      await settle()
      expect(page.querySelector('[data-active-module="overview"]')).toBeTruthy()
    } finally {
      window.location.hash = ''
    }
  })
})
