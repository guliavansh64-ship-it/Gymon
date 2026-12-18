// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', async () => {
  const actual = await vi.importActual('../lib/api.js')
  return { ...actual, api: vi.fn(), setRemoteAuth: vi.fn() }
})
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/settings/contacts', search: '', state: null, key: 'k1' }),
  useParams: () => ({}),
  Navigate: ({ to }) => <div data-navigate={to} />,
}))

import { api } from '../lib/api.js'
import { setOfflineBuild } from '../lib/build-caps.js'
import { useStore } from '../store/useStore.js'
import ContactsSettings from './ContactsSettings.jsx'
import { SettingsRoute } from './Settings.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.__APP_VERSION__ ??= 'test'

let host, root

const setInput = (el, value) => {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  desc.set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  localStorage.clear()
  api.mockReset()
  useStore.setState({ user: { id: 'u1', name: 'Alice' }, contacts: null, contactsLoaded: false })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  useStore.setState({ user: null, contacts: null, contactsLoaded: false })
})

describe('ContactsSettings', () => {
  it('allows direct Gmail and phone saving without paid SMS or IndiaMail gateways', async () => {
    const initial = {
      contacts: { email: { address: '', verifiedAt: null }, phone: { number: '', verifiedAt: null, pending: false } },
      preferences: { transactional: { sms: false, whatsapp: false, email: false }, marketing: false },
      deliveryAvailability: { sms: false, email: false },
    }
    const updated = {
      ok: true,
      contacts: {
        email: { address: 'alice@gmail.com', verifiedAt: 1734084000000, source: 'self-attested' },
        phone: { number: '+15551234567', verifiedAt: 1734084000000, source: 'self-attested' },
      },
      preferences: { transactional: { sms: false, whatsapp: false, email: false }, marketing: false },
      deliveryAvailability: { sms: false, email: false },
    }
    api.mockResolvedValueOnce(initial).mockResolvedValueOnce(updated)

    await act(async () => { root.render(<ContactsSettings />) })
    await flush()

    expect(host.textContent).not.toContain('Email verification unavailable')
    expect(host.textContent).not.toContain('Optional SMS verification')

    const countrySelect = host.querySelector('select[aria-label="Country code"]')
    expect(countrySelect?.value).toBe('IN')
    expect(host.textContent).toContain('+91')

    act(() => {
      setInput(host.querySelector('#contacts-email'), 'alice@gmail.com')
      setInput(host.querySelector('#contacts-phone'), '+15551234567')
    })

    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(api).toHaveBeenLastCalledWith('/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ email: 'alice@gmail.com', phone: '+15551234567' }),
    })
    expect(useStore.getState().contacts).toEqual(updated)
    expect(host.textContent).toContain('Contact details saved.')
    expect(host.textContent).toContain('Saved: alice@gmail.com')
    expect(host.textContent).toContain('Saved: +15551234567')
  })

  it('shows optional SMS verification only when deliveryAvailability.sms is true', async () => {
    api.mockResolvedValueOnce({
      contacts: { email: { address: 'a@gmail.com' }, phone: { number: '+15551234567', pending: false } },
      preferences: { transactional: { sms: true, whatsapp: false, email: false }, marketing: false },
      deliveryAvailability: { sms: true, email: false },
    })

    await act(async () => { root.render(<ContactsSettings />) })
    await flush()

    expect(host.textContent).toContain('Optional SMS verification')
    expect(host.textContent).toContain('Send mobile verification code')
  })

  it('loads and saves local contacts when signed out/guest without HTTP calls and hides server-only sections', async () => {
    useStore.setState({ user: null, contacts: null, contactsLoaded: false })
    await act(async () => { root.render(<ContactsSettings />) })
    await flush()

    expect(api).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Saved on this device. Contacts sync automatically when you sign in or connect to a server.')
    expect(host.textContent).not.toContain('Optional SMS verification')
    expect(host.textContent).not.toContain('Transactional notification preferences')

    act(() => {
      setInput(host.querySelector('#contacts-email'), 'local@gmail.com')
      setInput(host.querySelector('#contacts-phone'), '+15552223333')
    })
    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(api).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Contact details saved.')
    expect(host.textContent).toContain('Saved: local@gmail.com')
    expect(host.textContent).toContain('Saved: +15552223333')
    expect(useStore.getState().contacts).toMatchObject({
      local: true,
      missingContacts: false,
      contacts: {
        email: { address: 'local@gmail.com', source: 'local' },
        phone: { number: '+15552223333', source: 'local' },
      },
    })
  })

  it('allows SettingsRoute page="contacts" for guest/local users and redirects when offlineBuild is enabled', async () => {
    useStore.setState({ user: null, contacts: null, contactsLoaded: false })
    setOfflineBuild(false)
    await act(async () => { root.render(<SettingsRoute page="contacts" />) })
    await flush()

    expect(host.querySelector('[data-navigate]')).toBeNull()
    expect(host.querySelector('#contacts-email')).toBeTruthy()
    expect(host.querySelector('#contacts-phone')).toBeTruthy()
    expect(api).not.toHaveBeenCalled()

    setOfflineBuild(true)
    try {
      await act(async () => { root.render(<SettingsRoute page="contacts" />) })
      await flush()
      expect(host.querySelector('[data-navigate]')?.getAttribute('data-navigate')).toBe('/settings')
    } finally {
      setOfflineBuild(false)
    }
  })
})
