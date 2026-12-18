import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button, TextArea } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'

const FILTERS = [
  ['', 'All'],
  ['email-verified', 'Email verified'],
  ['email-unverified', 'Email unverified'],
  ['email-missing', 'Email missing'],
  ['phone-verified', 'Phone verified'],
  ['phone-unverified', 'Phone unverified'],
  ['phone-missing', 'Phone missing'],
  ['both-verified', 'Both verified'],
  ['unverified', 'Any unverified'],
]

const fmtDate = ts => (ts ? new Date(ts).toLocaleString() : '—')

export default function AdminContactsPanel({ tick = 0, onOpenUser = null }) {
  useLang()
  const [filter, setFilter] = useState('')
  const [query, setQuery] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [restricted, setRestricted] = useState(false)
  const [exceptionTarget, setExceptionTarget] = useState(null) // { userId, userName, channel, value }
  const [reason, setReason] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setRestricted(false)
    try {
      const params = new URLSearchParams()
      if (filter) params.set('filter', filter)
      if (query.trim()) params.set('q', query.trim())
      const qs = params.toString()
      const res = await api('/api/admin/contacts' + (qs ? '?' + qs : ''))
      setData(res)
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        setRestricted(true)
        setError(err?.message || adminT('You do not have permission to view contact verification records.'))
      } else {
        setError(err?.message || adminT('Could not load contact verification records.'))
      }
    } finally {
      setLoading(false)
    }
  }, [filter, query])

  useEffect(() => {
    load()
  }, [load, tick])

  const counts = data?.counts || {}
  const rows = Array.isArray(data?.users) ? data.users : []

  const openException = (user, channel, value) => {
    setError('')
    setNotice('')
    setReason('')
    setExceptionTarget({ userId: user.id, userName: user.name, channel, value })
  }

  const submitException = () => {
    if (!exceptionTarget || busy) return
    const cleanReason = reason.trim()
    if (cleanReason.length < 5) {
      setError(adminT('Audit reason must be at least 5 characters.'))
      return
    }
    const channelLabel = exceptionTarget.channel === 'email' ? adminT('Email') : adminT('Phone')
    confirmSheet({
      title: adminT('Record audited verification exception?'),
      message: adminT(
        'This marks {0} ({1}) as verified for {2} via an admin exception. Standard verification uses OTP / email verification, and this override is permanently audit-logged with reason: "{3}".',
        exceptionTarget.value,
        channelLabel,
        exceptionTarget.userName || exceptionTarget.userId,
        cleanReason,
      ),
      confirmText: adminT('Verify exception'),
      onConfirm: async () => {
        setBusy('verify-exception')
        setError('')
        setNotice('')
        try {
          await api('/api/admin/contacts/verify-exception', {
            method: 'POST',
            body: JSON.stringify({
              userId: exceptionTarget.userId,
              channel: exceptionTarget.channel,
              reason: cleanReason,
            }),
          })
          setNotice(
            adminT(
              'Audited {0} verification exception recorded for {1}.',
              channelLabel,
              exceptionTarget.userName || exceptionTarget.userId,
            ),
          )
          setExceptionTarget(null)
          setReason('')
          await load()
        } catch (err) {
          setError(err?.message || adminT('Could not record verification exception.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const renderChannelCell = (user, channel, info) => {
    const value = channel === 'email' ? info?.address : info?.number
    const hasValue = !!value
    const verified = !!info?.verified
    const isException = info?.source === 'admin-exception' || !!info?.verifiedBy || !!info?.exceptionReason
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 190 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontWeight: hasValue ? 600 : 400, overflowWrap: 'anywhere' }}>
            {hasValue ? value : '—'}
          </span>
          {!hasValue ? (
            <span className="adm-pill">{adminT('missing')}</span>
          ) : verified ? (
            <span className="adm-pill ok">{adminT('verified')}</span>
          ) : (
            <span className="adm-pill warn">{adminT('unverified')}</span>
          )}
        </div>
        {verified && info?.verifiedAt && (
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>
            {adminT('Verified {0}', fmtDate(info.verifiedAt))}
          </div>
        )}
        {isException && (
          <div className="adm-result" style={{ marginTop: 2, padding: '6px 8px', fontSize: 'var(--fs-caption)' }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 2 }}>
              <span className="adm-pill acc">{adminT('admin-exception')}</span>
              {info?.verifiedBy && <span>{adminT('by {0}', info.verifiedBy)}</span>}
            </div>
            {info?.exceptionReason && <div>{info.exceptionReason}</div>}
          </div>
        )}
        {hasValue && !verified && (
          <div>
            <Button
              type="button"
              size="sm"
              disabled={!!busy}
              onClick={() => openException(user, channel, value)}
            >
              {adminT('Audited verification exception')}
            </Button>
          </div>
        )}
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
              <Icon name="envelope" />
              <span>{adminT('Contact Verification Center')}</span>
            </h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Standard verification uses OTP / email verification from the user’s own device. Admin verification exceptions require an audit reason (minimum 5 characters) and are permanently logged.')}
            </div>
          </div>
          <Button type="button" size="sm" icon="reset" disabled={loading || !!busy} onClick={load}>
            {loading ? adminT('Loading…') : adminT('Refresh')}
          </Button>
        </div>

        <div className="adm-analytics-metrics compact">
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('email-verified')}>
            <span>{adminT('Verified Emails')}</span>
            <strong>{counts.emailVerified ?? 0}</strong>
            <small>{adminT('{0} total profiles', counts.total ?? 0)}</small>
          </button>
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('email-unverified')}>
            <span>{adminT('Unverified Emails')}</span>
            <strong>{counts.emailUnverified ?? 0}</strong>
            <small>{adminT('Saved, awaiting verification')}</small>
          </button>
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('email-missing')}>
            <span>{adminT('Missing Emails')}</span>
            <strong>{counts.emailMissing ?? 0}</strong>
            <small>{adminT('No address on file')}</small>
          </button>
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('phone-verified')}>
            <span>{adminT('Verified Phones')}</span>
            <strong>{counts.phoneVerified ?? 0}</strong>
            <small>{adminT('OTP or exception verified')}</small>
          </button>
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('phone-unverified')}>
            <span>{adminT('Unverified Phones')}</span>
            <strong>{counts.phoneUnverified ?? 0}</strong>
            <small>{adminT('Saved, awaiting OTP')}</small>
          </button>
          <button type="button" className="adm-analytics-metric" style={{ border: 0, textAlign: 'start', cursor: 'pointer' }} onClick={() => setFilter('phone-missing')}>
            <span>{adminT('Missing Phones')}</span>
            <strong>{counts.phoneMissing ?? 0}</strong>
            <small>{adminT('No number on file')}</small>
          </button>
        </div>

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
        {notice && <div className="adm-result ok" role="status"><b>{adminT('Recorded')}</b>{notice}</div>}
      </div>

      {exceptionTarget && (
        <div className="card" role="region" aria-label={adminT('Audited verification exception form')}>
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>
              {adminT('Audited verification exception · {0}', exceptionTarget.userName || exceptionTarget.userId)}
            </h3>
            <Button type="button" size="sm" onClick={() => { setExceptionTarget(null); setReason('') }}>
              {adminT('Cancel')}
            </Button>
          </div>
          <div className="adm-lead" style={{ marginTop: 6 }}>
            {adminT('Channel: {0} ({1}). Standard verification uses OTP / email verification. Only record an exception after out-of-band confirmation; your admin username and reason will be audit-logged.',
              exceptionTarget.channel === 'email' ? adminT('Email') : adminT('Phone'),
              exceptionTarget.value)}
          </div>
          <label className="adm-field">
            <span>{adminT('Audit reason (minimum 5 characters)')}</span>
            <TextArea
              rows={3}
              maxLength={240}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder={adminT('e.g. Verified government ID and phone ownership at front desk')}
            />
          </label>
          <div className="adm-hint">
            {adminT('{0} / 240 characters (minimum 5)', reason.trim().length)}
          </div>
          <div className="adm-actions">
            <Button
              type="button"
              variant="primary"
              disabled={reason.trim().length < 5 || !!busy}
              onClick={submitException}
            >
              {busy === 'verify-exception' ? adminT('Recording…') : adminT('Record audited exception')}
            </Button>
            <Button type="button" disabled={!!busy} onClick={() => { setExceptionTarget(null); setReason('') }}>
              {adminT('Cancel')}
            </Button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="adm-search">
          <Icon name="magnifier" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={adminT('Search name, user ID, email, or phone')}
            aria-label={adminT('Search contacts')}
          />
          {query && (
            <button
              type="button"
              className="adm-search-clear"
              aria-label={adminT('Clear search')}
              onClick={() => setQuery('')}
            >
              <Icon name="xmark" />
            </button>
          )}
        </div>

        <div className="adm-chips" role="group" aria-label={adminT('Contact filters')} style={{ margin: '8px 0 12px' }}>
          {FILTERS.map(([id, label]) => (
            <button
              key={id || 'all'}
              type="button"
              className={'chip' + (filter === id ? ' on' : '')}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {adminT(label)}
            </button>
          ))}
        </div>

        {loading && !data ? (
          <div className="adm-empty" role="status">{adminT('Loading contacts…')}</div>
        ) : rows.length === 0 ? (
          <div className="adm-empty">{adminT('No users match the selected contact filter.')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-notify-table">
              <thead>
                <tr>
                  <th>{adminT('User')}</th>
                  <th>{adminT('Email verification')}</th>
                  <th>{adminT('Phone verification')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(u => (
                  <tr key={u.id}>
                    <td style={{ verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 600 }}>
                        {onOpenUser ? (
                          <button
                            type="button"
                            className="btn ghost xs"
                            style={{ padding: 0, minHeight: 'auto', textAlign: 'start', textDecoration: 'underline' }}
                            onClick={() => onOpenUser(u.id)}
                          >
                            {u.name || u.id}
                          </button>
                        ) : (u.name || u.id)}
                      </div>
                      <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{u.id}</div>
                      {u.disabled && <span className="adm-pill bad" style={{ marginTop: 4 }}>{adminT('disabled')}</span>}
                    </td>
                    <td style={{ verticalAlign: 'top' }}>{renderChannelCell(u, 'email', u.email)}</td>
                    <td style={{ verticalAlign: 'top' }}>{renderChannelCell(u, 'phone', u.phone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
