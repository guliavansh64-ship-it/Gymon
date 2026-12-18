import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextField } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'

const fmtTime = ts => (ts ? new Date(ts).toLocaleString() : '—')

const AUTH_EVENT_LABELS = {
  'auth.login.ok': 'Signed in',
  'auth.login.fail': 'Sign-in failed',
  'auth.register.ok': 'Created a profile',
  'auth.register.fail': 'Profile creation failed',
  'auth.register.denied': 'Signup refused',
  'auth.logout': 'Signed out',
  'auth.logout.all': 'Signed out everywhere',
  'auth.account.delete': 'Deleted account',
  'auth.pair.create': 'Created pairing code',
  'auth.pair.ok': 'Paired mobile app',
  'auth.pair.fail': 'Mobile pairing failed',
  'auth.oidc.ok': 'Signed in with OIDC',
  'auth.oidc.create': 'Created profile via OIDC',
  'auth.oidc.app': 'Signed mobile app in via OIDC',
  'auth.oidc.link': 'Linked OIDC account',
  'auth.oidc.unlink': 'Unlinked OIDC account',
  'auth.oidc.fail': 'OIDC sign-in failed',
  'auth.oidc.denied': 'OIDC sign-in refused',
  'auth.password.ok': 'Signed in with password',
  'auth.password.fail': 'Password sign-in failed',
  'auth.password.locked': 'Password sign-in throttled',
  'auth.password.set': 'Set a password',
  'auth.password.change': 'Changed password',
  'auth.password.remove': 'Removed password',
  'auth.password.reset': 'Used a password reset code',
  'auth.passkey.add': 'Added a passkey',
  'auth.passkey.fail': 'Passkey registration failed',
  'auth.passkey.remove': 'Removed a passkey',
  'auth.token.create': 'Created API token',
  'auth.token.revoke': 'Revoked API token',
  'auth.token.fail': 'API token refused',
  'auth.recovery.ok': 'Signed in with recovery code',
  'auth.throttled': 'Rate limit triggered',
}

function makeDraft(data) {
  const s = data?.policy?.settings || {}
  const sys = data?.policy?.system || {}
  return {
    passwordLoginEnabled: s.passwordLoginEnabled ?? null,
    guestAccessEnabled: s.guestAccessEnabled ?? null,
    inviteOnly: s.inviteOnly ?? null,
    registrationEnabled: sys.registrationEnabled !== false,
    mobilePairingEnabled: s.mobilePairingEnabled !== false,
    googleSignInEnabled: !!s.googleSignInEnabled,
    minPasswordLength: s.minPasswordLength ?? 10,
    sessionDays: s.sessionDays ?? 90,
    maxPasskeys: s.maxPasskeys ?? 16,
  }
}

