// @vitest-environment happy-dom
// A tap on a page's own back button brings the page it goes to back where it was scrolled to, as
// the edge swipe back (which presses that same button) and the system back already did. Its push
// used to open the page at the top, so Stats scrolled down, then Structural balance and back,
// started over.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

vi.mock('./lib/sound.js', async importOriginal => ({ ...(await importOriginal()), setPlayOnSilent: vi.fn(), setVibrate: vi.fn(), setAlarmBuzzer: vi.fn(), setNativeBuzzer: vi.fn() }))
vi.mock('./lib/api.js', async importOriginal => {
  const actual = await importOriginal()
  return { ...actual, api: vi.fn(() => Promise.resolve({})), beacon: vi.fn() }
})

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root, originalS, scrolls
const go = async hash => { await act(async () => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); window.dispatchEvent(new PopStateEvent('popstate')) }) }
const scrolledTo = async y => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  await act(async () => { window.dispatchEvent(new Event('scroll')) })
}
const frame = () => act(async () => { await new Promise(r => requestAnimationFrame(() => r())) })
const tap = async el => { await act(async () => { el.click() }); await frame() }
// A screen loaded on demand (App.jsx lazyView) renders a few turns after its route does.
const appear = async find => {
  const get = typeof find === 'string' ? () => document.querySelector(find) : find
  for (let i = 0; i < 500 && !get(); i++) await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  return get()
}

beforeEach(async () => {
  originalS = useStore.getState().S
  useUI.getState().closeAll()
  useStore.setState({ S: JSON.parse(JSON.stringify(DEF)), config: null, guestEntryConfirmed: true, contactsLoaded: false, contacts: null })
  localStorage.setItem('gym_guest', '1')
  localStorage.setItem('gym_guest_entry_choice', '1')
  localStorage.setItem('gym_local_contacts_v1', JSON.stringify({ email: 'test@example.com', phone: '9999999999' }))
  document.body.style.position = ''
  document.body.style.top = ''
  document.body.style.width = ''
  document.body.style.overflow = ''
  window.location.hash = '#/stats'
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  scrolls = []
  window.scrollTo = vi.fn((x, y) => { scrolls.push([x, y]); Object.defineProperty(window, 'scrollY', { configurable: true, value: y }) })
  await act(async () => { root.render(<App />) })
  await appear('#app .hdr button[aria-label="History"]')   // Stats loads on demand too
}, 30000)
afterEach(() => {
  act(() => root.unmount())
  useUI.getState().closeAll()
  host.remove()
  useStore.setState({ S: originalS })
  localStorage.removeItem('gym_guest')
  localStorage.removeItem('gym_guest_entry_choice')
  localStorage.removeItem('gym_local_contacts_v1')
  document.body.style.position = ''
  document.body.style.top = ''
  document.body.style.width = ''
  document.body.style.overflow = ''
})

describe("a page's own back button", () => {
  it('opens the sign-in screen from the guest subscription page instead of redirecting home', async () => {
    await go('#/settings/subscription')
    const signIn = await appear(() => [...document.querySelectorAll('#app button')].find(b => b.textContent.trim() === 'Sign in'))
    expect(signIn).toBeTruthy()
    await tap(signIn)
    expect(window.location.hash).toBe('#/login')
    await appear(() => document.querySelector('#app')?.textContent.includes('Your workouts. Your weights. Your profile.'))
    expect(document.querySelector('#app').textContent).toContain('Your workouts. Your weights. Your profile.')
    expect(document.querySelector('#tabbar')).toBeNull()
  })

  it('shows the login choice to a legacy guest once, then enters guest mode only after tapping continue', async () => {
    localStorage.removeItem('gym_guest_entry_choice')
    await act(async () => { useStore.setState({ guestEntryConfirmed: false, contactsLoaded: true, contacts: null }) })
    await go('#/login')
    await appear(() => document.querySelector('#app')?.textContent.includes('Your workouts. Your weights. Your profile.'))
    expect(document.querySelector('#app').textContent).toContain('Continue without account')
    expect(document.querySelector('#tabbar')).toBeNull()
    const proceed = [...document.querySelectorAll('#app button')].find(b => b.textContent.trim() === 'Continue without account')
    await tap(proceed)
    expect(useStore.getState().guestEntryConfirmed).toBe(true)
    expect(window.location.hash).toBe('#/home')
    await appear(() => document.querySelector('#app .hdr'))
    expect(document.querySelector('#tabbar')).toBeTruthy()
    expect(host.textContent).not.toContain('Add your contact details')
  })

  it('shows the maintenance screen from public config and keeps the admin link available', async () => {
    await act(async () => { useStore.setState({ config: { site: { system: { maintenanceMode: true, maintenanceMessage: 'Scheduled maintenance' } } } }) })
    await appear(() => [...host.querySelectorAll('h1')].find(h => h.textContent === 'Temporarily unavailable'))
    expect(host.textContent).toContain('Scheduled maintenance')
    expect(host.querySelector('a[href="/admin"]')?.textContent).toBe('Open admin dashboard')
  })

  it('brings Stats back where it was scrolled, not at the top', async () => {
    await scrolledTo(900)
    await tap(document.querySelector('#app .hdr button[aria-label="History"]'))
    expect(window.location.hash).toBe('#/history')
    expect(scrolls.at(-1)).toEqual([0, 0])          // a page you open starts at the top
    await tap(await appear('#app [data-back]'))
    expect(window.location.hash).toBe('#/stats')
    expect(scrolls.at(-1)).toEqual([0, 900])
  })

  it('takes Body measurements back to Stats, the screen it is opened from', async () => {
    await go('#/measurements')
    const back = await appear('#app [data-back]')
    expect(back.getAttribute('data-back')).toBe('/stats')
    await tap(back)
    expect(window.location.hash).toBe('#/stats')
  })

  it('a page opened at the top is remembered at the top, though no scroll event says so', async () => {
    const row = text => [...document.querySelectorAll('#app button, #app [role="button"]')].find(b => b.textContent.trim().startsWith(text))
    await go('#/settings/workout')
    await scrolledTo(400)                                    // an earlier visit, left halfway down
    await go('#/settings')
    await tap(await appear(() => row('Workout')))            // opened again: at the top
    expect(window.location.hash).toBe('#/settings/workout')
    await tap(row('Fine-tuning'))
    await tap(document.querySelector('#app [data-back]'))    // back the way it came
    expect(window.location.hash).toBe('#/settings/workout')
    expect(scrolls.at(-1)).toEqual([0, 0])
  })
})
