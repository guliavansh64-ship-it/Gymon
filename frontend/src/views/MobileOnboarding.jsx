// Mobile build only, first launch: the choice useStore.boot() couldn't make on its own — keep
// everything on this device, or connect to a self-hosted openGym server instead. See
// lib/remote.js for the pairing flow this hands off to.
import { useState, useRef, useEffect } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { openLostAccess } from '../components/LostAccess.jsx'
import { t } from '../lib/i18n.js'
import BrandLogo from '../components/BrandLogo.jsx'
import LanguageChip from '../components/LanguageChip.jsx'
import { Button, Segmented } from '../components/ui.jsx'
import { MIN_PASSWORD, looksLikeEmail, passwordError } from '../components/PasswordAuth.jsx'
import { askAddDeviceData } from '../sheets.jsx'
import { normalizeServerUrl, defaultServerUrl, GYMON_SERVER } from '../lib/remote.js'
import { loadCfAccess, saveCfAccess } from '../lib/cf-access.js'
import { useSheetKeyboard } from '../lib/use-sheet-keyboard.js'
import { useOfflineBuild } from '../lib/use-offline-build.js'
import { serverConfig } from '../lib/api.js'
import { oidcOn, oidcLabel } from '../lib/oidc.js'

// Whether the server being typed in offers sign-in with an identity provider, asked once the
// address has been still for a moment. null while unknown or when it offers none.
export function useServerProvider(url, { wait = 600, probe } = {}) {
  const [provider, setProvider] = useState(null)
  useEffect(() => {
    setProvider(null)
    const base = normalizeServerUrl(url)
    if (!base) return
    let live = true
    // Best effort: no answer (or a server from before OIDC) leaves the pairing code as it was.
    const tm = setTimeout(() => {
      try { Promise.resolve((probe || serverConfig)(base)).then(cfg => { if (live && oidcOn(cfg)) setProvider({ base, label: oidcLabel(cfg) }) }, () => {}) }
      catch { /* nothing to ask with */ }
    }, wait)
    return () => { live = false; clearTimeout(tm) }
  }, [url])
  return provider
}

// A plain http:// server works (#428), but whatever the app sends, the pairing code and then its
// token, crosses the network readable. Said once under the field, not in the way: on a home
// network that is often a fine trade. localhost is the phone itself and needs no warning.
export function plainHttp(raw) {
  const base = /^\s*http:\/\//i.test(String(raw || '')) ? normalizeServerUrl(raw) : null
  if (!base) return false
  const host = new URL(base).hostname
  return !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(host)
}


// The sheet's slide-up (index.css @keyframes sheetup, .34s) plus a frame: a field focused before
// it lands has the keyboard reveal it at a position the sheet is about to leave.
export const SHEET_SETTLE_MS = 400

// `server`: the address the token is most likely for (the one being typed into ConnectSheet).
const openCfAccess = server => useUI.getState().openSheet(close => <CfAccessSheet close={close} server={server} />)

