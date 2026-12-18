// @vitest-environment happy-dom
// The overview is the operator landing page: it must show only what the server reported, let the
// date range be changed (presets and a custom window), and be honest when the call fails. No
// placeholder numbers, no invented revenue.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminOverview from './AdminOverview.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ answers: {}, requests: [] }))
vi.mock('../lib/api.js', () => ({
  api: (path, options = {}) => {
    mocks.requests.push({ path, options })
    const key = path.split('?')[0]
    return key in mocks.answers ? Promise.resolve(mocks.answers[key]) : Promise.reject(new Error('not found'))
  },
}))

const mounted = []
function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(el))
  return host
}
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 0)))

const day = new Date().toISOString().slice(0, 10)
const report = {
  generatedAt: Date.now(),
  range: { days: 30, from: day, to: day, bucket: 'day' },
  users: { totalProfiles: 12, enabledProfiles: 11, disabledProfiles: 1, createdInRange: 3, syncedInRange: 7, series: [{ from: day, to: day, signups: 3 }] },
  contacts: { emailVerified: 4, phoneVerified: 2, bothContactsVerified: 2 },
  training: { loggedWorkouts: 41, trainingProfiles: 6, undatedWorkoutRecords: 0, series: [{ from: day, to: day, loggedWorkouts: 41, trainingProfiles: 6 }] },
  subscriptions: { active: 2, activeTrials: 1, activeManualGrants: 0, expiringWithin7Days: 0, createdInRange: 1, expiredRecords: 3, series: [{ from: day, to: day, activated: 1 }] },
  payments: { recordedPayments: 0, verifiedRevenueMinor: null, currency: null, available: false, reason: 'No GymOn payment gateway is selected or configured.' },
  notifications: { pending: 0, accepted: 0, delivered: 9, failed: 1, unknown: 0, queued: 2 },
  operations: { liveTrainingSessions: 1, storageWritable: true, auditLoggingEnabled: true, adminDataViewEnabled: false, serverBackupManaged: false },
  overview: {
    recentUsers: [{ id: 'u1', name: 'Mallory', created: day, disabled: false, emailVerified: true, phoneVerified: false, subscription: null }],
    expiring: [],
    activity: [],
    payments: [],
    revenue: { available: false, recordedMinor: 0, currency: null, reason: 'No GymOn payment gateway is selected or configured.' },
    totals: {
      totalProfiles: 12, enabledProfiles: 11, disabledProfiles: 1, activeProfiles: 7, inactiveProfiles: 4,
      newProfiles: 3, trainingNow: 1, activeSubscribers: 2, trialUsers: 1, expiredSubscriptions: 3,
      expiringWithin7Days: 0, recordedPayments: 0,
    },
  },
}

const text = page => page.textContent

beforeEach(() => {
  document.body.innerHTML = ''
  mocks.requests.length = 0
  mocks.answers = { '/api/admin/overview': report }
})

afterEach(() => {
  for (const root of mounted.splice(0)) act(() => root.unmount())
})

describe('AdminOverview', () => {
  it('renders the server numbers and labels revenue as unavailable instead of inventing it', async () => {
    const page = render(<AdminOverview />)
    await settle()
    const body = text(page)
    expect(body).toContain('12')
    expect(body).toContain('41')
    expect(body).toContain('Mallory')
    expect(body).toContain('Not connected')
    expect(body).toContain('Total users')
    expect(page.querySelector('.adm-ov-hero')).toBeNull()
    expect(mocks.requests[0].path).toContain('days=30')
  })

  it('requests the chosen preset and a custom from/to window', async () => {
    const page = render(<AdminOverview />)
    await settle()
    const year = [...page.querySelectorAll('button')].find(button => button.textContent === '1 year')
    act(() => year.click())
    await settle()
    expect(mocks.requests.at(-1).path).toContain('days=365')

    const inputs = page.querySelectorAll('input[type="date"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    act(() => {
      setter.call(inputs[0], '2026-06-01')
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(inputs[1], '2026-06-10')
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }))
    })
    const apply = [...page.querySelectorAll('button')].find(button => button.textContent === 'Apply')
    act(() => apply.click())
    await settle()
    expect(mocks.requests.at(-1).path).toContain('from=2026-06-01')
    expect(mocks.requests.at(-1).path).toContain('to=2026-06-10')
  })

  it('says why the dashboard could not load', async () => {
    delete mocks.answers['/api/admin/overview']
    const page = render(<AdminOverview />)
    await settle()
    expect(page.querySelector('[role="alert"]').textContent).toContain('not found')
    expect(text(page)).not.toContain('Reading server records…')
  })
})
