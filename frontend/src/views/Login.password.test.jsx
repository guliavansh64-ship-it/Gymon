// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Login from './Login.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* The sign-in screen with password sign-in (#118). Only an instance that advertises
   `password_login` shows any of it; there, a browser without passkey support finally has a way
   in instead of being told to stay local, and creating a profile can use a password. */
const mocks = vi.hoisted(() => {
  const state = { webauthn: true, config: null, sheets: [], navigate: vi.fn() }
  state.setGuest = vi.fn()
  state.chooseLocalMode = vi.fn(async () => {})
  state.completeMobileSignIn = vi.fn(async (_base, _session, _ask, opts) => { opts.onConnected() })
  state.android = { passkeyRegister: vi.fn(), passkeyLogin: vi.fn() }
  state.refreshConfig = vi.fn(async () => state.config)
  state.snapshot = () => ({
    config: state.config, S: {},
    setUser: vi.fn(), adoptProfile: vi.fn(), setGuest: state.setGuest, loadConfig: state.refreshConfig,
    chooseLocalMode: state.chooseLocalMode, completeMobileSignIn: state.completeMobileSignIn,
    refreshConfig: state.refreshConfig,
    pushState: vi.fn(), pullState: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: vi.fn(), openSheet: render => { mocks.sheets.push(render); return {} } })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('../lib/api.js', () => ({
  webauthnOK: () => mocks.webauthn, passkeyLogin: vi.fn(), passkeyRegister: vi.fn(), BIO: 'your fingerprint', bio: () => 'your fingerprint',
  api: vi.fn(), passkeyAssertion: vi.fn(), passwordLogin: vi.fn(), passwordRegister: vi.fn(), passwordResetRedeem: vi.fn(),
  remoteAuth: () => null, serverConfig: async () => mocks.config, passkeyError: error => error.message,
}))
vi.mock('../lib/android-auth.js', () => ({
  androidLogin: false,
  initialAndroidServer: () => 'http://127.0.0.1:3000',
  resolveAndroidServer: async base => ({ base: base || 'http://127.0.0.1:3000', config: mocks.config }),
  androidAuth: (base, complete) => ({ ...mocks.android, complete: (session, opts) => complete(session, opts, base) }),
}))
vi.mock('../lib/demo.js', () => ({ DEMO: false, REPO: 'https://example.invalid' }))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('../sheets.jsx', () => ({ askAddDeviceData: vi.fn(), confirmSheet: vi.fn() }))

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const buttons = host => [...host.querySelectorAll('button:not(.lang-chip)')].map(b => b.textContent)
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent === text)

beforeEach(() => { mocks.webauthn = true; mocks.config = null; mocks.sheets.length = 0; mocks.refreshConfig.mockClear(); mocks.navigate.mockClear(); mocks.setGuest.mockClear() })
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

describe('Login with password sign-in', () => {
  it('refreshes auth options when opened from a guest session', () => {
    mount(<Login />)
    expect(mocks.refreshConfig).toHaveBeenCalled()
  })

  it('shows the six Android actions even when the WebView lacks browser WebAuthn', async () => {
    mocks.webauthn = false
    mocks.config = { allow_guest: true, password_login: true }
    let page
    await act(async () => { page = mount(<Login native />) })
    // Every way in on one screen; the e-mail code sits between the password and a new profile.
    expect(buttons(page)).toEqual(['Sign in with passkey', 'Sign in with password', 'Sign in with e-mail code', 'Create new profile', 'Use a code from your other device', 'Lost access?', 'Continue without account'])
    await act(async () => button(page, 'Continue without account').click())
    expect(mocks.chooseLocalMode).toHaveBeenCalledWith({ permissionSteps: false })
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true })
  })

  it('keeps the Android registration sheet busy through verification, then hands off the mobile session', async () => {
    mocks.config = { allow_guest: true, password_login: true }
    let finish
    mocks.android.passkeyRegister.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let page, sheet
    const close = vi.fn()
    await act(async () => { page = mount(<Login native />) })
    act(() => button(page, 'Create new profile').click())
    await act(async () => { sheet = mount(mocks.sheets.at(-1)(close)) })
    const name = sheet.querySelector('input[placeholder="Your name"]')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'Ana')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button(sheet, 'Create passkey').click())
    expect(button(sheet, 'Checking…').disabled).toBe(true)
    expect(close).not.toHaveBeenCalled()
    const session = { token: 'app-token', user: { id: 'ana', name: 'Ana' } }
    await act(async () => finish(session))
    expect(mocks.android.passkeyRegister).toHaveBeenCalledWith('Ana', '')
    expect(sheet.textContent).not.toContain('Connect to my server')
    expect(mocks.completeMobileSignIn).toHaveBeenCalledWith('http://127.0.0.1:3000', session, expect.any(Function), expect.any(Object))
    expect(close).toHaveBeenCalledOnce()
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true })
  })

  it('leaves the Android login unchanged when the saved-passkey chooser is dismissed', async () => {
    mocks.android.passkeyLogin.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
    let page
    await act(async () => { page = mount(<Login native />) })
    await act(async () => button(page, 'Sign in with passkey').click())
    expect(mocks.sheets).toHaveLength(0)
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(button(page, 'Sign in with passkey').disabled).toBe(false)
  })

  it('continues into the app after choosing guest access', () => {
    mocks.config = { allow_guest: true }
    const page = mount(<Login />)
    act(() => button(page, 'Continue without account').click())
    expect(mocks.setGuest).toHaveBeenCalledWith(true)
    expect(mocks.navigate).toHaveBeenCalledWith('/home', { replace: true })
  })

  it('keeps passkey-only browsers unchanged, but offers password sign-in when passkeys are unavailable', () => {
    const page = mount(<Login />)
    expect(buttons(page)).not.toContain('Sign in with password')
    expect(page.textContent).toContain('Passkeys use your fingerprint. No passwords to remember.')
    mocks.webauthn = false
    const noPasskeys = mount(<Login />)
    expect(noPasskeys.textContent).not.toContain("This browser doesn't support passkeys. Sign in with your name and password instead.")
    expect(buttons(noPasskeys)).toContain('Sign in with password')
    expect(buttons(noPasskeys)).toContain('Sign in with e-mail code')
    act(() => button(noPasskeys, 'Sign in with password').click())
    const signInSheet = mount(mocks.sheets.at(-1)(() => {}))
    expect(signInSheet.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
  })

  it('next to passkeys it is a second button, and the footer no longer says "no passwords"', () => {
    mocks.config = { password_login: true, allow_guest: true }
    const page = mount(<Login />)
    expect(buttons(page).slice(0, 4)).toEqual(['Sign in with passkey', 'Sign in with password', 'Sign in with e-mail code', 'Create new profile'])
    expect(page.textContent).toContain('Passkeys use your fingerprint. A password works too, where passkeys do not.')
    act(() => button(page, 'Sign in with password').click())
    const sheet = mount(mocks.sheets[0](() => {}))
    expect(sheet.querySelector('h3').textContent).toBe('Sign in with password')
    expect(sheet.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
  })

  it('a browser without passkeys gets a way in instead of "stay local"', () => {
    mocks.webauthn = false
    mocks.config = { password_login: true, allow_guest: false }
    const page = mount(<Login />)
    expect(page.textContent).not.toContain("This browser doesn't support passkeys. Sign in with your name and password instead.")
    expect(page.textContent).not.toContain('Try a browser or device with passkey support.')
    expect(buttons(page)).toEqual(['Sign in with password', 'Sign in with e-mail code', 'Create new profile'])
    // Creating a profile here can only mean a password: no passkey/password choice to make.
    act(() => button(page, 'Create new profile').click())
    const sheet = mount(mocks.sheets[0](() => {}))
    expect(sheet.querySelector('.seg')).toBeNull()
    expect(sheet.querySelector('input[placeholder="Repeat the password"]')).toBeTruthy()
    expect(buttons(sheet)).toContain('Create profile')
  })

  it('where both work, creating a profile starts on the passkey and switches to a password', () => {
    mocks.config = { password_login: true, invite_only: true }
    const page = mount(<Login />)
    act(() => button(page, 'Create new profile').click())
    const sheet = mount(mocks.sheets[0](() => {}))
    expect(buttons(sheet)).toContain('Create passkey')
    act(() => button(sheet, 'Password').click())
    expect(buttons(sheet)).toContain('Create profile')
    expect(sheet.querySelector('input[placeholder="Invite code"]')).toBeTruthy()
    expect(sheet.querySelector('input[autocomplete="new-password"]')).toBeTruthy()
  })
  it('on Android returns to safe route state after sign-in and passes resolved config into RegisterSheet', async () => {
    mocks.config = { password_login: true, invite_only: true, allow_guest: true }
    window.history.replaceState({ usr: { from: '/settings/subscription' } }, '', '/login')
    try {
      const page = mount(<Login native />)
      await act(async () => { await Promise.resolve() })

      act(() => button(page, 'Create new profile').click())
      const regSheet = mount(mocks.sheets.at(-1)(() => {}))
      expect(regSheet.querySelector('input[placeholder="Invite code"]')).toBeTruthy()

      await act(async () => { button(page, 'Sign in with passkey').click(); await Promise.resolve() })
      expect(mocks.navigate).toHaveBeenCalledWith('/settings/subscription', { replace: true })
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

})