// A server behind Cloudflare Access (lib/cf-access.js): the service token that lets this phone
// through, entered before pairing because the pairing request has to get through as well. It is
// saved for the one server the app talks to and only ever sent there, so there is no address to
// type here and none to show: `server` is kept for callers that pass one, and ignored.
export function CfAccessSheet({ close, server: _server = '' }) {
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [had, setHad] = useState(false)
  const [busy, setBusy] = useState(false)
  const idRef = useRef(null)
  const onFocus = useSheetKeyboard(idRef, true, { reveal: true })
  const origin = GYMON_SERVER
  useEffect(() => {
    loadCfAccess().then(c => { if (c && !c.unreadable) { setClientId(c.clientId); setClientSecret(c.clientSecret); setHad(true) } })
  }, [])
  const save = async (id, secret) => {
    if (!!id.trim() !== !!secret.trim()) { useUI.getState().toast(t('Enter both the Client ID and the Client Secret')); return }
    setBusy(true)
    try {
      const saved = await saveCfAccess({ clientId: id, clientSecret: secret, server: origin })
      close()
      useUI.getState().toast(saved ? t('Saved') : t('Removed'))
    } catch (e) { useUI.getState().toast(e.message || t('Could not save')) }
    finally { setBusy(false) }
  }
  return <div className="kb-lift">
    <h3>{t('Cloudflare Access')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t('Only if your GymOn is behind Cloudflare Access: the service token this phone sends with every request. Kept in this phone’s secure storage.')}
    </div>
    <input ref={idRef} className="input" placeholder="CF-Access-Client-Id" value={clientId} onFocus={onFocus}
      onChange={e => setClientId(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
    <div style={{ height: 10 }} />
    <input className="input" type="password" placeholder="CF-Access-Client-Secret" value={clientSecret} onFocus={onFocus}
      onChange={e => setClientSecret(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" />
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={() => save(clientId, clientSecret)} disabled={busy}>{t('Save')}</Button>
    {had && <>
      <div style={{ height: 10 }} />
      <Button icon="trash" onClick={() => save('', '')} disabled={busy}>{t('Remove')}</Button>
    </>}
  </div>
}

// `again`: a phone whose server stopped accepting it (components/ServerSync.jsx pairAgain) — the
// address it had is filled in when it still has one, so only the new code is left to type, and
// the sheet says that what the phone kept is merged, not replaced.
export function ConnectSheet({ close, initialUrl = '', again = false, initialAuthMode = 'code', initialPwMode = 'signin' }) {
  const { connectToServer, connectWithProvider, connectWithPassword, connectWithEmailCode } = useStore()
  // The app has one server. `initialUrl` is the base this phone is already paired to (the sheet
  // says "pair again"); it is never typed and never shown, and a fresh install uses GymOn's own.
  const url = normalizeServerUrl(initialUrl) || defaultServerUrl()
  const [authMode, setAuthMode] = useState(initialAuthMode) // 'code' | 'password'
  const [pwMode, setPwMode] = useState(initialPwMode)       // 'signin' | 'register'
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [pw, setPw] = useState('')
  const [againPw, setAgainPw] = useState('')
  const [mailCode, setMailCode] = useState('')
  const [mailSent, setMailSent] = useState(false)
  const [busy, setBusy] = useState(false)
  // Why the last try failed, under the fields: a toast is gone in two seconds, too soon to read
  // "the server was reached but refused the app's request" and act on it (#329).
  const [error, setError] = useState('')
  const codeRef = useRef(null)
  // The sheet stands on the keyboard and scrolls the focused field into view itself (index.css
  // .kb-lift). On iOS the code field went out of sight above the screen (TestFlight build 26):
  // the sheet sat at the bottom under the keys, so WebKit scrolled the pinned page to reach the
  // field, and the first focus came 250 ms into the sheet's 340 ms slide-up, measured on a
  // sheet still moving. The autofocus now waits for the sheet to land.
  // The pairing code is the first field now (no address above it), so `ref` and `codeRef` are the
  // same box; both names stay so a caller that asks for "the code" keeps meaning it.
  const onFocus = useSheetKeyboard(codeRef, true, { reveal: true })
  useEffect(() => {
    const tm = setTimeout(() => codeRef.current?.focus(), SHEET_SETTLE_MS)
    return () => clearTimeout(tm)
  }, [])
  const go = async () => {
    if (!code.trim()) { useUI.getState().toast(t('Enter the pairing code')); return }
    setBusy(true)
    setError('')
    try { await connectToServer(url, code.trim(), askAddDeviceData); close(); useUI.getState().toast(t('Connected')) }
    catch (e) { setError(e.message || t('Could not connect')) }
    finally { setBusy(false) }
  }
  // The e-mail code: a profile with an address gets six digits in its inbox and types them here,
  // rather than going through a pairing code made on another screen.
  const sendMailCode = async () => {
    const mail = email.trim()
    if (!looksLikeEmail(mail)) { setError(t('That is not an e-mail address.')); return }
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await connectWithEmailCode(url, { step: 'request', email: mail })
      setMailSent(true)
    } catch (e) { setError(passwordError(e)) }
    finally { setBusy(false) }
  }
  const redeemMailCode = async ev => {
    ev.preventDefault()
    if (busy) return
    if (!mailCode.trim()) { setError(t('Enter the code from the e-mail.')); return }
    setBusy(true)
    setError('')
    try {
      await connectWithEmailCode(url, { step: 'verify', email: email.trim(), code: mailCode.trim(), ...(pwMode === 'register' ? { name: name.trim() } : {}) }, askAddDeviceData)
      close()
      useUI.getState().toast(t('Connected'))
    } catch (e) { setError(passwordError(e)) }
    finally { setBusy(false) }
  }
  const goPassword = async ev => {
    ev.preventDefault()
    if (busy) return
    const n = name.trim()
    const mail = email.trim()
    const isReg = pwMode === 'register'
    const bad = isReg
      ? (!n ? t('Enter a name')
        : mail && !looksLikeEmail(mail) ? t('That is not an e-mail address.')
        : [...pw].length < MIN_PASSWORD ? t('Use at least {0} characters.', MIN_PASSWORD)
        : pw !== againPw ? t('The two passwords are not the same.')
        : null)
      : (!n ? t('Enter your name or e-mail.')
        : !pw ? t('Enter your password.')
        : null)
    if (bad) { setError(bad); return }
    setBusy(true)
    setError('')
    try {
      const fn = useStore.getState().connectWithPassword || connectWithPassword
      if (typeof fn !== 'function') throw new Error(t('Could not connect'))
      await fn(
        url,
        isReg
          ? { mode: 'register', name: n, password: pw, code: inviteCode.trim(), email: mail }
          : { mode: 'login', name: n, password: pw },
        askAddDeviceData
      )
      close()
      useUI.getState().toast(t('Connected'))
    } catch (e) {
      setError(passwordError(e))
    } finally {
      setBusy(false)
    }
  }
  const provider = useServerProvider(url)
  const viaProvider = async () => {
    setBusy(true)
    setError('')
    try { await connectWithProvider(provider.base, provider.label, askAddDeviceData); close(); useUI.getState().toast(t('Connected')) }
    catch (e) { if (e?.code !== 'cancelled') setError(e.message || t('Could not connect')) }
    finally { setBusy(false) }
  }
  return <div className="kb-lift">
    <h3>{again ? t('Pair again') : t('Sign in to GymOn')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>
      {authMode === 'password'
        ? t('Sign in to your account, or create your profile.')
        : again
        ? t('On your GymOn account in a browser, open Settings → Account → “Pair the mobile app” and enter the code shown there. What this phone kept is merged into your account.')
        : t('Sign in with your e-mail, a pairing code from another device, or your password.')}
    </div>
    <Segmented
      options={[{ value: 'code', label: t('Pairing code') }, { value: 'password', label: t('Password') }]}
      value={authMode}
      onChange={m => { setError(''); setAuthMode(m) }}
    />
    {/* The server signs people in with its identity provider: that, in the phone's own browser,
        instead of a code from a browser that is already signed in. */}
    {provider && <>
      <div style={{ height: 12 }} />
      <Button variant="primary" icon="shield" onClick={viaProvider} disabled={busy}>{t('Sign in with {0}', provider.label)}</Button>
      <div className="dim small" style={{ margin: '12px 0 2px', textAlign: 'center' }}>{t('or use a pairing code')}</div>
    </>}
    {authMode === 'code' ? <>
      <div style={{ height: 10 }} />
      <input ref={codeRef} className="input" placeholder={t('Pairing code')} maxLength={8} value={code}
        onFocus={onFocus} onChange={e => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
      {error && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 10, lineHeight: 1.45, overflowWrap: 'anywhere' }}>{error}</div>}
      <div style={{ height: 12 }} />
      <Button variant={provider ? undefined : 'primary'} onClick={go} disabled={busy}>{busy ? t('Connecting…') : t('Connect')}</Button>
      <div className="dim small" style={{ margin: '14px 0 6px', textAlign: 'center' }}>{t('or sign in with your e-mail')}</div>
      <form onSubmit={redeemMailCode} noValidate>
        <input className="input" type="email" name="email" inputMode="email" autoComplete="email" placeholder={t('E-mail address')} maxLength={254}
          value={email} onFocus={onFocus} onChange={e => setEmail(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        {mailSent && <>
          <div style={{ height: 10 }} />
          <input className="input" name="one-time-code" inputMode="numeric" autoComplete="one-time-code" placeholder={t('Code from the e-mail')} maxLength={8}
            value={mailCode} onFocus={onFocus} onChange={e => setMailCode(e.target.value.replace(/[^\d]/g, ''))} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
        </>}
        {error && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 10, lineHeight: 1.45, overflowWrap: 'anywhere' }}>{error}</div>}
        <div style={{ height: 12 }} />
        <Button type="submit" variant={provider ? undefined : 'primary'} disabled={busy}>
          {busy ? t('Connecting…') : mailSent ? t('Sign in') : t('Send me a code')}</Button>
      </form>
    </> : <>
      <div style={{ height: 10 }} />
      <Segmented
        options={[{ value: 'signin', label: t('Sign in') }, { value: 'register', label: t('Create profile') }]}
        value={pwMode}
        onChange={m => { setError(''); setPwMode(m) }}
      />
      <div style={{ height: 10 }} />
      <form onSubmit={goPassword} noValidate>
        {pwMode === 'signin' ? <>
          <input className="input" name="username" autoComplete="username" placeholder={t('Name or e-mail')} maxLength={254}
            value={name} onFocus={onFocus} onChange={e => setName(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          <div style={{ height: 10 }} />
          <input className="input" type="password" name="password" autoComplete="current-password" placeholder={t('Password')}
            value={pw} onFocus={onFocus} onChange={e => setPw(e.target.value)} />
        </> : <>
          <input className="input" name="username" autoComplete="username" placeholder={t('Your name')} maxLength={40}
            value={name} onFocus={onFocus} onChange={e => setName(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          <div style={{ height: 10 }} />
          <input className="input" type="email" name="email" autoComplete="email" inputMode="email" placeholder={t('E-mail (optional)')} maxLength={254}
            value={email} onFocus={onFocus} onChange={e => setEmail(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          <div style={{ height: 10 }} />
          <input className="input" placeholder={t('Invite code (optional)')} maxLength={40} value={inviteCode}
            onFocus={onFocus} onChange={e => setInviteCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
          <div style={{ height: 10 }} />
          <input className="input" type="password" name="new-password" autoComplete="new-password" placeholder={t('Password')}
            value={pw} onFocus={onFocus} onChange={e => setPw(e.target.value)} />
          <div style={{ height: 10 }} />
          <input className="input" type="password" name="new-password-again" autoComplete="new-password" placeholder={t('Repeat the password')}
            value={againPw} onFocus={onFocus} onChange={e => setAgainPw(e.target.value)} />
          <div className="dim small" style={{ marginTop: 6 }}>{t('At least {0} characters. A few unrelated words make a good one.', MIN_PASSWORD)}</div>
        </>}
        {error && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 10, lineHeight: 1.45, overflowWrap: 'anywhere' }}>{error}</div>}
        <div style={{ height: 12 }} />
        <Button type="submit" variant={provider ? undefined : 'primary'} disabled={busy}>{busy ? t('Connecting…') : (pwMode === 'register' ? t('Create profile') : t('Sign in'))}</Button>
      </form>
    </>}
    <div style={{ height: 10 }} />
    <Button icon="key" onClick={() => openCfAccess()} disabled={busy}>{t('Cloudflare Access')}</Button>
    <Button variant="ghost" className="dim" onClick={() => openLostAccess()} disabled={busy}>{t('Lost access?')}</Button>
  </div>
}

export default function MobileOnboarding() {
  const { chooseLocalMode } = useStore()
  // openGym Offline (lib/build-caps.js): there is no server to connect to, so one way in.
  const offline = useOfflineBuild()
  const head = <>
    {/* #1037: the language before anything else, in the corner where it stays out of the way. */}
    <LanguageChip />
    {/* The official lockup (assets/logo), not an icon from the app's set. */}
    <h1 style={{ margin: '0 0 10px', display: 'flex', justifyContent: 'center' }}><BrandLogo size={36} showSeason /></h1>
  </>
  const wrap = { display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: '78vh', textAlign: 'center' }
  return (
    <div className="narrow" style={wrap}>
      {head}
      {offline ? <>
        <div className="muted" style={{ marginBottom: 34 }}>{t('GymOn Offline has no internet permission. Your training stays on this phone, full stop.')}</div>
        <Button variant="primary" icon="lock" onClick={() => chooseLocalMode()}>{t('Let’s go')}</Button>
        <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>
          {t('Back it up now and then in Settings, Data & backup. A file on your phone is the only copy there is.')}
        </div>
      </> : <>
      <div className="muted" style={{ marginBottom: 34 }}>{t('How do you want to use GymOn?')}</div>
      <Button variant="primary" icon="lock" onClick={() => chooseLocalMode()}>{t('Use on this device')}</Button>
      <div style={{ height: 10 }} />
      <Button icon="cloud" onClick={() => useUI.getState().openSheet(close => <ConnectSheet close={close} />)}>{t('Connect to my server')}</Button>
      <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>
        {t('Local keeps everything on this phone. Connecting syncs to your own GymOn server instead. You can switch later in Settings.')}
      </div>
      <div style={{ height: 18 }} />
      <Button icon="gear" onClick={() => openCfAccess()}>{t('Connection settings')}</Button>
      </>}
    </div>
  )
}
