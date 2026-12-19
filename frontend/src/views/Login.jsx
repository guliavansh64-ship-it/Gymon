import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { webauthnOK, passkeyLogin, passkeyRegister, passkeyError, bio, remoteAuth } from '../lib/api.js'
import { androidAuth, androidLogin, initialAndroidServer, resolveAndroidServer } from '../lib/android-auth.js'
import { MOBILE } from '../lib/mobile.js'
import { hasData } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { DEMO } from '../lib/demo.js'
import { guestAllowed } from '../lib/guest.js'
import { useState, useRef, useEffect } from 'react'
import BrandLogo from '../components/BrandLogo.jsx'
import LanguageChip from '../components/LanguageChip.jsx'
import { Button, Segmented } from '../components/ui.jsx'
import { askAddDeviceData } from '../sheets.jsx'
import { passwordOn, PasswordRegisterForm, openPasswordSignIn, openEmailCodeSignIn } from '../components/PasswordAuth.jsx'
import { openDeviceLinkRedeem } from '../components/Passkeys.jsx'
import { openLostAccess } from '../components/LostAccess.jsx'
import { ConnectSheet } from './MobileOnboarding.jsx'
import { oidcOn, oidcOnly, oidcLabel, startWebSignIn, oidcArrival, clearOidcArrival, oidcErrorText } from '../lib/oidc.js'
import { useNavigate } from 'react-router-dom'

function safeReturnTo(fallback) {
  try {
    const target = window.history?.state?.usr?.from
    if (typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') && target !== '/login') {
      return target
    }
  } catch {
    /* ignore history access errors */
  }
  return fallback
}

function RegisterSheet({ close, auth, server, initialConfig = null }) {
  const { setUser, pushState, pullState, loadConfig } = useStore()
  const storeConfig = useStore(s => s.config)
  const [serverCapabilities, setServerCapabilities] = useState(initialConfig)
  const config = auth ? serverCapabilities : storeConfig
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const inviteOnly = !!config?.invite_only
  // A password is offered only where the instance allows it (#118), and is the only choice in a
  // browser that cannot make a passkey. Where both work, the passkey stays the first one.
  // If this webview cannot use WebAuthn, still expose the password route while public config
  // loads (or if it is temporarily unavailable). The API remains authoritative and will reject
  // password auth if the server owner has disabled it.
  const passkeys = !!auth || webauthnOK()
  const pwOn = passwordOn(config) || !passkeys || (!!auth && !config)
  const [how, setHow] = useState(passkeys ? 'passkey' : 'password')
  const ref = useRef(null)
  // One ceremony at a time, and a line in the sheet for how it ended: the phone's own dialog
  // closing is not the end of it, and with no state at all a refused or interrupted sign-up
  // left this sheet exactly as it was, with nothing to read.
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  useEffect(() => { setTimeout(() => ref.current?.focus(), 250) }, [])
  // Boot already fetched this; retry here only if that attempt failed, so the invite field still
  // appears on an instance whose config arrived late rather than never.
  useEffect(() => {
    if (initialConfig) setServerCapabilities(initialConfig)
  }, [initialConfig])
  useEffect(() => {
    if (!server) { loadConfig(); return }
    if (initialConfig) return
    let active = true
    resolveAndroidServer(server).then(({ config: nextConfig }) => { if (active) setServerCapabilities(nextConfig) })
    return () => { active = false }
  }, [server, initialConfig, loadConfig])
  const go = async () => {
    if (busy) return
    const n = name.trim()
    if (!n) { setErr(t('Enter a name')); return }
    if (inviteOnly && !code.trim()) { setErr(t('An invite code is required')); return }
    setBusy(true); setErr(null)
    try {
      if (auth) {
        const session = await auth.passkeyRegister(n, code.trim())
        await auth.complete(session, { onConnected: close })
        useUI.getState().toast(t('Welcome, {0}', session.user.name))
        return
      }
      const u = await passkeyRegister(n, code.trim())
      setUser(u); close()
      if (hasData(useStore.getState().S)) { await pushState(); useUI.getState().toast(t('Profile created, and this device’s data moved into it')) }
      else { await pullState(); useUI.getState().toast(t('Welcome, {0}', u.name)) }
    } catch (e) {
      // A dialog the person closed is their answer, not a crash: it still deserves a line, so
      // the sheet does not look like nothing happened.
      const dismissed = e?.name === 'NotAllowedError' || e?.name === 'AbortError'
      setErr(dismissed ? t('Your passkey could not be confirmed.') : passkeyError(e, t('Registration failed')))
    } finally { setBusy(false) }
  }
  const choose = pwOn && passkeys && <>
    <Segmented options={[{ value: 'passkey', label: t('Passkey'), icon: 'fingerprint' }, { value: 'password', label: t('Password'), icon: 'key' }]}
      value={how} onChange={mode => { if (!busy) setHow(mode) }} />
    <div style={{ height: 12 }} />
  </>
  if (pwOn && how === 'password') return <>
    <h3>{t('Create your profile')}</h3>
    {choose}
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Pick a name and a password. You sign in with both.')}</div>
    <PasswordRegisterForm close={close} inviteOnly={inviteOnly} name={name} setName={setName} code={code} setCode={setCode} auth={auth} />
  </>
  return <>
    <h3>{t('Create your profile')}</h3>
    {choose}
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Pick a name, then confirm with {0}. The passkey lives on your device, so no password needed.', bio())}</div>
    <input ref={ref} className="input" placeholder={t('Your name')} maxLength={40} value={name} onChange={e => setName(e.target.value)} />
    {inviteOnly && <>
      <div style={{ height: 10 }} />
      <input className="input" placeholder={t('Invite code')} maxLength={40} value={code}
        onChange={e => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
      <div className="dim small" style={{ marginTop: 6 }}>{t('This app is invite-only. Enter the code you were given.')}</div>
    </>}
    {err && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 10 }}>{err}</div>}
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={go} disabled={busy} aria-busy={busy || undefined}>{busy ? t('Checking…') : t('Create passkey')}</Button>
  </>
}

