import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api, webauthnOK, createPasskey, passkeyError } from '../lib/api.js'
import { fmtDate, fmtNum, fmtVol, fmtDur } from '../lib/format.js'
import { auditCat, auditLine, fmtWhen } from '../lib/audit.js'
import { workoutVolume, setsDone } from '../lib/history.js'
import { pathBefore } from '../lib/nav.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { BrandMark } from '../components/BrandLogo.jsx'
import { Button } from '../components/ui.jsx'
import { dateLocale, useLang } from '../lib/i18n.js'
import { adminT } from '../lib/admin-i18n.js'
import { oidcOn } from '../lib/oidc.js'
import { libraryOf } from '../lib/shared-api.js'
import AdminCoach from './AdminCoach.jsx'
import AdminCommunity from './AdminCommunity.jsx'
import AdminNotifications from './AdminNotifications.jsx'
import AdminAnalytics from './AdminAnalytics.jsx'
import AdminOverview from './AdminOverview.jsx'
import AdminUsers from './AdminUsers.jsx'
import AdminUserMeta from './AdminUserMeta.jsx'
import AdminAuthPanel from './AdminAuthPanel.jsx'
import AdminContactsPanel from './AdminContactsPanel.jsx'
import AdminSubscriptionsPanel from './AdminSubscriptionsPanel.jsx'
import AdminCampaignsPanel from './AdminCampaignsPanel.jsx'
import AdminPaymentsPanel from './AdminPaymentsPanel.jsx'
import AdminExercisesPanel from './AdminExercisesPanel.jsx'
import AdminWorkoutsPanel from './AdminWorkoutsPanel.jsx'
import AdminSettingsPanel from './AdminSettingsPanel.jsx'
import AdminRolesPanel from './AdminRolesPanel.jsx'
import AdminSecurityPanel from './AdminSecurityPanel.jsx'
import AdminBackupsPanel from './AdminBackupsPanel.jsx'
import AdminOidc from '../components/AdminOidc.jsx'
import '../admin.css'

// Admin-only operator dashboard (separate standalone admin auth or owner passkey; guarded again server-side).

const rel = ts => {
  if (!ts) return adminT('never')
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return adminT('just now')
  if (s < 3600) return adminT('{0} min ago', Math.floor(s / 60))
  if (s < 86400) return adminT('{0} h ago', Math.floor(s / 3600))
  return adminT('{0} d ago', Math.floor(s / 86400))
}
const fmtBytes = b => (b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB')
const dur = ms => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? adminT('{0} min', m) : adminT('{0} h {1} min', Math.floor(m / 60), m % 60) }

function roleLabel(role) {
  if (role === 'super_admin') return adminT('Super Admin')
  if (role === 'subscription_manager') return adminT('Subscription Manager')
  if (role === 'support_manager') return adminT('Support Manager')
  if (role === 'content_manager') return adminT('Content Manager')
  if (role === 'finance_manager') return adminT('Finance Manager')
  return adminT('Admin')
}

// The one time the reset code is visible. Locked, so a tap beside the sheet cannot lose it
// before it has been copied or written down.
function ResetCodeSheet({ name, email, code, expires, close }) {
  useLang()
  const toast = useUI(s => s.toast)
  const copy = () => { navigator.clipboard?.writeText(code).catch(() => {}); toast(adminT('Copied')) }
  return <>
    <h3>{adminT('Reset code for {0}', name)}</h3>
    <div className="adm-lead">{adminT('Give them this code. They choose “Sign in with password” → “Have a reset code from your admin?”, enter their name')}{' '}<b>{name}</b>{email && <> ({adminT('or their')} {adminT('sign-in e-mail')} <b>{email}</b>)</>}, {adminT('the code and a new password. It works once, until {0}, and will not be shown again.', new Date(expires).toLocaleString(dateLocale()))}</div>
    <button className="adm-code" style={{ fontSize: 'var(--fs-title2)', width: '100%', padding: '14px 0' }} onClick={copy} aria-label={adminT('copy code')}>{code}</button>
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={close}>{adminT('Done')}</Button>
  </>
}

// The one time a recovery code (#584) is visible. Locked like the reset code's sheet.
function RecoveryCodeSheet({ name, code, expires, close }) {
  useLang()
  const toast = useUI(s => s.toast)
  const copy = () => { navigator.clipboard?.writeText(code).catch(() => {}); toast(adminT('Copied')) }
  return <>
    <h3>{adminT("Recovery code for {0}", name)}</h3>
    <div className="adm-lead">{adminT("Give them this code. On the sign-in screen they tap “Lost access?” → “I have a code” (or “Use a code from your other device”) and enter it; the device they use gets a new passkey for")}{' '}<b>{name}</b>{' '}{adminT("and is signed in. In the phone app they do this in a browser first, then pair the app again. It works once, until")}{' '}{new Date(expires).toLocaleString(dateLocale())}{adminT(", and will not be shown again.")}</div>
    <button className="adm-code" style={{ fontSize: 'var(--fs-title2)', width: '100%', padding: '14px 0' }} onClick={copy} aria-label={adminT('copy code')}>{code}</button>
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={close}>{adminT('Done')}</Button>
  </>
}

