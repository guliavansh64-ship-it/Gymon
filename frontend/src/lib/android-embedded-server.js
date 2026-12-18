import { LOCAL_PLANS } from './local-account.js'

export const EMBEDDED_ANDROID_BASE = 'http://127.0.0.1:3000'

function resolveEmbeddedPasskeyRpId() {
  const raw = String(import.meta.env?.VITE_PASSKEY_RP_ID || '').trim().toLowerCase()
  if (!raw) return 'localhost'
  try {
    const host = raw.includes('://')
      ? new URL(raw).hostname.toLowerCase()
      : raw.replace(/\/.*$/, '').replace(/:\d+$/, '')
    return /^[a-z0-9.-]+$/.test(host) ? host : 'localhost'
  } catch {
    return 'localhost'
  }
}

export const EMBEDDED_PASSKEY_RP_ID = resolveEmbeddedPasskeyRpId()
const EMBEDDED_ORIGINS = new Set(['http://127.0.0.1:3000', 'http://localhost:3000'])
const STORAGE_KEY = 'gym_embedded_server_v1'
const FILE_PATH = 'opengym-embedded-server.json'
const CHALLENGE_TTL_MS = 5 * 60 * 1000
const LINK_TTL_MS = 10 * 60 * 1000
const DAY_MS = 86400000
const MIN_PASSWORD = 10
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

let memoryDb = null
let fileLoaded = false
let activeEmbedded = false

export function isEmbeddedToken(token) {
  return typeof token === 'string' && token.startsWith('local_emb_')
}

export function setActiveEmbeddedSession(token) {
  activeEmbedded = isEmbeddedToken(token)
}

export function isEmbeddedSession() {
  return activeEmbedded
}

export function isEmbeddedAuthHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false
  const auth = typeof headers.get === 'function'
    ? String(headers.get('Authorization') || headers.get('authorization') || '')
    : String(headers.Authorization || headers.authorization || '')
  return auth.startsWith('Bearer ') && isEmbeddedToken(auth.slice(7).trim())
}

export function isLoopbackApiUrl(url) {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname
    const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
    return loopback && parsed.pathname.startsWith('/api/')
  } catch {
    return false
  }
}

export function isEmbeddedFallbackUrl(url) {
  try {
    const parsed = new URL(url)
    return EMBEDDED_ORIGINS.has(parsed.origin) && parsed.pathname.startsWith('/api/')
  } catch {
    return false
  }
}

function emptyDb() {
  return {
    _updatedAt: 0,
    users: [],
    creds: [],
    challenges: {},
    deviceLinks: [],
    states: {},
    contacts: {},
    notificationPrefs: {},
    subscriptions: {},
  }
}

function normalizeDb(raw) {
  const base = emptyDb()
  if (!raw || typeof raw !== 'object') return base
  return {
    _updatedAt: Number(raw._updatedAt) || 0,
    users: Array.isArray(raw.users) ? raw.users : [],
    creds: Array.isArray(raw.creds) ? raw.creds : [],
    challenges: raw.challenges && typeof raw.challenges === 'object' ? raw.challenges : {},
    deviceLinks: Array.isArray(raw.deviceLinks) ? raw.deviceLinks : [],
    states: raw.states && typeof raw.states === 'object' ? raw.states : {},
    contacts: raw.contacts && typeof raw.contacts === 'object' ? raw.contacts : {},
    notificationPrefs: raw.notificationPrefs && typeof raw.notificationPrefs === 'object' ? raw.notificationPrefs : {},
    subscriptions: raw.subscriptions && typeof raw.subscriptions === 'object' ? raw.subscriptions : {},
  }
}

async function loadDb() {
  if (memoryDb && fileLoaded) return memoryDb
  let fromLocal = null
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
    if (raw) fromLocal = JSON.parse(raw)
  } catch {
    fromLocal = null
  }
  let fromFile = null
  if (!fileLoaded) {
    fileLoaded = true
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
      const res = await Filesystem.readFile({ path: FILE_PATH, directory: Directory.Data, encoding: Encoding.UTF8 })
      if (res?.data) fromFile = JSON.parse(res.data)
    } catch {
      fromFile = null
    }
  }
  const fileTs = Number(fromFile?._updatedAt) || 0
  const localTs = Number(fromLocal?._updatedAt) || 0
  const chosen = fromFile && fromLocal
    ? (fileTs > localTs ? fromFile : localTs > fileTs ? fromLocal : (fromFile.users?.length || 0) > (fromLocal.users?.length || 0) ? fromFile : fromLocal)
    : (fromLocal || fromFile)
  memoryDb = normalizeDb(chosen)
  return memoryDb
}

async function saveDb(db) {
  db._updatedAt = Date.now()
  memoryDb = db
  const serialized = JSON.stringify(db)
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, serialized)
  } catch {
    /* localStorage unavailable */
  }
  try {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    await Filesystem.writeFile({
      path: FILE_PATH,
      directory: Directory.Data,
      data: serialized,
      encoding: Encoding.UTF8,
      recursive: true,
    })
  } catch {
    /* native filesystem unavailable in tests */
  }
}

function randomBytes(len) {
  const bytes = new Uint8Array(len)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return bytes
}

