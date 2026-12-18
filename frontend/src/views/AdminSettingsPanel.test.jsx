// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ settings: null, calls: [], confirm: null, toasts: [] }))
vi.mock('../lib/api.js', () => ({
  api: vi.fn(async (path, options = {}) => {
    mocks.calls.push([path, options.method || 'GET', options.body ? JSON.parse(options.body) : null])
    if (path === '/api/admin/settings' && options.method === 'PUT') {
      const patch = JSON.parse(options.body)
      mocks.settings = { ...mocks.settings, system: { ...mocks.settings.system, ...patch.system } }
      return { settings: structuredClone(mocks.settings), effective: {} }
    }
    if (path === '/api/admin/settings') return { settings: structuredClone(mocks.settings), effective: {} }
    throw new Error(`Unexpected API request: ${path}`)
  }),
}))
vi.mock('../lib/admin-i18n.js', () => ({ adminT: value => value }))
vi.mock('../store/useUI.js', () => {
  const state = { toast: message => mocks.toasts.push(message) }
  const useUI = selector => selector ? selector(state) : state
  useUI.getState = () => state
  return { useUI }
})
vi.mock('../sheets.jsx', () => ({ confirmSheet: options => { mocks.confirm = options } }))

import AdminSettingsPanel from './AdminSettingsPanel.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root

const defaultSettings = () => ({
  auth: {},
  brand: { appName: 'GymOn', logoMode: 'auto', themeDefault: 'dark', seasonalEnabled: true, websiteUrl: '', supportEmail: '', supportPhone: '', socialLinks: [] },
  localization: { defaultLang: 'en', availableLangs: [] },
  system: { maintenanceMode: false, maintenanceMessage: '', registrationEnabled: true },
})

beforeEach(() => {
  mocks.settings = defaultSettings()
  mocks.calls = []
  mocks.confirm = null
  mocks.toasts = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

describe('maintenance mode controls', () => {
  it('asks before enabling, then saves the mode immediately', async () => {
    await act(async () => { root.render(<AdminSettingsPanel />) })
    await settle()
    const toggle = host.querySelector('[role="switch"][aria-label="Maintenance mode"]')
    await act(async () => { toggle.click() })

    expect(mocks.confirm?.title).toBe('Enable maintenance mode?')
    await act(async () => { await mocks.confirm.onConfirm() })

    expect(mocks.calls.at(-1)).toEqual(['/api/admin/settings', 'PUT', { system: { maintenanceMode: true, maintenanceMessage: '' } }])
    expect(mocks.settings.system.maintenanceMode).toBe(true)
    expect(host.querySelector('[role="switch"][aria-label="Maintenance mode"]').getAttribute('aria-checked')).toBe('true')
    expect(mocks.toasts).toContain('Maintenance mode is now on.')
  })
})
