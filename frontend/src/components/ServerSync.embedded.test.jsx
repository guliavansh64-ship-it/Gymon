// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  user: { id: 'u1', name: 'Ana' },
  sync: { status: 'ok', offline: false, pending: false, auth: false, lastError: null, lastSynced: Date.now(), server: 'http://127.0.0.1:3000' },
  sheets: [],
}))

vi.mock('../store/useStore.js', () => {
  const snap = () => ({
    S: {},
    user: mocks.user,
    sync: mocks.sync,
    config: { password_login: true, embedded: true },
    unsyncedChanges: () => ({ owed: false, count: 0 }),
    keptChanges: async () => [],
    syncNow: vi.fn(async () => mocks.sync),
    completeMobileSignIn: vi.fn(async () => {}),
  })
  const useStore = sel => (sel ? sel(snap()) : snap())
  useStore.getState = snap
  return { useStore }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({
    toast: vi.fn(),
    openSheet: render => { mocks.sheets.push(render); return {} },
  })
  const useUI = sel => (sel ? sel(snap()) : snap())
  useUI.getState = snap
  return { useUI }
})
vi.mock('../lib/mobile.js', () => ({ MOBILE: true, shareExport: vi.fn() }))
vi.mock('../lib/api.js', () => ({ passkeyLogin: vi.fn(), passkeyError: e => e.message, webauthnOK: () => false }))
vi.mock('../views/MobileOnboarding.jsx', () => ({
  ConnectSheet: () => <div className="connect-sheet">ConnectSheet</div>,
  CfAccessSheet: () => <div className="cf-sheet">CfAccessSheet</div>,
}))

import { setActiveEmbeddedSession } from '../lib/android-embedded-server.js'
import { ServerSyncSection, pairAgain } from './ServerSync.jsx'

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}

beforeEach(() => {
  mocks.sheets.length = 0
  setActiveEmbeddedSession('local_emb_u1.0.abc')
})

afterEach(() => {
  setActiveEmbeddedSession(null)
  act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) })
})

describe('ServerSyncSection for embedded Android accounts', () => {
  it('shows On this device, hides 127.0.0.1 and Cloudflare Access, and stays synced offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const el = mount(<ServerSyncSection />)
    expect(el.textContent).toContain('On this device')
    expect(el.textContent).toContain('Signed in as Ana')
    expect(el.textContent).toContain('All synced')
    expect(el.textContent).not.toContain('127.0.0.1')
    expect(el.textContent).not.toContain('Server address unknown')
    expect(el.textContent).not.toContain('Cloudflare Access')
    expect(el.textContent).not.toContain('Pair again')
  })

  it('pairAgain does not open ConnectSheet asking for a server address when embedded', () => {
    pairAgain()
    expect(mocks.sheets.length).toBe(1)
    const sheetEl = mount(mocks.sheets[0](() => {}))
    expect(sheetEl.querySelector('.connect-sheet')).toBeNull()
  })
  it('pairAgain opens PasswordSignInSheet wired with Android auth when embedded', () => {
    pairAgain()
    expect(mocks.sheets.length).toBe(1)
    const sheetEl = mount(mocks.sheets[0](() => {}))
    expect(sheetEl.querySelector('h3')?.textContent).toBe('Sign in with password')
  })

})
