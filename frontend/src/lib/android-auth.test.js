import { beforeEach, expect, it, vi } from 'vitest'
import { androidAuth, FALLBACK_ANDROID_SERVER, initialAndroidServer, resolveAndroidServer } from './android-auth.js'

const mocks = vi.hoisted(() => ({ prompt: vi.fn(), post: vi.fn(), config: vi.fn(), remote: null }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' }, registerPlugin: () => ({ prompt: mocks.prompt }) }))
vi.mock('./api.js', () => ({
  mobileAuthPost: mocks.post,
  mobilePasswordLogin: vi.fn(),
  mobilePasswordRegister: vi.fn(),
  assertPasskey: vi.fn(),
  createPasskey: vi.fn(),
  remoteAuth: () => mocks.remote,
  serverConfig: mocks.config,
}))

const base = 'https://gym.example.com'
const options = { challenge: 'challenge', rp: { id: 'gym.example.com' } }
const session = { token: 'token', user: { id: 'ana', name: 'Ana' } }

beforeEach(() => {
  mocks.prompt.mockReset()
  mocks.post.mockReset()
  mocks.config.mockReset()
  mocks.remote = null
})

it('passes the server options to Credential Manager and verifies its returned credential', async () => {
  mocks.post.mockResolvedValueOnce({ cid: 'challenge-id', options, mobileSession: true }).mockResolvedValueOnce(session)
  const credential = { id: 'passkey-id', type: 'public-key' }
  mocks.prompt.mockResolvedValueOnce({ json: JSON.stringify(credential) })
  await expect(androidAuth(base).passkeyRegister('Ana', '')).resolves.toEqual(session)
  expect(mocks.prompt).toHaveBeenCalledWith({ options, create: true })
  expect(mocks.post.mock.calls).toEqual([
    [base, '/api/register/options', { name: 'Ana', code: '' }],
    [base, '/api/register/verify', { cid: 'challenge-id', credential }],
  ])
})

it('does not ask the phone to save a passkey when the server cannot issue a mobile session', async () => {
  mocks.post.mockResolvedValueOnce({ cid: 'challenge-id', options })
  await expect(androidAuth(base).passkeyRegister('Ana', '')).rejects.toThrow('Update the GymOn server')
  expect(mocks.prompt).not.toHaveBeenCalled()
})

it('does not ask Credential Manager for a relying party unrelated to the selected server', async () => {
  mocks.post.mockResolvedValueOnce({ cid: 'challenge-id', options: { ...options, rpId: 'other.example' }, mobileSession: true })
  await expect(androidAuth(base).passkeyLogin()).rejects.toThrow('other.example')
  expect(mocks.prompt).not.toHaveBeenCalled()
})

it('treats native sign-in dismissal as cancellation without sending a verification request', async () => {
  mocks.post.mockResolvedValueOnce({ cid: 'challenge-id', options: { ...options, rpId: 'gym.example.com' }, mobileSession: true })
  mocks.prompt.mockRejectedValueOnce({ code: 'cancelled' })
  await expect(androidAuth(base).passkeyLogin()).rejects.toMatchObject({ name: 'NotAllowedError' })
  expect(mocks.post).toHaveBeenCalledTimes(1)
})

it('uses the built-in background server address without prompting and accepts loopback localhost passkeys', async () => {
  expect(initialAndroidServer()).toBe(FALLBACK_ANDROID_SERVER)
  mocks.config.mockImplementation(async target => (target === 'http://127.0.0.1:5173' ? { allow_guest: true } : null))
  await expect(resolveAndroidServer()).resolves.toEqual({ base: 'http://127.0.0.1:5173', config: { allow_guest: true } })

  const localOptions = { challenge: 'local-challenge', rp: { id: 'localhost' } }
  const credential = { id: 'local-passkey', type: 'public-key' }
  mocks.post.mockResolvedValueOnce({ cid: 'local-cid', options: localOptions, mobileSession: true }).mockResolvedValueOnce(session)
  mocks.prompt.mockResolvedValueOnce({ json: JSON.stringify(credential) })
  await expect(androidAuth(FALLBACK_ANDROID_SERVER).passkeyRegister('Ana', '')).resolves.toEqual(session)
  expect(mocks.prompt).toHaveBeenCalledWith({ options: localOptions, create: true })
})

it('ignores stale gym_last_server and always uses native GymPasskey even when WebView exposes PublicKeyCredential', async () => {
  const storage = new Map([['gym_last_server', 'https://stale.example.invalid']])
  vi.stubGlobal('localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: key => storage.delete(key),
  })
  const webCreate = vi.fn(() => { throw new DOMException('NotAllowedError', 'NotAllowedError') })
  const webGet = vi.fn(() => { throw new DOMException('NotAllowedError', 'NotAllowedError') })
  vi.stubGlobal('window', { PublicKeyCredential: function PublicKeyCredential() {} })
  vi.stubGlobal('navigator', { credentials: { create: webCreate, get: webGet } })

  try {
    expect(initialAndroidServer()).toBe(FALLBACK_ANDROID_SERVER)

    const localOptions = { challenge: 'wv-challenge', rp: { id: 'localhost' } }
    const credential = { id: 'native-passkey', type: 'public-key' }
    mocks.post.mockResolvedValueOnce({ cid: 'wv-cid', options: localOptions, mobileSession: true }).mockResolvedValueOnce(session)
    mocks.prompt.mockResolvedValueOnce({ json: JSON.stringify(credential) })

    await expect(androidAuth(FALLBACK_ANDROID_SERVER).passkeyRegister('Ana', '')).resolves.toEqual(session)
    expect(mocks.prompt).toHaveBeenCalledWith({ options: localOptions, create: true })
    expect(webCreate).not.toHaveBeenCalled()
    expect(webGet).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('falls back from an unreachable preferred server to embedded fallback and prefers live local servers over embedded', async () => {
  mocks.config.mockImplementation(async target => {
    if (target === FALLBACK_ANDROID_SERVER) return { allow_guest: true, password_login: true, embedded: true }
    if (target === 'http://127.0.0.1:8080') return { allow_guest: true, password_login: true }
    return null
  })
  await expect(resolveAndroidServer('https://unreachable.example')).resolves.toEqual({
    base: 'http://127.0.0.1:8080',
    config: { allow_guest: true, password_login: true },
  })

  mocks.config.mockImplementation(async target => (
    target === FALLBACK_ANDROID_SERVER ? { allow_guest: true, password_login: true, embedded: true } : null
  ))
  await expect(resolveAndroidServer('https://unreachable.example')).resolves.toEqual({
    base: FALLBACK_ANDROID_SERVER,
    config: { allow_guest: true, password_login: true, embedded: true },
  })

  const localOptions = { challenge: 'fb-challenge', rpId: 'localhost' }
  const credential = { id: 'fb-passkey', type: 'public-key' }
  mocks.post
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ cid: 'fb-cid', options: localOptions, mobileSession: true })
    .mockResolvedValueOnce(session)
  mocks.prompt.mockResolvedValueOnce({ json: JSON.stringify(credential) })

  await expect(androidAuth('https://unreachable.example').passkeyLogin()).resolves.toEqual(session)
  expect(mocks.post.mock.calls).toEqual([
    ['https://unreachable.example', '/api/login/options', {}],
    [FALLBACK_ANDROID_SERVER, '/api/login/options', {}],
    [FALLBACK_ANDROID_SERVER, '/api/login/verify', { cid: 'fb-cid', credential }],
  ])
})
