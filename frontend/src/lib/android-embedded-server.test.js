// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const capMocks = vi.hoisted(() => ({
  inAndroid: true,
  nativeFetch: vi.fn(async () => { throw new Error('Failed to connect to /127.0.0.1:3000') }),
  saveRemoteFile: vi.fn(async () => {}),
}))

vi.mock('./mobile.js', () => ({
  MOBILE: true,
  loadRemoteFile: vi.fn(async () => null),
  saveRemoteFile: capMocks.saveRemoteFile,
}))
vi.mock('./capacitor-fetch.js', () => ({
  inAndroidApp: async () => capMocks.inAndroid,
  nativeFetch: (...args) => capMocks.nativeFetch(...args),
}))
vi.mock('./cf-access.js', () => ({ clearCfAccess: vi.fn(async () => {}) }))

import {
  _viaEmbeddedForTests,
  _viaNativeForTests,
  api,
  mobileAuthPost,
  mobilePasswordLogin,
  mobilePasswordRegister,
  serverConfig,
  setRemoteAuth,
} from './api.js'
import {
  _resetEmbeddedServerForTests,
  EMBEDDED_ANDROID_BASE,
  isAllowedClientOrigin,
  isEmbeddedSession,
  isEmbeddedToken,
} from './android-embedded-server.js'
import { lastServerUrl, rememberServerUrl, saveMobileSignIn } from './remote.js'

