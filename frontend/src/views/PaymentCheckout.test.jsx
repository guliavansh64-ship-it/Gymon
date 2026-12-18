// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ params: new URLSearchParams(), navigate: vi.fn(), planId: 'monthly', successDialog: null }))
vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => ({ planId: mocks.planId }),
  useSearchParams: () => [mocks.params],
}))
vi.mock('../lib/api.js', () => ({ api: vi.fn(), appRouteUrl: route => `https://gym.example.com/#${route}` }))
vi.mock('../lib/payment-browser.js', () => ({ isNativePaymentApp: vi.fn(async () => false), openHostedPayment: vi.fn(async () => true) }))

import { api } from '../lib/api.js'
import { isNativePaymentApp, openHostedPayment } from '../lib/payment-browser.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import PaymentCheckout from './PaymentCheckout.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root

const summary = {
  checkoutEnabled: true,
  config: { paymentGateway: { provider: 'zetpay', mode: 'test', enabled: true } },
  plans: [{
    id: 'monthly', name: 'Monthly', description: 'Full access', durationDays: 30, durationMonths: 0,
    priceMinor: 5000, promotionalPriceMinor: 3999, currency: 'INR',
  }],
}

beforeEach(() => {
  api.mockReset().mockResolvedValue(summary)
  isNativePaymentApp.mockReset().mockResolvedValue(false)
  openHostedPayment.mockReset().mockResolvedValue(true)
  mocks.navigate.mockReset()
  mocks.planId = 'monthly'
  mocks.successDialog = null
  mocks.params = new URLSearchParams()
  localStorage.clear()
  sessionStorage.clear()
  useStore.setState({ user: { id: 'u1', name: 'Asha' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  sessionStorage.clear()
  useStore.setState({ user: null })
  useUI.getState().closeAll()
  vi.restoreAllMocks()
})

describe('PaymentCheckout', () => {
  it('renders the server-priced plan and discount on a direct checkout route', async () => {
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(api).toHaveBeenCalledWith('/api/subscription')
    expect(host.textContent).toContain('Monthly')
    expect(host.textContent).toContain('30 days')
    expect(host.textContent).toContain('₹39.99')
    expect(host.textContent).toContain('Discount')
    expect(host.textContent).toContain('ZETPAY (test mode)')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['weekly', 'Weekly', 7, 9900, '₹99.00'],
    ['monthly', 'Monthly', 30, 29900, '₹299.00'],
    ['six-months', '6 Months', 180, 149900, '₹1,499.00'],
    ['yearly', 'Yearly', 365, 249900, '₹2,499.00'],
  ])('displays backend configured INR price for %s', async (id, name, days, paise, formatted) => {
    mocks.planId = id
    api.mockResolvedValueOnce({
      ...summary,
      plans: [{ id, name, durationDays: days, durationMonths: 0, priceMinor: paise, promotionalPriceMinor: null, currency: 'INR' }],
    })
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(host.textContent).toContain(name)
    expect(host.textContent).toContain(`${days} days`)
    expect(host.textContent).toContain(formatted)
  })

  it('does not show paid checkout without an authenticated account', async () => {
    useStore.setState({ user: null })
    await act(async () => { root.render(<PaymentCheckout />) })
    expect(host.textContent).toContain('Sign in to purchase a subscription plan.')
    expect(api).not.toHaveBeenCalled()
  })

  it('uses embedded provider checkout in a paired native app and keeps GymOn open', async () => {
    isNativePaymentApp.mockResolvedValue(true)
    api.mockImplementation(async (path) => {
      if (path === '/api/subscription') return summary
      if (path === '/api/subscription/checkout') return {
        payment: { id: 'PAY-1', amountMinor: 3999, currency: 'INR' },
        orderId: 'ZP-1', paymentUrl: 'https://pay.zapupi.com/order/ZP-1',
      }
      return { paid: false, status: 'pending', plans: summary.plans, config: summary.config }
    })
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const button = [...host.querySelectorAll('button')].find(row => row.textContent.includes('Continue to payment'))
    await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 0)) })

    expect(api).toHaveBeenCalledWith('/api/subscription/checkout', {
      method: 'POST',
      body: JSON.stringify({ planId: 'monthly', redirectUrl: 'https://gym.example.com/#/checkout/monthly', useEmbedded: true }),
    })
    expect(openHostedPayment).toHaveBeenCalledWith('https://pay.zapupi.com/order/ZP-1')
    expect(host.textContent).toContain('Payment is pending provider verification')
  })

  it('opens a pending payment link in the system browser from the native app', async () => {
    isNativePaymentApp.mockResolvedValue(true)
    sessionStorage.setItem('gym_pending_checkout_v1', JSON.stringify({
      userId: 'u1', paymentId: 'PAY-1', orderId: 'ZP-1',
      paymentUrl: 'https://pay.zapupi.com/order/ZP-1', planId: 'monthly',
      planName: 'Monthly', amountMinor: 3999, currency: 'INR', native: true,
    }))
    api.mockImplementation(async (path) => path === '/api/subscription'
      ? summary
      : { ...summary, paid: false, status: 'pending' })
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const link = [...host.querySelectorAll('a')].find(a => a.textContent.includes('Continue payment'))
    expect(link).toBeTruthy()
    await act(async () => { link.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(openHostedPayment).toHaveBeenCalledWith('https://pay.zapupi.com/order/ZP-1')
  })

  it('verifies ZetPay return orders from the HashRouter query and ignores zp_result', async () => {
    mocks.params = new URLSearchParams('zp_order=ZP-RETURN-123&zp_result=success')
    api.mockImplementation(async (path, init) => path === '/api/subscription'
      ? summary
      : { paid: false, status: 'pending', plans: summary.plans, config: summary.config })
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })

    expect(api).toHaveBeenCalledWith('/api/subscription/checkout/verify', {
      method: 'POST',
      body: JSON.stringify({ orderId: 'ZP-RETURN-123' }),
    })
    expect(host.textContent).toContain('Payment is pending provider verification')
  })

  it('shows a dedicated verified subscription screen with start and expiry times', async () => {
    mocks.params = new URLSearchParams('zp_order=ZP-PAID-1')
    const startedAt = Date.UTC(2026, 11, 15, 13, 0)
    const expiresAt = Date.UTC(2026, 11, 22, 13, 0)
    api.mockImplementation(async path => path === '/api/subscription' ? summary : ({
      paid: true,
      status: 'paid',
      payment: { id: 'PAY-1', amountMinor: 29900, currency: 'INR' },
      subscription: { id: 'SUB-1', paymentId: 'PAY-1', planName: 'Monthly', startedAt, expiresAt },
      plans: summary.plans,
      config: summary.config,
    }))
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    expect(host.textContent).toContain('Subscription active')
    expect(host.textContent).toContain('Payment verified')
    expect(host.textContent).toContain(new Date(startedAt).toLocaleString())
    expect(host.textContent).toContain(new Date(expiresAt).toLocaleString())
    const done = [...host.querySelectorAll('button')].find(button => button.textContent === 'Done')
    expect(done).toBeTruthy()
    await act(async () => done.click())
    expect(mocks.navigate).toHaveBeenCalledWith('/settings/subscription', { replace: true })
  })

  it('shows an error state instead of a blank checkout when the subscription API fails', async () => {
    api.mockRejectedValueOnce(new Error('network unavailable'))
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(host.textContent).toContain('network unavailable')
    expect(host.textContent).toContain('Loading plan and payment details…')
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
  })
  it('offers Sign in with return path when unauthenticated and retries failed loads', async () => {
    useStore.setState({ user: null })
    await act(async () => { root.render(<PaymentCheckout />) })
    const signInBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Sign in')
    expect(signInBtn).toBeTruthy()
    await act(async () => { signInBtn.click() })
    expect(mocks.navigate).toHaveBeenCalledWith('/login', { state: { from: '/checkout/monthly' } })

    useStore.setState({ user: { id: 'u1', name: 'Asha' } })
    api.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(summary)
    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Try again')
    expect(retryBtn).toBeTruthy()
    await act(async () => { retryBtn.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(host.textContent).toContain('Monthly')
  })

  it('recovers durable pending checkout from localStorage and verifies immediately on resume', async () => {
    localStorage.setItem('gym_pending_checkout_v1', JSON.stringify({
      userId: 'u1',
      paymentId: 'PAY-LOCAL',
      orderId: 'ZP-LOCAL',
      paymentUrl: 'https://pay.zapupi.com/order/ZP-LOCAL',
      planId: 'monthly',
      planName: 'Monthly',
      amountMinor: 3999,
      currency: 'INR',
      createdAt: Date.now(),
    }))
    sessionStorage.clear()
    const startedAt = Date.UTC(2026, 11, 18, 10, 0)
    const expiresAt = Date.UTC(2027, 0, 18, 10, 0)
    api
      .mockResolvedValueOnce(summary)
      .mockResolvedValueOnce({
        ...summary,
        paid: true,
        status: 'paid',
        payment: { id: 'PAY-LOCAL', amountMinor: 3999, currency: 'INR' },
        subscription: { id: 'SUB-LOCAL', planName: 'Monthly', startedAt, expiresAt },
      })

    await act(async () => { root.render(<PaymentCheckout />) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(host.textContent).toContain('Payment pending')

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    expect(host.textContent).toContain('Subscription active')
    expect(localStorage.getItem('gym_pending_checkout_v1')).toBeNull()
  })

})
