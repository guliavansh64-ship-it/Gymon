import { useEffect, useState } from 'react'
import { HashRouter } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api, webauthnOK, createPasskey, assertPasskey, passkeyError } from '../lib/api.js'
import { applyAccent } from '../lib/accent.js'
import { applyGymonBrandAssets, resolveGymonLogo, setActiveGymonLogo } from '../lib/gymon-logos.js'
import { seasonNow, useSeasonDay } from '../lib/season-clock.js'
import BrandLogo from '../components/BrandLogo.jsx'
import Modals from '../components/Modals.jsx'
import Toast from '../components/Toast.jsx'
import ErrorBoundary from '../components/ErrorBoundary.jsx'
import { Button, Segmented, bindUI } from '../components/ui.jsx'
import Admin from './Admin.jsx'

function adminPasskeyError(err, fallback) {
  if (err?.name === 'NotAllowedError') return 'Passkey prompt was cancelled or timed out. Try again.'
  if (err?.name === 'InvalidStateError') return 'This device already holds that passkey.'
  if (err?.data?.code === 'unknown-credential') return 'This passkey is not registered for the admin account.'
  if (err?.data?.code === 'already-configured') return 'An admin account has already been created for this server.'
  if (passkeyError) return passkeyError(err, fallback)
  return err?.message || fallback
}

