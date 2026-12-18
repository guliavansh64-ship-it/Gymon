import { useEffect, useMemo, useState } from 'react'
import { adminT } from '../lib/admin-i18n.js'
import { fmtDate } from '../lib/format.js'
import Icon from '../components/Icon.jsx'

// The users slide's management table. Filters and paging run over the live list the parent
// already polls; nothing is copied to a second store.

const PAGE_SIZE = 20
const ACTIVE_MS = 30 * 86400000

const toMs = value => {
  if (!value) return 0
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const rel = ts => {
  const ms = toMs(ts)
  if (!ms) return adminT('never')
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return adminT('just now')
  if (s < 3600) return adminT('{0} min ago', Math.floor(s / 60))
  if (s < 86400) return adminT('{0} h ago', Math.floor(s / 3600))
  return adminT('{0} d ago', Math.floor(s / 86400))
}

const isActive = user => {
  const now = Date.now()
  const syncMs = toMs(user.lastSync)
  const loginMs = toMs(user.lastLoginAt)
  return (syncMs > 0 && now - syncMs < ACTIVE_MS) || (loginMs > 0 && now - loginMs < ACTIVE_MS)
}
const todayIso = offsetDays => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10)
const contactState = user => {
  const email = !!user.contact?.emailVerified
  const phone = !!user.contact?.phoneVerified
  if (email && phone) return 'verified'
  if (!user.contact?.email || !user.contact?.phone) return 'missing'
  return 'unverified'
}
const subState = user => user.subscription?.status || 'none'