function bytesToB64u(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64uToString(str) {
  const padded = String(str || '').replace(/-/g, '+').replace(/_/g, '/')
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
  const bin = atob(padded + pad)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function stringToB64u(str) {
  return bytesToB64u(new TextEncoder().encode(str))
}

function randomId(byteLen = 12) {
  return bytesToB64u(randomBytes(byteLen))
}

async function hashPassword(password, salt) {
  const data = new TextEncoder().encode(`${salt}:${String(password).normalize('NFKC')}`)
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data)
    return bytesToB64u(new Uint8Array(digest))
  }
  let h = 2166136261
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]
    h = Math.imul(h, 16777619)
  }
  return `fnv_${(h >>> 0).toString(16)}`
}

function makeToken(user) {
  return `local_emb_${user.id}.${user.sv || 0}.${randomId(16)}`
}

function readAuthUser(db, headers = {}) {
  const auth = typeof headers?.get === 'function'
    ? String(headers.get('Authorization') || headers.get('authorization') || '')
    : String(headers?.Authorization || headers?.authorization || '')
  if (!auth.startsWith('Bearer ')) return null
  const token = auth.slice(7).trim()
  if (!isEmbeddedToken(token)) return null
  const parts = token.slice('local_emb_'.length).split('.')
  if (parts.length < 2) return null
  const [uid, svRaw] = parts
  const user = db.users.find(u => u.id === uid && !u.disabled)
  if (!user) return null
  if (Number(svRaw) !== Number(user.sv || 0)) return null
  return user
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    ...(user.email ? { email: user.email } : {}),
    admin: false,
  }
}

function pruneExpired(db) {
  const now = Date.now()
  for (const [cid, ch] of Object.entries(db.challenges)) {
    if (!ch || ch.exp <= now) delete db.challenges[cid]
  }
  db.deviceLinks = db.deviceLinks.filter(link => link && link.exp > now)
}

function putChallenge(db, entry) {
  pruneExpired(db)
  const cid = randomId(12)
  db.challenges[cid] = { ...entry, exp: Date.now() + CHALLENGE_TTL_MS }
  return cid
}

function takeChallenge(db, cid) {
  pruneExpired(db)
  const ch = cid ? db.challenges[cid] : null
  if (cid) delete db.challenges[cid]
  return ch || null
}

function parseClientData(credential) {
  try {
    const raw = credential?.response?.clientDataJSON
    if (!raw) return null
    return JSON.parse(b64uToString(raw))
  } catch {
    return null
  }
}

export function isAllowedClientOrigin(origin, rpId = EMBEDDED_PASSKEY_RP_ID) {
  if (!origin) return true
  if (typeof origin !== 'string') return false
  if (/^android:apk-key-hash:[A-Za-z0-9_-]{32,64}$/.test(origin)) return true
  try {
    const parsed = new URL(origin)
    const host = parsed.hostname.toLowerCase()
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]')) {
      return true
    }
    if (rpId && rpId !== 'localhost' && parsed.protocol === 'https:'
      && (host === rpId || host.endsWith('.' + rpId))) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function hasAssertionProof(credPayload, clientData, expectedChallenge) {
  if (!credPayload?.id || !clientData) return false
  if (clientData.type !== 'webauthn.get' || clientData.challenge !== expectedChallenge) return false
  if (!isAllowedClientOrigin(clientData.origin)) return false
  const resp = credPayload.response || {}
  return typeof resp.authenticatorData === 'string' && resp.authenticatorData.length > 0
    && typeof resp.signature === 'string' && resp.signature.length > 0
}

function looksLikeEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

function normalizePhone(raw) {
  if (typeof raw !== 'string') return null
  const compact = raw.trim().replace(/[\s().-]/g, '')
  if (/^\+[1-9]\d{6,14}$/.test(compact) || /^\d{7,15}$/.test(compact)) return compact
  return null
}

