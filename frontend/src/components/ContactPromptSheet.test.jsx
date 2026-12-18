// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(), setRemoteAuth: vi.fn() }))

const uiState = vi.hoisted(() => ({ toast: vi.fn(), openSheet: vi.fn() }))
vi.mock('../store/useUI.js', () => {
  const useUI = selector => (selector ? selector(uiState) : uiState)
  useUI.getState = () => uiState
  return { useUI }
})

import { api } from '../lib/api.js'
import { COUNTRY_CODES } from '../lib/country-codes.js'
import { useStore } from '../store/useStore.js'
import { readLocalContacts, saveLocalContacts, clearLocalContacts, localContactsView } from '../lib/local-account.js'
import ContactPromptSheet, { normalizePhoneInput, openContactPrompt } from './ContactPromptSheet.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root

const setInput = (el, value) => {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  desc.set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const setSelect = (el, value) => {
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  desc.set.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  localStorage.clear()
  api.mockReset()
  uiState.toast.mockReset()
  uiState.openSheet.mockReset()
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

describe('ContactPromptSheet', () => {
  it('normalizes phone inputs with spaces/hyphens and rejects invalid numbers', () => {
    expect(normalizePhoneInput('+1 (555) 123-4567')).toBe('+15551234567')
    expect(normalizePhoneInput('9876543210')).toBe('9876543210')
    expect(normalizePhoneInput('123')).toBeNull()
    expect(normalizePhoneInput('abc')).toBeNull()
  })

  it('defaults country code to India (+91), lists all countries, and validates mandatory email/phone', async () => {
    const close = vi.fn()
    act(() => {
      root.render(
        <ContactPromptSheet
          close={close}
          contacts={{ contacts: { email: { address: 'alice@gmail.com' }, phone: { number: '' } } }}
        />
      )
    })
    const emailInput = host.querySelector('#contact-prompt-email')
    const phoneInput = host.querySelector('#contact-prompt-phone')
    const countrySelect = host.querySelector('select[aria-label="Country code"]')
    expect(emailInput.value).toBe('alice@gmail.com')
    expect(phoneInput.value).toBe('')
    expect(countrySelect.value).toBe('IN')
    expect(countrySelect.querySelectorAll('option').length).toBe(COUNTRY_CODES.length)
    expect(host.textContent).toContain('+91')

    // Missing phone cannot submit.
    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]').textContent).toContain('phone number')

    // Too-short phone cannot submit.
    act(() => { setInput(phoneInput, '123') })
    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]').textContent).toContain('phone number')

    // Missing or invalid email cannot submit.
    act(() => {
      setInput(phoneInput, '9876543210')
      setInput(emailInput, '')
    })
    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]').textContent).toContain('email address')

    act(() => { setInput(emailInput, 'bad-email') })
    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]').textContent).toContain('email address')
  })

  it('submits local 10-digit Indian phone with default +91 prefix', async () => {
    const close = vi.fn()
    const saved = {
      ok: true,
      contacts: {
        email: { address: 'priya@gmail.com', verifiedAt: 1734084000000, source: 'self-attested' },
        phone: { number: '+919876543210', verifiedAt: 1734084000000, source: 'self-attested' },
      },
      missingContacts: false,
      selfServeContactSave: true,
    }
    api.mockResolvedValueOnce(saved)

    act(() => {
      root.render(<ContactPromptSheet close={close} contacts={{ contacts: { email: { address: '' }, phone: { number: '' } } }} />)
    })

    act(() => {
      setInput(host.querySelector('#contact-prompt-email'), 'priya@gmail.com')
      setInput(host.querySelector('#contact-prompt-phone'), '9876543210')
    })

    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(api).toHaveBeenCalledWith('/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ email: 'priya@gmail.com', phone: '+919876543210' }),
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('submits with selected country dial code when country is changed', async () => {
    const close = vi.fn()
    const saved = {
      ok: true,
      contacts: {
        email: { address: 'uk@gmail.com', source: 'self-attested' },
        phone: { number: '+447911123456', source: 'self-attested' },
      },
      missingContacts: false,
    }
    api.mockResolvedValueOnce(saved)

    act(() => {
      root.render(<ContactPromptSheet close={close} contacts={{ contacts: { email: { address: '' }, phone: { number: '' } } }} />)
    })

    const select = host.querySelector('select[aria-label="Country code"]')
    act(() => {
      setSelect(select, 'GB')
      setInput(host.querySelector('#contact-prompt-email'), 'uk@gmail.com')
      setInput(host.querySelector('#contact-prompt-phone'), '7911 123456')
    })
    expect(select.value).toBe('GB')
    expect(host.textContent).toContain('+44')

    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(api).toHaveBeenCalledWith('/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ email: 'uk@gmail.com', phone: '+447911123456' }),
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('submits PUT /api/account/contacts when pasting +1 international format, updates store, closes sheet, and shows toast', async () => {
    const close = vi.fn()
    const saved = {
      ok: true,
      contacts: {
        email: { address: 'alice@gmail.com', verifiedAt: 1734084000000, source: 'self-attested' },
        phone: { number: '+15551234567', verifiedAt: 1734084000000, source: 'self-attested' },
      },
      missingContacts: false,
      selfServeContactSave: true,
    }
    api.mockResolvedValueOnce(saved)

    act(() => {
      root.render(<ContactPromptSheet close={close} contacts={{ contacts: { email: { address: '' }, phone: { number: '' } } }} />)
    })

    act(() => {
      setInput(host.querySelector('#contact-prompt-email'), 'Alice@gmail.com ')
      setInput(host.querySelector('#contact-prompt-phone'), '+1 (555) 123-4567')
    })

    expect(host.querySelector('select[aria-label="Country code"]').value).toBe('US')

    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(api).toHaveBeenCalledWith('/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ email: 'Alice@gmail.com', phone: '+15551234567' }),
    })
    expect(useStore.getState().contacts).toEqual(saved)
    expect(useStore.getState().contactsLoaded).toBe(true)
    expect(close).toHaveBeenCalledTimes(1)
    expect(uiState.toast).toHaveBeenCalledWith('Contact details saved.')
  })

  it('has no Later button and opens locked in center mode via openContactPrompt()', async () => {
    const close = vi.fn()
    act(() => {
      root.render(<ContactPromptSheet close={close} contacts={null} />)
    })
    const buttons = [...host.querySelectorAll('button')]
    expect(buttons.map(b => b.textContent.trim())).toEqual(['Save contacts'])
    expect(buttons.some(b => b.textContent.trim() === 'Later')).toBe(false)

    openContactPrompt()
    expect(uiState.openSheet).toHaveBeenCalledWith(expect.any(Function), { kind: 'center', locked: true })
  })

  it('hydrates contacts safely in useStore only when contacts key is present and resets on sign-out', async () => {
    api.mockResolvedValueOnce({})
    await useStore.getState().loadContacts()
    expect(useStore.getState().contactsLoaded).toBe(false)
    expect(useStore.getState().contacts).toBeNull()

    const payload = { contacts: { email: { address: '' }, phone: { number: '' } }, missingContacts: true }
    api.mockResolvedValueOnce(payload)
    await useStore.getState().loadContacts()
    expect(useStore.getState().contactsLoaded).toBe(true)
    expect(useStore.getState().contacts).toEqual(payload)

    useStore.getState().setUser(null)
    expect(useStore.getState().contactsLoaded).toBe(false)
    expect(useStore.getState().contacts).toBeNull()
  })

  it('saves contacts locally in guest mode without calling API and auto-syncs missing fields on sign-in', async () => {
    useStore.setState({ user: null, contacts: null, contactsLoaded: false })
    const close = vi.fn()
    act(() => { root.render(<ContactPromptSheet close={close} />) })

    act(() => {
      setInput(host.querySelector('#contact-prompt-email'), 'guest@gmail.com')
      setInput(host.querySelector('#contact-prompt-phone'), '+1 (555) 987-6543')
    })

    await act(async () => {
      host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(api).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
    expect(uiState.toast).toHaveBeenCalledWith('Contact details saved.')
    expect(readLocalContacts()).toMatchObject({
      email: 'guest@gmail.com',
      phone: '+15559876543',
    })
    expect(localContactsView()).toEqual({
      ok: true,
      local: true,
      contacts: {
        email: { address: 'guest@gmail.com', verifiedAt: null, source: 'local' },
        phone: { number: '+15559876543', verifiedAt: null, source: 'local', pending: false },
      },
      missingContacts: false,
      selfServeContactSave: true,
    })

    // Now sign in with an account that already has email but is missing phone -> only phone is synced.
    useStore.setState({ user: { id: 'u2', name: 'Bob' }, contacts: null, contactsLoaded: false })
    const serverInitial = {
      contacts: { email: { address: 'bob@gmail.com', source: 'self-attested' }, phone: null },
      missingContacts: true,
    }
    const serverSynced = {
      ok: true,
      contacts: {
        email: { address: 'bob@gmail.com', source: 'self-attested' },
        phone: { number: '+15559876543', source: 'self-attested' },
      },
      missingContacts: false,
    }
    api.mockResolvedValueOnce(serverInitial).mockResolvedValueOnce(serverSynced)

    const loaded = await useStore.getState().loadContacts()
    expect(api).toHaveBeenNthCalledWith(1, '/api/account/contacts')
    expect(api).toHaveBeenNthCalledWith(2, '/api/account/contacts', {
      method: 'PUT',
      body: JSON.stringify({ phone: '+15559876543' }),
    })
    expect(loaded).toEqual(serverSynced)
    expect(useStore.getState().contacts).toEqual(serverSynced)
    expect(readLocalContacts()).toBeNull()

    // A 409 contact-taken during auto-sync does not break loadContacts().
    saveLocalContacts({ email: 'taken@gmail.com', phone: '+15550001111' })
    api.mockReset()
    api
      .mockResolvedValueOnce({ contacts: { email: null, phone: null }, missingContacts: true })
      .mockRejectedValueOnce(Object.assign(new Error('taken'), { status: 409, code: 'contact-taken' }))
    const fallback = await useStore.getState().loadContacts()
    expect(fallback).toEqual({ contacts: { email: null, phone: null }, missingContacts: true })
    expect(useStore.getState().contactsLoaded).toBe(true)
    clearLocalContacts()
  })
})