function csv(rows) {
  const lines = [['id', 'name', 'email', 'created', 'disabled', 'last_sync', 'last_login', 'email_verified', 'phone_verified', 'subscription', 'plan', 'expires_at']]
  for (const u of rows) lines.push([
    u.id, u.name, u.email || '', u.created || '', u.disabled ? 'yes' : 'no', u.lastSync || '', u.lastLoginAt || '',
    u.contact?.emailVerified ? 'yes' : 'no', u.contact?.phoneVerified ? 'yes' : 'no',
    subState(u), u.subscription?.planName || '', u.subscription?.expiresAt || '',
  ])
  return lines.map(line => line.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\n')
}

export default function AdminUsers({ users, openUser }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [subscription, setSubscription] = useState('all')
  const [contact, setContact] = useState('all')
  const [joined, setJoined] = useState({ from: '', to: '' })
  const [page, setPage] = useState(0)

  useEffect(() => { setPage(0) }, [query, status, subscription, contact, joined])

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (users || []).filter(user => {
      if (status === 'active' && (!isActive(user) || user.disabled)) return false
      if (status === 'inactive' && (isActive(user) || user.disabled)) return false
      if (status === 'disabled' && !user.disabled) return false
      const sub = subState(user)
      if (subscription === 'trial') {
        if (!(user.subscription?.status === 'active' && user.subscription?.kind === 'trial')) return false
      } else if (subscription === 'free') {
        if (sub !== 'none' && sub !== 'free') return false
      } else if (subscription !== 'all' && sub !== subscription) return false
      if (contact !== 'all' && contactState(user) !== contact) return false
      if (joined.from || joined.to) {
        const created = String(user.created || '').slice(0, 10)
        if (!created) return false
        if (joined.from && created < joined.from) return false
        if (joined.to && created > joined.to) return false
      }
      if (!needle) return true
      return [
        user.name,
        user.displayName,
        user.id,
        user.email,
        typeof user.contact?.email === 'string' ? user.contact.email : '',
        typeof user.contact?.phone === 'string' ? user.contact.phone : '',
        user.contacts?.email,
        user.contacts?.phone,
      ].some(value => String(value || '').toLowerCase().includes(needle))
    })
  }, [users, query, status, subscription, contact, joined])

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)
  const shown = rows.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE)

  const download = () => {
    const blob = new Blob([csv(rows)], { type: 'text/csv;charset=utf-8' })
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(blob)
    anchor.download = 'gymon-users.csv'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000)
  }

  const applyJoinedPreset = days => {
    if (!days) setJoined({ from: '', to: '' })
    else setJoined({ from: todayIso(-(days - 1)), to: todayIso(0) })
  }

  return <>
    <div className="adm-search">
      <Icon name="magnifier" />
      <input value={query} onChange={event => setQuery(event.target.value)}
        placeholder={adminT('Search name, e-mail, phone or user ID')} aria-label={adminT('Search users')} />
      {query && <button type="button" className="adm-search-clear" aria-label={adminT('Clear search')} onClick={() => setQuery('')}><Icon name="xmark" /></button>}
    </div>

    <div className="adm-user-filters" role="group" aria-label={adminT('User filters')}>
      <div className="adm-user-filter-row">
        <span className="adm-user-filter-label">{adminT('Status')}</span>
        <div className="adm-user-filter-chips">
          {[['all', adminT('All')], ['active', adminT('Active')], ['inactive', adminT('Inactive')], ['disabled', adminT('Disabled')]].map(([id, label]) =>
            <button key={id} type="button" className={'chip' + (status === id ? ' on' : '')} aria-pressed={status === id} onClick={() => setStatus(id)}>{label}</button>)}
        </div>
      </div>
      <div className="adm-user-filter-row">
        <span className="adm-user-filter-label">{adminT('Access')}</span>
        <div className="adm-user-filter-chips">
          {[['all', adminT('All')], ['trial', adminT('Trial')], ['active', adminT('Active plan')], ['expired', adminT('Expired')], ['free', adminT('Free')]].map(([id, label]) =>
            <button key={id} type="button" data-sub-filter={id} className={'chip' + (subscription === id ? ' on' : '')} aria-pressed={subscription === id} onClick={() => setSubscription(id)}>{label}</button>)}
        </div>
      </div>
      <div className="adm-user-filter-row">
        <span className="adm-user-filter-label">{adminT('Contacts')}</span>
        <div className="adm-user-filter-chips">
          {[['all', adminT('All')], ['verified', adminT('Both verified')], ['unverified', adminT('Unverified')], ['missing', adminT('Missing')]].map(([id, label]) =>
            <button key={id} type="button" className={'chip' + (contact === id ? ' on' : '')} aria-pressed={contact === id} onClick={() => setContact(id)}>{label}</button>)}
        </div>
      </div>
      <div className="adm-user-filter-row">
        <span className="adm-user-filter-label">{adminT('Joined')}</span>
        <div className="adm-user-filter-chips">
          <button type="button" className={'chip' + (!joined.from && !joined.to ? ' on' : '')} onClick={() => applyJoinedPreset(0)}>{adminT('All time')}</button>
          <button type="button" className={'chip' + (joined.from === todayIso(0) && joined.to === todayIso(0) ? ' on' : '')} onClick={() => applyJoinedPreset(1)}>{adminT('Today')}</button>
          <button type="button" className={'chip' + (joined.from === todayIso(-6) && joined.to === todayIso(0) ? ' on' : '')} onClick={() => applyJoinedPreset(7)}>{adminT('7 days')}</button>
          <button type="button" className={'chip' + (joined.from === todayIso(-29) && joined.to === todayIso(0) ? ' on' : '')} onClick={() => applyJoinedPreset(30)}>{adminT('30 days')}</button>
        </div>
        <div className="adm-user-dates">
          <input className="field" type="date" aria-label={adminT('Joined from')} value={joined.from} max={joined.to || undefined}
            onChange={event => setJoined(value => ({ ...value, from: event.target.value }))} />
          <span className="dim small">{adminT('to')}</span>
          <input className="field" type="date" aria-label={adminT('Joined to')} value={joined.to} min={joined.from || undefined} max={todayIso(0)}
            onChange={event => setJoined(value => ({ ...value, to: event.target.value }))} />
          {(joined.from || joined.to) && <button type="button" className="chip" onClick={() => setJoined({ from: '', to: '' })}>{adminT('Clear')}</button>}
        </div>
      </div>
    </div>

    <div className="row between adm-user-count">
      <span className="small dim">{adminT('{0} of {1} profiles', rows.length, (users || []).length)}</span>
      <button type="button" className="chip" onClick={download} disabled={!rows.length}>{adminT('Export CSV')}</button>
    </div>

    <div className="list adm-user-list">
      {shown.map(user => {
        const contacts = contactState(user)
        const sub = subState(user)
        const workoutsCount = user.workouts ?? 0
        const initial = String(user.displayName || user.name || '?').trim().slice(0, 2).toUpperCase() || '?'
        return <div key={user.id} className="item" role="button" tabIndex={0} onClick={() => openUser(user.id)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openUser(user.id) } }}
          style={user.disabled ? { opacity: .55 } : null}>
          <div className={'adm-user-avatar' + (user.live ? ' live' : '') + (user.admin ? ' admin' : '')} aria-hidden="true">{initial}</div>
          <div className="grow">
            <div className="tt">
              {user.live && <Icon name="dot" style={{ fontSize: 9, color: 'var(--green)', display: 'inline-block', marginInlineEnd: 5 }} />}
              {user.name}
              {user.displayName && user.displayName !== user.name && <span className="dim small" style={{ marginInlineStart: 6 }}>({user.displayName})</span>}
              {user.admin && <span className="adm-pill acc" style={{ marginInlineStart: 4 }}>{user.owner ? adminT('owner') : adminT('admin')}</span>}
              {user.disabled && <span className="adm-pill bad" style={{ marginInlineStart: 4 }}>{adminT('disabled')}</span>}
            </div>
            <div className="ss">
              {user.live
                ? adminT('training now') + (user.live.name ? ' · ' + user.live.name : '')
                : adminT('{0} workouts', workoutsCount)
                  + (user.lastWorkout ? ' · ' + adminT('last') + ' ' + fmtDate(user.lastWorkout) : '')
                  + ' · ' + adminT('last sync') + ' ' + rel(user.lastSync)
                  + (user.lastLoginAt ? ' · ' + adminT('last login') + ' ' + rel(user.lastLoginAt) : '')}
            </div>
            <div className="adm-user-badges">
              {user.email && <span className="adm-pill" title={adminT('sign-in e-mail')}>{user.email}</span>}
              <span className={'adm-pill ' + (user.contact?.emailVerified ? 'ok' : user.contact?.email ? 'warn' : '')}>
                {user.contact?.emailVerified ? adminT('e-mail verified') : user.contact?.email ? adminT('e-mail unverified') : adminT('no e-mail')}
              </span>
              <span className={'adm-pill ' + (user.contact?.phoneVerified ? 'ok' : user.contact?.phone ? 'warn' : '')}>
                {user.contact?.phoneVerified ? adminT('mobile verified') : user.contact?.phone ? adminT('mobile unverified') : adminT('no mobile')}
              </span>
              {sub !== 'none' && sub !== 'free' && <span className={'adm-pill ' + (sub === 'active' ? 'ok' : '')}>
                {sub === 'active' ? (user.subscription?.kind === 'trial' ? adminT('trial') : adminT('active plan')) : adminT('expired')}
                {user.subscription?.planName ? ' · ' + user.subscription.planName : ''}
              </span>}
              {contacts === 'missing' && (sub === 'none' || sub === 'free') && <span className="adm-pill warn">{adminT('profile incomplete')}</span>}
            </div>
          </div>
          {user.hasPush && <Icon name="bell" title={adminT('push notifications on')} style={{ fontSize: 'var(--fs-subhead)', color: 'var(--label-3)' }} />}
          <Icon name="chevronRight" className="chev" />
        </div>
      })}
      {users && !users.length && (
        <div className="adm-empty adm-empty-box">
          <b>{adminT('No users yet.')}</b>
          <span>{adminT('Registered accounts appear here once someone creates a profile in the User App or signs up with an invite code. Local guest sessions remain on-device only.')}</span>
          <a href="./" className="adm-empty-cta">{adminT('Open GymOn User App')} →</a>
        </div>
      )}
      {users && users.length > 0 && !rows.length && <div className="adm-empty">{adminT('No matching users.')}</div>}
    </div>

    {pages > 1 && <div className="adm-pagination">
      <span>{adminT('Page {0} of {1}', current + 1, pages)}</span>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="adm-nav-btn" disabled={current === 0} aria-label={adminT('Previous page')} onClick={() => setPage(current - 1)}><Icon name="chevronLeft" /></button>
        <button type="button" className="adm-nav-btn" disabled={current >= pages - 1} aria-label={adminT('Next page')} onClick={() => setPage(current + 1)}><Icon name="chevronRight" /></button>
      </div>
    </div>}
  </>
}
