// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const navSpy = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', () => ({ useNavigate: () => navSpy }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(), setRemoteAuth: vi.fn() }))

import { api } from '../lib/api.js'
import { useStore } from '../store/useStore.js'
import SubscriptionSettings from './SubscriptionSettings.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

const PLANS = [
  { id: 'weekly', name: 'Weekly', description: '', durationDays: 7, durationMonths: 0, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null },
  { id: 'monthly', name: 'Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null },
  { id: 'six-months', name: '6 Months', description: '', durationDays: 0, durationMonths: 6, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null },
  { id: 'yearly', name: 'Yearly', description: '', durationDays: 0, durationMonths: 12, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null },
]

beforeEach(() => {
  localStorage.clear()
  api.mockReset()
  navSpy.mockReset()
  useStore.setState({ user: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  useStore.setState({ user: null })
})

describe('SubscriptionSettings', () => {
  it('does not show or locally activate subscription plans for guests', async () => {
    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()

    expect(api).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Sign in to view subscription plans')
    expect(host.querySelectorAll('button').length).toBe(1)
    expect(localStorage.getItem('gym_local_subscription_v1')).toBeNull()
  })

  it('activates and cancels a free plan when signed in without any paid checkout blocker', async () => {
    useStore.setState({ user: { id: 'u1', name: 'Alice' } })
    const now = Date.now()
    const baseSummary = {
      config: { trialEnabled: true, trialDays: 7, paymentGateway: null },
      plans: PLANS,
      current: null,
      history: [],
      contactVerified: { email: false, phone: false },
      trialEligible: false,
      selfServeEnabled: true,
    }
    const activeRow = {
      id: 'sub_1',
      kind: 'free',
      planId: 'monthly',
      planName: 'Monthly',
      status: 'active',
      startedAt: now,
      expiresAt: now + 30 * 86400000,
    }
    const afterActivate = {
      ...baseSummary,
      subscription: activeRow,
      current: activeRow,
      history: [activeRow],
    }
    const afterCancel = {
      ...baseSummary,
      ok: true,
      current: null,
      history: [{ ...activeRow, status: 'cancelled' }],
    }

    api
      .mockResolvedValueOnce(baseSummary)
      .mockResolvedValueOnce(afterActivate)
      .mockResolvedValueOnce(afterCancel)

    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()

    expect(host.textContent).not.toContain('Online checkout unavailable')
    expect(host.textContent).not.toContain('Buy')
    expect(host.textContent).toContain('Add Gmail & phone')
    expect(host.textContent).toContain('Free')

    const activateButtons = [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Activate plan')
    expect(activateButtons).toHaveLength(4)
    expect(activateButtons.every(b => !b.disabled)).toBe(true)

    await act(async () => { activateButtons[1].click() })
    await flush()

    expect(api).toHaveBeenCalledWith('/api/subscription/activate', {
      method: 'POST',
      body: JSON.stringify({ planId: 'monthly' }),
    })
    expect(host.textContent).toContain('Monthly is now active.')
    expect(host.textContent).toContain('Cancel plan')
    expect(host.textContent).toContain('Active')

    const cancelBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel plan')
    await act(async () => { cancelBtn.click() })
    await flush()

    expect(api).toHaveBeenCalledWith('/api/subscription/cancel', {
      method: 'POST',
      body: '{}',
    })
    expect(host.textContent).toContain('Your plan has been cancelled.')
    expect(host.textContent).toContain('No active trial or subscription.')
  })

  it('starts a free trial when contacts are ready and trialEligible is true', async () => {
    useStore.setState({ user: { id: 'u1', name: 'Alice' } })
    const now = Date.now()
    const summary = {
      config: { trialEnabled: true, trialDays: 7 },
      plans: PLANS,
      current: null,
      history: [],
      contactVerified: { email: true, phone: true },
      trialEligible: true,
    }
    const trialRow = {
      id: 'sub_trial',
      kind: 'trial',
      planId: 'trial',
      planName: '7-day free trial',
      status: 'active',
      startedAt: now,
      expiresAt: now + 7 * 86400000,
    }
    api.mockResolvedValueOnce(summary).mockResolvedValueOnce({
      ...summary,
      subscription: trialRow,
      current: trialRow,
      history: [trialRow],
      trialEligible: false,
    })

    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()

    const trialBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Start free trial')
    expect(trialBtn).toBeTruthy()
    await act(async () => { trialBtn.click() })
    await flush()

    expect(api).toHaveBeenCalledWith('/api/subscription/trial', { method: 'POST', body: '{}' })
    expect(host.textContent).toContain('7-day free trial')
  })

  it('does not create local subscriptions for guests', async () => {
    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()

    expect(api).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Sign in to view subscription plans')
    expect(host.querySelectorAll('button').length).toBe(1)
    expect(localStorage.getItem('gym_local_subscription_v1')).toBeNull()
  })

  it('starts ZETpay checkout for priced plans when gateway is enabled and verifies payment activation', async () => {
    useStore.setState({ user: { id: 'u1', name: 'Alice' } })
    const now = Date.now()
    const paidPlans = [
      { id: 'monthly', name: 'Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 49900, promotionalPriceMinor: 39900 },
    ]
    const initialSummary = {
      config: { trialEnabled: true, trialDays: 7, paymentGateway: { provider: 'zetpay', mode: 'live', enabled: true, hasApiKey: true } },
      plans: paidPlans,
      current: null,
      history: [],
      contactVerified: { email: true, phone: true },
      trialEligible: false,
      checkoutEnabled: true,
    }
    api.mockResolvedValueOnce(initialSummary)

    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()

    const payBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pay with ZETpay')
    expect(payBtn).toBeTruthy()
    await act(async () => { payBtn.click() })
    await flush()

    expect(navSpy).toHaveBeenCalledWith('/checkout/monthly')
    expect(api).toHaveBeenCalledTimes(1)
  })
  it('routes guests to /login with subscription return state and recovers from load errors via Try again', async () => {
    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()
    const signInBtn = host.querySelector('button')
    await act(async () => { signInBtn.click() })
    expect(navSpy).toHaveBeenCalledWith('/login', { state: { from: '/settings/subscription' } })

    useStore.setState({ user: { id: 'u1', name: 'Alice' } })
    api
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        config: { trialEnabled: true, trialDays: 7, paymentGateway: null },
        plans: PLANS,
        current: null,
        history: [],
        contactVerified: { email: false, phone: false },
        trialEligible: false,
      })
    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()
    expect(host.textContent).toContain('offline')
    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Try again')
    expect(retryBtn).toBeTruthy()
    await act(async () => { retryBtn.click() })
    await flush()
    expect(host.textContent).toContain('Add Gmail & phone')
  })

  it('recovers durable pending checkout from localStorage and verifies on app resume', async () => {
    useStore.setState({ user: { id: 'u1', name: 'Alice' } })
    localStorage.setItem('gym_pending_checkout_v1', JSON.stringify({
      userId: 'u1',
      paymentId: 'PAY-99',
      orderId: 'ZP-99',
      planId: 'monthly',
      planName: 'Monthly',
      amountMinor: 39900,
      currency: 'INR',
      createdAt: Date.now(),
    }))
    sessionStorage.clear()
    const initialSummary = {
      config: { trialEnabled: true, trialDays: 7, paymentGateway: { provider: 'zetpay', mode: 'live', enabled: true } },
      plans: PLANS,
      current: null,
      history: [],
      contactVerified: { email: true, phone: true },
      trialEligible: false,
      checkoutEnabled: true,
    }
    const now = Date.now()
    api
      .mockResolvedValueOnce(initialSummary)
      .mockResolvedValueOnce({
        ...initialSummary,
        paid: true,
        status: 'paid',
        payment: { id: 'PAY-99', amountMinor: 39900, currency: 'INR' },
        subscription: { id: 'sub-99', kind: 'paid', planId: 'monthly', planName: 'Monthly', status: 'active', startedAt: now, expiresAt: now + 30 * 86400000 },
        current: { id: 'sub-99', kind: 'paid', planId: 'monthly', planName: 'Monthly', status: 'active', startedAt: now, expiresAt: now + 30 * 86400000 },
      })

    await act(async () => { root.render(<SubscriptionSettings />) })
    await flush()
    expect(host.textContent).toContain('Pending verification')

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await flush()

    expect(api).toHaveBeenCalledWith('/api/subscription/checkout/verify', {
      method: 'POST',
      body: JSON.stringify({ paymentId: 'PAY-99', orderId: 'ZP-99' }),
    })
    expect(localStorage.getItem('gym_pending_checkout_v1')).toBeNull()
    expect(host.textContent).toContain('Monthly is now active')
  })

})
