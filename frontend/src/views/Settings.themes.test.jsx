// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from './Settings.jsx'
import { bindUI } from '../components/ui.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => {
  const state = { S: null, MOBILE: false, user: null }
  state.snapshot = () => ({
    S: state.S,
    user: state.user,
    update: mut => {
      const next = structuredClone(state.S)
      mut(next)
      state.S = next
    },
    replaceState: vi.fn(), setUser: vi.fn(), pullState: vi.fn(), pushState: vi.fn(),
    signOut: vi.fn(), signOutAll: vi.fn(), resetDemo: vi.fn(), disconnectServer: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, DEF: { reminder: { time: '17:30' } }, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: vi.fn(), openSheet: vi.fn() })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../lib/api.js', () => ({
  api: vi.fn(), webauthnOK: () => false, passkeyLogin: vi.fn(), passkeyRegister: vi.fn(), IS_ANDROID: false,
}))
vi.mock('../lib/push.js', () => ({ pushSupported: () => false, enablePush: vi.fn(), disablePush: vi.fn(), sendTestPush: vi.fn() }))
vi.mock('../lib/wakelock.js', () => ({ wakeLockSupported: () => false }))
vi.mock('../lib/mobile.js', () => ({ get MOBILE() { return mocks.MOBILE }, isAndroid: () => Promise.resolve(false), shareExport: vi.fn(), syncReminder: vi.fn() }))
vi.mock('./MobileOnboarding.jsx', () => ({ ConnectSheet: () => null }))
vi.mock('../sheets.jsx', () => ({
  loadStarterPlan: vi.fn(), starterPlanSheet: vi.fn(), confirmSheet: vi.fn(), importFromApp: vi.fn(),
  importFromHevy: vi.fn(), equipmentProfileSheet: vi.fn(),
}))

// The Settings view reads the build-time version constant at render time.
globalThis.__APP_VERSION__ ??= 'test'

// SelectRow opens its choices through the bound UI store; capture the sheet to render it here.
let sheet = null
bindUI({ getState: () => ({ openSheet: render => { sheet = render; return { close: () => {} } } }) })

let host, root
beforeEach(() => {
  sheet = null
  mocks.S = {
    unit: 'kg', restSec: 90, restPauseSec: 15, sound: false, effort: 'none',
    gifSize: 'full', workouts: [], routines: [], exWeights: {},
  }
  mocks.MOBILE = false
  mocks.user = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = (page = 'themes') => act(() => root.render(<Settings page={page} />))
const rowOf = title => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)
const footer = () => host.querySelector('.sect-f')?.textContent
const at = (y, m, d) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(y, m - 1, d, 12)) }
afterEach(() => vi.useRealTimers())

describe('Seasonal themes', () => {
  it('Look & Home opens Seasonal themes and hides GymonLogoPicker and AppIconRow when branding is locked', () => {
    at(2026, 10, 25)
    mount('look')
    expect(rowOf('Seasonal themes').querySelector('.lrow-v').textContent).toBe('Halloween')
    expect(host.querySelector('.gymon-logo-head')).toBeNull()
    expect(host.querySelector('.app-icon-row')).toBeNull()

    mocks.S.modules = { seasonal: false }
    mount('look')
    expect(rowOf('Seasonal themes')).toBeUndefined()
    expect(host.querySelector('.gymon-logo-head')).toBeNull()

    mocks.S.modules = {}
    at(2026, 11, 2)
    mount('look')
    expect(rowOf('Seasonal themes').querySelector('.lrow-v')).toBeNull()
  })

  it('AccentSwatches disables logoColors when the user picks a preset accent', () => {
    mocks.S.seasonal = { logoColors: true }
    mount('look')
    const blueSwatch = host.querySelector('.swatch[aria-label="Blue"]')
    expect(blueSwatch).not.toBeNull()
    act(() => blueSwatch.click())
    expect(mocks.S.accent).toBe('sky')
    expect(mocks.S.seasonal.logoColors).toBe(false)
  })

  it('shows read-only Active status in season with no Auto/On/Off or color switches when locked', () => {
    at(2026, 10, 25)
    mount()
    const hRow = rowOf('Halloween')
    expect(hRow.querySelector('.seg')).toBeNull()
    expect(hRow.querySelector('.lrow-v').textContent).toBe('Active')
    expect(rowOf('Spooky colors')).toBeUndefined()
    expect(host.querySelector('.gymon-logo-head')).toBeNull()
    expect(footer()).toMatch(/^Spiders, bats and one shy pumpkin/)
  })

  it('out of season, shows Automatic and says it is back next October', () => {
    at(2027, 3, 14)
    mount()
    const hRow = rowOf('Halloween')
    expect(hRow.querySelector('.seg')).toBeNull()
    expect(hRow.querySelector('.lrow-v').textContent).toBe('Automatic')
    expect(footer()).toBe('Back next October. The spiders are on holiday.')
  })

  it('Also during workouts is on until switched off, and then stored', () => {
    mount()
    const sw = rowOf('Also during workouts').querySelector('[role="switch"]')
    expect(sw.getAttribute('aria-checked')).toBe('true')
    act(() => sw.click())
    expect(mocks.S.seasonal).toEqual({ halloweenWorkout: false })
  })
})
