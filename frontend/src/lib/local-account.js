export const LOCAL_CONTACTS_KEY = 'gym_local_contacts_v1'
export const LOCAL_SUB_KEY = 'gym_local_subscription_v1'

const DAY_MS = 86400000
const HISTORY_LIMIT = 25

export const LOCAL_PLANS = [
  { id: 'weekly', name: 'Weekly', durationDays: 7, durationMonths: 0 },
  { id: 'monthly', name: 'Monthly', durationDays: 0, durationMonths: 1 },
  { id: 'six-months', name: '6 Months', durationDays: 0, durationMonths: 6 },
  { id: 'yearly', name: 'Yearly', durationDays: 0, durationMonths: 12 },
]

function storageGet(key) {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function storageSet(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function storageRemove(key) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(key)
  } catch {
    /* storage unavailable */
  }
}

export function readLocalContacts() {
  const raw = storageGet(LOCAL_CONTACTS_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const email = typeof parsed.email === 'string' ? parsed.email.trim() : ''
    const phone = typeof parsed.phone === 'string' ? parsed.phone.trim() : ''
    if (!email && !phone) return null
    const updatedAt = Number(parsed.updatedAt) || 0
    return { email, phone, updatedAt }
  } catch {
    return null
  }
}

export function localContactsView() {
  const stored = readLocalContacts()
  const email = stored?.email || ''
  const phone = stored?.phone || ''
  return {
    ok: true,
    local: true,
    contacts: {
      email: { address: email, verifiedAt: null, source: 'local' },
      phone: { number: phone, verifiedAt: null, source: 'local', pending: false },
    },
    missingContacts: !(email && phone),
    selfServeContactSave: true,
  }
}

export function saveLocalContacts({ email, phone } = {}) {
  const existing = readLocalContacts()
  const nextEmail = typeof email === 'string' && email.trim() ? email.trim() : (existing?.email || '')
  const nextPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : (existing?.phone || '')
  storageSet(
    LOCAL_CONTACTS_KEY,
    JSON.stringify({ email: nextEmail, phone: nextPhone, updatedAt: Date.now() })
  )
  return localContactsView()
}

export function clearLocalContacts() {
  storageRemove(LOCAL_CONTACTS_KEY)
}

function addUtcMonths(timestamp, months) {
  const source = new Date(timestamp)
  const day = source.getUTCDate()
  const target = new Date(
    Date.UTC(
      source.getUTCFullYear(),
      source.getUTCMonth() + months,
      1,
      source.getUTCHours(),
      source.getUTCMinutes(),
      source.getUTCSeconds(),
      source.getUTCMilliseconds()
    )
  )
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(day, lastDay))
  return target.getTime()
}

export function readLocalSubscription(now = Date.now()) {
  const raw = storageGet(LOCAL_SUB_KEY)
  if (!raw) return { current: null, history: [] }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { current: null, history: [] }
    const rawCurrent = parsed.current && typeof parsed.current === 'object' ? parsed.current : null
    const current =
      rawCurrent && rawCurrent.status === 'active' && (rawCurrent.expiresAt == null || rawCurrent.expiresAt > now)
        ? rawCurrent
        : null
    const history = Array.isArray(parsed.history) ? parsed.history.filter(Boolean).slice(0, HISTORY_LIMIT) : []
    return { current, history }
  } catch {
    return { current: null, history: [] }
  }
}

export function activateLocalPlan(planId, now = Date.now()) {
  const plan = LOCAL_PLANS.find(p => p.id === planId)
  if (!plan) throw new Error('Invalid plan')
  const timestamp = Number.isFinite(now) ? now : Date.now()
  const prev = readLocalSubscription(timestamp)
  const updatedHistory = prev.history.map(item =>
    prev.current && item.id === prev.current.id ? { ...item, status: 'superseded', updatedAt: timestamp } : item
  )
  const expiresAt = plan.durationDays > 0
    ? timestamp + plan.durationDays * DAY_MS
    : addUtcMonths(timestamp, plan.durationMonths)
  const row = {
    id: `local_sub_${timestamp.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'free',
    planId: plan.id,
    planName: plan.name,
    status: 'active',
    startedAt: timestamp,
    expiresAt,
    source: 'local-free',
  }
  const history = [row, ...updatedHistory].slice(0, HISTORY_LIMIT)
  storageSet(LOCAL_SUB_KEY, JSON.stringify({ current: row, history }))
  return { subscription: row, current: row, history }
}

export function cancelLocalPlan(now = Date.now()) {
  const timestamp = Number.isFinite(now) ? now : Date.now()
  const prev = readLocalSubscription(timestamp)
  const history = prev.history.map(item =>
    prev.current && item.id === prev.current.id
      ? { ...item, status: 'cancelled', cancelledAt: timestamp }
      : item
  )
  storageSet(LOCAL_SUB_KEY, JSON.stringify({ current: null, history }))
  return { ok: true, current: null, history }
}