export function AdminAuthScreen({ configured, methods, onAuthenticated }) {
  const canPasskey = webauthnOK()
  const [setupMethod, setSetupMethod] = useState(canPasskey ? 'passkey' : 'password')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const hasPasskeyLogin = configured && canPasskey && !!methods?.passkey
  const hasPasswordLogin = !configured || methods?.password !== false
  const passkeyOnlyNoWebauthn = configured && !canPasskey && !!methods?.passkey && methods?.password === false

  const submitPasskeySetup = async e => {
    e.preventDefault()
    setError('')
    const u = username.trim()
    if (!u) { setError('Enter an admin username.'); return }
    setBusy(true)
    try {
      const { cid, options } = await api('/api/admin/auth/passkey/setup/options', {
        method: 'POST',
        body: JSON.stringify({ username: u }),
      })
      const credential = await createPasskey(options)
      const r = await api('/api/admin/auth/passkey/setup/verify', {
        method: 'POST',
        body: JSON.stringify({ cid, credential }),
      })
      onAuthenticated(r.admin)
    } catch (err) {
      setError(adminPasskeyError(err, 'Passkey setup failed'))
    } finally {
      setBusy(false)
    }
  }

  const submitPasskeyLogin = async () => {
    setError('')
    setBusy(true)
    try {
      const { cid, options } = await api('/api/admin/auth/passkey/login/options', {
        method: 'POST',
        body: '{}',
      })
      const credential = await assertPasskey(options)
      const r = await api('/api/admin/auth/passkey/login/verify', {
        method: 'POST',
        body: JSON.stringify({ cid, credential }),
      })
      onAuthenticated(r.admin)
    } catch (err) {
      setError(adminPasskeyError(err, 'Passkey sign-in failed'))
    } finally {
      setBusy(false)
    }
  }

  const submit = async e => {
    e.preventDefault()
    setError('')
    const u = username.trim()
    if (!u) { setError('Enter an admin username.'); return }
    if (!password) { setError('Enter a password.'); return }
    if (!configured && password !== confirm) { setError('Passwords do not match.'); return }
    setBusy(true)
    try {
      const endpoint = configured ? '/api/admin/auth/login' : '/api/admin/auth/setup'
      const r = await api(endpoint, { method: 'POST', body: JSON.stringify({ username: u, password }) })
      onAuthenticated(r.admin)
    } catch (err) {
      setError(err.message || (configured ? 'Sign-in failed' : 'Setup failed'))
    } finally {
      setBusy(false)
    }
  }

  const usingPasskeySetup = !configured && canPasskey && setupMethod === 'passkey'

  return (
    <div className="adm-auth-wrap">
      <div className="adm-auth-grid narrow">
        <div className="adm-auth-brand">
          <div className="adm-auth-eyebrow">
            <span className="adm-live-dot" aria-hidden="true" />
            <span>GymOn Studio</span>
          </div>
          <h1 style={{ margin: '10px 0 12px', display: 'flex', justifyContent: 'center' }}>
            <BrandLogo size={36} showSeason />
          </h1>
          <div className="adm-pill acc" style={{ fontSize: 12, padding: '4px 12px' }}>Admin Portal</div>
          <p className="adm-auth-tagline">
            Dedicated operator console for members, subscriptions, revenue, AI Coach, and server security.
          </p>
          <div className="adm-auth-highlights" aria-hidden="true">
            <div className="adm-auth-chip"><b>Passkeys</b><span>Hardware-backed login</span></div>
            <div className="adm-auth-chip"><b>Live Ops</b><span>Real-time workouts & metrics</span></div>
            <div className="adm-auth-chip"><b>Isolated</b><span>Separate from user profiles</span></div>
          </div>
        </div>

        <div className="adm-auth-panel">
          <form className="card adm-auth-card" onSubmit={usingPasskeySetup ? submitPasskeySetup : submit}>
            <div className="adm-auth-card-head">
              <h2 style={{ margin: '0 0 6px' }}>{configured ? 'Admin sign in' : 'Set up admin login'}</h2>
              <div className="adm-lead" style={{ marginBottom: 14 }}>
                {configured
                  ? 'Separate operator portal. User-app accounts cannot access or sign in to this dashboard.'
                  : 'Create the single standalone admin account for this GymOn server. Only one admin account can be created. User-app profiles stay separate and never receive admin access.'}
              </div>
            </div>

        {!configured && canPasskey && (
          <div style={{ marginBottom: 14 }}>
            <Segmented
              value={setupMethod}
              onChange={v => { setError(''); setSetupMethod(v) }}
              options={[
                { value: 'passkey', icon: 'key', label: 'Passkey' },
                { value: 'password', icon: 'lock', label: 'Password' },
              ]}
            />
          </div>
        )}

        {hasPasskeyLogin && (
          <div style={{ marginBottom: hasPasswordLogin ? 14 : 4 }}>
            <Button type="button" variant="primary" icon="key" disabled={busy} onClick={submitPasskeyLogin}>
              {busy ? 'Please wait…' : 'Sign in with passkey'}
            </Button>
            {hasPasswordLogin && (
              <div className="dim small" style={{ textAlign: 'center', marginTop: 12 }}>or sign in with password</div>
            )}
          </div>
        )}

        {passkeyOnlyNoWebauthn && (
          <div className="small" role="alert" style={{ color: 'var(--red)', marginBottom: 12 }}>
            This admin account signs in with a passkey. Open this page in HTTPS or localhost on a browser with passkey support.
          </div>
        )}

        {hasPasswordLogin && <>
          <label className="small muted" htmlFor="adm-user" style={{ display: 'block', marginBottom: 4 }}>Admin username</label>
          <input
            id="adm-user"
            className="input"
            autoComplete="username"
            maxLength={40}
            value={username}
            onChange={e => setUsername(e.target.value)}
            placeholder="admin"
          />

          {!usingPasskeySetup && <>
            <label className="small muted" htmlFor="adm-pw" style={{ display: 'block', margin: '12px 0 4px' }}>Password</label>
            <input
              id="adm-pw"
              className="input"
              type="password"
              autoComplete={configured ? 'current-password' : 'new-password'}
              maxLength={256}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder={configured ? 'Admin password' : 'At least 10 characters'}
            />

            {!configured && <>
              <label className="small muted" htmlFor="adm-pw2" style={{ display: 'block', margin: '12px 0 4px' }}>Confirm password</label>
              <input
                id="adm-pw2"
                className="input"
                type="password"
                autoComplete="new-password"
                maxLength={256}
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                placeholder="Repeat password"
              />
            </>}
          </>}
        </>}

        {error && (
          <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 12 }}>
            {error}
          </div>
        )}

        {(usingPasskeySetup || hasPasswordLogin) && (
          <div style={{ marginTop: 16 }}>
            <Button
              type="submit"
              variant={configured && hasPasskeyLogin ? 'secondary' : 'primary'}
              icon={usingPasskeySetup ? 'key' : undefined}
              disabled={busy}
            >
              {busy
                ? 'Please wait…'
                : usingPasskeySetup
                  ? 'Create Admin with Passkey'
                  : configured
                    ? (hasPasskeyLogin ? 'Sign in with password' : 'Sign in to Admin')
                    : 'Create Admin Account'}
            </Button>
          </div>
        )}
          </form>

          <div className="adm-auth-foot">
            <a href="./" className="adm-auth-back">Open GymOn User App →</a>
          </div>
        </div>
      </div>
    </div>
  )
}

function normalizeCurrentAdmin(adm) {
  if (!adm || typeof adm !== 'object') return null
  return {
    ...adm,
    ok: true,
    admin: true,
    username: adm.username || adm.name || '',
    role: adm.role || (adm.owner ? 'super_admin' : 'admin'),
    permissions: Array.isArray(adm.permissions) ? adm.permissions : [],
    sessionId: adm.sessionId ?? adm.sid ?? null,
  }
}