function b64u(obj) {
  return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

beforeEach(() => {
  localStorage.clear()
  _resetEmbeddedServerForTests()
  _viaEmbeddedForTests.clear()
  _viaNativeForTests.clear()
  setRemoteAuth('', null)
  capMocks.inAndroid = true
  capMocks.nativeFetch.mockReset()
  capMocks.nativeFetch.mockRejectedValue(new Error('Failed to connect to /127.0.0.1:3000'))
  capMocks.saveRemoteFile.mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
})

afterEach(() => {
  setRemoteAuth('', null)
  vi.unstubAllGlobals()
})

describe('Android embedded fallback server', () => {
  it('resolves /api/config and runs passkey registration + login without a live localhost HTTP server', async () => {
    const cfg = await serverConfig(EMBEDDED_ANDROID_BASE)
    expect(cfg).toMatchObject({ allow_guest: true, password_login: true, invite_only: false, embedded: true })

    const regOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/options', { name: 'Ana', code: '' })
    expect(regOpts.mobileSession).toBe(true)
    expect(regOpts.options.rp.id).toBe('localhost')

    const regCred = {
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.create', challenge: regOpts.options.challenge, origin: 'https://localhost' }),
      },
    }
    const created = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/verify', { cid: regOpts.cid, credential: regCred })
    expect(isEmbeddedToken(created.token)).toBe(true)
    expect(created.user.name).toBe('Ana')

    const loginOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/options', {})
    const loginCred = {
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.get', challenge: loginOpts.options.challenge, origin: 'https://localhost' }),
      },
    }
    const signedIn = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/verify', { cid: loginOpts.cid, credential: loginCred })
    expect(signedIn.user.id).toBe(created.user.id)
    expect(isEmbeddedToken(signedIn.token)).toBe(true)
  })

  it('supports password registration, login, profile sync, contacts, password management, subscription, and deletion', async () => {
    const reg = await mobilePasswordRegister(EMBEDDED_ANDROID_BASE, 'Vikram', 'correct-horse-battery', '', 'vikram@example.com')
    expect(isEmbeddedToken(reg.token)).toBe(true)
    expect(reg.user.name).toBe('Vikram')

    const logged = await mobilePasswordLogin(EMBEDDED_ANDROID_BASE, 'vikram@example.com', 'correct-horse-battery')
    expect(logged.user.id).toBe(reg.user.id)

    rememberServerUrl('https://mygym.example.com')
    await saveMobileSignIn(EMBEDDED_ANDROID_BASE, logged)
    expect(isEmbeddedSession()).toBe(true)
    expect(lastServerUrl()).toBe('https://mygym.example.com')

    await expect(api('/api/me')).resolves.toMatchObject({ user: { id: reg.user.id, name: 'Vikram' } })

    const putRes = await api('/api/data', { method: 'PUT', body: JSON.stringify({ baseRev: 0, state: { unit: 'kg', workouts: [{ id: 'w1' }] } }) })
    expect(putRes).toEqual({ ok: true, rev: 1 })
    await expect(api('/api/data')).resolves.toMatchObject({ rev: 1, state: { unit: 'kg', workouts: [{ id: 'w1' }] } })

    const partialContacts = await api('/api/account/contacts', { method: 'PUT', body: JSON.stringify({ email: 'vikram@gmail.com' }) })
    expect(partialContacts.contacts.email.address).toBe('vikram@gmail.com')
    expect(partialContacts.preferences).toBeTruthy()

    const pwStatus = await api('/api/account/password')
    expect(pwStatus).toMatchObject({ set: true, name: 'Vikram', passkeys: 0, email: 'vikram@example.com' })

    const sub = await api('/api/subscription')
    expect(sub.enabled).toBe(true)
    expect(sub.plans.every(p => p.priceMinor === 0)).toBe(true)

    await expect(api('/api/media/missing', { method: 'POST', body: JSON.stringify({ hashes: ['abc'] }) })).resolves.toEqual({ missing: [] })

    await expect(api('/api/account/delete', { method: 'POST', body: JSON.stringify({ name: 'Wrong' }) }))
      .rejects.toMatchObject({ status: 400, data: { code: 'confirm-name' } })
    await expect(api('/api/account/delete', { method: 'POST', body: JSON.stringify({ name: 'Vikram', current: 'correct-horse-battery' }) }))
      .resolves.toEqual({ ok: true })
  })

  it('accepts browser passkeys from ephemeral localhost bridge ports and adopts pre-existing browser passkeys', async () => {
    const regOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/options', { name: 'Priya', code: '' })
    const regCred = {
      id: 'browser-cred-1',
      rawId: 'browser-cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.create', challenge: regOpts.options.challenge, origin: 'http://localhost:54321' }),
        attestationObject: 'o2NmbXRkbm9uZQ',
        transports: ['internal', 'hybrid'],
      },
    }
    const created = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/verify', { cid: regOpts.cid, credential: regCred })
    expect(created.user.name).toBe('Priya')

    const loginOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/options', {})
    const existingBrowserCred = {
      id: 'preexisting-chrome-cred',
      rawId: 'preexisting-chrome-cred',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.get', challenge: loginOpts.options.challenge, origin: 'http://localhost:54322' }),
        authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAQ',
        signature: 'MEUCIQDtBrowserSignatureProof',
        userHandle: btoa('existing_uid_1').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
      },
    }
    const adopted = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/verify', { cid: loginOpts.cid, credential: existingBrowserCred })
    expect(adopted.user.id).toBe('existing_uid_1')
    expect(isEmbeddedToken(adopted.token)).toBe(true)

    const secondOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/options', {})
    const badCred = {
      id: 'unknown-no-proof',
      rawId: 'unknown-no-proof',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.get', challenge: secondOpts.options.challenge, origin: 'http://localhost:54322' }),
      },
    }
    await expect(mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/verify', { cid: secondOpts.cid, credential: badCred }))
      .rejects.toMatchObject({ status: 404, data: { code: 'unknown-credential' } })
  })

  it('accepts Android Credential Manager apk-key-hash origins and configured HTTPS RP origins', async () => {
    const apkOrigin = 'android:apk-key-hash:Uyrwu2Z5gxU2kQdGW3VQbJQL05c7lhsEl78ROqaNaio'
    expect(isAllowedClientOrigin(apkOrigin)).toBe(true)
    expect(isAllowedClientOrigin('https://gym.example.com', 'gym.example.com')).toBe(true)
    expect(isAllowedClientOrigin('https://evil.example.com', 'gym.example.com')).toBe(false)

    const regOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/options', { name: 'Asha', code: '' })
    expect(regOpts.options.authenticatorSelection.requireResidentKey).toBe(true)
    const regCred = {
      id: 'native-cred-1',
      rawId: 'native-cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.create', challenge: regOpts.options.challenge, origin: apkOrigin }),
        attestationObject: 'o2NmbXRkbm9uZQ',
        transports: ['internal', 'hybrid'],
      },
    }
    const created = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/register/verify', { cid: regOpts.cid, credential: regCred })
    expect(created.user.name).toBe('Asha')
    await saveMobileSignIn(EMBEDDED_ANDROID_BASE, created)

    const addOpts = await api('/api/account/passkeys/options', { method: 'POST', body: '{}' })
    const secondCred = {
      id: 'native-cred-2',
      rawId: 'native-cred-2',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.create', challenge: addOpts.options.challenge, origin: apkOrigin }),
        attestationObject: 'o2NmbXRkbm9uZQ',
      },
    }
    const added = await api('/api/account/passkeys/verify', {
      method: 'POST',
      body: JSON.stringify({ cid: addOpts.cid, credential: secondCred, name: 'Pixel passkey' }),
    })
    expect(added.passkeys).toHaveLength(2)

    const loginOpts = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/options', {})
    const nativeAssertion = {
      id: 'preexisting-gpm-cred',
      rawId: 'preexisting-gpm-cred',
      type: 'public-key',
      response: {
        clientDataJSON: b64u({ type: 'webauthn.get', challenge: loginOpts.options.challenge, origin: apkOrigin }),
        authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAQ',
        signature: 'MEUCIQDtNativeSignatureProof',
        userHandle: btoa('gpm_uid_1').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
      },
    }
    const adopted = await mobileAuthPost(EMBEDDED_ANDROID_BASE, '/api/login/verify', { cid: loginOpts.cid, credential: nativeAssertion })
    expect(adopted.user.id).toBe('gpm_uid_1')
  })

  it('enforces website subscription schema, contact-gated trial, UTC monthly activation, cancel, and checkout errors', async () => {
    const reg = await mobilePasswordRegister(EMBEDDED_ANDROID_BASE, 'Dev', 'correct-horse-battery', '', 'dev@example.com')
    await saveMobileSignIn(EMBEDDED_ANDROID_BASE, reg)

    const before = await api('/api/subscription')
    expect(before.config).toMatchObject({ trialEnabled: true, trialDays: 7, selfServeEnabled: true })
    expect(before.contactVerified).toEqual({ email: false, phone: false })
    expect(before.trialEligible).toBe(false)
    expect(before.selfServeEnabled).toBe(true)

    await expect(api('/api/subscription/trial', { method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ status: 403, data: { code: 'contacts-unverified' } })

    await api('/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ email: 'dev@gmail.com', phone: '+919876543210' }),
    })

    const ready = await api('/api/subscription')
    expect(ready.contactVerified).toEqual({ email: true, phone: true })
    expect(ready.trialEligible).toBe(true)

    const trialed = await api('/api/subscription/trial', { method: 'POST', body: '{}' })
    expect(trialed.subscription).toMatchObject({ kind: 'trial', planId: 'trial', planName: '7-day free trial', source: 'server-trial' })
    expect(trialed.current.remainingDays).toBe(7)
    expect(trialed.trialEligible).toBe(false)

    await expect(api('/api/subscription/trial', { method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ status: 409, data: { code: 'subscription-active' } })

    await expect(api('/api/subscription/activate', { method: 'POST', body: JSON.stringify({ planId: 'nonexistent' }) }))
      .rejects.toMatchObject({ status: 404, data: { code: 'plan-not-found' } })

    const monthly = await api('/api/subscription/activate', { method: 'POST', body: JSON.stringify({ planId: 'monthly' }) })
    expect(monthly.subscription).toMatchObject({ kind: 'free', planId: 'monthly', planName: 'Monthly' })
    expect(monthly.history.some(row => row.kind === 'trial' && row.status === 'superseded')).toBe(true)

    const cancelled = await api('/api/subscription/cancel', { method: 'POST', body: '{}' })
    expect(cancelled.ok).toBe(true)
    expect(cancelled.current).toBeNull()

    await expect(api('/api/subscription/cancel', { method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ status: 404, data: { code: 'no-active-subscription' } })

    await expect(api('/api/subscription/checkout', { method: 'POST', body: JSON.stringify({ planId: 'monthly' }) }))
      .rejects.toMatchObject({ status: 503, data: { code: 'payment-gateway-unconfigured' } })

    await expect(api('/api/subscription/checkout/verify', { method: 'POST', body: JSON.stringify({ paymentId: 'p1' }) }))
      .rejects.toMatchObject({ status: 404, data: { code: 'payment-not-found' } })

    const pwChanged = await api('/api/account/password', {
      method: 'POST',
      body: JSON.stringify({ current: 'correct-horse-battery', next: 'updated-horse-battery' }),
    })
    expect(isEmbeddedToken(pwChanged.token)).toBe(true)
  })

  it('does not silently fall back to embedded server for unreachable external servers', async () => {
    await expect(serverConfig('https://down.example.com')).resolves.toBeNull()
    await expect(mobileAuthPost('https://down.example.com', '/api/login/options', {}, { probeMs: 10 }))
      .rejects.toMatchObject({ code: 'unreachable' })
  })
})
