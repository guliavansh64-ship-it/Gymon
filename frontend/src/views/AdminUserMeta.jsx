import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

// The operator part of a profile sheet: verification state, login methods, passkey metadata,
// subscription & payment history, profile/tags editor, internal notes, and force-revoke sessions.
// Credentials are counted or described via safe metadata only; secrets never pass through this file.

const when = ts => {
  if (!ts) return adminT('never')
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const fmtMoney = (minor, currency) => {
  if (minor == null || !Number.isFinite(Number(minor))) return '–'
  const n = Number(minor)
  if (!currency) return `${n} ${adminT('minor')}`
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n / 100)
  } catch {
    return `${currency} ${(n / 100).toFixed(2)}`
  }
}

export default function AdminUserMeta({ data, onChanged }) {
  const toast = useUI(state => state.toast)
  const user = data?.user
  const auth = user?.auth || {}
  const contacts = user?.contacts || {}
  const counts = data?.counts || {}
  const passkeys = Array.isArray(user?.passkeys) ? user.passkeys : []
  const subscriptions = Array.isArray(data?.subscriptions) ? data.subscriptions : []
  const payments = Array.isArray(data?.payments) ? data.payments : []
  const loginHistory = Array.isArray(data?.loginHistory) ? data.loginHistory : []

  const [notes, setNotes] = useState(Array.isArray(user?.adminNotes) ? user.adminNotes : [])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState(user?.name || '')
  const [editDisplay, setEditDisplay] = useState(user?.displayName || '')
  const [editTags, setEditTags] = useState(Array.isArray(user?.adminTags) ? user.adminTags.join(', ') : '')
  const [editContactNote, setEditContactNote] = useState(user?.adminMeta?.supportContact || '')
  const [editStatusNote, setEditStatusNote] = useState(user?.adminMeta?.statusNote || '')

  useEffect(() => {
    setNotes(Array.isArray(data?.user?.adminNotes) ? data.user.adminNotes : [])
    setDraft('')
    setEditing(false)
    setEditName(data?.user?.name || '')
    setEditDisplay(data?.user?.displayName || '')
    setEditTags(Array.isArray(data?.user?.adminTags) ? data.user.adminTags.join(', ') : '')
    setEditContactNote(data?.user?.adminMeta?.supportContact || '')
    setEditStatusNote(data?.user?.adminMeta?.statusNote || '')
  }, [data?.user?.id, data?.user?.name, data?.user?.displayName, data?.user?.updatedAt])

  if (!user) return null

  const methodList = []
  if ((auth.passkeys || 0) > 0 || passkeys.length > 0 || user.lastLoginMethod === 'passkey') methodList.push('passkey')
  if (auth.password) methodList.push('password')
  if (auth.google || user.lastLoginMethod === 'google' || loginHistory.some(ev => String(ev.ev || '').includes('google'))) methodList.push('google')
  if (auth.oidc || user.oidc || user.lastLoginMethod === 'oidc' || loginHistory.some(ev => String(ev.ev || '').includes('oidc'))) methodList.push('oidc')

  const saveProfile = async e => {
    e.preventDefault()
    if (busy) return
    const cleanName = editName.trim()
    if (!cleanName) { toast(adminT('Name cannot be empty')); return }
    const tags = editTags
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 10)
    const prevMeta = user.adminMeta && typeof user.adminMeta === 'object' ? { ...user.adminMeta } : {}
    if (editContactNote.trim()) prevMeta.supportContact = editContactNote.trim()
    else delete prevMeta.supportContact
    if (editStatusNote.trim()) prevMeta.statusNote = editStatusNote.trim()
    else delete prevMeta.statusNote

    setBusy('profile')
    try {
      await api('/api/admin/user/update', {
        method: 'POST',
        body: JSON.stringify({
          id: user.id,
          name: cleanName,
          displayName: editDisplay.trim() || null,
          tags,
          adminMeta: Object.keys(prevMeta).length ? prevMeta : null,
        }),
      })
      toast(adminT('Profile updated'))
      setEditing(false)
      onChanged?.()
    } catch (error) {
      toast(error?.message || adminT('Could not update profile'))
    } finally { setBusy('') }
  }

  const addNote = async () => {
    const note = draft.trim()
    if (!note || busy) return
    setBusy('note')
    try {
      const result = await api('/api/admin/user/note', { method: 'POST', body: JSON.stringify({ id: user.id, note }) })
      setNotes(result.notes || [])
      setDraft('')
      toast(adminT('Note saved'))
      onChanged?.()
    } catch (error) {
      toast(error?.message || adminT('Could not save the note'))
    } finally { setBusy('') }
  }

  const removeNote = note => confirmSheet({
    title: adminT('Delete this note?'),
    message: adminT('The note is removed for every admin. The audit log keeps that it was deleted.'),
    confirmText: adminT('Delete note'),
    danger: true,
    onConfirm: () => api('/api/admin/user/note/delete', { method: 'POST', body: JSON.stringify({ id: user.id, noteId: note.id }) })
      .then(result => { setNotes(result.notes || []); toast(adminT('Note deleted')); onChanged?.() })
      .catch(error => toast(error?.message || adminT('Could not delete the note'))),
  })

  const forceRevokeSessions = () => confirmSheet({
    title: adminT('Sign {0} out everywhere?', user.name),
    message: adminT('Every browser, paired phone, watch and API token stops working now. Passkeys and the password stay, so they can sign straight back in.'),
    confirmText: adminT('Revoke sessions'),
    danger: true,
    onConfirm: () => api('/api/admin/auth/revoke-sessions', { method: 'POST', body: JSON.stringify({ userId: user.id }) })
      .then(() => { toast(adminT('Sessions revoked')); onChanged?.() })
      .catch(error => toast(error?.message || adminT('Could not revoke sessions'))),
  })

  const currentTags = Array.isArray(user.adminTags) ? user.adminTags : []

  return <div className="adm-user-meta">
    <section>
      <h4><Icon name="bell" /> {adminT('Account & contact verification')}</h4>
      <div className="adm-user-meta-row">
        <span>{adminT('Registered')}</span>
        <span className="adm-user-meta-value">{user.created ? when(user.created) : '–'}</span>
      </div>
      <div className="adm-user-meta-row">
        <span>{adminT('Last login')}</span>
        <span className="adm-user-meta-value">
          {user.lastLoginAt ? when(user.lastLoginAt) : adminT('never')}
          {user.lastLoginMethod && <span className="adm-pill acc">{user.lastLoginMethod}</span>}
        </span>
      </div>
      <div className="adm-user-meta-row">
        <span>{adminT('Account status')}</span>
        <span className="adm-user-meta-value">
          <span className={'adm-pill ' + (user.disabled ? 'bad' : 'ok')}>{user.disabled ? adminT('disabled') : adminT('active')}</span>
        </span>
      </div>
      <div className="adm-user-meta-row">
        <span>{adminT('E-mail')}</span>
        <span className="adm-user-meta-value">
          {contacts.email ? <>{contacts.email} <span className={'adm-pill ' + (contacts.emailVerified ? 'ok' : 'warn')}>{contacts.emailVerified ? adminT('verified') : adminT('unverified')}</span></> : <span className="adm-pill">{adminT('missing')}</span>}
        </span>
      </div>
      <div className="adm-user-meta-row">
        <span>{adminT('Mobile')}</span>
        <span className="adm-user-meta-value">
          {contacts.phone ? <>{contacts.phone} <span className={'adm-pill ' + (contacts.phoneVerified ? 'ok' : 'warn')}>{contacts.phoneVerified ? adminT('verified') : adminT('unverified')}</span></> : <span className="adm-pill">{adminT('missing')}</span>}
        </span>
      </div>
      <div className="adm-hint">{adminT('Verification happens in the member’s own app with a one-time code, or via Contact Verification exception policy.')}</div>
    </section>

    <section>
      <h4><Icon name="lock" /> {adminT('Login methods & passkeys')}</h4>
      <div className="adm-user-meta-row">
        <span>{adminT('Active methods')}</span>
        <span className="adm-user-meta-value">
          {methodList.length > 0
            ? methodList.map(m => <span key={m} className="adm-pill acc">{m}</span>)
            : <span className="adm-pill">{adminT('none recorded')}</span>}
        </span>
      </div>
      <div className="adm-user-meta-row"><span>{adminT('Passkeys')}</span><b>{auth.passkeys ?? passkeys.length}</b></div>
      <div className="adm-user-meta-row"><span>{adminT('Password')}</span><b>{auth.password === null || auth.password === undefined ? adminT('not offered') : auth.password ? adminT('set') : adminT('not set')}</b></div>
      <div className="adm-user-meta-row"><span>{adminT('Push devices')}</span><b>{auth.push ?? 0}</b></div>
      <div className="adm-user-meta-row"><span>{adminT('API tokens')}</span><b>{auth.tokens ?? 0}</b></div>

      {passkeys.length > 0 && (
        <div className="adm-meta-list" style={{ marginTop: 8 }}>
          {passkeys.map((pk, idx) => (
            <div className="adm-meta-row" key={pk.id || idx}>
              <div className="grow">
                <b>{pk.name || adminT('Passkey {0}', idx + 1)}</b>
                <small>
                  {pk.created ? `${adminT('Added')}: ${when(pk.created)}` : ''}
                  {pk.lastUsed ? `${pk.created ? ' · ' : ''}${adminT('Last used')}: ${when(pk.lastUsed)}` : ''}
                </small>
              </div>
              {Array.isArray(pk.transports) && pk.transports.length > 0 && (
                <span className="adm-pill">{pk.transports.join(', ')}</span>
              )}
            </div>
          ))}
        </div>
      )}

      {loginHistory.length > 0 && (
        <div className="adm-meta-list" style={{ marginTop: 8 }}>
          <div className="adm-group-t">{adminT('Recent auth activity')}</div>
          {loginHistory.slice(0, 6).map(ev => (
            <div className="adm-meta-row" key={ev.id}>
              <div className="grow">
                <b>{ev.ev}</b>
                {ev.msg && <small>{ev.msg}</small>}
              </div>
              <span className={'adm-pill ' + (ev.ok ? 'ok' : 'bad')}>{when(ev.ts)}</span>
            </div>
          ))}
        </div>
      )}

      <div className="adm-actions">
        <Button size="sm" icon="shield" onClick={forceRevokeSessions} disabled={!!busy}>{adminT('Revoke sessions')}</Button>
      </div>
      <div className="adm-hint">{adminT('Passwords, passkey public keys and token values are never shown here, not even to the owner.')}</div>
    </section>

    <section>
      <h4><Icon name="crown" /> {adminT('Subscriptions & payments')}</h4>
      {subscriptions.length > 0 ? (
        <div className="adm-meta-list">
          {subscriptions.slice(0, 8).map(sub => (
            <div className="adm-meta-row" key={sub.id}>
              <div className="grow">
                <b>{sub.planName || sub.planId || sub.kind}</b>
                <small>{adminT('Started')}: {when(sub.startedAt || sub.createdAt)} · {adminT('Expires')}: {when(sub.expiresAt)}</small>
              </div>
              <span className={'adm-pill ' + (sub.status === 'active' ? 'ok' : sub.status === 'expired' ? 'bad' : 'warn')}>
                {sub.status || sub.kind}
              </span>
            </div>
          ))}
        </div>
      ) : <div className="adm-hint">{adminT('No subscription records yet.')}</div>}

      {payments.length > 0 ? (
        <div className="adm-meta-list">
          <div className="adm-group-t">{adminT('Payment history')}</div>
          {payments.slice(0, 8).map(pay => (
            <div className="adm-meta-row" key={pay.id}>
              <div className="grow">
                <b>{pay.planName || pay.planId || pay.id}</b>
                <small>{pay.method || adminT('manual')} · {when(pay.createdAt)}</small>
              </div>
              <span className={'adm-pill ' + (pay.status === 'paid' || pay.status === 'succeeded' ? 'ok' : pay.status === 'failed' ? 'bad' : 'warn')}>
                {fmtMoney(pay.amountMinor, pay.currency)} · {pay.status || adminT('pending')}
              </span>
            </div>
          ))}
        </div>
      ) : <div className="adm-hint">{adminT('No payment transactions recorded.')}</div>}
    </section>

    <section>
      <h4><Icon name="dumbbell" /> {adminT('Training summary')}</h4>
      <div className="adm-user-meta-row"><span>{adminT('Workouts logged')}</span><b>{counts.workouts ?? 0}</b></div>
      <div className="adm-user-meta-row"><span>{adminT('Saved routines')}</span><b>{counts.routines ?? 0}</b></div>
      <div className="adm-user-meta-row"><span>{adminT('Weigh-ins & measurements')}</span><b>{(counts.bodyweight ?? 0) + (counts.measurements ?? 0)}</b></div>
    </section>

    <section>
      <div className="row between" style={{ gap: 8 }}>
        <h4 style={{ margin: 0 }}><Icon name="pencil" /> {adminT('Profile & tags')}</h4>
        {!user.admin && (
          <Button size="sm" onClick={() => setEditing(v => !v)}>
            {editing ? adminT('Cancel') : adminT('Edit profile')}
          </Button>
        )}
      </div>
      {currentTags.length > 0 && (
        <div className="adm-tag-list">
          {currentTags.map(tag => <span key={tag} className="adm-tag">{tag}</span>)}
        </div>
      )}
      {user.displayName && <div className="adm-user-meta-row"><span>{adminT('Display name')}</span><b>{user.displayName}</b></div>}
      {user.adminMeta?.supportContact && <div className="adm-user-meta-row"><span>{adminT('Support contact ref')}</span><b>{user.adminMeta.supportContact}</b></div>}
      {user.adminMeta?.statusNote && <div className="adm-user-meta-row"><span>{adminT('Status note')}</span><b>{user.adminMeta.statusNote}</b></div>}

      {editing && !user.admin && (
        <form onSubmit={saveProfile} style={{ marginTop: 10 }}>
          <div className="adm-editor-grid">
            <label className="adm-field">
              <span>{adminT('Username')}</span>
              <input className="field" maxLength={40} value={editName} onChange={e => setEditName(e.target.value)} />
            </label>
            <label className="adm-field">
              <span>{adminT('Display name')}</span>
              <input className="field" maxLength={60} value={editDisplay} onChange={e => setEditDisplay(e.target.value)} />
            </label>
            <label className="adm-field">
              <span>{adminT('Tags (comma separated)')}</span>
              <input className="field" maxLength={200} placeholder={adminT('vip, beta, coaching')} value={editTags} onChange={e => setEditTags(e.target.value)} />
            </label>
            <label className="adm-field">
              <span>{adminT('Support contact ref')}</span>
              <input className="field" maxLength={200} value={editContactNote} onChange={e => setEditContactNote(e.target.value)} />
            </label>
          </div>
          <label className="adm-field">
            <span>{adminT('Operator status note')}</span>
            <input className="field" maxLength={200} value={editStatusNote} onChange={e => setEditStatusNote(e.target.value)} />
          </label>
          <div className="adm-actions">
            <Button type="submit" size="sm" variant="primary" disabled={!!busy}>
              {busy === 'profile' ? adminT('Saving…') : adminT('Save profile')}
            </Button>
          </div>
        </form>
      )}
    </section>

    <section>
      <h4><Icon name="clipboard" /> {adminT('Admin notes')} {notes.length > 0 && <span className="adm-pill">{notes.length}</span>}</h4>
      <div className="adm-hint">{adminT('Support context for the next admin. Notes stay on this server and are never sent to the member.')}</div>
      {notes.length > 0 && <div className="adm-note-list">
        {notes.slice().reverse().map(note => <div className="adm-note" key={note.id}>
          <div className="grow"><div>{note.text}</div><small>{note.by} · {when(note.at)}</small></div>
          <button type="button" className="iconbtn" aria-label={adminT('Delete note')} onClick={() => removeNote(note)}><Icon name="trash" /></button>
        </div>)}
      </div>}
      <textarea className="field adm-note-input" rows={3} maxLength={1000} value={draft}
        placeholder={adminT('What should the next admin know?')}
        onChange={event => setDraft(event.target.value)} />
      <div className="adm-actions">
        <Button size="sm" variant="primary" onClick={addNote} disabled={!draft.trim() || !!busy}>{busy === 'note' ? adminT('Saving…') : adminT('Add note')}</Button>
      </div>
    </section>
  </div>
}
