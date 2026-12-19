// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GYMON_SERVER, defaultServerUrl, lastServerUrl, normalizeServerUrl, rememberServerUrl } from './remote.js'

// The pairing flow lives or dies on this being forgiving about what someone types on a phone
// keyboard, while still refusing input that can't possibly be a server address.
describe('normalizeServerUrl', () => {
  it('accepts a bare host and adds https://', () => {
    expect(normalizeServerUrl('gym.example.com')).toBe('https://gym.example.com')
  })

  it('keeps an explicit scheme, including http for LAN testing', () => {
    expect(normalizeServerUrl('http://192.168.1.20:8080')).toBe('http://192.168.1.20:8080')
    expect(normalizeServerUrl('https://gym.example.com')).toBe('https://gym.example.com')
  })

  it('trims whitespace and trailing slashes but keeps a sub-path', () => {
    expect(normalizeServerUrl('  gym.example.com/  ')).toBe('https://gym.example.com')
    expect(normalizeServerUrl('https://gym.example.com/some/path')).toBe('https://gym.example.com/some/path')
    expect(normalizeServerUrl('https://host/opengym/')).toBe('https://host/opengym')
    expect(normalizeServerUrl('https://host/opengym///')).toBe('https://host/opengym')
  })

  it('rejects empty or unusable input', () => {
    for (const v of ['', '   ', null, undefined, 'not a url at all!!']) {
      expect(normalizeServerUrl(v)).toBe(null)
    }
  })
})

// The connect sheet used to open with an address box. GymOn is one service now: the sheet starts
// with GymOn's own server always, and an address typed in an earlier version changes nothing.
describe('the server the connect sheet starts with', () => {
  beforeEach(() => { localStorage.clear(); vi.unstubAllEnvs() })
  afterEach(() => { localStorage.clear(); vi.unstubAllEnvs() })

  it('is GymOn itself on a phone that never had a server', () => {
    expect(lastServerUrl()).toBe('')
    expect(defaultServerUrl()).toBe(GYMON_SERVER)
    expect(GYMON_SERVER).toBe('https://gymon.toolsnetwork.online')
  })

  it('stays GymOn itself after another address was typed once', () => {
    expect(rememberServerUrl(' http://192.168.1.20:8080/ ')).toBe('http://192.168.1.20:8080')
    expect(lastServerUrl()).toBe('http://192.168.1.20:8080')
    expect(defaultServerUrl()).toBe(GYMON_SERVER)
  })

  it('ignores a build-time address too: one server, everywhere', () => {
    vi.stubEnv('VITE_DEFAULT_SERVER', 'gym.example.com')
    expect(defaultServerUrl()).toBe(GYMON_SERVER)
  })

  it('refuses to remember something that is not an address', () => {
    expect(rememberServerUrl('not a url at all!!')).toBe('')
    expect(lastServerUrl()).toBe('')
  })
})