function UserDetail({ id, viewerOwner, viewerId = null, standalone = false, onChanged, close }) {
  const storeUser = useStore(s => s.user)
  const selfId = viewerId ?? storeUser?.id
  useLang()
  const [d, setD] = useState(null)
  const [reloadSeq, setReloadSeq] = useState(0)
  const toast = useUI(s => s.toast)
  const openSheet = useUI(s => s.openSheet)
  useEffect(() => {
    api('/api/admin/user?id=' + encodeURIComponent(id))
      .then(setD)
      .catch(e => toast(e.message))
  }, [id, reloadSeq])
  if (!d) return <div className="muted small">{adminT('Loading…')}</div>
  const u = d.user
  // The document comes straight off the user's state file. PUT /api/data drops null and
  // shapeless entries now, but a file written before it did still answers with them, and this
  // sheet renders outside the route's ErrorBoundary: one throw here blanked the whole app and
  // left exactly this account un-disableable. setsDone/workoutVolume walk entries and sets, so
  // an entry that lacks either has nothing to show and is skipped rather than drawn.
  const workouts = (d.workouts || []).filter(w => w && Array.isArray(w.entries) && w.entries.every(e => e && Array.isArray(e.sets)))
  // Without ADMIN_DATA_VIEW the server sends counts only (data_view false): no history to list or download.
  const view = d.data_view !== false
  const n = d.counts || { workouts: workouts.length, bodyweight: (d.bodyweight || []).length, measurements: (d.measurements || []).length, routines: (d.routines || []).length }
  // Their whole record as the admin API already returns it — the export the delete sheet offers.
  const exportUser = () => {
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `gymon-${u.name.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase()}-${u.id}.json`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const doDelete = () => api('/api/admin/user/delete/prepare', { method: 'POST', body: JSON.stringify({ id: u.id }) })
    .then(({ confirmationToken }) => api('/api/admin/user/delete', {
      method: 'POST', body: JSON.stringify({ id: u.id, confirmationToken }),
    }))
    .then(() => { toast(adminT('Account deleted')); onChanged(); close() })
    .catch(e => toast(e.message))
  const setDisabled = disabled => {
    api('/api/admin/user/disable', { method: 'POST', body: JSON.stringify({ id: u.id, disabled }) })
      .then(() => { toast(adminT(disabled ? 'User disabled' : 'User enabled')); onChanged(); close() })
      .catch(e => toast(e.message))
  }
  // One owner, any number of admins: only the owner appoints, removes or hands the role on.
  const setRole = admin => api('/api/admin/user/role', { method: 'POST', body: JSON.stringify({ id: u.id, admin }) })
    .then(() => { toast(admin ? adminT("{0} is an admin now", u.name) : adminT("{0} is no longer an admin", u.name)); onChanged(); close() })
    .catch(e => toast(e.message))
  const makeOwner = () => confirmSheet({
    title: adminT("Make {0} the owner?", u.name),
    message: adminT("They get everything you can do here, including removing admins and clearing the activity log. You stay an admin, but only they can change that."),
    confirmText: adminT("Hand it over"), danger: true,
    onConfirm: () => api('/api/admin/owner', { method: 'POST', body: JSON.stringify({ id: u.id }) })
      .then(() => { toast(adminT("{0} owns this instance now", u.name)); onChanged(); close() })
      .catch(e => toast(e.message)),
  })
  // Password sign-in (#118): the server only sends `password` when the instance offers it. The
  // code comes back once, is shown once, and is never stored anywhere but as a hash.
  const pwInstance = typeof u.password === 'boolean'
  const resetPassword = () => confirmSheet({
    title: adminT('Reset {0}’s password?', u.name),
    message: adminT('You get a one-time code to hand them. Their current password stops working now and they are signed out everywhere; their passkeys keep working. They set a new password with the code under “Sign in with password”. It is shown once and is valid for 24 hours.'),
    confirmText: adminT('Create reset code'),
    danger: true,
    onConfirm: () => api('/api/admin/user/password-reset', { method: 'POST', body: JSON.stringify({ id: u.id }) })
      .then(r => { onChanged(); close(); openSheet(done => <ResetCodeSheet name={r.name} email={u.email} code={r.code} expires={r.expires} close={done} />, { locked: true }) })
      .catch(e => toast(e.message)),
  })
  // A recovery code (#584): any admin for a profile that is not an admin, the owner for an admin;
  // the owner's own comes from the server command (recover.js). Not for oneself.
  const canRecover = !u.owner && !u.disabled && u.id !== selfId && (!u.admin || viewerOwner)
  const makeRecovery = () => confirmSheet({
    title: adminT("Recovery code for {0}?", u.name),
    message: adminT("For someone who lost every way in: their devices and passkey are gone, and they have no password. You get a one-time code to hand them; the device they enter it on gets a new passkey. They are signed out everywhere now. Their passkeys and password stay. It is shown once and is valid for 24 hours."),
    confirmText: adminT("Create recovery code"),
    danger: true,
    onConfirm: () => api('/api/admin/user/recovery', { method: 'POST', body: JSON.stringify({ id: u.id }) })
      .then(r => { onChanged(); close(); openSheet(done => <RecoveryCodeSheet name={r.name} code={r.code} expires={r.expires} close={done} />, { locked: true }) })
      .catch(e => toast(e.message)),
  })
  const handleMetaChanged = () => {
    setReloadSeq(seq => seq + 1)
    onChanged()
  }
  return <>
    <h3 className="capitalize">
      {u.name}
      {u.displayName && u.displayName !== u.name && <span className="dim small" style={{ marginInlineStart: 8 }}>({u.displayName})</span>}
    </h3>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '8px 0 12px' }}>
      {u.owner ? <span className="adm-pill acc">{adminT('owner')}</span> : u.admin && <span className="adm-pill acc">{adminT('admin')}</span>}
      {u.disabled && <span className="adm-pill bad">{adminT('disabled')}</span>}
      {u.invitedBy && <span className="adm-pill">{adminT('invite')}{' '}{u.invitedBy}</span>}
      {u.password && <span className="adm-pill">{adminT('password')}</span>}
      {/* The sign-in e-mail (password instances only): shown to admins and nobody else. */}
      {u.email && <span className="adm-pill" title={adminT('sign-in e-mail')}>{u.email}</span>}
      {u.contacts?.email && <span className="adm-pill" title={adminT('contact e-mail')}>{adminT('e-mail')}{' '}{u.contacts.email}</span>}
      {u.contacts?.phone && <span className="adm-pill" title={adminT('contact phone')}>{adminT('phone')}{' '}{u.contacts.phone}</span>}
      {u.resetUntil && <span className="adm-pill acc">{adminT('reset code until')}{' '}{new Date(u.resetUntil).toLocaleString(dateLocale())}</span>}
      <span className="adm-pill">{adminT('joined')}{' '}{u.created ? fmtDate(u.created.slice(0, 10)) : '–'}</span>
      {u.recoveryUntil && <span className="adm-pill acc">{adminT('recovery code until')}{' '}{new Date(u.recoveryUntil).toLocaleString(dateLocale())}</span>}
    </div>
    <AdminUserMeta data={d} onChanged={handleMetaChanged} />
    <div className="tiles" style={{ textAlign: 'start' }}>
      <div className="tile"><div className="l">{adminT("Workouts")}</div><div className="v v-sm">{view ? workouts.length : n.workouts}</div></div>
      <div className="tile"><div className="l">{adminT("Weigh-ins")}</div><div className="v v-sm">{n.bodyweight}</div></div>
      <div className="tile"><div className="l">{adminT("Measurements")}</div><div className="v v-sm">{n.measurements}</div></div>
      <div className="tile"><div className="l">{adminT("Routines")}</div><div className="v v-sm">{n.routines}</div></div>
      <div className="tile"><div className="l">{adminT("Last sync")}</div><div className="v" style={{ fontSize: 'var(--fs-subhead)' }}>{rel(d.lastSync)}</div></div>
      {typeof d.bytes === 'number' && <div className="tile"><div className="l">{adminT("On disk")}</div><div className="v" style={{ fontSize: 'var(--fs-subhead)' }}>{fmtBytes(d.bytes)}</div></div>}
    </div>
    {d.roles && <TrainerRoles id={u.id} name={u.name} roles={d.roles} grants={d.grants} onChanged={onChanged} close={close} />}
    {!standalone && viewerOwner && !u.owner && !u.disabled && <>
      <button className="btn" style={{ margin: '12px 0 4px' }}
        onClick={() => u.admin
          ? confirmSheet({ title: adminT("Remove {0} as admin?", u.name), message: adminT("They keep their account and data, but lose this page."), confirmText: adminT("Remove admin"), danger: true, onConfirm: () => setRole(false) })
          : confirmSheet({ title: adminT("Make {0} an admin?", u.name), message: adminT("They can see everyone on this instance, disable accounts, hand out invites and set up the Coach. Only you can add or remove admins."), confirmText: adminT("Make admin"), onConfirm: () => setRole(true) })}>
        {u.admin ? adminT("Remove admin") : adminT("Make admin")}</button>
      <div className="adm-hint">{u.admin ? adminT("Admins run the instance with you. Remove the role to delete or disable their account.") : adminT("Admins help run the instance. You stay the owner.")}</div>
      {u.admin && <>
        <button className="btn" style={{ margin: '14px 0 4px' }} onClick={makeOwner}>{adminT("Make owner")}</button>
        <div className="adm-hint">{adminT("There is one owner. Handing it over makes you a regular admin.")}</div>
      </>}
    </>}
    {(!u.admin || standalone) && <>
      <button className={'btn ' + (u.disabled ? "primary" : "danger")} style={{ margin: '12px 0 4px' }}
        onClick={() => u.disabled ? setDisabled(false)
          : confirmSheet({ title: adminT('Disable {0}?', u.name), message: adminT('They are signed out everywhere and can no longer sync or log in until re-enabled. Their data stays.'), confirmText: adminT('Disable'), danger: true, onConfirm: () => setDisabled(true) })}>
        {adminT(u.disabled ? 'Enable account' : 'Disable account')}</button>
      <div className="adm-hint">{adminT(u.disabled ? 'Enabling lets them sign in and sync again.' : 'Disabling signs them out everywhere and blocks sign-in. Nothing is deleted.')}</div>
      {/* The server also snapshots DATA_DIR and requires a bound, one-use confirmation token;
          the UI's two sheets are extra clarity, not the security boundary. */}
      <button className="btn danger" style={{ margin: '14px 0 4px' }}
        onClick={() => confirmSheet({
          title: adminT("Delete {0}?", u.name),
          message: adminT("Everything goes: their workouts, weigh-ins, routines, passkeys, notifications and sharing. The server first saves a private full data-directory snapshot on this same server; it is a recovery aid, not an off-site backup. The invite code they joined with stays used. ") + (view ? adminT("Download their data first if they might want it.") : adminT("If they might want their history, ask them to export a backup first.")),
          confirmText: adminT("Continue"),
          danger: true,
          onConfirm: () => confirmSheet({
            title: adminT('Delete {0} for good?', u.name),
            message: adminT('Last chance. The server will save a private recovery snapshot first. The account cannot be restored from the Admin Portal; snapshots stay on this server until an operator removes them.'),
            confirmText: adminT('Delete account'),
            danger: true,
            onConfirm: doDelete,
          }),
        })}>{adminT("Delete account")}</button>
      {view && <button className="btn" style={{ marginBottom: 4 }} onClick={exportUser}>{adminT("Download their data")}</button>}
      <div className="adm-hint">{adminT('The live account is removed, but a private recovery snapshot remains on this server until an operator removes it.')}</div>
      <div className="adm-hint">{adminT('Snapshots stay under DATA_DIR/admin-deletion-backups/. The default limit is 10; when it is full, an operator must archive or remove an older snapshot before another account can be deleted. This does not replace an off-site backup.')}</div>
      {pwInstance && <>
        <button className="btn" style={{ margin: '14px 0 4px' }} onClick={resetPassword}>{adminT('Reset password')}</button>
        <div className="adm-hint">{u.password
          ? adminT('For a forgotten password: a one-time code lets them choose a new one. Their current password stops working at once.')
          : adminT('No password yet. A one-time code lets them set one. That’s the way back in after losing their only passkey.')}</div>
      </>}
    </>}
    {canRecover && <>
      <button className="btn" style={{ margin: '14px 0 4px' }} onClick={makeRecovery}>{adminT("Recovery code")}</button>
      <div className="adm-hint">{adminT("Lost every device and passkey? A one-time code gives a new device a passkey for this profile. Works with or without password sign-in.")}</div>
    </>}
    {u.owner && u.id !== selfId && <div className="adm-hint" style={{ marginTop: 14 }}>{adminT("A locked-out owner gets a recovery code from the server itself:")}{' '}<code>{`docker compose exec api node recover.js "${u.name}"`}</code></div>}
    {!view && <div className="adm-hint" style={{ marginTop: 14 }}>{adminT("Their training data is theirs: it is readable on disk, not in the app. For support, the numbers above are usually enough. People export their own backup in Settings, Data & backup.")}</div>}
    {view && <h4 className="sec">{adminT("Workout history")}</h4>}
    {!view ? null : workouts.length ? <div className="list" style={{ gap: 0 }}>
      {workouts.slice(0, 60).map(w => <div key={w.id} className="row between" style={{ padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
        <div><div className="small" style={{ fontWeight: 600 }}>{w.name}</div>
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{fmtDate(w.d, true)} · {fmtDur((w.end || w.start) - w.start)} · {adminT('{0} sets', setsDone(w))}{w.prs?.length ? ' · ' + adminT('{0} PR', w.prs.length) : ''}</div></div>
        <span className="small muted">{fmtVol(w.vol ?? workoutVolume(w), d.unit)}</span>
      </div>)}
    </div> : <div className="adm-empty">{adminT('No workouts logged.')}</div>}
  </>
}

// Trainers and gyms (TRAINERS=on): the roles a profile has, and the free-trainer switch.
function TrainerRoles({ id, name, roles, grants, onChanged, close }) {
  useLang()
  const toast = useUI(s => s.toast)
  const setFree = free => api('/api/admin/user/trainer', { method: 'POST', body: JSON.stringify({ id, free }) })
    .then(() => { toast(free ? adminT("{0} can train people now", name) : adminT("{0} is no longer a free trainer", name)); onChanged(); close() })
    .catch(e => toast(e.message))
  return <>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '12px 0 4px' }}>
      {roles.freeTrainer && <span className="adm-pill acc">{adminT("free trainer")}</span>}
      {roles.staff.map(s => <span key={s.gymId + s.role} className="adm-pill">{s.role === 'lead' ? adminT("gym lead") : adminT("trainer")}</span>)}
      {roles.memberOf.length > 0 && <span className="adm-pill">{adminT("member of {0} gyms", roles.memberOf.length)}</span>}
      <span className="adm-pill">{adminT("shares with")}{' '}{grants || 0}</span>
    </div>
    <button className="btn" style={{ margin: '8px 0 4px' }} onClick={() => roles.freeTrainer
      ? confirmSheet({ title: adminT("Stop {0} training freely?", name), message: adminT("Their private members are paused at once. Gym trainer roles stay."), confirmText: adminT("Stop"), danger: true, onConfirm: () => setFree(false) })
      : setFree(true)}>{roles.freeTrainer ? adminT("Remove free trainer") : adminT("Allow as free trainer")}</button>
    <div className="adm-hint">{adminT("A free trainer works without a gym, like a personal trainer. People still decide what they share.")}</div>
  </>
}

