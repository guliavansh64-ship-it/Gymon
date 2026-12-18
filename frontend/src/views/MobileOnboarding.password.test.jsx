// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { _setLangState } from '../lib/i18n-core.js'
import { ConnectSheet } from './MobileOnboarding.jsx'
import { mobilePasswordLogin, mobilePasswordRegister, setRemoteAuth } from '../lib/api.js'
import { connectWithPassword } from '../lib/remote.js'

let root, host
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const clickBtn = text => act(() => {
  const b = [...host.querySelectorAll('button')].find(el => el.textContent.trim() === text)
  expect(b, `button "${text}"`).toBeTruthy()
  b.click()
})
const submitForm = () => act(async () => {
  const btn = host.querySelector('form button[type="submit"]')
  expect(btn).toBeTruthy()
  btn.click()
})

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  _setLangState('en', null, null, null)
  useUI.setState({ sheets: [], toastMsg: '' })
  localStorage.removeItem('gym_last_server')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setRemoteAuth('', null)
  vi.restoreAllMocks()
})

describe('ConnectSheet password mode', () => {
  it('defaults to Pairing code on mount so existing pairing flows are intact', () => {
    act(() => root.render(<ConnectSheet close={vi.fn()} />))
    const inputs = host.querySelectorAll('input')
    expect(inputs).toHaveLength(2)
    expect(inputs[1].getAttribute('placeholder')).toBe('Pairing code')
  })

  it('opens with the address this phone last used, not an empty box', () => {
    localStorage.setItem('gym_last_server', 'http://192.168.1.20:8080')
    act(() => root.render(<ConnectSheet close={vi.fn()} />))
    expect(host.querySelector('input').value).toBe('http://192.168.1.20:8080')
  })

  it('signs in with name/e-mail and password, and displays server refusal errors', async () => {
    const connectWithPasswordMock = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('wrong'), { status: 401, data: { code: 'bad-credentials' } }))
      .mockResolvedValueOnce(undefined)
    useStore.setState({ connectWithPassword: connectWithPasswordMock })
    const close = vi.fn()
    act(() => root.render(<ConnectSheet close={close} />))

    clickBtn('Password')
    const [url, name, pw] = host.querySelectorAll('input')
    type(url, 'gym.example.com')
    type(name, 'ana@example.com')
    type(pw, 'correct-horse-battery')

    await submitForm()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Wrong name, e-mail or password.')
    expect(close).not.toHaveBeenCalled()

    await submitForm()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(connectWithPasswordMock).toHaveBeenLastCalledWith(
      'gym.example.com',
      { mode: 'login', name: 'ana@example.com', password: 'correct-horse-battery' },
      expect.any(Function)
    )
    expect(close).toHaveBeenCalledTimes(1)
    expect(useUI.getState().toastMsg).toBe('Connected')
  })

  it('validates and registers a new profile with optional e-mail and invite code', async () => {
    const connectWithPasswordMock = vi.fn().mockResolvedValue(undefined)
    useStore.setState({ connectWithPassword: connectWithPasswordMock })
    const close = vi.fn()
    act(() => root.render(<ConnectSheet close={close} />))

    clickBtn('Password')
    clickBtn('Create profile')

    const [url, name, email, invite, pw, again] = host.querySelectorAll('input')
    type(url, 'https://gym.example.com')
    type(name, 'Alex')
    type(email, 'alex@example.com')
    type(invite, 'inv-42')
    type(pw, 'short')
    type(again, 'short')

    await submitForm()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Use at least 10 characters.')
    expect(connectWithPasswordMock).not.toHaveBeenCalled()

    type(pw, 'ten-plus-chars')
    type(again, 'mismatch-chars')
    await submitForm()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The two passwords are not the same.')

    type(again, 'ten-plus-chars')
    await submitForm()
    expect(connectWithPasswordMock).toHaveBeenCalledWith(
      'https://gym.example.com',
      {
        mode: 'register',
        name: 'Alex',
        password: 'ten-plus-chars',
        code: 'INV-42',
        email: 'alex@example.com',
      },
      expect.any(Function)
    )
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('mobile password client API & remote helper', () => {
  it('posts to /api/mobile/login/password and /api/mobile/register/password and validates { token, user }', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) })
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ token: 'tok-123', user: { id: 'u1', name: 'Alex' } }),
      }
    }))

    const loginRes = await mobilePasswordLogin('https://gym.example.com', 'Alex', 'long-secret-pw')
    expect(loginRes).toEqual({ token: 'tok-123', user: { id: 'u1', name: 'Alex' } })
    expect(calls[0]).toEqual({
      url: 'https://gym.example.com/api/mobile/login/password',
      body: { name: 'Alex', password: 'long-secret-pw' },
    })

    const regRes = await mobilePasswordRegister('https://gym.example.com', 'Alex', 'long-secret-pw', 'INV1', 'a@b.co')
    expect(regRes).toEqual({ token: 'tok-123', user: { id: 'u1', name: 'Alex' } })
    expect(calls[1]).toEqual({
      url: 'https://gym.example.com/api/mobile/register/password',
      body: { name: 'Alex', password: 'long-secret-pw', code: 'INV1', email: 'a@b.co' },
    })

    const user = await connectWithPassword('gym.example.com', {
      mode: 'login',
      name: 'Alex',
      password: 'long-secret-pw',
    })
    expect(user).toEqual({ id: 'u1', name: 'Alex' })
    expect(typeof useStore.getState().connectWithPassword).toBe('function')
  })
})
