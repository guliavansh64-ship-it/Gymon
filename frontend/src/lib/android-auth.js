import { Capacitor, registerPlugin } from '@capacitor/core'
import {
  mobileAuthPost,
  mobilePasswordLogin,
  mobilePasswordRegister,
  remoteAuth,
  serverConfig,
} from './api.js'
import { MOBILE } from './mobile.js'
import { t } from './i18n-core.js'
import { GYMON_SERVER, rememberServerUrl, requireMobileSession } from './remote.js'
import { EMBEDDED_PASSKEY_RP_ID } from './android-embedded-server.js'

export const FALLBACK_ANDROID_SERVER = 'http://127.0.0.1:3000'
const LOCAL_SERVER_CANDIDATES = [
  'http://127.0.0.1:3000',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:5173',
]
export const androidLogin = MOBILE && Capacitor.getPlatform() === 'android'
let passkeys

const isLoopbackHost = host => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

function isLoopbackUrl(url) {
  try { return isLoopbackHost(new URL(url).hostname) } catch { return false }
}

// The same one server lib/remote.js names: a build-time override here and not there would make
// the phone pair with one host and show another.
function configuredAndroidServer() {
  return GYMON_SERVER
}

export function initialAndroidServer() {
  return remoteAuth()?.base || configuredAndroidServer() || FALLBACK_ANDROID_SERVER
}

export async function resolveAndroidServer(preferred = initialAndroidServer()) {
  const base = preferred || initialAndroidServer()
  const direct = await serverConfig(base)
  if (direct && !direct.embedded) return { base, config: direct }
  if (!direct && !isLoopbackUrl(base) && base === configuredAndroidServer()) {
    return { base, config: null }
  }
  const others = LOCAL_SERVER_CANDIDATES.filter(candidate => candidate !== base)
  const probes = await Promise.all(others.map(async candidate => ({
    base: candidate,
    config: await serverConfig(candidate),
  })))
  const liveLocal = probes.find(entry => entry.config && !entry.config.embedded)
  if (liveLocal) {
    rememberServerUrl(liveLocal.base)
    return liveLocal
  }
  if (direct?.embedded) return { base, config: direct }
  const embedded = probes.find(entry => entry.config)
  if (embedded) return embedded
  return { base, config: null }
}

async function prompt(base, options, create) {
  const { hostname, protocol } = new URL(base)
  const rpId = create ? options.rp?.id : options.rpId
  const loopback = isLoopbackHost(hostname) && (rpId === 'localhost' || rpId === hostname || rpId === EMBEDDED_PASSKEY_RP_ID)
  const domainMatch = hostname === rpId || hostname.endsWith('.' + rpId)
  if (!rpId || (!loopback && (!domainMatch || protocol !== 'https:'))) {
    throw new Error(t('This server only takes changes made at {0}. If you opened GymOn at another address, whoever runs the server can set ORIGIN and RP_ID to match it (the self-hosting guide shows how).', rpId || base))
  }
  try {
    passkeys ||= registerPlugin('GymPasskey')
    const { json } = await passkeys.prompt({ options, create })
    return JSON.parse(json)
  } catch (e) {
    if (e?.code === 'cancelled') throw new DOMException('', 'NotAllowedError')
    if (e?.code === 'invalid-state') throw new DOMException(e.message || '', 'InvalidStateError')
    throw e
  }
}

export function androidAuth(base, complete) {
  let activeBase = base || initialAndroidServer()
  const withFallback = async fn => {
    try {
      return await fn(activeBase)
    } catch (e) {
      if (e?.status != null || (!isLoopbackUrl(activeBase) && activeBase === configuredAndroidServer())) throw e
      const resolved = await resolveAndroidServer(activeBase)
      if (!resolved.config || resolved.base === activeBase) throw e
      activeBase = resolved.base
      return fn(activeBase)
    }
  }
  const post = (path, body) => withFallback(target => mobileAuthPost(target, path, body))
  const optionsFor = async (kind, body) => {
    const result = await post(`/api/${kind}/options`, body)
    requireMobileSession(result.mobileSession === true)
    return result
  }
  const ceremony = async (kind, body, create) => {
    const { cid, options } = await optionsFor(kind, body)
    const credential = await prompt(activeBase, options, create)
    return post(`/api/${kind}/verify`, { cid, credential })
  }
  return {
    complete: (session, opts) => complete?.(session, opts, activeBase),
    passkeyLogin: () => ceremony('login', {}, false),
    passkeyRegister: (name, code) => ceremony('register', { name, code }, true),
    passwordLogin: (name, password) => withFallback(target => mobilePasswordLogin(target, name, password)),
    passwordRegister: (name, password, code, email) => withFallback(target => mobilePasswordRegister(target, name, password, code, email)),
    passwordResetRedeem: (name, code, next) => post('/api/login/password-reset', { name, code, next }),
    // The e-mail code: asking for one, then sending back the six digits for a bearer session.
    emailCodeRequest: email => post('/api/mobile/login/email-code', { email }),
    emailCodeVerify: ({ email, code, name }) => post('/api/mobile/login/email-code/verify', { email, code, ...(name ? { name } : {}) }),
    get base() { return activeBase },
    deviceOptions: code => optionsFor('device-link', { code }),
    createPasskey: options => prompt(activeBase, options, true),
    deviceVerify: body => post('/api/device-link/verify', body),
  }
}