export default function Login({ native = androidLogin } = {}) {
  const { setUser, adoptProfile, setGuest } = useStore()
  const navigate = useNavigate()
  const storeConfig = useStore(s => s.config)
  const [server, setServer] = useState(() => native ? initialAndroidServer() : '')
  const [serverCapabilities, setServerCapabilities] = useState(null)
  const config = native ? serverCapabilities : storeConfig
  const canGuest = guestAllowed(config)
  const needsServer = !native && MOBILE && !remoteAuth()?.base
  const continueGuest = async () => {
    if (native) await useStore.getState().chooseLocalMode({ permissionSteps: false })
    else setGuest(true)
    navigate(native ? '/' : '/home', { replace: true })
  }
  const passkeys = native || webauthnOK()
  const pwOn = passwordOn(config) || !passkeys || (native && !config)
  // This screen can be opened from a local guest profile after the app booted without a
  // server session. Refresh public auth capabilities here so a stale/empty boot config cannot
  // hide the configured password sign-in option (especially on browsers without passkeys).
  useEffect(() => {
    if (!native) { useStore.getState().refreshConfig?.(); return }
    let active = true
    resolveAndroidServer(server || initialAndroidServer()).then(({ base, config: nextConfig }) => {
      if (!active) return
      if (base && base !== server) setServer(base)
      setServerCapabilities(nextConfig)
    })
    return () => { active = false }
  }, [native])
  const withAuth = action => {
    if (!native) return action()
    const initialBase = server || initialAndroidServer()
    return action(androidAuth(initialBase, (session, opts = {}, resolvedBase = initialBase) => {
      if (resolvedBase && resolvedBase !== server) setServer(resolvedBase)
      return useStore.getState().completeMobileSignIn(resolvedBase, session, askAddDeviceData, {
        ...opts, onConnected: () => { opts.onConnected?.(); navigate(safeReturnTo('/'), { replace: true }) },
      })
    }), initialBase)
  }
  const openServerConnect = (authMode = 'password', pwMode = 'signin') => useUI.getState().openSheet(close =>
    <ConnectSheet close={close} initialUrl={server || undefined} initialAuthMode={authMode} initialPwMode={pwMode} />)
  const register = () => needsServer
    ? openServerConnect('password', 'register')
    : withAuth((auth, base) => useUI.getState().openSheet(close => <RegisterSheet close={close} auth={auth} server={base} initialConfig={serverCapabilities} />))
  const password = () => needsServer ? openServerConnect('password', 'signin')
    : native ? withAuth(auth => openPasswordSignIn(undefined, auth)) : openPasswordSignIn()
  // The e-mail code: the address and six digits, no password to remember. Works on a server that
  // has a mail provider set up; the sheet says so plainly when it does not.
  const emailCode = () => needsServer ? openServerConnect('code') : native ? withAuth(auth => openEmailCodeSignIn(auth)) : openEmailCodeSignIn()
  const deviceCode = () => needsServer ? openServerConnect('code') : native ? withAuth(auth => openDeviceLinkRedeem({ auth })) : openDeviceLinkRedeem()
  const lost = () => needsServer ? openServerConnect('code') : native ? openLostAccess({ onCode: deviceCode }) : openLostAccess()
  // Sign in with the identity provider (OIDC): first where the server offers it, the only button
  // with OIDC_ONLY, where passkeys are left for admins one tap further down.
  const sso = oidcOn(config)
  const ssoOnly = oidcOnly(config)
  const label = oidcLabel(config)
  const [ssoBack] = useState(() => oidcArrival()?.error || null)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => { if (ssoBack) clearOidcArrival() }, [ssoBack])
  // Back from the provider with the browser's back button: the page comes out of the cache as it
  // was left, so the button wakes up again.
  useEffect(() => { const f = () => setLeaving(false); window.addEventListener('pageshow', f); return () => window.removeEventListener('pageshow', f) }, [])
  const ssoGo = async () => {
    if (needsServer) { openServerConnect('code'); return }
    if (native) {
      setLeaving(true)
      try {
        let base = server || initialAndroidServer()
        if (!serverCapabilities) {
          const resolved = await resolveAndroidServer(base)
          if (resolved.base) {
            base = resolved.base
            if (base !== server) setServer(base)
          }
        }
        await useStore.getState().connectWithProvider(base, label, askAddDeviceData, { permissionSteps: false })
        navigate(safeReturnTo('/'), { replace: true })
      } catch (e) {
        if (e?.code !== 'cancelled') useUI.getState().toast(e.message || t('Sign-in failed'))
      } finally { setLeaving(false) }
      return
    }
    setLeaving(true); startWebSignIn()
  }
  const ssoButton = sso && <>
    <Button variant="primary" icon="shield" onClick={ssoGo} disabled={leaving} aria-busy={leaving || undefined}>
      {leaving ? t('Off to {0}…', label) : t('Sign in with {0}', label)}
    </Button>
    <div style={{ height: 10 }} />
  </>
  const ssoNote = ssoBack && ssoBack !== 'cancelled' && <div className="card small" role="alert" style={{ textAlign: 'start', marginBottom: 14, color: 'var(--red)' }}>{oidcErrorText(ssoBack, label)}</div>
  const [signingIn, setSigningIn] = useState(false)
  const signIn = () => {
    if (needsServer) { openServerConnect('code'); return }
    return withAuth(async auth => {
      if (signingIn) return
      setSigningIn(true)
      try {
        if (auth) {
          const session = await auth.passkeyLogin()
          await auth.complete(session)
          useUI.getState().toast(t('Welcome back, {0}', session.user.name))
        } else {
          const user = await passkeyLogin()
          setUser(user, { adopt: true })
          await adoptProfile(askAddDeviceData)
          useUI.getState().toast(t('Welcome back, {0}', user.name))
        }
      } catch (e) {
        if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') useUI.getState().toast(passkeyError(e, t('Sign-in failed')))
      } finally { setSigningIn(false) }
    })
  }
  const head = <>
    {/* #1037: the language before anything else, in the corner where it stays out of the way. */}
    <LanguageChip />
    {/* The official lockup (assets/logo), not an icon from the app's set. */}
    <h1 style={{ margin: '0 0 10px', display: 'flex', justifyContent: 'center' }}><BrandLogo size={36} showSeason /></h1>
  </>
  const wrap = { display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: '78vh', textAlign: 'center', paddingTop: 48 }

  // Demo build: no backend to sign in against — the only way in is the local guest profile.
  if (DEMO) return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 30 }}>{t('Live demo. Everything stays in this browser.')}</div>
      <Button variant="primary" icon="play" onClick={continueGuest}>{t('Start the demo')}</Button>
      <div className="card small muted" style={{ textAlign: 'start', marginTop: 16 }}>
        {t('This demo runs entirely in your browser on example data. Nothing is sent anywhere. Passkey sign-in and sync across your devices come with the GymOn server, which you get by self-hosting it.')}
      </div>
    </div>
  )

  if (ssoOnly) return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 34 }}>{t('Your workouts. Your weights. Your profile.')}</div>
      {ssoNote}
      {ssoButton}
      {canGuest && <Button variant="ghost" className="dim" onClick={continueGuest}>{t('Continue without account')}</Button>}
      <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>{t('This server signs everyone in with {0}. New here? Signing in makes your profile.', label)}</div>
    </div>
  )

  return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 34 }}>{t('Your workouts. Your weights. Your profile.')}</div>
      {ssoNote}
      {needsServer && <>
        <div className="card small muted" role="note" style={{ textAlign: 'start', marginBottom: 14 }}>
          {t('Connect this phone to your GymOn server before signing in or creating an account. Your on-device workouts stay here until you connect.')}
        </div>
        <Button variant="primary" icon="cloud" onClick={() => openServerConnect('password', 'signin')}>{t('Connect to my server')}</Button>
        <div style={{ height: 10 }} />
      </>}
      {ssoButton}
      {/* Every way in, on one screen: a passkey (or, where this browser has none, the password
          takes its place as the primary button), the e-mail code, a pairing code from a device
          already signed in, and the recovery path. Nothing is hidden because another way in
          exists; only what this browser cannot do at all stays off the screen. */}
      {passkeys ? <>
        <Button variant={sso ? undefined : 'primary'} icon="fingerprint" onClick={signIn} disabled={signingIn} aria-busy={signingIn || undefined}>{t('Sign in with passkey')}</Button>
        <div style={{ height: 10 }} />
        {pwOn && <><Button icon="key" onClick={password}>{t('Sign in with password')}</Button><div style={{ height: 10 }} /></>}
        <Button icon="envelope" onClick={emailCode}>{t('Sign in with e-mail code')}</Button>
        <div style={{ height: 10 }} />
        <Button icon="plusCircle" onClick={register}>{t('Create new profile')}</Button>
        {/* Already signed in on another device: a code from there gives this one a passkey of
            its own (#95), instead of a new, empty profile. */}
        <div style={{ height: 10 }} />
        <Button variant="ghost" className="dim" icon="qr" onClick={deviceCode}>{t('Use a code from your other device')}</Button>
        {/* No device signs you in any more (#584): what to try, and where a recovery code goes. */}
        <Button variant="ghost" className="dim" onClick={lost}>{t('Lost access?')}</Button>
      </> : <>
        {/* No passkey here: the password is the primary road in, with the e-mail code beside it.
            The device-code recovery path cannot work without passkeys. */}
        {sso && <div style={{ height: 4 }} />}
        <Button variant={sso ? undefined : 'primary'} icon="key" onClick={password}>{t('Sign in with password')}</Button>
        <div style={{ height: 10 }} />
        <Button icon="envelope" onClick={emailCode}>{t('Sign in with e-mail code')}</Button>
        <div style={{ height: 10 }} />
        <Button icon="plusCircle" onClick={register}>{t('Create new profile')}</Button>
      </>}
      {canGuest && <Button variant="ghost" className="dim" onClick={continueGuest}>{t('Continue without account')}</Button>}
      <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>{!passkeys ? t('Sign in with your name and password on this browser.') : pwOn ? t('Passkeys use {0}. A password works too, where passkeys do not.', bio()) : t('Passkeys use {0}. No passwords to remember.', bio())}<br />{t('Each profile keeps its own plan, workouts & body weight.')}</div>
    </div>
  )
}