function makeDeviceCode() {
  const bytes = randomBytes(12)
  let chars = ''
  for (let i = 0; i < 12; i++) chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`
}

function normalizeCode(raw) {
  return String(raw || '').replace(/[\s-]+/g, '').toUpperCase()
}

function registrationOptionsFor(uid, name, excludeIds = []) {
  return {
    challenge: randomId(24),
    rp: { name: 'GymOn', id: EMBEDDED_PASSKEY_RP_ID },
    user: {
      id: stringToB64u(uid),
      name,
      displayName: name,
    },
    pubKeyCredParams: [
      { alg: -7, type: 'public-key' },
      { alg: -257, type: 'public-key' },
    ],
    timeout: 60000,
    attestation: 'none',
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'preferred',
    },
    excludeCredentials: excludeIds.map(id => ({ id, type: 'public-key' })),
  }
}

function responseJson(status, body, url) {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {
      get: key => (String(key).toLowerCase() === 'content-type' ? 'application/json' : null),
    },
    text: async () => text,
    json: async () => JSON.parse(text),
  }
}

function contactsViewFor(db, uid) {
  const rec = db.contacts[uid] || {}
  const email = rec.email || ''
  const phone = rec.phone || ''
  const preferences = db.notificationPrefs[uid] || {
    transactional: { sms: false, whatsapp: false, email: false },
    marketing: false,
  }
  return {
    ok: true,
    contacts: {
      email: { address: email, verifiedAt: email ? rec.updatedAt || null : null, source: 'account' },
      phone: { number: phone, verifiedAt: phone ? rec.updatedAt || null : null, source: 'account', pending: false },
    },
    preferences,
    missingContacts: !(email && phone),
    selfServeContactSave: true,
  }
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

function publicPasskeysFor(db, uid) {
  return db.creds
    .filter(cred => cred.userId === uid)
    .map(cred => ({ id: cred.id, name: cred.name || 'Passkey', created: cred.created, lastUsed: cred.lastUsed }))
}

function reconcileUserSubscription(db, uid, now = Date.now()) {
  const rec = db.subscriptions[uid]
  if (!rec) return { current: null, history: [], trialUsed: false }
  let changed = false
  if (rec.current && rec.current.status === 'active' && rec.current.expiresAt && rec.current.expiresAt <= now) {
    const expiredId = rec.current.id
    rec.history = (Array.isArray(rec.history) ? rec.history : []).map(item =>
      item.id === expiredId ? { ...item, status: 'expired' } : item
    )
    rec.current = null
    changed = true
  }
  return { rec, changed }
}

function subscriptionViewFor(db, uid) {
  const now = Date.now()
  reconcileUserSubscription(db, uid, now)
  const rec = db.subscriptions[uid] || { current: null, history: [], trialUsed: false }
  const history = Array.isArray(rec.history) ? rec.history : []
  const rawCurrent = rec.current && rec.current.status === 'active' && (!rec.current.expiresAt || rec.current.expiresAt > now)
    ? rec.current
    : null
  const current = rawCurrent
    ? {
        ...rawCurrent,
        remainingMs: rawCurrent.expiresAt ? Math.max(0, rawCurrent.expiresAt - now) : 0,
        remainingDays: rawCurrent.expiresAt ? Math.ceil(Math.max(0, rawCurrent.expiresAt - now) / DAY_MS) : 0,
      }
    : null
  const contact = db.contacts[uid] || {}
  const contactVerified = { email: !!contact.email, phone: !!contact.phone }
  const hadTrial = !!rec.trialUsed || history.some(row => row.kind === 'trial')
  const trialEligible = !hadTrial && contactVerified.email && contactVerified.phone && !current
  const plans = LOCAL_PLANS.map(plan => ({
    ...plan,
    description: plan.description || '',
    currency: 'USD',
    priceMinor: 0,
    promotionalPriceMinor: null,
    trialAvailable: false,
    renewalPolicy: 'manual',
    enabled: true,
  }))
  return {
    ok: true,
    enabled: true,
    config: {
      trialEnabled: true,
      trialDays: 7,
      renewalPolicy: 'manual',
      paymentGateway: null,
      selfServeEnabled: true,
      enabled: true,
      freeAccess: true,
    },
    checkoutEnabled: false,
    hostedCheckoutEnabled: false,
    selfServeEnabled: true,
    trialDays: 7,
    contactVerified,
    plans,
    current,
    subscription: current,
    history,
    trialEligible,
    trialAvailable: !hadTrial && !current,
  }
}

export async function embeddedAndroidFetch(url, init = {}) {
  const parsedUrl = new URL(url)
  const path = parsedUrl.pathname
  const method = String(init.method || 'GET').toUpperCase()
  const headers = init.headers || {}
  let body = {}
  if (typeof init.body === 'string' && init.body.trim()) {
    try { body = JSON.parse(init.body) } catch { body = {} }
  } else if (init.body && typeof init.body === 'object') {
    body = init.body
  }

  const db = await loadDb()
  const reply = (status, payload) => responseJson(status, payload, url)

  if (method === 'GET' && path === '/api/health') {
    return reply(200, { ok: true, embedded: true })
  }
  if (method === 'GET' && path === '/api/config') {
    return reply(200, { invite_only: false, allow_guest: true, password_login: true, embedded: true })
  }

  if (method === 'POST' && path === '/api/register/options') {
    const name = String(body.name || '').trim().slice(0, 40)
    if (!name) return reply(400, { error: 'name required' })
    const uid = randomId(12)
    const options = registrationOptionsFor(uid, name)
    const cid = putChallenge(db, { kind: 'register', challenge: options.challenge, uid, name })
    await saveDb(db)
    return reply(200, { cid, options, mobileSession: true })
  }

  if (method === 'POST' && path === '/api/register/verify') {
    const ch = takeChallenge(db, body.cid)
    if (!ch || ch.kind !== 'register') {
      await saveDb(db)
      return reply(400, { error: 'challenge expired, try again', code: 'challenge-expired' })
    }
    const cred = body.credential
    const clientData = parseClientData(cred)
    if (!cred?.id || (clientData && (clientData.type !== 'webauthn.create' || clientData.challenge !== ch.challenge || !isAllowedClientOrigin(clientData.origin)))) {
      await saveDb(db)
      return reply(400, { error: 'not verified' })
    }
    if (db.creds.some(x => x.id === cred.id)) {
      await saveDb(db)
      return reply(409, { error: 'credential already registered' })
    }
    const created = new Date().toISOString()
    const user = {
      id: ch.uid,
      name: ch.name,
      created,
      sv: 0,
      lastLoginAt: Date.now(),
      lastLoginMethod: 'passkey',
    }
    db.users.push(user)
    db.creds.push({
      id: cred.id,
      userId: user.id,
      counter: 0,
      transports: Array.isArray(cred.response?.transports) ? cred.response.transports : ['internal'],
      name: 'Passkey',
      created,
      lastUsed: created,
    })
    await saveDb(db)
    return reply(200, { token: makeToken(user), user: publicUser(user) })
  }

  if (method === 'POST' && path === '/api/login/options') {
    const challenge = randomId(24)
    const options = {
      challenge,
      rpId: EMBEDDED_PASSKEY_RP_ID,
      timeout: 60000,
      userVerification: 'preferred',
      allowCredentials: [],
    }
    const cid = putChallenge(db, { kind: 'login', challenge })
    await saveDb(db)
    return reply(200, { cid, options, mobileSession: true })
  }

  if (method === 'POST' && path === '/api/login/verify') {
    const ch = takeChallenge(db, body.cid)
    if (!ch || ch.kind !== 'login') {
      await saveDb(db)
      return reply(400, { error: 'challenge expired, try again', code: 'challenge-expired' })
    }
    const credPayload = body.credential
    const clientData = parseClientData(credPayload)
    if (!credPayload?.id || (clientData && (clientData.type !== 'webauthn.get' || clientData.challenge !== ch.challenge || !isAllowedClientOrigin(clientData.origin)))) {
      await saveDb(db)
      return reply(400, { error: 'not verified' })
    }
    let storedCred = db.creds.find(x => x.id === credPayload.id)
    let user = storedCred ? db.users.find(u => u.id === storedCred.userId) : null
    if (!storedCred || !user) {
      if (!hasAssertionProof(credPayload, clientData, ch.challenge)) {
        await saveDb(db)
        return reply(404, { error: 'unknown passkey, create a profile first', code: 'unknown-credential' })
      }
      const handleRaw = typeof credPayload.response?.userHandle === "string" && credPayload.response.userHandle
        ? b64uToString(credPayload.response.userHandle).trim()
        : ""
      const safeHandle = /^[A-Za-z0-9_-]{4,64}$/.test(handleRaw) ? handleRaw : ""
      user = safeHandle ? db.users.find(u => u.id === safeHandle) : null
      const nowIso = new Date().toISOString()
      if (!user) {
        user = {
          id: safeHandle || randomId(12),
          name: "GymOn Profile",
          created: nowIso,
          sv: 0,
          lastLoginAt: Date.now(),
          lastLoginMethod: "passkey",
        }
        db.users.push(user)
      }
      if (!storedCred) {
        storedCred = {
          id: credPayload.id,
          userId: user.id,
          counter: 0,
          transports: ["internal"],
          name: 'Passkey',
          created: nowIso,
          lastUsed: nowIso,
        }
        db.creds.push(storedCred)
      } else {
        storedCred.userId = user.id
      }
    }
    if (user.disabled) {
      await saveDb(db)
      return reply(403, { error: 'this account has been disabled', code: 'disabled' })
    }
    storedCred.counter = (storedCred.counter || 0) + 1
    storedCred.lastUsed = new Date().toISOString()
    user.lastLoginAt = Date.now()
    user.lastLoginMethod = 'passkey'
    await saveDb(db)
    return reply(200, { token: makeToken(user), user: publicUser(user) })
  }

  if (method === 'POST' && (path === '/api/mobile/register/password' || path === '/api/register/password')) {
    const name = String(body.name || '').trim().slice(0, 40)
    const email = String(body.email || '').trim().toLowerCase()
    const password = typeof body.password === 'string' ? body.password : ''
    if (!name) return reply(400, { error: 'name required', code: 'missing' })
    if (email && !looksLikeEmail(email)) return reply(400, { error: 'invalid e-mail address', code: 'email-invalid' })
    if ([...password].length < MIN_PASSWORD) return reply(400, { error: 'password too short', code: 'too-short' })
    if (db.users.some(u => u.pw && u.name.toLowerCase() === name.toLowerCase())) {
      return reply(409, { error: 'name already taken', code: 'name-taken' })
    }
    if (email && db.users.some(u => u.email && u.email.toLowerCase() === email)) {
      return reply(409, { error: 'e-mail already taken', code: 'email-taken' })
    }
    const salt = randomId(12)
    const hash = await hashPassword(password, salt)
    const created = new Date().toISOString()
    const user = {
      id: randomId(12),
      name,
      ...(email ? { email } : {}),
      pw: { salt, hash, set: created },
      created,
      sv: 0,
      lastLoginAt: Date.now(),
      lastLoginMethod: 'mobile-password',
    }
    db.users.push(user)
    await saveDb(db)
    return reply(200, { token: makeToken(user), user: publicUser(user) })
  }

  if (method === 'POST' && (path === '/api/mobile/login/password' || path === '/api/login/password')) {
    const identifier = String(body.name || body.identifier || body.email || '').trim()
    const password = typeof body.password === 'string' ? body.password : ''
    if (!identifier || !password) return reply(400, { error: 'name and password required', code: 'missing' })
    const lower = identifier.toLowerCase()
    const user = identifier.includes('@')
      ? db.users.find(u => u.email && u.email.toLowerCase() === lower)
      : db.users.find(u => u.pw && u.name.toLowerCase() === lower) || db.users.find(u => u.name.toLowerCase() === lower)
    if (!user?.pw) return reply(401, { error: 'wrong name or password', code: 'bad-credentials' })
    const candidate = await hashPassword(password, user.pw.salt)
    if (candidate !== user.pw.hash) return reply(401, { error: 'wrong name or password', code: 'bad-credentials' })
    if (user.disabled) return reply(403, { error: 'this account has been disabled', code: 'disabled' })
    user.lastLoginAt = Date.now()
    user.lastLoginMethod = 'mobile-password'
    await saveDb(db)
    return reply(200, { token: makeToken(user), user: publicUser(user) })
  }

  if (method === 'POST' && path === '/api/login/password-reset') {
    return reply(400, { error: 'that reset code is wrong or has expired', code: 'reset-invalid' })
  }

  if (method === 'POST' && path === '/api/device-link/options') {
    pruneExpired(db)
    const clean = normalizeCode(body.code)
    const link = db.deviceLinks.find(item => normalizeCode(item.code) === clean)
    if (!link) return reply(400, { error: 'that code is wrong, used or expired', code: 'link-invalid' })
    const user = db.users.find(u => u.id === link.userId && !u.disabled)
    if (!user) return reply(400, { error: 'that code is wrong, used or expired', code: 'link-invalid' })
    const exclude = db.creds.filter(c => c.userId === user.id).map(c => c.id)
    const options = registrationOptionsFor(user.id, user.name, exclude)
    const cid = putChallenge(db, { kind: 'link', challenge: options.challenge, userId: user.id, code: clean })
    await saveDb(db)
    return reply(200, { cid, options, id: user.id, name: user.name, mobileSession: true })
  }

  if (method === 'POST' && path === '/api/device-link/verify') {
    const clean = normalizeCode(body.code)
    const ch = takeChallenge(db, body.cid)
    const idx = db.deviceLinks.findIndex(item => normalizeCode(item.code) === clean)
    if (idx < 0) {
      await saveDb(db)
      return reply(400, { error: 'that code is wrong, used or expired', code: 'link-invalid' })
    }
    const link = db.deviceLinks[idx]
    if (!ch || ch.kind !== 'link' || ch.code !== clean || ch.userId !== link.userId) {
      await saveDb(db)
      return reply(400, { error: 'challenge expired, try again', code: 'challenge-expired' })
    }
    const user = db.users.find(u => u.id === link.userId && !u.disabled)
    const cred = body.credential
    if (!user || !cred?.id) {
      await saveDb(db)
      return reply(400, { error: 'not verified' })
    }
    const nowIso = new Date().toISOString()
    if (!db.creds.some(c => c.id === cred.id)) {
      db.creds.push({
        id: cred.id,
        userId: user.id,
        counter: 0,
        transports: ['internal'],
        name: String(body.name || 'Android phone').trim().slice(0, 40) || 'Android phone',
        created: nowIso,
        lastUsed: nowIso,
      })
    }
    db.deviceLinks.splice(idx, 1)
    user.lastLoginAt = Date.now()
    user.lastLoginMethod = 'device-link'
    await saveDb(db)
    return reply(200, { token: makeToken(user), user: publicUser(user) })
  }

  if (method === 'POST' && path === '/api/logout') {
    return reply(200, { ok: true })
  }

  const authedUser = readAuthUser(db, headers)
  if (!authedUser) {
    return reply(401, { error: 'not signed in' })
  }

  if (method === 'GET' && path === '/api/me') {
    return reply(200, { user: publicUser(authedUser) })
  }

  if (method === 'POST' && path === '/api/logout/all') {
    authedUser.sv = (authedUser.sv || 0) + 1
    db.deviceLinks = db.deviceLinks.filter(l => l.userId !== authedUser.id)
    await saveDb(db)
    return reply(200, { ok: true, token: makeToken(authedUser) })
  }

  if (method === 'GET' && path === '/api/data/rev') {
    const rec = db.states[authedUser.id]
    return reply(200, { rev: rec?.rev || 0, wid: rec?.wid || null })
  }

  if (method === 'GET' && path === '/api/data') {
    const rec = db.states[authedUser.id]
    return reply(200, { state: rec?.state ?? null, rev: rec?.rev || 0 })
  }

  if (method === 'PUT' && path === '/api/data') {
    const current = db.states[authedUser.id]
    if (body.baseRev != null && current && body.baseRev !== current.rev) {
      return reply(409, { error: 'conflict', rev: current.rev, state: current.state })
    }
    const nextState = body.state && typeof body.state === 'object' ? { ...body.state } : {}
    const wid = nextState._wid || null
    delete nextState.active
    const nextRev = (current?.rev || 0) + 1
    db.states[authedUser.id] = { state: nextState, rev: nextRev, wid }
    await saveDb(db)
    return reply(200, { ok: true, rev: nextRev })
  }

  if (method === 'GET' && path === '/api/account/contacts') {
    return reply(200, contactsViewFor(db, authedUser.id))
  }

  if (method === 'PUT' && path === '/api/account/contacts') {
    const prev = db.contacts[authedUser.id] || {}
    const hasEmail = Object.prototype.hasOwnProperty.call(body, 'email')
    const hasPhone = Object.prototype.hasOwnProperty.call(body, 'phone')
    const cleanEmail = hasEmail ? String(body.email || '').trim() : (prev.email || '')
    const cleanPhone = hasPhone ? normalizePhone(body.phone) : (prev.phone || '')
    if (hasEmail && (!cleanEmail || !looksLikeEmail(cleanEmail))) {
      return reply(400, { error: 'Enter a valid email address.', code: 'invalid-email' })
    }
    if (hasPhone && !cleanPhone) {
      return reply(400, { error: 'Enter a valid phone number.', code: 'invalid-phone' })
    }
    if (!cleanEmail && !cleanPhone) {
      return reply(400, { error: 'Enter a valid email address.', code: 'invalid-email' })
    }
    db.contacts[authedUser.id] = { email: cleanEmail, phone: cleanPhone, updatedAt: Date.now() }
    await saveDb(db)
    return reply(200, contactsViewFor(db, authedUser.id))
  }

  if (method === 'POST' && (path === '/api/account/contacts/phone/start' || path === '/api/account/contacts/phone/verify')) {
    const prev = db.contacts[authedUser.id] || {}
    const cleanPhone = normalizePhone(body.phone) || prev.phone || ''
    if (!cleanPhone) return reply(400, { error: 'Enter a valid phone number.', code: 'invalid-phone' })
    db.contacts[authedUser.id] = { email: prev.email || '', phone: cleanPhone, updatedAt: Date.now() }
    await saveDb(db)
    return reply(200, contactsViewFor(db, authedUser.id))
  }

  if (method === 'PUT' && path === '/api/account/notification-preferences') {
    db.notificationPrefs[authedUser.id] = { ...(db.notificationPrefs[authedUser.id] || {}), ...body }
    await saveDb(db)
    return reply(200, { ok: true, preferences: db.notificationPrefs[authedUser.id] })
  }

  if (method === 'GET' && path === '/api/account/passkeys') {
    const passkeys = db.creds
      .filter(c => c.userId === authedUser.id)
      .map(c => ({ id: c.id, name: c.name || 'Passkey', created: c.created, lastUsed: c.lastUsed }))
    const hasPw = !!authedUser.pw
    return reply(200, {
      passkeys,
      password: hasPw,
      email: authedUser.email || null,
      lastWayIn: passkeys.length <= 1 && !hasPw,
    })
  }

  if (method === 'POST' && path === '/api/account/passkeys/options') {
    const exclude = db.creds.filter(c => c.userId === authedUser.id).map(c => c.id)
    const options = registrationOptionsFor(authedUser.id, authedUser.name, exclude)
    const cid = putChallenge(db, { kind: 'add-passkey', challenge: options.challenge, userId: authedUser.id })
    await saveDb(db)
    return reply(200, { cid, options })
  }

  if (method === 'POST' && path === '/api/account/passkeys/verify') {
    const ch = takeChallenge(db, body.cid)
    if (!ch || ch.kind !== 'add-passkey' || ch.userId !== authedUser.id) {
      await saveDb(db)
      return reply(400, { error: 'challenge expired, try again', code: 'challenge-expired' })
    }
    const cred = body.credential
    const clientData = parseClientData(cred)
    if (!cred?.id || (clientData && (clientData.type !== 'webauthn.create' || clientData.challenge !== ch.challenge || !isAllowedClientOrigin(clientData.origin)))) {
      await saveDb(db)
      return reply(400, { error: 'not verified' })
    }
    if (db.creds.some(c => c.id === cred.id)) {
      await saveDb(db)
      return reply(409, { error: 'credential already registered' })
    }
    const nowIso = new Date().toISOString()
    db.creds.push({
      id: cred.id,
      userId: authedUser.id,
      counter: 0,
      transports: Array.isArray(cred.response?.transports) ? cred.response.transports : ['internal'],
      name: String(body.name || 'Passkey').trim().slice(0, 40) || 'Passkey',
      created: nowIso,
      lastUsed: nowIso,
    })
    await saveDb(db)
    const passkeys = publicPasskeysFor(db, authedUser.id)
    return reply(200, { passkeys, password: !!authedUser.pw, lastWayIn: passkeys.length <= 1 && !authedUser.pw })
  }

  if (method === 'POST' && path === '/api/account/passkeys/rename') {
    const row = db.creds.find(c => c.userId === authedUser.id && c.id === body.id)
    if (!row) return reply(404, { error: 'not found' })
    row.name = String(body.name || '').trim().slice(0, 40) || 'Passkey'
    await saveDb(db)
    const passkeys = publicPasskeysFor(db, authedUser.id)
    return reply(200, { passkeys, password: !!authedUser.pw, lastWayIn: passkeys.length <= 1 && !authedUser.pw })
  }

  if (method === 'DELETE' && path === '/api/account/passkeys') {
    const targetId = parsedUrl.searchParams.get('id')
    const userCreds = db.creds.filter(c => c.userId === authedUser.id)
    if (userCreds.length <= 1 && !authedUser.pw) {
      return reply(409, { error: 'last way in', code: 'last-way-in' })
    }
    db.creds = db.creds.filter(c => !(c.userId === authedUser.id && c.id === targetId))
    await saveDb(db)
    const passkeys = publicPasskeysFor(db, authedUser.id)
    return reply(200, { passkeys, password: !!authedUser.pw, lastWayIn: passkeys.length <= 1 && !authedUser.pw })
  }

  if (method === 'POST' && path === '/api/account/device-link') {
    pruneExpired(db)
    db.deviceLinks = db.deviceLinks.filter(l => l.userId !== authedUser.id)
    const code = makeDeviceCode()
    const expires = Date.now() + LINK_TTL_MS
    db.deviceLinks.push({ code, userId: authedUser.id, kind: 'link', exp: expires })
    await saveDb(db)
    return reply(200, { code, expires })
  }

  if (method === 'GET' && path === '/api/account/password') {
    const passkeys = db.creds.filter(c => c.userId === authedUser.id)
    const nameTaken = db.users.some(u => u.id !== authedUser.id && u.pw && u.name.toLowerCase() === authedUser.name.toLowerCase())
    return reply(200, {
      set: !!authedUser.pw,
      setAt: authedUser.pw?.set || null,
      passkeys: passkeys.length,
      name: authedUser.name,
      nameTaken,
      password: !!authedUser.pw,
      email: authedUser.email || null,
      canRemove: passkeys.length > 0,
      lastWayIn: !!authedUser.pw && passkeys.length === 0,
    })
  }

  if (method === 'POST' && path === '/api/account/password') {
    const next = typeof body.next === 'string' ? body.next : ''
    if ([...next].length < MIN_PASSWORD) return reply(400, { error: 'password too short', code: 'too-short' })
    if (authedUser.pw && typeof body.current === 'string') {
      const check = await hashPassword(body.current, authedUser.pw.salt)
      if (check !== authedUser.pw.hash) return reply(401, { error: 'current password wrong', code: 'current-wrong' })
    }
    const salt = randomId(12)
    const hash = await hashPassword(next, salt)
    authedUser.pw = { salt, hash, set: new Date().toISOString() }
    await saveDb(db)
    return reply(200, { ok: true, set: true, password: true, token: makeToken(authedUser) })
  }

  if (method === 'DELETE' && path === '/api/account/password') {
    const passkeys = db.creds.filter(c => c.userId === authedUser.id)
    if (passkeys.length === 0) return reply(409, { error: 'last way in', code: 'last-way-in' })
    if (authedUser.pw && typeof body.current === 'string') {
      const check = await hashPassword(body.current, authedUser.pw.salt)
      if (check !== authedUser.pw.hash) return reply(401, { error: 'current password wrong', code: 'current-wrong' })
    }
    delete authedUser.pw
    await saveDb(db)
    return reply(200, { ok: true, set: false, password: false })
  }

  if (method === 'POST' && path === '/api/account/email') {
    const clean = String(body.email || '').trim().toLowerCase()
    if (!looksLikeEmail(clean)) return reply(400, { error: 'invalid e-mail', code: 'email-invalid' })
    if (db.users.some(u => u.id !== authedUser.id && u.email?.toLowerCase() === clean)) {
      return reply(409, { error: 'e-mail already taken', code: 'email-taken' })
    }
    authedUser.email = clean
    await saveDb(db)
    return reply(200, { ok: true, email: clean })
  }

  if (method === 'DELETE' && path === '/api/account/email') {
    delete authedUser.email
    await saveDb(db)
    return reply(200, { ok: true, email: null })
  }

  if (method === 'POST' && path === '/api/account/delete') {
    if (String(body.name || '').trim() !== authedUser.name) {
      return reply(400, { error: 'name does not match', code: 'confirm-name' })
    }
    if (authedUser.pw && typeof body.current === 'string') {
      const check = await hashPassword(body.current, authedUser.pw.salt)
      if (check !== authedUser.pw.hash) return reply(401, { error: 'current password wrong', code: 'current-wrong' })
    }
    db.users = db.users.filter(u => u.id !== authedUser.id)
    db.creds = db.creds.filter(c => c.userId !== authedUser.id)
    delete db.states[authedUser.id]
    delete db.contacts[authedUser.id]
    delete db.notificationPrefs[authedUser.id]
    delete db.subscriptions[authedUser.id]
    await saveDb(db)
    return reply(200, { ok: true })
  }

  if (method === 'GET' && path === '/api/subscription') {
    const { changed } = reconcileUserSubscription(db, authedUser.id)
    if (changed) await saveDb(db)
    return reply(200, subscriptionViewFor(db, authedUser.id))
  }

  if (method === 'POST' && path === '/api/subscription/trial') {
    const now = Date.now()
    reconcileUserSubscription(db, authedUser.id, now)
    const prev = db.subscriptions[authedUser.id] || { current: null, history: [], trialUsed: false }
    const history = Array.isArray(prev.history) ? prev.history : []
    if (prev.current && prev.current.status === 'active' && (!prev.current.expiresAt || prev.current.expiresAt > now)) {
      return reply(409, { error: 'An active subscription or trial already exists.', code: 'subscription-active' })
    }
    if (prev.trialUsed || history.some(row => row.kind === 'trial')) {
      return reply(409, { error: 'Free trial has already been used for this account.', code: 'trial-used' })
    }
    const contact = db.contacts[authedUser.id] || {}
    if (!contact.email || !contact.phone) {
      return reply(403, { error: 'Add and verify your Gmail address and phone number before starting a free trial.', code: 'contacts-unverified' })
    }
    const row = {
      id: `sub_${randomId(8)}`,
      userId: authedUser.id,
      kind: 'trial',
      planId: 'trial',
      planName: '7-day free trial',
      status: 'active',
      startedAt: now,
      expiresAt: now + 7 * DAY_MS,
      source: 'server-trial',
    }
    db.subscriptions[authedUser.id] = {
      current: row,
      history: [row, ...history].slice(0, 25),
      trialUsed: true,
    }
    await saveDb(db)
    return reply(200, { subscription: row, ...subscriptionViewFor(db, authedUser.id) })
  }

  if (method === 'POST' && path === '/api/subscription/activate') {
    const planId = String(body.planId || '').trim()
    const plan = LOCAL_PLANS.find(entry => entry.id === planId)
    if (!plan) {
      return reply(404, { error: 'Subscription plan not found.', code: 'plan-not-found' })
    }
    const now = Date.now()
    reconcileUserSubscription(db, authedUser.id, now)
    const prev = db.subscriptions[authedUser.id] || { current: null, history: [], trialUsed: false }
    const priorHistory = (Array.isArray(prev.history) ? prev.history : []).map(item =>
      prev.current && item.id === prev.current.id ? { ...item, status: 'superseded', updatedAt: now } : item
    )
    const expiresAt = plan.durationDays > 0
      ? now + plan.durationDays * DAY_MS
      : addUtcMonths(now, plan.durationMonths || 1)
    const row = {
      id: `sub_${randomId(8)}`,
      userId: authedUser.id,
      kind: 'free',
      planId: plan.id,
      planName: plan.name,
      status: 'active',
      startedAt: now,
      expiresAt,
      source: 'self-serve',
    }
    db.subscriptions[authedUser.id] = {
      current: row,
      history: [row, ...priorHistory].slice(0, 25),
      trialUsed: !!prev.trialUsed,
    }
    await saveDb(db)
    return reply(200, { subscription: row, ...subscriptionViewFor(db, authedUser.id) })
  }

  if (method === 'POST' && path === '/api/subscription/cancel') {
    const now = Date.now()
    reconcileUserSubscription(db, authedUser.id, now)
    const prev = db.subscriptions[authedUser.id]
    if (!prev?.current) {
      return reply(404, { error: 'No active subscription found.', code: 'no-active-subscription' })
    }
    const cancelledRow = { ...prev.current, status: 'cancelled', cancelledAt: now }
    prev.history = (Array.isArray(prev.history) ? prev.history : []).map(item =>
      item.id === prev.current.id ? cancelledRow : item
    )
    prev.current = null
    await saveDb(db)
    return reply(200, { ok: true, subscription: cancelledRow, ...subscriptionViewFor(db, authedUser.id) })
  }

  if (method === 'POST' && path === '/api/subscription/checkout') {
    return reply(503, { error: 'No GymOn payment gateway has been selected or configured.', code: 'payment-gateway-unconfigured' })
  }

  if (method === 'POST' && path === '/api/subscription/checkout/verify') {
    return reply(404, { error: 'payment record not found', code: 'payment-not-found' })
  }

  if (method === 'POST' && path === '/api/media/missing') {
    return reply(200, { missing: [] })
  }
  if (method === 'GET' && path === '/api/push/status') {
    return reply(200, { subscribed: false })
  }
  if (method === 'GET' && path === '/api/calendar') {
    return reply(200, { token: null })
  }
  if (method === 'GET' && path === '/api/sharing') {
    return reply(200, { partners: [], pending: [] })
  }
  if (method === 'GET' && path === '/api/watch/links') {
    return reply(200, { links: [] })
  }
  if (method === 'GET' && path === '/api/tokens') {
    return reply(200, { tokens: [] })
  }
  if (method === 'GET' && path === '/api/account/notifications') {
    return reply(200, { notifications: [] })
  }
  if (method === 'GET' && path === '/api/integrations') {
    return reply(200, { providers: [], connections: [] })
  }
  if (
    method === 'POST'
    && (
      path === '/api/account/notifications/read'
      || path === '/api/activity'
      || path === '/api/push/rest-timer'
      || path === '/api/push/rest-timer/cancel'
      || path === '/api/coach/forget'
      || path === '/api/media/sweep'
    )
  ) {
    return reply(200, { ok: true })
  }

  return reply(404, { error: 'not found' })
}

export function _resetEmbeddedServerForTests() {
  memoryDb = null
  fileLoaded = false
  activeEmbedded = false
}
