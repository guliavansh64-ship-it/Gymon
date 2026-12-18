import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'

const CHANNELS = ['in_app', 'email', 'sms', 'whatsapp', 'push']
const CHANNEL_LABELS = {
  in_app: 'In-App',
  email: 'Email',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  push: 'Push',
}

const TARGETS = [
  ['all', 'All active users'],
  ['active_subscribers', 'Active subscribers'],
  ['trial_users', 'Trial users'],
  ['expired_subscribers', 'Expired subscribers'],
  ['selected', 'Selected users'],
]

const STATUS_FILTERS = [
  ['all', 'All'],
  ['draft', 'Draft'],
  ['scheduled', 'Scheduled'],
  ['published', 'Published'],
  ['expired', 'Expired'],
]

const emptyDraft = {
  title: '',
  body: '',
  target: 'all',
  userIds: [],
  manualUserIds: '',
  channels: ['in_app'],
  promotional: false,
  scheduledAt: '',
  expiresAt: '',
}

const fmtTime = ts => (ts ? new Date(ts).toLocaleString() : '—')

function toDatetimeLocal(ms) {
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromDatetimeLocal(value) {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function statusTone(status) {
  if (status === 'published') return 'ok'
  if (status === 'scheduled') return 'acc'
  if (status === 'expired' || status === 'archived') return 'bad'
  return 'warn'
}

export default function AdminCampaignsPanel({ users = null, tick = 0 }) {
  useLang()
  const [campaigns, setCampaigns] = useState([])
  const [statusFilter, setStatusFilter] = useState('all')
  const [draft, setDraft] = useState(emptyDraft)
  const [editingId, setEditingId] = useState(null)
  const [fetchedUsers, setFetchedUsers] = useState([])
  const [userLookupErr, setUserLookupErr] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [restricted, setRestricted] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setRestricted(false)
    try {
      const res = await api('/api/admin/campaigns')
      setCampaigns(Array.isArray(res?.campaigns) ? res.campaigns : [])
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        setRestricted(true)
        setError(err?.message || adminT('You do not have permission to manage campaigns.'))
      } else {
        setError(err?.message || adminT('Could not load campaigns.'))
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, tick])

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
    const q = userSearch.trim().toLowerCase()
    if (!q) return userList
    return userList.filter(u => `${u.name || ''} ${u.id || ''} ${u.email || ''}`.toLowerCase().includes(q))
  }, [userList, userSearch])

  const resolvedUserIds = useMemo(() => {
    const extra = draft.manualUserIds
      .split(/[\s,;]+/)
      .map(s => s.trim())
      .filter(Boolean)
    return [...new Set([...draft.userIds, ...extra])]
  }, [draft.userIds, draft.manualUserIds])

  const smsSelected = draft.channels.includes('sms')
  const maxBodyLen = smsSelected ? 1200 : 4000

  const toggleChannel = ch => {
    setDraft(prev => {
      const exists = prev.channels.includes(ch)
      const next = exists ? prev.channels.filter(c => c !== ch) : [...prev.channels, ch]
      return { ...prev, channels: next }
    })
  }

  const toggleUser = id => {
    setDraft(prev => {
      const exists = prev.userIds.includes(id)
      return {
        ...prev,
        userIds: exists ? prev.userIds.filter(x => x !== id) : [...prev.userIds, id],
      }
    })
  }

  const startEdit = campaign => {
    setError('')
    setNotice('')
    setEditingId(campaign.id)
    setDraft({
      title: campaign.title || '',
      body: campaign.body || '',
      target: campaign.target || 'all',
      userIds: Array.isArray(campaign.userIds) ? campaign.userIds : [],
      manualUserIds: '',
      channels: Array.isArray(campaign.channels) && campaign.channels.length ? campaign.channels : ['in_app'],
      promotional: !!campaign.promotional,
      scheduledAt: toDatetimeLocal(campaign.scheduledAt),
      expiresAt: toDatetimeLocal(campaign.expiresAt),
    })
  }

  const cancelEdit = () => {
    setEditingId(null)
    setDraft(emptyDraft)
  }

  const saveCampaign = async () => {
    if (busy) return
    const title = draft.title.trim()
    const body = draft.body.trim()
    if (!title) {
      setError(adminT('Campaign title is required.'))
      return
    }
    if (!body) {
      setError(adminT('Campaign message body is required.'))
      return
    }
    if (!draft.channels.length) {
      setError(adminT('Select at least one notification channel.'))
      return
    }
    if (smsSelected && body.length > 1200) {
      setError(adminT('SMS campaign content is limited to 1200 characters.'))
      return
    }
    if (draft.target === 'selected' && resolvedUserIds.length === 0) {
      setError(adminT('Select at least one target user when targeting selected users.'))
      return
    }
    if (draft.target === 'selected' && resolvedUserIds.length > 500) {
      setError(adminT('Selected audience is limited to 500 users per campaign.'))
      return
    }

    const scheduledAt = fromDatetimeLocal(draft.scheduledAt)
    const expiresAt = fromDatetimeLocal(draft.expiresAt)
    if (expiresAt !== null && scheduledAt !== null && expiresAt <= scheduledAt) {
      setError(adminT('Expiry time must be later than scheduled time.'))
      return
    }

    const payload = {
      title,
      body,
      target: draft.target,
      userIds: draft.target === 'selected' ? resolvedUserIds : [],
      channels: draft.channels,
      promotional: !!draft.promotional,
      scheduledAt,
      expiresAt,
      ...(editingId && scheduledAt === null ? { status: 'draft' } : {}),
    }

    setBusy(editingId ? 'update' : 'create')
    setError('')
    setNotice('')
    try {
      if (editingId) {
        const res = await api(`/api/admin/campaigns/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
        setNotice(adminT('Campaign "{0}" updated.', res?.campaign?.title || title))
        setEditingId(null)
      } else {
        const res = await api('/api/admin/campaigns', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        setNotice(adminT('Campaign "{0}" saved as {1}.', res?.campaign?.title || title, res?.campaign?.status || 'draft'))
      }
      setDraft(emptyDraft)
      await load()
    } catch (err) {
      setError(err?.message || adminT('Could not save campaign.'))
    } finally {
      setBusy('')
    }
  }

  const publishCampaign = campaign => {
    if (busy) return
    confirmSheet({
      title: adminT('Publish campaign "{0}" now?', campaign.title),
      message: adminT(
        'Deliveries will be queued immediately for target "{0}" across {1}. Opted-out or unverified users are automatically skipped.',
        campaign.target,
        (campaign.channels || []).map(c => adminT(CHANNEL_LABELS[c] || c)).join(', '),
      ),
      confirmText: adminT('Publish campaign'),
      onConfirm: async () => {
        setBusy('publish-' + campaign.id)
        setError('')
        setNotice('')
        try {
          const res = await api(`/api/admin/campaigns/${encodeURIComponent(campaign.id)}/publish`, {
            method: 'POST',
            body: '{}',
          })
          setNotice(
            adminT(
              'Published "{0}": {1} targeted, {2} queued, {3} skipped.',
              campaign.title,
              res?.targeted ?? 0,
              res?.queued ?? 0,
              res?.skipped ?? 0,
            ),
          )
          await load()
        } catch (err) {
          setError(err?.message || adminT('Could not publish campaign.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const deleteCampaign = campaign => {
    if (busy) return
    confirmSheet({
      title: adminT('Delete campaign "{0}"?', campaign.title),
      message: adminT('This removes the campaign record permanently.'),
      confirmText: adminT('Delete campaign'),
      danger: true,
      onConfirm: async () => {
        setBusy('delete-' + campaign.id)
        setError('')
        setNotice('')
        try {
          await api(`/api/admin/campaigns/${encodeURIComponent(campaign.id)}`, { method: 'DELETE' })
          if (editingId === campaign.id) cancelEdit()
          setNotice(adminT('Campaign "{0}" deleted.', campaign.title))
          await load()
        } catch (err) {
          setError(err?.message || adminT('Could not delete campaign.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const visibleCampaigns = useMemo(() => {
    if (statusFilter === 'all') return campaigns
    return campaigns.filter(c => c.status === statusFilter)
  }, [campaigns, statusFilter])

  if (restricted && !campaigns.length && !loading) {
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
              <Icon name="chat" />
              <span>{editingId ? adminT('Edit campaign') : adminT('Create campaign')}</span>
            </h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Draft, schedule, and publish targeted announcements across In-App, Email, SMS, WhatsApp, and Push while honoring user notification consent.')}
            </div>
          </div>
          <Button type="button" size="sm" icon="reset" disabled={loading || !!busy} onClick={load}>
            {loading ? adminT('Loading…') : adminT('Refresh')}
          </Button>
        </div>

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
        {notice && <div className="adm-result ok" role="status"><b>{adminT('Campaign updated')}</b>{notice}</div>}

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <label className="adm-field" style={{ flex: '2 1 240px' }}>
            <span>{adminT('Campaign title')}</span>
            <TextField
              maxLength={160}
              value={draft.title}
              onChange={e => setDraft(prev => ({ ...prev, title: e.target.value }))}
              placeholder={adminT('e.g. Summer challenge starts Monday')}
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 200px' }}>
            <span>{adminT('Target audience')}</span>
            <select
              className="adm-select"
              value={draft.target}
              onChange={e => setDraft(prev => ({ ...prev, target: e.target.value }))}
            >
              {TARGETS.map(([val, label]) => (
                <option key={val} value={val}>{adminT(label)}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="adm-field">
          <span>{adminT('Message body')}</span>
          <TextArea
            rows={4}
            maxLength={maxBodyLen}
            value={draft.body}
            onChange={e => setDraft(prev => ({ ...prev, body: e.target.value }))}
            placeholder={adminT('Write the announcement body sent to recipients.')}
          />
        </label>
        <div className="adm-hint">
          {smsSelected
            ? adminT('{0} / 1200 characters (SMS channel limits body to 1200 characters).', draft.body.length)
            : adminT('{0} / 4000 characters.', draft.body.length)}
        </div>

        <div style={{ margin: '8px 0 12px' }}>
          <div className="adm-group-t">{adminT('Delivery channels')}</div>
          <div className="adm-chips" role="group" aria-label={adminT('Campaign delivery channels')}>
            {CHANNELS.map(ch => {
              const on = draft.channels.includes(ch)
              return (
                <button
                  key={ch}
                  type="button"
                  className={'chip' + (on ? ' on' : '')}
                  aria-pressed={on}
                  onClick={() => toggleChannel(ch)}
                >
                  {adminT(CHANNEL_LABELS[ch])}
                </button>
              )
            })}
          </div>
        </div>

        <div className="row between" style={{ gap: 10, padding: '8px 0', borderTop: 'var(--hair) solid var(--sep)', borderBottom: 'var(--hair) solid var(--sep)', marginBottom: 10 }}>
          <div>
            <b style={{ fontSize: 'var(--fs-subhead)' }}>{adminT('Promotional campaign')}</b>
            <div className="adm-hint" style={{ margin: '2px 0 0' }}>
              {adminT('When enabled, users who opted out of marketing notifications are skipped during delivery.')}
            </div>
          </div>
          <Switch
            type="button"
            checked={!!draft.promotional}
            disabled={!!busy}
            aria-label={adminT('Promotional campaign')}
            onChange={val => setDraft(prev => ({ ...prev, promotional: val }))}
          />
        </div>

        {draft.target === 'selected' && (
          <div style={{ padding: 10, borderRadius: 'var(--r)', background: 'var(--surface-2)', marginBottom: 10 }}>
            <div className="row between" style={{ gap: 8, marginBottom: 6 }}>
              <b>{adminT('Selected users ({0} / 500)', resolvedUserIds.length)}</b>
              {resolvedUserIds.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setDraft(prev => ({ ...prev, userIds: [], manualUserIds: '' }))}
                >
                  {adminT('Clear selection')}
                </Button>
              )}
            </div>
            {!userLookupErr && userList.length > 0 && (
              <>
                <div className="adm-search" style={{ marginTop: 4 }}>
                  <Icon name="magnifier" />
                  <input
                    value={userSearch}
                    onChange={e => setUserSearch(e.target.value)}
                    placeholder={adminT('Filter users to select…')}
                    aria-label={adminT('Filter target users')}
                  />
                </div>
                <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {filteredUsers.map(u => {
                    const checked = draft.userIds.includes(u.id)
                    return (
                      <label key={u.id} className="row" style={{ gap: 8, padding: '4px 2px', fontSize: 'var(--fs-footnote)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleUser(u.id)}
                        />
                        <span>{u.name} · <span className="dim">{u.id}</span></span>
                      </label>
                    )
                  })}
                </div>
              </>
            )}
            <label className="adm-field" style={{ marginTop: 8, marginBottom: 0 }}>
              <span>{adminT('Additional user IDs (comma or space separated)')}</span>
              <TextField
                value={draft.manualUserIds}
                onChange={e => setDraft(prev => ({ ...prev, manualUserIds: e.target.value }))}
                placeholder="usr_1, usr_2"
              />
            </label>
          </div>
        )}

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="adm-field" style={{ flex: '1 1 200px' }}>
            <span>{adminT('Schedule publish time (optional — blank saves as draft)')}</span>
            <TextField
              type="datetime-local"
              value={draft.scheduledAt}
              onChange={e => setDraft(prev => ({ ...prev, scheduledAt: e.target.value }))}
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 200px' }}>
            <span>{adminT('Expiry time (optional)')}</span>
            <TextField
              type="datetime-local"
              value={draft.expiresAt}
              onChange={e => setDraft(prev => ({ ...prev, expiresAt: e.target.value }))}
            />
          </label>
        </div>

        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={saveCampaign}>
            {busy === 'create' || busy === 'update'
              ? adminT('Saving…')
              : editingId
                ? adminT('Save campaign changes')
                : draft.scheduledAt
                  ? adminT('Schedule campaign')
                  : adminT('Save draft')}
          </Button>
          {editingId && (
            <Button type="button" disabled={!!busy} onClick={cancelEdit}>
              {adminT('Cancel edit')}
            </Button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          <div>
            <h3 style={{ margin: '0 0 2px' }}>{adminT('Campaigns')}</h3>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Published and expired campaigns are immutable. Draft and scheduled campaigns can be edited or published immediately.')}
            </div>
          </div>
          <span className="adm-pill">{adminT('{0} shown', visibleCampaigns.length)}</span>
        </div>

        <div className="adm-chips" role="group" aria-label={adminT('Campaign status filters')} style={{ marginBottom: 12 }}>
          {STATUS_FILTERS.map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={'chip' + (statusFilter === val ? ' on' : '')}
              aria-pressed={statusFilter === val}
              onClick={() => setStatusFilter(val)}
            >
              {adminT(label)}
            </button>
          ))}
        </div>

        {loading && !campaigns.length ? (
          <div className="adm-empty" role="status">{adminT('Loading campaigns…')}</div>
        ) : visibleCampaigns.length === 0 ? (
          <div className="adm-empty">{adminT('No campaigns match the selected status filter.')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleCampaigns.map(c => {
              const targetLabel = TARGETS.find(([v]) => v === c.target)?.[1] || c.target
              const editable = c.status === 'draft' || c.status === 'scheduled'
              return (
                <div
                  key={c.id}
                  style={{
                    padding: 12,
                    borderRadius: 'var(--r)',
                    border: '1px solid var(--raised-line)',
                    background: 'var(--surface-2)',
                  }}
                >
                  <div className="row between" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <b style={{ fontSize: 'var(--fs-callout)' }}>{c.title}</b>
                        <span className={'adm-pill ' + statusTone(c.status)}>{adminT(c.status)}</span>
                        {c.promotional && <span className="adm-pill acc">{adminT('promotional')}</span>}
                      </div>
                      <div className="adm-hint" style={{ margin: '4px 0' }}>
                        {adminT('Target: {0}', adminT(targetLabel))}
                        {c.target === 'selected' ? ` (${(c.userIds || []).length})` : ''}
                        {' · '}
                        {adminT('Channels: {0}', (c.channels || []).map(ch => adminT(CHANNEL_LABELS[ch] || ch)).join(', '))}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {editable && (
                        <>
                          <Button type="button" size="sm" variant="primary" disabled={!!busy} onClick={() => publishCampaign(c)}>
                            {busy === 'publish-' + c.id ? adminT('Publishing…') : adminT('Publish now')}
                          </Button>
                          <Button type="button" size="sm" icon="pencil" disabled={!!busy} onClick={() => startEdit(c)}>
                            {adminT('Edit')}
                          </Button>
                        </>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        icon="trash"
                        aria-label={adminT('Delete campaign {0}', c.title)}
                        disabled={!!busy}
                        onClick={() => deleteCampaign(c)}
                      >
                        {adminT('Delete')}
                      </Button>
                    </div>
                  </div>

                  <div style={{ fontSize: 'var(--fs-footnote)', whiteSpace: 'pre-wrap', margin: '6px 0' }}>
                    {c.body}
                  </div>

                  <div className="row" style={{ gap: 10, flexWrap: 'wrap', fontSize: 'var(--fs-caption)', color: 'var(--label-2)' }}>
                    <span>{adminT('Created: {0}', fmtTime(c.createdAt))}</span>
                    {c.scheduledAt && <span>{adminT('Scheduled: {0}', fmtTime(c.scheduledAt))}</span>}
                    {c.publishedAt && <span>{adminT('Published: {0}', fmtTime(c.publishedAt))}</span>}
                    {c.expiresAt && <span>{adminT('Expires: {0}', fmtTime(c.expiresAt))}</span>}
                    {c.status === 'published' && c.stats && (
                      <span>
                        {adminT('Delivery stats: {0} targeted · {1} queued · {2} skipped',
                          c.stats.targeted ?? 0,
                          c.stats.queued ?? 0,
                          c.stats.skipped ?? 0)}
                      </span>
                    )}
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
