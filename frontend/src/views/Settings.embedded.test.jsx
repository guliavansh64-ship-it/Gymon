// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from './Settings.jsx'
import { setActiveEmbeddedSession } from '../lib/android-embedded-server.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => {
  const state = {
    S: null,
    user: null,
    sync: null,
    config: null,
    kept: [],
    MOBILE: true,
    androidLogin: true,
    list: { passkeys: [{ id: 'k1', name: 'Passkey', created: null, lastUsed: null }], password: true, lastWayIn: false },
  }
  state.api = vi.fn(async path => (
    path === '/api/account/password'
      ? { set: true, setAt: null, passkeys: 1, name: 'Ana', nameTaken: false }
      : path === '/api/account/passkeys'
        ? state.list
        : {}
  ))
  state.snapshot = () => ({
    S: state.S,
    user: state.user,
    sync: state.sync,
    config: state.config,
    coachLocal: null,
    isGuest: () => false,
    update: vi.fn(),
    replaceState: vi.fn(),
    setUser: vi.fn(),
    pullState: vi.fn(),
    pushState: vi.fn(),
    resetDemo: vi.fn(),
    syncNow: vi.fn(),
    unsyncedChanges: () => ({ owed: false, count: 0 }),
    keptChanges: async () => state.kept,
    disconnectServer: vi.fn(),
    signOut: vi.fn(),
    signOutAll: vi.fn(),
    adoptProfile: vi.fn(),
  })
  return state
})

vi.mock('../store/useStore.js', () => {
  const useStore = selector => (selector ? selector(mocks.snapshot()) : mocks.snapshot())
  useStore.getState = mocks.snapshot
  return { useStore, DEF: { reminder: { time: '17:30' } }, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: vi.fn(), openSheet: vi.fn(() => ({})) })
  const useUI = selector => (selector ? selector(snap()) : snap())
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../lib/api.js', () => ({
  api: (...a) => mocks.api(...a),
  webauthnOK: () => false,
  passkeyLogin: vi.fn(),
  passkeyRegister: vi.fn(),
  passkeyError: e => e?.message || 'error',
  IS_ANDROID: true,
  passkeyAssertion: vi.fn(),
  passwordLogin: vi.fn(),
  passwordRegister: vi.fn(),
  passwordResetRedeem: vi.fn(),
  createPasskey: vi.fn(),
}))
vi.mock('../lib/android-auth.js', () => ({
  get androidLogin() { return mocks.androidLogin },
  androidAuth: vi.fn(),
  initialAndroidServer: () => 'http://127.0.0.1:3000',
}))
vi.mock('../lib/push.js', () => ({ pushSupported: () => false, enablePush: vi.fn(), disablePush: vi.fn(), sendTestPush: vi.fn() }))
vi.mock('../lib/wakelock.js', () => ({ wakeLockSupported: () => false }))
vi.mock('../lib/mobile.js', () => ({
  get MOBILE() { return mocks.MOBILE },
  isAndroid: () => Promise.resolve(true),
  shareExport: vi.fn(),
  syncReminder: vi.fn(),
}))
vi.mock('./MobileOnboarding.jsx', () => ({ ConnectSheet: () => null, CfAccessSheet: () => null }))
vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(),
  confirmSheet: vi.fn(),
  importFromApp: vi.fn(),
  importFromHevy: vi.fn(),
  equipmentProfileSheet: vi.fn(),
  menuSheet: vi.fn(),
  askAddDeviceData: vi.fn(),
}))

globalThis.__APP_VERSION__ ??= '1.5.9'

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const settle = () => act(() => new Promise(r => setTimeout(r, 0)))

beforeEach(() => {
  mocks.S = {
    unit: 'kg',
    restSec: 90,
    restPauseSec: 15,
    sound: false,
    effort: 'none',
    gifSize: 'full',
    workouts: [],
    routines: [],
    exWeights: {},
  }
  mocks.user = { id: 'u1', name: 'Ana' }
  mocks.sync = { status: 'ok', offline: false, pending: false, auth: false, lastError: null, lastSynced: Date.now(), server: 'http://127.0.0.1:3000' }
  mocks.config = { password_login: true, embedded: true }
  mocks.MOBILE = true
  mocks.androidLogin = true
  mocks.api.mockClear()
  setActiveEmbeddedSession('local_emb_u1.0.sig')
})

afterEach(() => {
  setActiveEmbeddedSession(null)
  act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) })
})

describe('Settings on Android with embedded and paired sessions', () => {
  it('renders the Settings root without crashing for a signed-in embedded Android session', async () => {
    const root = mount(<Settings />)
    await settle()
    expect(root.textContent).toContain('Ana')
    expect(root.textContent).toContain('Account on this device')
  })

  it('renders the Settings root with server sync label for a paired Android session', async () => {
    setActiveEmbeddedSession(null)
    mocks.sync.server = 'https://gym.example.com'
    const root = mount(<Settings />)
    await settle()
    expect(root.textContent).toContain('Ana')
    expect(root.textContent).toContain('Synced with your server')
  })

  it('shows Passkeys inside Settings -> Account for both embedded and paired Android sessions', async () => {
    const embeddedPage = mount(<Settings page="account" />)
    await settle()
    expect(embeddedPage.textContent).toContain('Passkeys')
    expect(embeddedPage.textContent).toContain('1 passkey')

    setActiveEmbeddedSession(null)
    mocks.sync.server = 'https://gym.example.com'
    const pairedPage = mount(<Settings page="account" />)
    await settle()
    expect(pairedPage.textContent).toContain('Passkeys')
    expect(pairedPage.textContent).toContain('Add another device')
  })
  it('shows Password row in Settings -> Account for paired Android sessions too', async () => {
    setActiveEmbeddedSession(null)
    mocks.sync.server = 'https://gym.example.com'
    const pairedPage = mount(<Settings page="account" />)
    await settle()
    expect(pairedPage.textContent).toContain('Password')
    expect(pairedPage.textContent).toContain('Set · sign in as “Ana”')
  })

})