// Gyms (TRAINERS=on): create them, give the lead and trainer roles. Names and counts only: an
// admin runs the place, the members decide who sees their training.
function GymsCard({ users, tick }) {
  useLang()
  const toast = useUI(s => s.toast)
  const openSheet = useUI(s => s.openSheet)
  const [d, setD] = useState(null)
  const load = () => api('/api/admin/gyms').then(setD).catch(e => toast(e.message))
  useEffect(() => { load() }, [tick])
  const create = () => openSheet(close => <GymNewSheet close={close} done={load} />)
  const assign = (g, role) => openSheet(close => <>
    <h3>{role === 'lead' ? adminT("Add a gym lead") : adminT("Add a trainer")}{' '}{adminT("to")}{' '}{g.name}</h3>
    <div className="adm-lead">{role === 'lead'
      ? adminT("A gym lead sees the trainers and the names of members who joined, and only what each member shares with the lead row.")
      : adminT("A trainer sees only the members who connected to them, and only what each one shares.")}</div>
    <div className="list">{users.filter(u => !u.disabled && !g.staff.some(s => s.userId === u.id && s.role === role)).map(u =>
      <div key={u.id} className="item" onClick={() => api('/api/admin/gyms/staff', { method: 'POST', body: JSON.stringify({ gymId: g.id, userId: u.id, role }) })
        .then(() => { toast(adminT("{0} added", u.name)); close(); load() }).catch(e => toast(e.message))}>
        <div className="grow"><div className="tt">{u.name}</div></div><Icon name="plus" className="chev" /></div>)}</div>
  </>)
  const remove = (g, s) => confirmSheet({
    title: adminT("Remove {0}’s {1} role?", s.name, s.role === 'lead' ? adminT('gym lead') : adminT('trainer')),
    message: adminT("Whatever members shared through this role stops at once. It comes back if you give the role back."),
    confirmText: adminT("Take it away"), danger: true,
    onConfirm: () => api('/api/admin/gyms/staff', { method: 'POST', body: JSON.stringify({ gymId: g.id, userId: s.userId, role: s.role, on: false }) })
      .then(() => { toast(adminT("Role removed")); load() }).catch(e => toast(e.message)),
  })
  const toggle = g => confirmSheet({
    title: g.disabled ? adminT('Switch {0}?', g.name) : adminT('Pause {0}?', g.name),
    message: g.disabled ? adminT("Its lead and trainers see what members share again.") : adminT("Its lead and trainers see nothing until you switch it back on. Nothing is deleted."),
    confirmText: g.disabled ? adminT("Switch on") : adminT("Pause"), danger: !g.disabled,
    onConfirm: () => api('/api/admin/gyms/update', { method: 'POST', body: JSON.stringify({ id: g.id, disabled: !g.disabled }) })
      .then(load).catch(e => toast(e.message)),
  })
  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>{adminT("Gyms")}</h2>
      <Button variant="primary" size="sm" onClick={create} icon="plus">{adminT("New gym")}</Button></div>
    <div className="adm-lead">{adminT("Studios on this server, with their leads and trainers. Members connect with a trainer’s code and choose what each side sees; you never see that here.")}</div>
    {d && !d.gyms.length && <div className="adm-empty">{adminT("No gyms yet. A gym gives trainers a home and members a gym lead.")}</div>}
    {(d?.gyms || []).map(g => <div key={g.id} style={{ padding: '10px 0', borderBottom: 'var(--hair) solid var(--sep)', opacity: g.disabled ? 0.6 : 1 }}>
      <div className="row between"><div className="small" style={{ fontWeight: 600 }}>{g.name} {g.disabled && <span className="adm-pill bad">{adminT("paused")}</span>}</div>
        <span className="small muted">{g.counts.members}{' '}{adminT("members")}</span></div>
      {g.contact && <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{g.contact}</div>}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
        {g.staff.map(s => <button key={s.userId + s.role} className="adm-pill" onClick={() => remove(g, s)} aria-label={adminT("remove {0}", s.name)}>{s.name} · {s.role === 'lead' ? adminT("lead") : adminT("trainer")} ✕</button>)}
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className="btn xs" onClick={() => assign(g, 'lead')}>{adminT("Add lead")}</button>
        <button className="btn xs" onClick={() => assign(g, 'trainer')}>{adminT("Add trainer")}</button>
        <button className="btn xs" onClick={() => toggle(g)}>{g.disabled ? adminT("Switch on") : adminT("Pause")}</button>
      </div>
    </div>)}
    {d?.freeTrainers?.length > 0 && <div className="adm-hint" style={{ marginTop: 10 }}>{adminT("Free trainers:")}{' '}{d.freeTrainers.map(f => f.name).join(', ')}</div>}
  </div>
}

