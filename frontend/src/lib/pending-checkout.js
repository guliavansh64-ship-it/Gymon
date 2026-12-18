export const PENDING_CHECKOUT_KEY = 'gym_pending_checkout_v1'
const PENDING_TTL_MS = 24 * 60 * 60 * 1000
const RETURN_PARAM_KEYS = ['gateway', 'paymentId', 'payment_id', 'zp_order', 'order_id', 'orderId', 'zp_result']

function parseStored(storage) {
  try {
    const raw = storage?.getItem(PENDING_CHECKOUT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function writePendingCheckout(value) {
  const payload = value ? JSON.stringify({ createdAt: Date.now(), ...value }) : null
  for (const storage of [typeof localStorage !== 'undefined' ? localStorage : null, typeof sessionStorage !== 'undefined' ? sessionStorage : null]) {
    try {
      if (!storage) continue
      if (!payload) storage.removeItem(PENDING_CHECKOUT_KEY)
      else storage.setItem(PENDING_CHECKOUT_KEY, payload)
    } catch {
      /* ignore storage errors */
    }
  }
}

export function readPendingCheckout(userId, planId) {
  if (!userId) return null
  const fromLocal = typeof localStorage !== 'undefined' ? parseStored(localStorage) : null
  const fromSession = typeof sessionStorage !== 'undefined' ? parseStored(sessionStorage) : null
  const record = fromLocal || fromSession
  if (!record) return null
  if (Number.isFinite(record.createdAt) && Date.now() - record.createdAt > PENDING_TTL_MS) {
    writePendingCheckout(null)
    return null
  }
  if (record.userId !== userId) return null
  if (!record.paymentId && !record.orderId) return null
  if (planId && record.planId !== planId) return null
  return record
}

export function extractPaymentReturnParams(hashSearchParams) {
  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search || '') : new URLSearchParams()
  let routeParams = hashSearchParams
  if (!routeParams && typeof window !== 'undefined') {
    const hash = window.location.hash || ''
    const queryIndex = hash.indexOf('?')
    routeParams = new URLSearchParams(queryIndex >= 0 ? hash.slice(queryIndex + 1) : '')
  }
  const pick = keys => {
    for (const source of [routeParams, searchParams]) {
      if (!source || typeof source.get !== 'function') continue
      for (const key of keys) {
        const value = source.get(key)
        if (value) return value
      }
    }
    return ''
  }
  return {
    paymentId: pick(['paymentId', 'payment_id']),
    orderId: pick(['zp_order', 'order_id', 'orderId']),
  }
}

export function stripPaymentReturnParams() {
  if (typeof window === 'undefined') return
  try {
    const searchParams = new URLSearchParams(window.location.search || '')
    let changed = false
    for (const key of RETURN_PARAM_KEYS) {
      if (searchParams.has(key)) {
        searchParams.delete(key)
        changed = true
      }
    }
    let nextHash = window.location.hash || ''
    const queryIndex = nextHash.indexOf('?')
    if (queryIndex >= 0) {
      const hashPath = nextHash.slice(0, queryIndex)
      const hashParams = new URLSearchParams(nextHash.slice(queryIndex + 1))
      let hashChanged = false
      for (const key of RETURN_PARAM_KEYS) {
        if (hashParams.has(key)) {
          hashParams.delete(key)
          hashChanged = true
        }
      }
      if (hashChanged) {
        const cleanHashQuery = hashParams.toString()
        nextHash = cleanHashQuery ? `${hashPath}?${cleanHashQuery}` : hashPath
        changed = true
      }
    }
    if (!changed) return
    const cleanSearch = searchParams.toString()
    const nextUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + nextHash
    window.history.replaceState(window.history.state, '', nextUrl)
  } catch {
    /* ignore history errors */
  }
}

export function subscribeAppResume(onResume) {
  if (typeof window === 'undefined' || typeof onResume !== 'function') return () => {}
  let disposed = false
  let lastTrigger = 0
  const trigger = () => {
    if (disposed) return
    const now = Date.now()
    if (now - lastTrigger < 250) return
    lastTrigger = now
    onResume()
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') trigger()
  }
  const onFocus = () => trigger()

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('focus', onFocus)

  const handles = []
  ;(async () => {
    try {
      const { Capacitor } = await import('@capacitor/core')
      if (disposed || !Capacitor?.isNativePlatform?.()) return
      const { App } = await import('@capacitor/app')
      if (disposed || !App?.addListener) return
      const stateHandle = await App.addListener('appStateChange', state => {
        if (state?.isActive) trigger()
      })
      if (disposed) { stateHandle?.remove?.(); return }
      handles.push(stateHandle)
      const resumeHandle = await App.addListener('resume', () => trigger())
      if (disposed) { resumeHandle?.remove?.(); return }
      handles.push(resumeHandle)
    } catch {
      /* Capacitor App plugin unavailable outside native shell */
    }
  })()

  return () => {
    disposed = true
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', onFocus)
    for (const handle of handles) {
      try { handle?.remove?.() } catch { /* ignore */ }
    }
  }
}
