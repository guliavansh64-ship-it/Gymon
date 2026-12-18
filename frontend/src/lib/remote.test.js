// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultServerUrl, lastServerUrl, normalizeServerUrl, rememberServerUrl } from './remote.js'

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

// The connect sheet used to open with an empty box every time, even for a phone that had been
// paired before. It now starts with a server it can actually name: the one the build was made
// for, else the last address typed here.
describe('the address the connect sheet starts with', () => {
  beforeEach(() => { localStorage.clear(); vi.unstubAllEnvs() })
  afterEach(() => { localStorage.clear(); vi.unstubAllEnvs() })

  it('is empty on a phone that never had a server', () => {
    expect(lastServerUrl()).toBe('')
    expect(defaultServerUrl()).toBe('')
  })

  it('remembers the last address typed, normalized the way the pairing would send it', () => {
    expect(rememberServerUrl(' http://192.168.1.20:8080/ ')).toBe('http://192.168.1.20:8080')
    expect(lastServerUrl()).toBe('http://192.168.1.20:8080')
    expect(defaultServerUrl()).toBe('http://192.168.1.20:8080')
  })

  it('prefers the server this build was made for (VITE_DEFAULT_SERVER)', () => {
    rememberServerUrl('https://old.example.com')
    vi.stubEnv('VITE_DEFAULT_SERVER', 'gym.example.com')
    expect(defaultServerUrl()).toBe('https://gym.example.com')
  })

  it('refuses to remember something that is not an address', () => {
    expect(rememberServerUrl('not a url at all!!')).toBe('')
    expect(lastServerUrl()).toBe('')
  })
})
