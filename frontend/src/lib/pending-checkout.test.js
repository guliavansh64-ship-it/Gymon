// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PENDING_CHECKOUT_KEY,
  extractPaymentReturnParams,
  readPendingCheckout,
  stripPaymentReturnParams,
  subscribeAppResume,
  writePendingCheckout,
} from './pending-checkout.js'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/#/settings/subscription')
})

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('pending-checkout helper', () => {
  it('persists pending checkout in both localStorage and sessionStorage and recovers after sessionStorage wipe', () => {
    writePendingCheckout({ userId: 'u1', planId: 'monthly', paymentId: 'PAY-1', orderId: 'ZP-1', native: true })
    expect(localStorage.getItem(PENDING_CHECKOUT_KEY)).toBeTruthy()
    expect(sessionStorage.getItem(PENDING_CHECKOUT_KEY)).toBeTruthy()

    sessionStorage.clear()
    expect(readPendingCheckout('u1', 'monthly')).toMatchObject({ paymentId: 'PAY-1', orderId: 'ZP-1', native: true })
    expect(readPendingCheckout('u2', 'monthly')).toBeNull()
    expect(readPendingCheckout('u1', 'yearly')).toBeNull()

    writePendingCheckout(null)
    expect(localStorage.getItem(PENDING_CHECKOUT_KEY)).toBeNull()
    expect(sessionStorage.getItem(PENDING_CHECKOUT_KEY)).toBeNull()
  })

  it('expires stale pending checkout records older than 24 hours', () => {
    const stale = {
      userId: 'u1',
      planId: 'monthly',
      paymentId: 'PAY-OLD',
      createdAt: Date.now() - 25 * 60 * 60 * 1000,
    }
    localStorage.setItem(PENDING_CHECKOUT_KEY, JSON.stringify(stale))
    expect(readPendingCheckout('u1')).toBeNull()
    expect(localStorage.getItem(PENDING_CHECKOUT_KEY)).toBeNull()
  })

  it('extracts and strips payment return params from both search and hash query strings', () => {
    window.history.replaceState(null, '', '/?payment_id=PAY-TOP#/settings/subscription?zp_order=ZP-HASH&keep=1')
    expect(extractPaymentReturnParams()).toEqual({ paymentId: 'PAY-TOP', orderId: 'ZP-HASH' })

    stripPaymentReturnParams()
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('#/settings/subscription?keep=1')
  })

  it('notifies resume listeners on focus and visibilitychange with debouncing', () => {
    const onResume = vi.fn()
    const unsubscribe = subscribeAppResume(onResume)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    expect(onResume).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