export default function AdminApp() {
  bindUI(useUI)
  const [status, setStatus] = useState(null)
  const [currentAdmin, setCurrentAdmin] = useState(null)
  const [loadErr, setLoadErr] = useState('')

  const seasonDay = useSeasonDay()

  useEffect(() => {
    const logo = resolveGymonLogo(null, seasonNow())
    setActiveGymonLogo(logo)
    applyGymonBrandAssets(logo, { persist: false })
    document.documentElement.dataset.theme = 'dark'
    applyAccent(document.documentElement, logo.hex || 'orange', 'dark')
  }, [seasonDay])

  const loadStatus = () => {
    setLoadErr('')
    api('/api/admin/auth/status')
      .then(s => {
        setStatus(s)
        setCurrentAdmin(s?.signedIn && s?.admin ? normalizeCurrentAdmin(s.admin) : null)
        if (s.signedIn) useStore.getState().refreshConfig()
      })
      .catch(e => setLoadErr(e.message || 'Could not reach server'))
  }

  useEffect(() => { loadStatus() }, [])

  // Handle OpenRouter OAuth PKCE return on the Admin portal.
  useEffect(() => {
    if (!status?.signedIn) return
    import('../lib/openrouter-signin.js').then(async m => {
      if (!m.isWebReturn()) return
      const r = await m.finishWebSignIn({
        save: async key => {
          await api('/api/admin/coach/connect', { method: 'POST', body: JSON.stringify({ provider: 'openrouter', type: 'apikey', token: key, account: 'OpenRouter sign-in' }) })
          await api('/api/admin/coach/config', { method: 'POST', body: JSON.stringify({ provider: 'openrouter' }) })
        }
      }).catch(e => ({ ok: false, error: e.message }))
      useUI.getState().toast(r.ok ? 'Signed in with OpenRouter. The Coach uses it now.' : 'OpenRouter sign-in failed: ' + r.error)
    }).catch(() => {})
  }, [status?.signedIn])

  const onAuthenticated = admin => {
    setStatus({
      configured: true,
      signedIn: true,
      admin,
      methods: { passkey: (admin?.passkeyCount || 0) > 0, password: !!admin?.hasPassword },
    })
    setCurrentAdmin(normalizeCurrentAdmin(admin))
    useStore.getState().refreshConfig()
  }

  const onAdminChange = admin => {
    setStatus(s => s ? {
      ...s,
      admin,
      methods: { passkey: (admin?.passkeyCount || 0) > 0, password: !!admin?.hasPassword },
    } : s)
    setCurrentAdmin(normalizeCurrentAdmin(admin))
  }

  const refreshAdmin = async () => {
    const res = await api('/api/admin/me').catch(() => api('/api/admin/auth/me'))
    if (res?.admin) onAdminChange(res.admin)
    else if (res?.username) onAdminChange(res)
    return res
  }

  const onLogout = async () => {
    await api('/api/admin/auth/logout', { method: 'POST', body: '{}' }).catch(() => {})
    setStatus(s => ({ ...(s || { configured: true }), signedIn: false, admin: null }))
    setCurrentAdmin(null)
    useUI.getState().toast('Signed out of Admin')
  }

  if (loadErr) {
    return (
      <div id="app">
        <div className="adm-auth-wrap">
          <div className="narrow" style={{ textAlign: 'center' }}>
            <BrandLogo size={32} showSeason />
            <div className="card adm-auth-card" style={{ marginTop: 18 }}>
              <div className="small" role="alert" style={{ color: 'var(--red)', marginBottom: 12 }}>{loadErr}</div>
              <Button variant="primary" onClick={loadStatus}>Try again</Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!status) {
    return (
      <div id="app">
        <div className="adm-auth-wrap">
          <div className="adm-auth-loading">
            <BrandLogo size={34} showSeason />
            <div className="adm-pill acc" style={{ marginTop: 12 }}>Connecting to Admin API…</div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <HashRouter>
      <div id="app">
        <div className="page">
          <div className="page-in">
            <ErrorBoundary reloadLabel="Reload Admin Portal">
              {status.signedIn && status.admin
                ? <Admin admin={status.admin} currentAdmin={currentAdmin} onLogout={onLogout} onAdminChange={onAdminChange} onRefreshAdmin={refreshAdmin} />
                : <AdminAuthScreen configured={!!status.configured} methods={status.methods} onAuthenticated={onAuthenticated} />}
            </ErrorBoundary>
          </div>
        </div>
      </div>
      <Modals />
      <Toast />
    </HashRouter>
  )
}