function GymNewSheet({ close, done }) {
  useLang()
  const toast = useUI(s => s.toast)
  const [name, setName] = useState('')
  const [contact, setContact] = useState('')
  const save = () => api('/api/admin/gyms/new', { method: 'POST', body: JSON.stringify({ name, contact }) })
    .then(() => { toast(adminT("{0} created", name.trim())); close(); done() }).catch(e => toast(e.message))
  return <>
    <h3>{adminT("New gym")}</h3>
    <div className="adm-lead">{adminT("Members see the name and the contact on the screen where they agree to share, so put who is responsible for their data and how to reach them.")}</div>
    <input className="field" placeholder={adminT("Name, e.g. FitBox Bülach")} value={name} maxLength={60} onChange={e => setName(e.target.value)} aria-label={adminT("gym name")} />
    <div style={{ height: 8 }} />
    <input className="field" placeholder={adminT("Responsible, e.g. FitBox GmbH, privacy@fitbox.ch")} value={contact} maxLength={200} onChange={e => setContact(e.target.value)} aria-label={adminT("data protection contact")} />
    <div style={{ height: 12 }} />
    <Button variant="primary" disabled={!name.trim()} onClick={save}>{adminT("Create gym")}</Button>
  </>
}

function InvitesCard({ invites, reload, inviteOnly }) {
  useLang()
  const toast = useUI(s => s.toast)
  const gen = () => api('/api/admin/invites/new', { method: 'POST', body: '{}' })
    .then(({ invite }) => { navigator.clipboard?.writeText(invite.code).catch(() => {}); toast(adminT('Code {0} created & copied', invite.code)); reload() })
    .catch(e => toast(e.message))
  const revoke = code => confirmSheet({
    title: adminT('Revoke code {0}?', code), message: adminT('Anyone who has it can no longer use it. People who already signed up with it are not affected.'),
    confirmText: adminT('Revoke'), danger: true,
    onConfirm: () => api('/api/admin/invites/revoke', { method: 'POST', body: JSON.stringify({ code }) })
      .then(() => { toast(adminT('Code revoked')); reload() }).catch(e => toast(e.message))
  })
  const copy = code => { navigator.clipboard?.writeText(code).catch(() => {}); toast(adminT('Copied {0}', code)) }
  const open = (invites || []).filter(i => !i.usedBy)
  const used = (invites || []).filter(i => i.usedBy)
  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>{adminT('Invite codes')}</h2>
      <Button variant="primary" size="sm" onClick={gen} icon="plus">{adminT('New code')}</Button></div>
    <div className="adm-lead">
      {inviteOnly
        ? adminT('Sign-up is invite-only: someone needs one of these codes to create a profile. Each code works once.')
        : adminT('Sign-up is open, so codes are optional here. They only record who invited whom.')}
    </div>
    {open.length ? <>
      <div className="adm-group-t">{adminT('Unused · tap to copy')}</div>
      {open.map(i => <div key={i.code} className="row between" style={{ padding: '6px 0', borderBottom: 'var(--hair) solid var(--sep)' }}>
        <button className="adm-code" onClick={() => copy(i.code)} aria-label={adminT('copy {0}', i.code)}>{i.code}</button>
        <div className="row" style={{ gap: 4 }}>
          <button className="iconbtn adm-iconbtn" onClick={() => copy(i.code)} aria-label={adminT('copy')}><Icon name="copy" /></button>
          <button className="iconbtn adm-iconbtn" style={{ color: 'var(--red)' }} onClick={() => revoke(i.code)} aria-label={adminT('revoke')}><Icon name="trash" /></button>
        </div>
      </div>)}
    </> : null}
    {used.length ? <>
      <div className="adm-group-t" style={{ marginTop: open.length ? 12 : 0 }}>{adminT('Already used')}</div>
      {used.map(i => <div key={i.code} className="row between dim" style={{ padding: '6px 0', fontSize: 'var(--fs-footnote)' }}>
        <span style={{ fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', letterSpacing: '.06em' }}>{i.code}</span><span>→ {i.usedByName || adminT('used')}</span>
      </div>)}
    </> : null}
    {!open.length && !used.length && <div className="adm-empty">{adminT('No codes yet. "New code" makes one and copies it to your clipboard.')}</div>}
  </div>
}

function AuditCard({ tick, owner }) {
  useLang()
  const toast = useUI(s => s.toast)
  const [meta, setMeta] = useState(null)
  const [rows, setRows] = useState([])
  const [cat, setCat] = useState('')

  const load = (c, before) => api('/api/admin/audit?limit=50&cat=' + c + (before ? '&before=' + before : ''))
    .then(r => { setMeta(r); setRows(x => (before ? x.concat(r.events) : r.events)) })
    .catch(e => toast(e.message))
  const pick = c => { setCat(c); setRows([]); setMeta(null); load(c) }
  useEffect(() => { load(cat) }, [tick])

  const clear = () => confirmSheet({
    title: adminT('Clear the activity log?'),
    message: adminT('Every recorded event is deleted. The clear itself is logged, so the gap stays visible.'),
    confirmText: adminT('Clear'), danger: true,
    onConfirm: () => api('/api/admin/audit/clear', { method: 'POST', body: '{}' })
      .then(() => { toast(adminT('Activity log cleared')); pick(cat) }).catch(e => toast(e.message))
  })

  if (meta && !meta.enabled) return null

  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>{adminT('Activity log')}</h2>
      {owner && <button className="iconbtn adm-iconbtn" style={{ color: 'var(--red)' }} onClick={clear} aria-label={adminT('clear log')}><Icon name="trash" /></button>}</div>
    <div className="adm-lead">
      {adminT('Who signed in, what failed, and what an admin changed.')}
      {meta ? ' ' + adminT('{0} events', fmtNum(meta.total))
        + (meta.retention.days ? ', ' + adminT('kept for {0} days', meta.retention.days) : '')
        + (meta.ip_mode === 'off' ? ', ' + adminT('without IP addresses') : '') + '.' : ''}
    </div>
    <div className="chips" style={{ marginBottom: 10 }}>
        {[['', adminT('All')], ['auth', adminT('Sign-ins')], ['admin', adminT('Admin')], ['fail', adminT('Failed')]].map(([v, l]) =>
        <button key={v} className={'chip' + (cat === v ? " on" : '')} onClick={() => pick(v)}>{l}</button>)}
    </div>
    {rows.map(e => {
      const line = auditLine(e)
      return <div key={e.id} className="row between" style={{ padding: '8px 2px', borderBottom: 'var(--hair) solid var(--sep)' }}>
        <div className="grow">
          <div className="small" style={{ fontWeight: 600 }}>{line.title}
            {!e.ok && <span className="adm-pill bad" style={{ marginInlineStart: 6 }}>{adminT('failed')}</span>}
            {auditCat(e.ev) === 'admin' && <span className="adm-pill acc" style={{ marginInlineStart: 6 }}>{adminT('admin')}</span>}</div>
          {line.sub && <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{line.sub}</div>}
        </div>
        <span className="small muted" style={{ flex: 'none', marginInlineStart: 8 }}>{fmtWhen(e.ts, meta?.now)}</span>
      </div>
    })}
    {meta && !rows.length && <div className="adm-empty">{adminT('Nothing logged yet.')}</div>}
    {meta?.nextBefore && <div style={{ marginTop: 10 }}>
      <Button size="sm" onClick={() => load(cat, meta.nextBefore)}>{adminT('Show more')}</Button></div>}
  </div>
}

function AdminSecuritySheet({ admin, onAdminChange, close }) {
  const toast = useUI(s => s.toast)
  const [pkState, setPkState] = useState(null)
  const [pkErr, setPkErr] = useState('')
  const [pkLabel, setPkLabel] = useState('')
  const [pkBusy, setPkBusy] = useState(false)
  const [removingId, setRemovingId] = useState('')
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const loadPasskeys = () => api('/api/admin/auth/passkeys')
    .then(d => { setPkState(d); setPkErr('') })
    .catch(ex => setPkErr(ex.message || adminT('Could not load passkeys')))

  useEffect(() => { loadPasskeys() }, [])

  const hasPw = pkState ? !!pkState.hasPassword : admin?.hasPassword !== false
  const canPasskey = webauthnOK()
  const maxPk = pkState?.maxPasskeys || 20

  const addPasskey = async () => {
    setPkErr('')
    setPkBusy(true)
    try {
      const { cid, options } = await api('/api/admin/auth/passkeys/options', { method: 'POST', body: '{}' })
      const credential = await createPasskey(options)
      const r = await api('/api/admin/auth/passkeys/verify', {
        method: 'POST',
        body: JSON.stringify({ cid, credential, name: pkLabel.trim() }),
      })
      setPkState(r)
      setPkLabel('')
      if (r.admin) onAdminChange?.(r.admin)
      toast(adminT('Admin passkey added'))
    } catch (ex) {
      if (ex?.name === 'NotAllowedError') {
        setPkErr(adminT('Could not add passkey'))
      } else {
        setPkErr((passkeyError ? passkeyError(ex, adminT('Could not add passkey')) : ex?.message) || adminT('Could not add passkey'))
      }
    } finally {
      setPkBusy(false)
    }
  }

  const removePasskey = async id => {
    setPkErr('')
    setRemovingId(id)
    try {
      const r = await api('/api/admin/auth/passkeys?id=' + encodeURIComponent(id), { method: 'DELETE' })
      setPkState(r)
      if (r.admin) onAdminChange?.(r.admin)
      toast(adminT('Admin passkey removed'))
    } catch (ex) {
      setPkErr(ex.message || adminT('Could not remove passkey'))
    } finally {
      setRemovingId('')
    }
  }

  const submit = async e => {
    e.preventDefault()
    setErr('')
    if (hasPw && !cur) { setErr(adminT('Enter your current and new passwords.')); return }
    if (!next) { setErr(hasPw ? adminT('Enter your current and new passwords.') : adminT('Enter a new password.')); return }
    if (next !== confirm) { setErr(adminT('New passwords do not match.')); return }
    setBusy(true)
    try {
      const r = await api('/api/admin/auth/password', {
        method: 'POST',
        body: JSON.stringify({ ...(hasPw ? { currentPassword: cur } : {}), newPassword: next }),
      })
      if (r.admin) onAdminChange?.(r.admin)
      setCur(''); setNext(''); setConfirm('')
      await loadPasskeys()
      toast(adminT('Admin password updated'))
      close()
    } catch (ex) {
      setErr(ex.message || adminT('Could not update password'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>{adminT('Admin security')}</h3>

      <div style={{ marginBottom: 16 }}>
        <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>{adminT('Admin passkeys')}</div>
        <div className="adm-lead" style={{ marginBottom: 10 }}>
          {adminT('Use passkeys for fast sign-in to the standalone Admin Portal.')}
        </div>
        {pkState && pkState.passkeys.length > 0 && (
          <div className="list" style={{ marginBottom: 10 }}>
            {pkState.passkeys.map((p, i) => (
              <div key={p.id} className="item" style={{ cursor: 'default' }}>
                <div className="grow">
                  <div className="tt">{p.name || adminT('Passkey {0}', i + 1)}</div>
                  <div className="ss">
                    {p.lastUsed
                      ? adminT('Last used {0}', new Date(p.lastUsed).toLocaleDateString(dateLocale()))
                      : p.created
                        ? adminT('Added {0}', new Date(p.created).toLocaleDateString(dateLocale()))
                        : ''}
                  </div>
                </div>
                {!pkState.lastWayIn && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!removingId}
                    onClick={() => removePasskey(p.id)}
                  >
                    {removingId === p.id ? adminT('Removing…') : adminT('Remove')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {pkState && pkState.passkeys.length === 0 && (
          <div className="dim small" style={{ marginBottom: 10 }}>{adminT('No passkeys registered yet.')}</div>
        )}
        {pkState && pkState.passkeys.length > 0 && pkState.lastWayIn && (
          <div className="dim small" style={{ marginBottom: 10 }}>{adminT('Cannot remove your only sign-in method.')}</div>
        )}
        {canPasskey && (
          <>
            <input
              className="field"
              maxLength={40}
              placeholder={adminT('Passkey label (optional, e.g. MacBook)')}
              value={pkLabel}
              onChange={e => setPkLabel(e.target.value)}
            />
            <div style={{ height: 8 }} />
            <Button
              type="button"
              variant="primary"
              icon="plus"
              disabled={pkBusy || (pkState && pkState.passkeys.length >= maxPk)}
              onClick={addPasskey}
            >
              {pkBusy ? adminT('Adding passkey…') : adminT('Add admin passkey')}
            </Button>
          </>
        )}
        {pkErr && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 8 }}>{pkErr}</div>}
      </div>

      <form onSubmit={submit} style={{ borderTop: 'var(--hair) solid var(--sep)', paddingTop: 14 }}>
        <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
          {hasPw ? adminT('Change admin password') : adminT('Set admin password')}
        </div>
        <div className="adm-lead" style={{ marginBottom: 10 }}>
          {hasPw
            ? adminT('Updates the standalone administrator portal password (at least 10 characters).')
            : adminT('Add a backup password for signing in to the standalone Admin Portal (at least 10 characters).')}
        </div>
        {hasPw && <>
          <input
            className="field"
            type="password"
            autoComplete="current-password"
            maxLength={256}
            placeholder={adminT('Current password')}
            value={cur}
            onChange={e => setCur(e.target.value)}
          />
          <div style={{ height: 8 }} />
        </>}
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          maxLength={256}
          placeholder={adminT('New password (at least 10 characters)')}
          value={next}
          onChange={e => setNext(e.target.value)}
        />
        <div style={{ height: 8 }} />
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          maxLength={256}
          placeholder={adminT('Confirm new password')}
          value={confirm}
          onChange={e => setConfirm(e.target.value)}
        />
        {err && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 8 }}>{err}</div>}
        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          <Button type="submit" variant={hasPw ? 'primary' : 'secondary'} disabled={busy}>
            {busy ? adminT('Saving…') : hasPw ? adminT('Update password') : adminT('Save password')}
          </Button>
          <Button type="button" onClick={close}>{adminT('Done')}</Button>
        </div>
      </form>
    </div>
  )
}

const ADMIN_MODULE_IDS = new Set([
  'overview', 'users', 'contacts', 'portal', 'auth',
  'notifications', 'campaigns', 'subscriptions', 'payments',
  'modules', 'exercises', 'workouts',
  'analytics', 'settings',
  'audit', 'roles', 'security', 'backups',
])

function moduleFromHash() {
  if (typeof window === 'undefined') return null
  const slug = String(window.location.hash || '').replace(/^#\/?/, '').split('?')[0].trim()
  return ADMIN_MODULE_IDS.has(slug) ? slug : null
}

function MenuGlyph() {
  return (
    <svg className="adm-menu-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <path d="M4 7h16" />
      <path d="M4 12h11" />
      <path d="M4 17h14" />
    </svg>
  )
}

export default function Admin({ admin = null, currentAdmin = null, onLogout = null, onAdminChange = null } = {}) {
  useLang()
  const nav = useNavigate()
  const toCoach = useLocation().state?.section === 'coach'
  const coachRef = useRef(null)
  const drawerTouchY = useRef(null)
  const standaloneSeed = !!(currentAdmin || admin)
  const [activeModule, setActiveModule] = useState(() => (toCoach ? 'modules' : (standaloneSeed && moduleFromHash()) || 'overview'))
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [navQuery, setNavQuery] = useState('')
  const [cmdOpen, setCmdOpen] = useState(false)
  const [cmdQuery, setCmdQuery] = useState('')
  const [addonScreen, setAddonScreen] = useState('coach')

  useEffect(() => {
    if (!toCoach) return
    setActiveModule('modules')
    const tm = setTimeout(() => coachRef.current?.scrollIntoView({ block: 'start' }), 60)
    return () => clearTimeout(tm)
  }, [toCoach])

  useEffect(() => {
    if (!standaloneSeed) return
    const onHash = () => {
      const m = moduleFromHash()
      if (m) setActiveModule(m)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [standaloneSeed])

  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') {
        if (cmdOpen) { setCmdOpen(false); return }
        if (drawerOpen) setDrawerOpen(false)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen(v => !v)
        return
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = String(document.activeElement?.tagName || '').toLowerCase()
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !document.activeElement?.isContentEditable) {
          e.preventDefault()
          setCmdOpen(true)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen, cmdOpen])

  const user = useStore(s => s.user)
  const storeConfig = useStore(s => s.config)
  const effectiveAdmin = currentAdmin || admin || (user?.admin ? user : null)
  const standalone = !!(currentAdmin || admin)
  const me = effectiveAdmin
  const openSheet = useUI(s => s.openSheet)
  const [users, setUsers] = useState(null)
  const [usersErr, setUsersErr] = useState(null)
  const [invites, setInvites] = useState(null)
  const [inviteOnly, setInviteOnly] = useState(false)
  const [dataView, setDataView] = useState(false)
  const [trainersOn, setTrainersOn] = useState(false)
  const [tick, setTick] = useState(0)

  // Every navigation item is a real section page. Start it at the top so switching sections
  // never leaves the administrator halfway down the previous section.
  useEffect(() => {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [activeModule])

  const loadUsers = () => api('/api/admin/users')
    .then(d => {
      if (!Array.isArray(d?.users)) throw new Error(adminT('The server answered without a list of users.'))
      setUsers(d.users); setInviteOnly(!!d.invite_only); setDataView(!!d.data_view); setTrainersOn(!!d.trainers); setUsersErr(null)
    })
    .catch(e => setUsersErr(e.message || adminT('Failed to load')))
  const loadInvites = () => api('/api/admin/invites').then(d => setInvites(d.invites)).catch(() => {})
  const canLoad = !!me && (standalone || !!me.admin)
  useEffect(() => { if (!canLoad) return; loadUsers(); loadInvites(); const iv = setInterval(loadUsers, 15000); return () => clearInterval(iv) }, [canLoad])
  if (!canLoad) return null

  const viewerOwner = standalone ? !!(effectiveAdmin?.owner || effectiveAdmin?.role === 'super_admin') : !!(users || []).find(u => u.id === me.id)?.owner
  const openUser = id => openSheet(close => <UserDetail id={id} viewerOwner={viewerOwner} viewerId={me?.id ?? null} standalone={standalone} onChanged={() => { loadUsers(); setTick(n => n + 1) }} close={close} />)
  const liveUsers = (users || []).filter(u => u.live)
  const syncedCount = (users || []).filter(u => u.lastSync && Date.now() - u.lastSync < 7 * 86400000).length
  const openInvites = (invites || []).filter(i => !i.usedBy).length
  const activeModules = [!!storeConfig?.coach, oidcOn(storeConfig), !!libraryOf(storeConfig), trainersOn].filter(Boolean).length

  const navGroups = [
    {
      id: 'core',
      title: adminT('Core'),
      items: [
        { id: 'overview', icon: 'grid', label: adminT('Dashboard Overview'), badge: null },
      ],
    },
    {
      id: 'people',
      title: adminT('People & Access'),
      items: [
        { id: 'users', icon: 'personCircle', label: adminT('Users'), badge: users ? users.length : null },
        { id: 'contacts', icon: 'envelope', label: adminT('Contact Verification'), badge: null },
        { id: 'portal', icon: 'link', label: adminT('Invites & Portal Auth'), badge: invites ? openInvites : null },
        { id: 'auth', icon: 'key', label: adminT('Auth Policy & Sessions'), badge: null },
      ],
    },
    {
      id: 'billing',
      title: adminT('Billing & Messaging'),
      items: [
        { id: 'notifications', icon: 'bell', label: adminT('Notification Services'), badge: null },
        { id: 'campaigns', icon: 'chat', label: adminT('Announcements & Campaigns'), badge: null },
        { id: 'subscriptions', icon: 'crown', label: adminT('Subscriptions & Plans'), badge: null },
        { id: 'payments', icon: 'calculator', label: adminT('Payments & Transactions'), badge: null },
      ],
    },
    {
      id: 'training',
      title: adminT('Training & AI'),
      items: [
        { id: 'modules', icon: 'sparkles', label: adminT('AI Coach & Add-ons'), badge: activeModules || null },
        { id: 'exercises', icon: 'dumbbell', label: adminT('Exercise Catalogue'), badge: null },
        { id: 'workouts', icon: 'calendar', label: adminT('Workouts & Programs'), badge: null },
      ],
    },
    {
      id: 'insights',
      title: adminT('Insights & Brand'),
      items: [
        { id: 'analytics', icon: 'chartLine', label: adminT('Usage Analytics & Reports'), badge: null },
        { id: 'settings', icon: 'gear', label: adminT('App & Brand Settings'), badge: null },
      ],
    },
    {
      id: 'governance',
      title: adminT('Governance & Ops'),
      items: [
        { id: 'audit', icon: 'history', label: adminT('Audit & Privacy'), badge: null },
        { id: 'roles', icon: 'shield', label: adminT('Roles & Permissions'), badge: null },
        { id: 'security', icon: 'lock', label: adminT('Security Center'), badge: null },
        { id: 'backups', icon: 'folder', label: adminT('Backups & DB Health'), badge: null },
      ],
    },
  ]

  const allNavItems = navGroups.flatMap(g => g.items.map(item => ({ ...item, groupTitle: g.title })))
  const currentNav = allNavItems.find(item => item.id === activeModule) || allNavItems[0]

  const navNeedle = navQuery.trim().toLowerCase()
  const filteredGroups = navNeedle
    ? navGroups
        .map(g => ({
          ...g,
          items: g.items.filter(i => i.label.toLowerCase().includes(navNeedle) || i.id.includes(navNeedle) || g.title.toLowerCase().includes(navNeedle)),
        }))
        .filter(g => g.items.length > 0)
    : navGroups

  const cmdNeedle = cmdQuery.trim().toLowerCase()
  const cmdItems = cmdNeedle
    ? allNavItems.filter(i => i.label.toLowerCase().includes(cmdNeedle) || i.id.includes(cmdNeedle) || i.groupTitle.toLowerCase().includes(cmdNeedle))
    : allNavItems

  const navigateModule = id => {
    setActiveModule(id)
    setDrawerOpen(false)
    setCmdOpen(false)
    setCmdQuery('')
    if (standalone && typeof window !== 'undefined') {
      const target = '#/' + id
      if (window.location.hash !== target) window.location.hash = target
    }
  }

  const openSecurity = () => openSheet(close => <AdminSecuritySheet admin={effectiveAdmin} onAdminChange={onAdminChange} close={close} />)

  const hasBack = (window.history.state?.idx || 0) > 0
  const pageTitle = activeModule === 'overview'
    ? (standalone ? adminT('GymOn Admin') : adminT('Admin'))
    : currentNav.label

  const dockItems = [
    { id: 'overview', icon: 'grid', label: adminT('Overview') },
    { id: 'users', icon: 'personCircle', label: adminT('Users') },
    { id: 'subscriptions', icon: 'crown', label: adminT('Plans') },
    { id: 'payments', icon: 'calculator', label: adminT('Payments') },
  ]

  const onDrawerTouchStart = e => {
    drawerTouchY.current = e.touches?.[0]?.clientY ?? null
  }
  const onDrawerTouchEnd = e => {
    const startY = drawerTouchY.current
    drawerTouchY.current = null
    if (startY == null) return
    const endY = e.changedTouches?.[0]?.clientY
    if (endY != null && endY - startY > 48) setDrawerOpen(false)
  }

  return <div className="narrow adm-shell">
    <header className="adm-banner">
      <div className="adm-banner-main">
        <button
          type="button"
          className="adm-drawer-toggle"
          onClick={() => setDrawerOpen(v => !v)}
          aria-label={adminT('Toggle navigation menu')}
          aria-expanded={drawerOpen}
        >
          <MenuGlyph />
        </button>
        {standalone
          ? <BrandMark height={26} />
          : <button className="iconbtn" data-back={(hasBack ? pathBefore() : null) || '/settings/account'}
              onClick={() => hasBack ? nav(-1) : nav('/settings/account', { replace: true })} aria-label={adminT("Back")}><Icon name="chevronLeft" /></button>}
        <div className="adm-banner-meta">
          <div className="adm-banner-title">
            <h1>{pageTitle}</h1>
          </div>
        </div>
      </div>
      <div className="adm-banner-actions">
        <button type="button" className="adm-cmd-btn" onClick={() => setCmdOpen(true)} aria-label={adminT('Quick jump to section')}>
          <Icon name="magnifier" />
          <span className="adm-cmd-btn-t">{adminT('Jump')}</span>
          <kbd aria-hidden="true">⌘K</kbd>
        </button>
        {standalone && (
          <button type="button" className="iconbtn" onClick={openSecurity} aria-label={adminT('Admin security')} title={adminT('Admin security')}>
            <Icon name="lock" />
          </button>
        )}
        <button type="button" className="iconbtn" onClick={() => { loadUsers(); loadInvites(); setTick(n => n + 1) }} aria-label={adminT("refresh")}><Icon name="reset" /></button>
        {standalone && onLogout && (
          <button type="button" className="iconbtn adm-logout-btn" onClick={onLogout} aria-label={adminT('Sign out')} title={adminT('Sign out')}>
            <Icon name="signOut" />
            <span className="adm-logout-label">{adminT('Sign out')}</span>
          </button>
        )}
      </div>
    </header>

    {drawerOpen && <div className="adm-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}

    <div className="adm-layout">
      <aside
        className={'adm-sidebar adm-drawer' + (drawerOpen ? ' open' : '')}
        aria-label={adminT('Admin navigation')}
        onTouchStart={onDrawerTouchStart}
        onTouchEnd={onDrawerTouchEnd}
      >
        <div className="adm-drawer-grip" aria-hidden="true" />
        <div className="adm-drawer-head">
          <div className="adm-drawer-head-meta">
            <span className="adm-drawer-head-title">{adminT('Admin console')}</span>
            <div className="adm-drawer-status">
              <span className="adm-pill ok">{adminT('Online')}</span>
              {standalone && effectiveAdmin?.role && <span className="adm-pill acc">{roleLabel(effectiveAdmin.role)}</span>}
              <span className="adm-drawer-count">
                {users ? adminT('{0} users · {1} synced this week', users.length, syncedCount) : usersErr ? adminT("Could not load") : adminT("Loading…")}
              </span>
            </div>
          </div>
          <button type="button" className="iconbtn adm-drawer-close" onClick={() => setDrawerOpen(false)} aria-label={adminT('Close navigation menu')}>
            <Icon name="xmark" />
          </button>
        </div>
        <div className="adm-nav-search">
          <Icon name="magnifier" />
          <input
            type="search"
            value={navQuery}
            onChange={e => setNavQuery(e.target.value)}
            placeholder={adminT('Filter modules…')}
            aria-label={adminT('Filter navigation modules')}
          />
          {navQuery && (
            <button type="button" className="adm-search-clear" onClick={() => setNavQuery('')} aria-label={adminT('Clear filter')}>
              <Icon name="xmark" />
            </button>
          )}
        </div>
        <nav className="adm-nav-groups">
          {filteredGroups.map(group => (
            <div key={group.id} className="adm-nav-group">
              <div className="adm-nav-group-t">{group.title}</div>
              {group.items.map(item => {
                const isActive = activeModule === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-nav-item={item.id}
                    className={'adm-nav-item' + (isActive ? ' on' : '')}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => navigateModule(item.id)}
                  >
                    <Icon name={item.icon} />
                    <span className="adm-nav-item-label">{item.label}</span>
                    {item.badge !== null && item.badge !== undefined && <span className="adm-nav-badge">{item.badge}</span>}
                  </button>
                )
              })}
            </div>
          ))}
          {!filteredGroups.length && <div className="adm-empty">{adminT('No matching modules.')}</div>}
        </nav>
        {standalone && (
          <div className="adm-sidebar-foot">
            <div className="adm-sidebar-op">
              <span className="adm-live-dot" aria-hidden="true" />
              <div>
                <b>{effectiveAdmin?.username || adminT('admin')}</b>
                <small>{roleLabel(effectiveAdmin?.role)}</small>
              </div>
            </div>
            <a href="./" className="adm-sidebar-link">{adminT('User App')} →</a>
          </div>
        )}
      </aside>

      <main className="adm-main" data-active-module={activeModule} key={activeModule}>
        <div className="adm-crumb" aria-label={adminT('Current section')}>
          <span className="adm-crumb-path">{currentNav.groupTitle} <b>/</b> {currentNav.label}</span>
          {standalone && <span className="adm-crumb-hash">#/{activeModule}</span>}
        </div>
        {activeModule !== 'overview' && <div className="adm-page-return">
          <div><span className="adm-page-kicker">{currentNav.groupTitle}</span><strong>{currentNav.label}</strong></div>
          <Button size="sm" icon="chevronLeft" onClick={() => navigateModule('overview')}>{adminT('Dashboard')}</Button>
        </div>}
        {usersErr && <div className="card" role="alert" style={{ borderColor: 'var(--red)', marginBottom: 12 }}>
          <div className="row between"><h2 style={{ margin: 0 }}>{users ? adminT('The last update failed') : adminT('Could not load the users')}</h2>
            <Button size="sm" icon="reset" onClick={loadUsers}>{adminT('Try again')}</Button></div>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {usersErr} {users ? adminT('The list below is the last one that loaded.') : adminT('It tries again every 15 seconds.')}
          </div>
        </div>}

        {activeModule === 'overview' && <AdminOverview onOpenUser={openUser} onNavigate={navigateModule} tick={tick} />}

        {activeModule === 'users' && <>
          {liveUsers.length > 0 && <div className="card" style={{ borderColor: 'var(--acc)', marginBottom: 12 }}>
            <h2 className="row" style={{ margin: '0 0 2px', gap: 6 }}><Icon name="dot" style={{ fontSize: 10, color: 'var(--green)' }} />{adminT('Training now')}</h2>
            <div className="adm-lead">{adminT('Sessions running at this moment. Tap a name for details.')}</div>
            {liveUsers.map(u => <div key={u.id} className="row between" style={{ padding: '8px 2px', borderBottom: 'var(--hair) solid var(--sep)' }} onClick={() => openUser(u.id)}>
              <div><div className="small" style={{ fontWeight: 600 }}>{u.name}</div>
                <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{u.live.name ? u.live.name + ' · ' + adminT('exercise {0} of {1}', u.live.exIdx, u.live.exTotal) + ' · ' + adminT('{0}/{1} sets', u.live.setsDone, u.live.setsTotal) : adminT("a session is running")}</div></div>
              <span className="adm-pill acc">{dur(Date.now() - u.live.startedAt)}</span>
            </div>)}
          </div>}

          <div className="card">
            <div className="row between">
              <h2 style={{ margin: 0 }}>{adminT('Users')}</h2>
              {users && <span className="adm-pill">{users.length}</span>}
            </div>
            <div className="adm-lead">{adminT('Everyone with a profile on this instance.')}</div>
            <AdminUsers users={users} openUser={openUser} />
          </div>
        </>}

        {activeModule === 'contacts' && <AdminContactsPanel tick={tick} onOpenUser={openUser} />}

        {activeModule === 'portal' && <>
          {standalone && (
            <div className="card" style={{ marginBottom: 12 }}>
              <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0 }}>{adminT('Portal credentials')}</h2>
                <span className="adm-pill acc">{adminT('Signed in as {0}', effectiveAdmin?.username || adminT('admin'))}</span>
              </div>
              <div className="adm-lead">
                {adminT('Manage the passkeys and backup password used to sign in to this standalone Admin Portal.')}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                <span className="adm-pill">{adminT('{0} passkeys', effectiveAdmin?.passkeyCount || 0)}</span>
                <span className={'adm-pill ' + (effectiveAdmin?.hasPassword ? 'ok' : 'warn')}>
                  {effectiveAdmin?.hasPassword ? adminT('Backup password on') : adminT('Passkey-only')}
                </span>
              </div>
              <Button type="button" variant="primary" icon="key" onClick={openSecurity}>
                {adminT('Manage passkeys & password')}
              </Button>
            </div>
          )}
          <InvitesCard invites={invites} reload={loadInvites} inviteOnly={inviteOnly} />
        </>}

        {activeModule === 'auth' && <AdminAuthPanel users={users} tick={tick} onOpenUser={openUser} />}

        {activeModule === 'modules' && <>
          <div className="adm-addon-tabs" role="tablist" aria-label={adminT('Add-on settings')}>
            {[
              { id: 'coach', icon: 'sparkles', label: adminT('AI Coach') },
              { id: 'signin', icon: 'key', label: adminT('Sign-in') },
              { id: 'community', icon: 'personCircle', label: adminT('Community') },
              { id: 'gyms', icon: 'dumbbell', label: adminT('Trainer Gyms') },
            ].map(tab => <button key={tab.id} type="button" role="tab" aria-selected={addonScreen === tab.id}
              aria-controls={`adm-addon-${tab.id}`} className={'adm-addon-tab' + (addonScreen === tab.id ? ' on' : '')}
              onClick={() => setAddonScreen(tab.id)}><Icon name={tab.icon} /><span>{tab.label}</span></button>)}
          </div>
          <section id={`adm-addon-${addonScreen}`} role="tabpanel" className="adm-addon-screen">
            {addonScreen === 'coach' && <div ref={coachRef} className="adm-coach-anchor"><AdminCoach /></div>}
            {addonScreen === 'signin' && <AdminOidc />}
            {addonScreen === 'community' && <AdminCommunity tick={tick} />}
            {addonScreen === 'gyms' && (trainersOn
              ? <GymsCard users={users || []} tick={tick} />
              : <div className="card"><h2 style={{ margin: '0 0 4px' }}>{adminT('Trainer Gyms')}</h2><div className="adm-lead" style={{ marginBottom: 0 }}>{adminT('Trainer Gyms are not enabled on this server. Set the trainer module configuration to open this section.')}</div></div>)}
          </section>
          {!activeModules && <div className="adm-addon-note">{adminT('Optional add-ons are controlled by server configuration. Choose a section above to view its settings or setup requirements.')}</div>}
        </>}

        {activeModule === 'exercises' && <AdminExercisesPanel tick={tick} />}
        {activeModule === 'workouts' && <AdminWorkoutsPanel tick={tick} />}

        {activeModule === 'notifications' && <AdminNotifications />}
        {activeModule === 'campaigns' && <AdminCampaignsPanel users={users} tick={tick} />}
        {activeModule === 'subscriptions' && <AdminSubscriptionsPanel users={users} tick={tick} onChanged={loadUsers} onOpenUser={openUser} />}
        {activeModule === 'payments' && <AdminPaymentsPanel users={users} tick={tick} onOpenUser={openUser} onChanged={loadUsers} />}

        {activeModule === 'audit' && <>
          <AuditCard tick={tick} owner={viewerOwner} />
          <div className="card" style={{ marginTop: 12 }}>
            <h2 style={{ margin: '0 0 4px' }}>{adminT('Data access & privacy')}</h2>
            <div className="adm-intro" style={{ margin: 0 }}>
              {adminT("Everything about running this instance: who uses it, how they get in, the AI Coach, and what has happened on it.")}
              {dataView
                ? adminT("ADMIN_DATA_VIEW is on, so you can open people’s workouts and weigh-ins. Every look lands in the activity log and in their own sharing log, so be the admin you would want.")
                : adminT("You run this server. Training data belongs to the people who logged it, so here you see counts, not workouts. It is readable on disk, not in the app.")}
            </div>
          </div>
        </>}

        {activeModule === 'roles' && <AdminRolesPanel currentAdmin={effectiveAdmin} tick={tick} />}
        {activeModule === 'security' && <AdminSecurityPanel tick={tick} />}
        {activeModule === 'backups' && <AdminBackupsPanel tick={tick} currentAdmin={effectiveAdmin} />}

        {activeModule === 'analytics' && <AdminAnalytics />}
        {activeModule === 'settings' && <AdminSettingsPanel tick={tick} onSaved={() => { loadUsers(); setTick(n => n + 1) }} />}
      </main>
    </div>

    <nav className="adm-mobile-dock" aria-label={adminT('Quick navigation')}>
      {dockItems.map(item => {
        const active = activeModule === item.id
        return (
          <button
            key={item.id}
            type="button"
            data-dock-item={item.id}
            className={'adm-dock-btn' + (active ? ' on' : '')}
            onClick={() => navigateModule(item.id)}
          >
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </button>
        )
      })}
      <button
        type="button"
        data-dock-item="more"
        className={'adm-dock-btn' + (drawerOpen ? ' on' : '')}
        onClick={() => setDrawerOpen(v => !v)}
      >
        <MenuGlyph />
        <span>{adminT('Menu')}</span>
      </button>
    </nav>

    {cmdOpen && (
      <div className="adm-cmd-backdrop" role="dialog" aria-modal="true" aria-label={adminT('Quick jump to section')} onClick={e => { if (e.target === e.currentTarget) setCmdOpen(false) }}>
        <div className="adm-cmd-dialog">
          <div className="adm-cmd-input-row">
            <Icon name="magnifier" />
            <input
              autoFocus
              type="search"
              value={cmdQuery}
              onChange={e => setCmdQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && cmdItems.length > 0) navigateModule(cmdItems[0].id)
              }}
              placeholder={adminT('Jump to any admin section…')}
              aria-label={adminT('Search admin sections')}
            />
            <button type="button" className="iconbtn" onClick={() => setCmdOpen(false)} aria-label={adminT('Close')}>
              <Icon name="xmark" />
            </button>
          </div>
          <div className="adm-cmd-list">
            {cmdItems.map(item => (
              <button
                key={item.id}
                type="button"
                data-cmd-item={item.id}
                className={'adm-cmd-row' + (activeModule === item.id ? ' on' : '')}
                onClick={() => navigateModule(item.id)}
              >
                <Icon name={item.icon} />
                <span className="adm-cmd-row-title">{item.label}</span>
                <span className="adm-cmd-row-group">{item.groupTitle}</span>
              </button>
            ))}
            {!cmdItems.length && <div className="adm-empty">{adminT('No matching sections.')}</div>}
          </div>
        </div>
      </div>
    )}
  </div>
}
