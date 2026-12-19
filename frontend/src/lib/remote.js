// Mobile build only: "connect to my server" mode (see mobile.js's header comment for why the
// mobile flavor has no backend at all by default). This is the alternative — pairing the app to
// an already self-hosted openGym server instead of keeping data device-local.
//
// Direct Android sign-in and browser pairing both store a bearer session for the selected server.
import { pairRedeem, mobilePasswordLogin, mobilePasswordRegister, mobileEmailCodeRequest, mobileEmailCodeRedeem, setRemoteAuth } from './api.js'
import { phoneSignIn } from './oidc-app.js'
import { loadRemoteFile, saveRemoteFile } from './mobile.js'
import { clearCfAccess } from './cf-access.js'
import { isEmbeddedToken } from './android-embedded-server.js'

// Accepts what someone actually types: bare host, no scheme, trailing slash, stray whitespace.
// Defaults to https:// (self-hosting docs already push for HTTPS; the one exception, localhost,
// still parses fine without a scheme). Returns null for anything that isn't a usable URL at all.
export function normalizeServerUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s
  try {
    const u = new URL(withScheme)
    if (!u.hostname) return null
    return u.origin + u.pathname.replace(/\/+$/, '')
  } catch (e) { return null }
}

// The address last typed on this phone, kept even when the code turned out to be wrong or the
// phone was disconnected since: the connect sheet opens with it filled instead of empty, so a
// second try is an edit, not typing the whole thing again. It stays on the phone; the pairing
// request is the only thing that goes to it.
const LAST_SERVER_KEY = 'gym_last_server'

export function lastServerUrl() {
  try { return normalizeServerUrl(localStorage.getItem(LAST_SERVER_KEY)) || '' } catch (e) { return '' }
}

export function rememberServerUrl(raw) {
  const base = normalizeServerUrl(raw)
  if (!base) return ''
  try { localStorage.setItem(LAST_SERVER_KEY, base) } catch (e) { /* storage full or blocked */ }
  return base
}

// The one server the app talks to. GymOn ships as a service, not as a server picker: the app
// and the site always meet at this address, so nobody is ever asked for one and none is shown.
export const GYMON_SERVER = 'https://gymon.toolsnetwork.online'

// What the connect sheet starts with. It used to be a build-time address (VITE_DEFAULT_SERVER)
// or whatever was last typed; the address is fixed now, and this stays as the single place that
// answers "which server" for every screen.
export function defaultServerUrl() {
  return GYMON_SERVER
}

export async function loadRemote() {
  return loadRemoteFile()
}

export function requireMobileSession(supported) {
  if (!supported) throw new Error('The server did not return a mobile session. Update the GymOn server and try again.')
}

export async function saveMobileSignIn(base, { token, user }) {
  requireMobileSession(typeof token === 'string' && !!token && !!user?.id)
  await saveRemoteFile({ mode: 'remote', base, token, user }, { required: true })
  if (!isEmbeddedToken(token)) rememberServerUrl(base)
  setRemoteAuth(base, token)
  return user
}

export async function chooseLocal() {
  await saveRemoteFile({ mode: 'local' })
}

// The server's Cloudflare Access token goes with it (lib/cf-access.js).
export async function forgetRemote() {
  await saveRemoteFile({ mode: 'local' })
  setRemoteAuth('', null)
  await clearCfAccess()
}

// The server renewed the token (GET /api/me hands one out once the old is past half its life):
// every request from now on carries it, and the pairing file keeps it for the next start. The
// old one stays valid until its own expiry, so a write that fails here costs nothing but a
// renewal on a later start.
export async function renewToken(remote, token) {
  setRemoteAuth(remote.base, token)
  await saveRemoteFile({ ...remote, token })
}

// Redeems the pairing code, wires api.js at the resolved base, and persists the connection so
// boot() can restore it on the next launch.
export async function connect(rawUrl, code) {
  const base = rememberServerUrl(rawUrl)
  if (!base) throw new Error('Enter a valid server address')
  const { token, user } = await pairRedeem(base, String(code || '').trim())
  setRemoteAuth(base, token)
  await saveRemoteFile({ mode: 'remote', base, token, user })
  return user
}

// The same, through the server's identity provider instead of a pairing code (lib/oidc-app.js).
export async function connectWithProvider(rawUrl, label, signIn = phoneSignIn) {
  const base = rememberServerUrl(rawUrl)
  if (!base) throw new Error('Enter a valid server address')
  const { token, user } = await signIn(base, label)
  setRemoteAuth(base, token)
  await saveRemoteFile({ mode: 'remote', base, token, user })
  return user
}

// Or from the phone app with an e-mail address and the code it receives. Two steps, the same as
// the browser: ask for the code, then send it back and keep the session it returns.
export async function connectWithEmailCode(rawUrl, { step, email, code = '', name = '' } = {}) {
  const base = rememberServerUrl(rawUrl)
  if (!base) throw new Error('Enter a valid server address')
  if (step === 'request') return mobileEmailCodeRequest(base, email)
  const { token, user } = await mobileEmailCodeRedeem(base, { email, code, name, mode: name ? 'register' : 'login' })
  setRemoteAuth(base, token)
  await saveRemoteFile({ mode: 'remote', base, token, user })
  return user
}

// Or directly from the phone app with username/e-mail + password (POST /api/mobile/login|register/password).
export async function connectWithPassword(rawUrl, { mode = 'login', name, password, code = '', email = '' } = {}) {
  const base = rememberServerUrl(rawUrl)
  if (!base) throw new Error('Enter a valid server address')
  const { token, user } = mode === 'register'
    ? await mobilePasswordRegister(base, name, password, code, email)
    : await mobilePasswordLogin(base, name, password)
  setRemoteAuth(base, token)
  await saveRemoteFile({ mode: 'remote', base, token, user })
  return user
}