export default function AdminAuthPanel({ users = null, tick = 0, onOpenUser = null }) {
  useLang()
  const [data, setData] = useState(null)
  const [draft, setDraft] = useState(null)
  const [fetchedUsers, setFetchedUsers] = useState([])
  const [userLookupErr, setUserLookupErr] = useState(false)
  const [userQuery, setUserQuery] = useState('')
  const [selectedUserId, setSelectedUserId] = useState('')
  const [manualUserId, setManualUserId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [restricted, setRestricted] = useState(false)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError('')
    setRestricted(false)
    try {
      const res = await api('/api/admin/auth/overview')
      setData(res)
      setDraft(makeDraft(res))
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        setRestricted(true)
        setError(err?.message || adminT('You do not have permission to view authentication policy.'))
      } else {
        setError(err?.message || adminT('Could not load authentication overview.'))
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadOverview()
  }, [loadOverview, tick])

  useEffect(() => {
    if (Array.isArray(users)) return
    let alive = true
    api('/api/admin/users')
      .then(res => {
        if (!alive) return
        setFetchedUsers(Array.isArray(res?.users) ? res.users : [])
        setUserLookupErr(false)
      })
      .catch(() => {
        if (alive) setUserLookupErr(true)
      })
    return () => { alive = false }
  }, [users, tick])

  const userList = Array.isArray(users) ? users : fetchedUsers
  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase()
    if (!q) return userList
    return userList.filter(u => `${u.name || ''} ${u.id || ''} ${u.email || ''}`.toLowerCase().includes(q))
  }, [userList, userQuery])

  const effective = data?.policy?.effective || {}
  const env = data?.policy?.env || {}
  const methods = data?.methods || {}
  const adminMethods = data?.adminMethods || {}
  const recentEvents = Array.isArray(data?.recentAuthEvents) ? data.recentAuthEvents : []

  const setField = (key, value) => setDraft(prev => ({ ...(prev || {}), [key]: value }))

  const savePolicy = async () => {
    if (!draft || busy) return
    const minPasswordLength = Number(draft.minPasswordLength)
    const sessionDays = Number(draft.sessionDays)
    const maxPasskeys = Number(draft.maxPasskeys)
    if (!Number.isInteger(minPasswordLength) || minPasswordLength < 8 || minPasswordLength > 128) {
      setError(adminT('Minimum password length must be an integer between 8 and 128.'))
      return
    }
    if (!Number.isInteger(sessionDays) || sessionDays < 1 || sessionDays > 365) {
      setError(adminT('Session lifetime must be an integer between 1 and 365 days.'))
      return
    }
    if (!Number.isInteger(maxPasskeys) || maxPasskeys < 1 || maxPasskeys > 32) {
      setError(adminT('Maximum passkeys per user must be an integer between 1 and 32.'))
      return
    }

    setBusy('save-policy')
    setError('')
    setNotice('')
    try {
      const payload = {
        auth: {
          passwordLoginEnabled: draft.passwordLoginEnabled,
          guestAccessEnabled: draft.guestAccessEnabled,
          inviteOnly: draft.inviteOnly,
          mobilePairingEnabled: !!draft.mobilePairingEnabled,
          googleSignInEnabled: !!draft.googleSignInEnabled,
          minPasswordLength,
          sessionDays,
          maxPasskeys,
        },
        system: {
          registrationEnabled: !!draft.registrationEnabled,
        },
      }
      const res = await api('/api/admin/auth/policy', { method: 'PUT', body: JSON.stringify(payload) })
      setData(prev => (prev ? {
        ...prev,
        policy: {
          ...prev.policy,
          effective: res.effective || prev.policy?.effective,
          settings: res.auth || prev.policy?.settings,
          system: res.system || prev.policy?.system,
        },
      } : prev))
      if (res.auth || res.system) {
        setDraft(makeDraft({ policy: { settings: res.auth || payload.auth, system: res.system || payload.system } }))
      }
      setNotice(adminT('Authentication policy saved.'))
    } catch (err) {
      setError(err?.message || adminT('Could not save authentication policy.'))
    } finally {
      setBusy('')
    }
  }

  const targetUserId = (manualUserId.trim() || selectedUserId).trim()
  const targetUserObj = userList.find(u => u.id === targetUserId)

  const revokeUserSessions = () => {
    if (!targetUserId || busy) return
    const label = targetUserObj ? `${targetUserObj.name} (${targetUserObj.id})` : targetUserId
    confirmSheet({
      title: adminT('Revoke sessions for {0}?', label),
      message: adminT('Every browser session, mobile pairing, API token, and OIDC link cache for this user will stop working immediately. Their passkeys and password stay intact.'),
      confirmText: adminT('Revoke sessions'),
      danger: true,
      onConfirm: async () => {
        setBusy('revoke-user')
        setError('')
        setNotice('')
        try {
          await api('/api/admin/auth/revoke-sessions', { method: 'POST', body: JSON.stringify({ userId: targetUserId }) })
          setNotice(adminT('All active sessions and tokens revoked for {0}.', label))
          await loadOverview()
        } catch (err) {
          setError(err?.message || adminT('Could not revoke user sessions.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const revokeAllSessions = () => {
    if (busy) return
    confirmSheet({
      title: adminT('Force logout all users?'),
      message: adminT('This increments the session version for every user account, clears all mobile pairings and device links, revokes user API tokens, and clears live presence. Every user will have to sign in again.'),
      confirmText: adminT('Force logout everyone'),
      danger: true,
      onConfirm: async () => {
        setBusy('revoke-all')
        setError('')
        setNotice('')
        try {
          const res = await api('/api/admin/auth/revoke-sessions', { method: 'POST', body: JSON.stringify({ all: true }) })
          setNotice(adminT('Forced logout completed across {0} user accounts.', res?.revokedUsers ?? 0))
          await loadOverview()
        } catch (err) {
          setError(err?.message || adminT('Could not force logout all users.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const renderNullableSwitch = ({ key, label, hint, envValue, locked, lockMessage }) => {
    const val = draft?.[key] ?? null
    const isInherited = val === null
    const effectiveChecked = isInherited ? !!envValue : !!val
    return (
      <div style={{ padding: '10px 0', borderBottom: 'var(--hair) solid var(--sep)' }}>
        <div className="row between" style={{ gap: 10, alignItems: 'center' }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <b style={{ fontSize: 'var(--fs-subhead)' }}>{label}</b>
              <span className={'adm-pill ' + (locked ? 'warn' : effectiveChecked ? 'ok' : 'bad')}>
                {locked ? adminT('env locked') : effectiveChecked ? adminT('enabled') : adminT('disabled')}
              </span>
              {!locked && (
                <span className="adm-pill">
                  {isInherited
                    ? adminT('inherits env ({0})', envValue ? adminT('on') : adminT('off'))
                    : adminT('admin override')}
                </span>
              )}
            </div>
            <div className="adm-hint" style={{ margin: '4px 0 0' }}>
              {locked ? lockMessage : hint}
            </div>
          </div>
          <div className="row" style={{ gap: 8, flex: 'none', alignItems: 'center' }}>
            {!locked && !isInherited && (
              <Button
                type="button"
                size="sm"
                disabled={!!busy}
                onClick={() => setField(key, null)}
              >
                {adminT('Reset to env default')}
              </Button>
            )}
            <Switch
              type="button"
              checked={effectiveChecked}
              disabled={locked || !!busy}
              aria-label={label}
              onChange={next => setField(key, next)}
            />
          </div>
        </div>
      </div>
    )
  }

  if (loading && !data) {
    return (
      <div className="card">
        <div className="adm-empty" role="status">{adminT('Loading authentication policy and methods…')}</div>
      </div>
    )
  }

  if (restricted && !data) {
    return (
      <div className="card">
        <div className="adm-result bad" role="alert">
          <b>{adminT('Access restricted')}</b>
          {error}
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="shield" />
              <span>{adminT('Authentication & Access Policy')}</span>
            </h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Server-enforced sign-in methods, environment locks, active credentials, and session revocation. Secrets, passwords, and private keys are never exposed.')}
            </div>
          </div>
          <Button type="button" size="sm" icon="reset" disabled={loading || !!busy} onClick={loadOverview}>
            {loading ? adminT('Loading…') : adminT('Refresh')}
          </Button>
        </div>

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
        {notice && <div className="adm-result ok" role="status"><b>{adminT('Updated')}</b>{notice}</div>}

        <div className="adm-analytics-metrics compact">
          <div className="adm-analytics-metric">
            <span>{adminT('Passkeys')}</span>
            <strong>{methods.passkeys?.total ?? 0}</strong>
            <small>{adminT('{0} users with passkey', methods.passkeys?.usersWithPasskey ?? 0)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Password auth')}</span>
            <strong>{methods.password?.enabled ? adminT('Enabled') : adminT('Disabled')}</strong>
            <small>{adminT('{0} users · {1} pending resets', methods.password?.usersWithPassword ?? 0, methods.password?.pendingResets ?? 0)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('OIDC / SSO')}</span>
            <strong>{methods.oidc?.enabled ? adminT('Enabled') : adminT('Disabled')}</strong>
            <small>{env.oidcOnly ? adminT('OIDC-only mode active') : (methods.oidc?.issuer || methods.oidc?.providerName || adminT('Optional provider'))}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Google Sign-In')}</span>
            <strong>{effective.googleSignInEnabled ? adminT('Enabled') : adminT('Disabled')}</strong>
            <small>{adminT('Policy toggle')}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Invite codes')}</span>
            <strong>{methods.invites?.unused ?? 0}</strong>
            <small>{adminT('{0} total · {1} used', methods.invites?.total ?? 0, methods.invites?.used ?? 0)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Active API tokens')}</span>
            <strong>{methods.tokens?.active ?? 0}</strong>
            <small>{adminT('Scoped user tokens')}</small>
          </div>
        </div>

        <div className="adm-hint" style={{ marginTop: 10 }}>
          {adminT('Standalone Admin Portal auth methods: passkey {0}, password {1}.',
            adminMethods.passkey ? adminT('configured') : adminT('not set'),
            adminMethods.password ? adminT('configured') : adminT('not set'))}
        </div>
      </div>

      {draft && (
        <div className="card">
          <h3 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="lock" />
            <span>{adminT('Sign-in & registration policy')}</span>
          </h3>
          <div className="adm-lead">
            {adminT('Environment locks disable overrides when the server process disables a capability at startup. Nullable options can inherit the environment default or use an explicit override.')}
          </div>

          {renderNullableSwitch({
            key: 'passwordLoginEnabled',
            label: adminT('Password sign-in'),
            hint: adminT('Allows users to sign in with username/email and password alongside passkeys.'),
            envValue: env.passwordLogin,
            locked: !!effective.envLocked?.passwordLogin,
            lockMessage: adminT('Locked off by server environment configuration (PASSWORD_LOGIN is disabled).'),
          })}

          {renderNullableSwitch({
            key: 'guestAccessEnabled',
            label: adminT('Guest access'),
            hint: adminT('Allows local/guest usage without signing up immediately.'),
            envValue: env.allowGuest,
            locked: !!effective.envLocked?.allowGuest,
            lockMessage: adminT('Locked off by server environment configuration (ALLOW_GUEST is disabled).'),
          })}

          {renderNullableSwitch({
            key: 'inviteOnly',
            label: adminT('Invite-only registration'),
            hint: adminT('Requires a valid one-time admin invite code to create a new account.'),
            envValue: env.inviteOnly,
            locked: false,
            lockMessage: '',
          })}

          <div style={{ padding: '10px 0', borderBottom: 'var(--hair) solid var(--sep)' }}>
            <div className="row between" style={{ gap: 10, alignItems: 'center' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b style={{ fontSize: 'var(--fs-subhead)' }}>{adminT('New user registration')}</b>
                <div className="adm-hint" style={{ margin: '4px 0 0' }}>
                  {adminT('Controls whether new profiles can register on this server.')}
                </div>
              </div>
              <Switch
                type="button"
                checked={!!draft.registrationEnabled}
                disabled={!!busy}
                aria-label={adminT('New user registration')}
                onChange={next => setField('registrationEnabled', next)}
              />
            </div>
          </div>

          <div style={{ padding: '10px 0', borderBottom: 'var(--hair) solid var(--sep)' }}>
            <div className="row between" style={{ gap: 10, alignItems: 'center' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b style={{ fontSize: 'var(--fs-subhead)' }}>{adminT('Mobile app pairing')}</b>
                <div className="adm-hint" style={{ margin: '4px 0 0' }}>
                  {adminT('Allows signed-in users to mint one-time pairing codes for the Capacitor mobile app.')}
                </div>
              </div>
              <Switch
                type="button"
                checked={!!draft.mobilePairingEnabled}
                disabled={!!busy}
                aria-label={adminT('Mobile app pairing')}
                onChange={next => setField('mobilePairingEnabled', next)}
              />
            </div>
          </div>

          <div style={{ padding: '10px 0', borderBottom: 'var(--hair) solid var(--sep)' }}>
            <div className="row between" style={{ gap: 10, alignItems: 'center' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b style={{ fontSize: 'var(--fs-subhead)' }}>{adminT('Google Sign-In')}</b>
                <div className="adm-hint" style={{ margin: '4px 0 0' }}>
                  {adminT('Enables Google Sign-In when OAuth client configuration is available.')}
                </div>
              </div>
              <Switch
                type="button"
                checked={!!draft.googleSignInEnabled}
                disabled={!!busy}
                aria-label={adminT('Google Sign-In')}
                onChange={next => setField('googleSignInEnabled', next)}
              />
            </div>
          </div>

          <div className="row" style={{ gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
            <label className="adm-field" style={{ flex: '1 1 160px' }}>
              <span>{adminT('Minimum password length (8–128)')}</span>
              <TextField
                type="number"
                min={8}
                max={128}
                value={draft.minPasswordLength}
                onChange={e => setField('minPasswordLength', e.target.value === '' ? '' : Number(e.target.value))}
              />
            </label>
            <label className="adm-field" style={{ flex: '1 1 160px' }}>
              <span>{adminT('Session lifetime in days (1–365)')}</span>
              <TextField
                type="number"
                min={1}
                max={365}
                value={draft.sessionDays}
                onChange={e => setField('sessionDays', e.target.value === '' ? '' : Number(e.target.value))}
              />
            </label>
            <label className="adm-field" style={{ flex: '1 1 160px' }}>
              <span>{adminT('Max passkeys per user (1–32)')}</span>
              <TextField
                type="number"
                min={1}
                max={32}
                value={draft.maxPasskeys}
                onChange={e => setField('maxPasskeys', e.target.value === '' ? '' : Number(e.target.value))}
              />
            </label>
          </div>
          <div className="adm-hint">
            {adminT('Environment session default: {0} days · Default language: {1}', env.sessionDays ?? 90, effective.defaultLang || 'en')}
          </div>

          <div className="adm-actions">
            <Button type="button" variant="primary" disabled={!!busy} onClick={savePolicy}>
              {busy === 'save-policy' ? adminT('Saving…') : adminT('Save auth policy')}
            </Button>
            <Button
              type="button"
              disabled={!!busy}
              onClick={() => setDraft(makeDraft(data))}
            >
              {adminT('Discard unsaved edits')}
            </Button>
          </div>
        </div>
      )}

      <div className="card">
        <h3 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="key" />
          <span>{adminT('Session revocation')}</span>
        </h3>
        <div className="adm-lead">
          {adminT('End active browser sessions, mobile pairings, watch/device links, and API tokens immediately. Passwords and passkeys remain intact.')}
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {!userLookupErr && userList.length > 0 && (
            <>
              <label className="adm-field" style={{ flex: '1 1 180px' }}>
                <span>{adminT('Filter users')}</span>
                <TextField
                  value={userQuery}
                  onChange={e => setUserQuery(e.target.value)}
                  placeholder={adminT('Search name or ID…')}
                />
              </label>
              <label className="adm-field" style={{ flex: '1 1 220px' }}>
                <span>{adminT('Select user')}</span>
                <select
                  className="adm-select"
                  value={selectedUserId}
                  onChange={e => { setSelectedUserId(e.target.value); setManualUserId('') }}
                >
                  <option value="">{adminT('Choose a user…')}</option>
                  {filteredUsers.map(u => (
                    <option key={u.id} value={u.id}>{u.name} · {u.id}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="adm-field" style={{ flex: '1 1 180px' }}>
            <span>{adminT('Or enter user ID')}</span>
            <TextField
              value={manualUserId}
              onChange={e => setManualUserId(e.target.value)}
              placeholder={adminT('User ID (e.g. usr_...)')}
            />
          </label>
        </div>

        <div className="adm-actions">
          <Button
            type="button"
            variant="danger"
            disabled={!targetUserId || !!busy}
            onClick={revokeUserSessions}
          >
            {busy === 'revoke-user' ? adminT('Revoking…') : adminT('Revoke user sessions')}
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={!!busy}
            onClick={revokeAllSessions}
          >
            {busy === 'revoke-all' ? adminT('Forcing logout…') : adminT('Force logout all users')}
          </Button>
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ gap: 8, marginBottom: 6 }}>
          <div>
            <h3 style={{ margin: '0 0 2px' }}>{adminT('Recent authentication events')}</h3>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Latest sign-in, pairing, token, and password events from the audit log.')}
            </div>
          </div>
          <span className="adm-pill">{adminT('{0} shown', recentEvents.length)}</span>
        </div>

        {recentEvents.length === 0 ? (
          <div className="adm-empty">{adminT('No recent authentication events recorded.')}</div>
        ) : (
          <div className="adm-ov-recent-list">
            {recentEvents.map(ev => {
              const title = adminT(AUTH_EVENT_LABELS[ev.ev] || ev.ev || 'Auth event')
              const actor = ev.name || ev.uid || adminT('unknown caller')
              const canOpen = !!(onOpenUser && ev.uid)
              return (
                <div key={ev.id || `${ev.ts}-${ev.ev}-${ev.uid || ''}`} className="adm-ov-activity" style={{ alignItems: 'center' }}>
                  <span className="when" style={{ width: 130 }}>{fmtTime(ev.ts)}</span>
                  <div className="grow">
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <b>{title}</b>
                      <span className={'adm-pill ' + (ev.ok !== false ? 'ok' : 'bad')}>
                        {ev.ok !== false ? adminT('ok') : adminT('failed')}
                      </span>
                    </div>
                    <small>
                      {canOpen ? (
                        <button
                          type="button"
                          className="btn ghost xs"
                          style={{ padding: 0, minHeight: 'auto', textDecoration: 'underline' }}
                          onClick={() => onOpenUser(ev.uid)}
                        >
                          {actor}
                        </button>
                      ) : actor}
                      {ev.msg ? ` · ${ev.msg}` : ''}
                      {ev.ip ? ` · ${ev.ip}` : ''}
                    </small>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
