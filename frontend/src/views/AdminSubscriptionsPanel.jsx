import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'

const DAY_MS = 86400000
const fmtTime = ts => (ts ? new Date(ts).toLocaleString() : '—')

const RENEWAL_OPTIONS = [
  ['manual', 'Manual renewal'],
  ['auto-free', 'Auto-renew (free plans only)'],
  ['cancel-at-end', 'Cancel at period end'],
]

const SUB_FILTERS = [
  ['all', 'All'],
  ['active', 'Active'],
  ['trial', 'Trials'],
  ['expiring', 'Expiring (7d)'],
  ['expired', 'Expired'],
]

function formatMinor(minor, currency) {
  if (minor == null || minor === '') return adminT('Not priced')
  const n = Number(minor)
  if (!Number.isFinite(n)) return adminT('Not priced')
  if (!currency) return `${n} ${adminT('minor')}`
  try {
    const fmt = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2
    return fmt.format(n / (10 ** digits))
  } catch {
    return `${currency} ${n}`
  }
}

export default function AdminSubscriptionsPanel({ users = null, tick = 0, onChanged = null, onOpenUser = null }) {
  useLang()
  const [data, setData] = useState(null)
  const [planDraft, setPlanDraft] = useState([])
  const [savedPlanIds, setSavedPlanIds] = useState([])
  const [editingPlanIndex, setEditingPlanIndex] = useState(null)
  const [trialDraft, setTrialDraft] = useState({ trialEnabled: true, trialDays: 7, renewalPolicy: 'manual', selfServeEnabled: true })
  const [fetchedUsers, setFetchedUsers] = useState([])
  const [userLookupErr, setUserLookupErr] = useState(false)
  const [grant, setGrant] = useState({ userId: '', manualUserId: '', planId: '', days: '30', reason: '' })
  const [subFilter, setSubFilter] = useState('all')
  const [subSearch, setSubSearch] = useState('')
  const [extendTarget, setExtendTarget] = useState(null) // { id, userName, planName, days, reason }
  const [cancelReason, setCancelReason] = useState('')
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
      const res = await api('/api/admin/subscriptions')
      setData(res)
      const plans = (res?.plans || []).map(row => ({
        ...row,
        renewalPolicy: row.renewalPolicy || 'manual',
      }))
      setPlanDraft(plans)
      setSavedPlanIds(plans.map(p => p.id))
      setTrialDraft({
        trialEnabled: res?.config?.trialEnabled !== false,
        trialDays: res?.config?.trialDays ?? 7,
        renewalPolicy: res?.config?.renewalPolicy || 'manual',
        selfServeEnabled: res?.config?.selfServeEnabled !== false,
      })
      setGrant(g => ({
        ...g,
        planId: g.planId && plans.some(p => p.id === g.planId) ? g.planId : (plans[0]?.id || ''),
      }))
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        setRestricted(true)
        setError(err?.message || adminT('You do not have permission to view subscription management.'))
      } else {
        setError(err?.message || adminT('Could not load subscriptions and plans.'))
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
  const stats = data?.stats || {}
  const gateway = data?.paymentGateway || data?.config?.paymentGateway || null
  const gatewayEnabled = !!gateway?.enabled && (gateway?.provider !== 'zetpay' || !!gateway?.hasApiKey)

  const updatePlan = (index, patch) => {
    setPlanDraft(rows => rows.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const addPlan = () => {
    const id = `custom-${Date.now()}`
    setPlanDraft(rows => [
      ...rows,
      {
        id,
        name: 'New plan',
        description: '',
        durationDays: 30,
        durationMonths: 0,
        priceMinor: null,
        promotionalPriceMinor: null,
        currency: null,
        renewalPolicy: trialDraft.renewalPolicy || 'manual',
        enabled: false,
        visible: true,
        trialAvailable: true,
      },
    ])
    setEditingPlanIndex(planDraft.length)
  }

  const saveConfig = async () => {
    if (busy) return
    const trialDays = Number(trialDraft.trialDays)
    if (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 90) {
      setError(adminT('Trial duration must be an integer between 1 and 90 days.'))
      return
    }
    if (!planDraft.length) {
      setError(adminT('At least one subscription plan is required.'))
      return
    }
    const normalizedPlans = planDraft.map(plan => ({
      ...plan,
      id: String(plan.id || '').trim().toLowerCase(),
      name: String(plan.name || '').trim(),
      description: String(plan.description || '').trim(),
      durationDays: Number(plan.durationDays) || 0,
      durationMonths: Number(plan.durationMonths) || 0,
      priceMinor: plan.priceMinor == null || plan.priceMinor === '' ? null : Number(plan.priceMinor),
      promotionalPriceMinor: plan.promotionalPriceMinor == null || plan.promotionalPriceMinor === '' ? null : Number(plan.promotionalPriceMinor),
      currency: plan.currency == null || String(plan.currency).trim() === '' ? null : String(plan.currency).trim().toUpperCase(),
      renewalPolicy: plan.renewalPolicy || 'manual',
      enabled: plan.enabled !== false,
      visible: plan.visible !== false,
      trialAvailable: plan.trialAvailable !== false,
    }))
    for (const p of normalizedPlans) {
      if ((p.priceMinor !== null || p.promotionalPriceMinor !== null) && !p.currency) {
        setError(adminT('Plan "{0}" requires a 3-letter currency code (e.g. INR, USD) when a price is set.', p.name || p.id))
        return
      }
      if (p.priceMinor !== null && p.promotionalPriceMinor !== null && p.promotionalPriceMinor > p.priceMinor) {
        setError(adminT('Promotional price for "{0}" cannot exceed the regular price.', p.name || p.id))
        return
      }
    }

    setBusy('save-config')
    setError('')
    setNotice('')
    try {
      const res = await api('/api/admin/subscriptions/config', {
        method: 'PUT',
        body: JSON.stringify({
          trialEnabled: !!trialDraft.trialEnabled,
          trialDays,
          renewalPolicy: trialDraft.renewalPolicy || 'manual',
          selfServeEnabled: trialDraft.selfServeEnabled !== false,
          plans: normalizedPlans,
        }),
      })
      const nextPlans = (res?.plans || normalizedPlans).map(row => ({ ...row, renewalPolicy: row.renewalPolicy || 'manual' }))
      setPlanDraft(nextPlans)
      setSavedPlanIds(nextPlans.map(p => p.id))
      setData(prev => (prev ? { ...prev, config: res?.config || prev.config, plans: nextPlans } : prev))
      setNotice(adminT('Trial, free switching, and plan configuration saved. Existing price and currency metadata are preserved.'))
      setEditingPlanIndex(null)
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not save subscription configuration.'))
    } finally {
      setBusy('')
    }
  }

  const removePlan = (plan, index) => {
    const isSaved = savedPlanIds.includes(plan.id)
    if (!isSaved) {
      setPlanDraft(rows => rows.filter((_, i) => i !== index))
      return
    }
    confirmSheet({
      title: adminT('Delete plan "{0}"?', plan.name || plan.id),
      message: adminT('Plans with active subscriptions or the last remaining plan cannot be deleted. Historical records keep their snapshot.'),
      confirmText: adminT('Delete plan'),
      danger: true,
      onConfirm: async () => {
        setBusy('delete-plan-' + plan.id)
        setError('')
        setNotice('')
        try {
          await api('/api/admin/subscriptions/plan?planId=' + encodeURIComponent(plan.id), { method: 'DELETE' })
          setNotice(adminT('Plan "{0}" deleted.', plan.name || plan.id))
          await load()
          onChanged?.()
        } catch (err) {
          setError(err?.message || adminT('Could not delete plan.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const grantTargetUserId = (grant.manualUserId.trim() || grant.userId).trim()
  const grantAccess = async () => {
    if (!grantTargetUserId || busy) return
    const customDays = !grant.planId ? Number.parseInt(grant.days, 10) : undefined
    if (!grant.planId && (!Number.isInteger(customDays) || customDays < 1 || customDays > 3660)) {
      setError(adminT('Enter a custom duration between 1 and 3660 days.'))
      return
    }
    setBusy('grant')
    setError('')
    setNotice('')
    try {
      const res = await api('/api/admin/subscriptions/grant', {
        method: 'POST',
        body: JSON.stringify({
          userId: grantTargetUserId,
          planId: grant.planId,
          ...(customDays ? { days: customDays } : {}),
          reason: grant.reason.trim(),
        }),
      })
      const targetName = userList.find(u => u.id === grantTargetUserId)?.name || grantTargetUserId
      setNotice(adminT('Manual {0} access granted to {1}. No payment was recorded.', res?.subscription?.planName || adminT('plan'), targetName))
      setGrant(prev => ({ ...prev, reason: '' }))
      await load()
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not grant manual access.'))
    } finally {
      setBusy('')
    }
  }

  const quickExtend = async (row, days, reasonText) => {
    if (busy) return
    const intDays = Number.parseInt(days, 10)
    if (!Number.isInteger(intDays) || intDays < 1 || intDays > 3660) {
      setError(adminT('Extension must be an integer between 1 and 3660 days.'))
      return
    }
    setBusy('extend-' + row.id)
    setError('')
    setNotice('')
    try {
      await api('/api/admin/subscriptions/extend', {
        method: 'POST',
        body: JSON.stringify({
          subscriptionId: row.id,
          days: intDays,
          reason: String(reasonText || '').trim() || adminT('Extended from subscription panel'),
        }),
      })
      setNotice(adminT('{0} for {1} extended by {2} days.', row.planName, row.userName || row.userId, intDays))
      setExtendTarget(null)
      await load()
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not extend subscription.'))
    } finally {
      setBusy('')
    }
  }

  const requestCancel = row => {
    confirmSheet({
      title: adminT('Cancel {0} for {1}?', row.planName || adminT('subscription'), row.userName || row.userId),
      message: adminT('Access stops immediately and the cancellation is recorded in the audit log.'),
      confirmText: adminT('Cancel subscription'),
      danger: true,
      onConfirm: async () => {
        setBusy('cancel-' + row.id)
        setError('')
        setNotice('')
        try {
          await api('/api/admin/subscriptions/cancel', {
            method: 'POST',
            body: JSON.stringify({
              subscriptionId: row.id,
              reason: cancelReason.trim() || adminT('Cancelled by admin'),
            }),
          })
          setNotice(adminT('Subscription cancelled for {0}.', row.userName || row.userId))
          setCancelReason('')
          await load()
          onChanged?.()
        } catch (err) {
          setError(err?.message || adminT('Could not cancel subscription.'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const filteredSubs = useMemo(() => {
    const now = Date.now()
    const needle = subSearch.trim().toLowerCase()
    return (data?.subscriptions || []).filter(row => {
      if (needle && !`${row.userName || ''} ${row.userId || ''} ${row.planName || ''} ${row.planId || ''}`.toLowerCase().includes(needle)) {
        return false
      }
      if (subFilter === 'all') return true
      if (subFilter === 'active') return row.status === 'active'
      if (subFilter === 'trial') return row.kind === 'trial'
      if (subFilter === 'expiring') {
        return row.status === 'active' && Number.isFinite(row.expiresAt) && row.expiresAt > now && row.expiresAt - now <= 7 * DAY_MS
      }
      if (subFilter === 'expired') return row.status === 'expired' || row.status === 'cancelled'
      return true
    })
  }, [data?.subscriptions, subSearch, subFilter])

  if (loading && !data) {
    return (
      <div className="card">
        <div className="adm-empty" role="status">{adminT('Loading subscriptions and plans…')}</div>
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
              <Icon name="crown" />
              <span>{adminT('Subscriptions & Plans')}</span>
            </h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Server-managed trials, plan pricing metadata, manual grants, and subscriber lifecycle controls.')}
            </div>
          </div>
          <Button type="button" size="sm" icon="reset" disabled={loading || !!busy} onClick={load}>
            {loading ? adminT('Loading…') : adminT('Refresh')}
          </Button>
        </div>

        <div className={'adm-result ' + (gatewayEnabled ? 'ok' : 'bad')}>
          <b>{gatewayEnabled ? adminT('Payment gateway connected: {0} ({1})', gateway.provider, gateway.mode || 'test') : adminT('Online GymOn checkout disabled')}</b>
          {gatewayEnabled
            ? adminT('Online checkout creates pending gateway transactions confirmed by verified server webhooks.')
            : (gateway?.reason || adminT('No GymOn payment gateway has been selected or configured. Plan prices below are admin configuration only; no payment is accepted and no subscription is activated client-side.'))}
        </div>

        <div className="adm-analytics-metrics compact">
          <div className="adm-analytics-metric">
            <span>{adminT('Total subscribers')}</span>
            <strong>{stats.totalSubscribers ?? 0}</strong>
            <small>{adminT('Paid & manual accounts')}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Active subscriptions')}</span>
            <strong>{stats.activeSubscriptions ?? 0}</strong>
            <small>{adminT('{0} expired', stats.expiredSubscriptions ?? 0)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Active trials')}</span>
            <strong>{stats.activeTrials ?? 0}</strong>
            <small>{adminT('{0} expired trials', stats.expiredTrials ?? 0)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Expiring in 7 days')}</span>
            <strong>{stats.upcomingExpirations ?? 0}</strong>
            <small>{adminT('Trials & subscriptions')}</small>
          </div>
        </div>

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
        {notice && <div className="adm-result ok" role="status"><b>{adminT('Saved')}</b>{notice}</div>}
      </div>

      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
          <div>
            <h3 style={{ margin: '0 0 2px' }}>{adminT('Trial & plan configuration')}</h3>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('One free trial per account once email and phone are verified. Modifying a plan preserves existing price and currency metadata unless you explicitly edit them.')}
            </div>
            <div className="adm-hint" style={{ marginTop: 4 }}>
              {adminT('For INR, enter prices in paise (₹100 = 10000). Set an explicit zero price for a free plan. A blank price is unconfigured and cannot be activated; a positive price requires verified checkout.')}
            </div>
          </div>
          <Button type="button" size="sm" icon="plus" disabled={!!busy} onClick={addPlan}>
            {adminT('Add plan')}
          </Button>
        </div>

        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0 14px' }}>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <Switch
              type="button"
              checked={!!trialDraft.trialEnabled}
              disabled={!!busy}
              aria-label={adminT('Enable new free trials')}
              onChange={val => setTrialDraft(v => ({ ...v, trialEnabled: val }))}
            />
            <span style={{ fontSize: 'var(--fs-subhead)', fontWeight: 600 }}>{adminT('Enable new free trials')}</span>
          </div>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <Switch
              type="button"
              checked={trialDraft.selfServeEnabled !== false}
              disabled={!!busy}
              aria-label={adminT('Enable free self-service plan switching')}
              onChange={val => setTrialDraft(v => ({ ...v, selfServeEnabled: val }))}
            />
            <span style={{ fontSize: 'var(--fs-subhead)', fontWeight: 600 }}>{adminT('Enable free self-service plan switching')}</span>
          </div>
          <label className="adm-field" style={{ width: 150, margin: 0 }}>
            <span>{adminT('Trial days (1–90)')}</span>
            <TextField
              type="number"
              min={1}
              max={90}
              value={trialDraft.trialDays}
              onChange={e => setTrialDraft(v => ({ ...v, trialDays: e.target.value === '' ? '' : Number(e.target.value) }))}
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 200px', margin: 0 }}>
            <span>{adminT('Default renewal policy')}</span>
            <select
              className="adm-select"
              value={trialDraft.renewalPolicy || 'manual'}
              onChange={e => setTrialDraft(v => ({ ...v, renewalPolicy: e.target.value }))}
            >
              {RENEWAL_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>{adminT(label)}</option>
              ))}
            </select>
          </label>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {planDraft.map((plan, index) => {
            const isMonths = !!plan.durationMonths && !plan.durationDays
            const durationValue = isMonths ? plan.durationMonths : (plan.durationDays || 1)
            const isSaved = savedPlanIds.includes(plan.id)
            const effectivePrice = plan.promotionalPriceMinor ?? plan.priceMinor
            const isConfigured = Number.isSafeInteger(effectivePrice) && effectivePrice >= 0 && !!plan.currency
            const isPaidPlan = Number.isSafeInteger(effectivePrice) && effectivePrice > 0 && !!plan.currency
            return (
              <div
                key={plan.id + '-' + index}
                style={{
                  padding: 12,
                  borderRadius: 'var(--r)',
                  border: '1px solid var(--raised-line)',
                  background: 'var(--surface-2)',
                }}
              >
                <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <b>{plan.name || plan.id}</b>
                    <span className={'adm-pill ' + (plan.enabled !== false ? 'ok' : 'bad')}>
                      {plan.enabled !== false ? adminT('enabled') : adminT('disabled')}
                    </span>
                    <span className="adm-pill">{!isConfigured ? adminT('Not configured') : isPaidPlan ? adminT('Paid') : adminT('Free')}</span>
                    <span className="adm-pill">
                      {formatMinor(effectivePrice, plan.currency)}
                    </span>
                    {!isSaved && <span className="adm-pill warn">{adminT('unsaved')}</span>}
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <Button type="button" size="sm" icon="pencil" disabled={!!busy} onClick={() => setEditingPlanIndex(index)}>{adminT('Edit')}</Button>
                    <Button type="button" size="sm" variant="danger" icon="trash" disabled={!!busy} aria-label={adminT('Delete plan {0}', plan.name || plan.id)} onClick={() => removePlan(plan, index)}>{adminT('Delete')}</Button>
                  </div>
                </div>

                {editingPlanIndex === index && createPortal(<div className="adm-plan-dialog-wrap" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setEditingPlanIndex(null) }}>
                <div className="adm-plan-dialog" role="dialog" aria-modal="true" aria-labelledby="adm-plan-editor-title">
                <div className="row between" style={{ gap: 12, marginBottom: 14 }}>
                  <div><h3 id="adm-plan-editor-title" style={{ margin: '0 0 3px' }}>{adminT('Edit plan: {0}', plan.name || plan.id)}</h3><div className="adm-lead" style={{ margin: 0 }}>{adminT('Update the plan details, price, currency, and availability.')}</div></div>
                  <Button type="button" size="sm" icon="xmark" aria-label={adminT('Close')} onClick={() => setEditingPlanIndex(null)}>{adminT('Close')}</Button>
                </div>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <label className="adm-field" style={{ flex: '1 1 170px' }}>
                    <span>{adminT('Plan name')}</span>
                    <TextField
                      maxLength={80}
                      value={plan.name || ''}
                      onChange={e => updatePlan(index, { name: e.target.value })}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '1 1 140px' }}>
                    <span>{adminT('Plan ID')}</span>
                    <TextField
                      maxLength={40}
                      value={plan.id || ''}
                      onChange={e => updatePlan(index, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '2 1 220px' }}>
                    <span>{adminT('Description')}</span>
                    <TextField
                      maxLength={500}
                      value={plan.description || ''}
                      placeholder={adminT('Optional plan summary')}
                      onChange={e => updatePlan(index, { description: e.target.value })}
                    />
                  </label>
                </div>

                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <label className="adm-field" style={{ flex: '1 1 110px' }}>
                    <span>{adminT('Duration')}</span>
                    <TextField
                      type="number"
                      min={1}
                      max={isMonths ? 120 : 3660}
                      value={durationValue}
                      onChange={e => {
                        const n = Math.max(1, Number(e.target.value) || 1)
                        updatePlan(index, isMonths ? { durationMonths: n, durationDays: 0 } : { durationDays: n, durationMonths: 0 })
                      }}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '1 1 120px' }}>
                    <span>{adminT('Unit')}</span>
                    <select
                      className="adm-select"
                      value={isMonths ? 'months' : 'days'}
                      onChange={e => updatePlan(index, e.target.value === 'months' ? { durationDays: 0, durationMonths: 1 } : { durationDays: 30, durationMonths: 0 })}
                    >
                      <option value="days">{adminT('days')}</option>
                      <option value="months">{adminT('months')}</option>
                    </select>
                  </label>
                  <label className="adm-field" style={{ flex: '1 1 130px' }}>
                    <span>{adminT('Price (paise / minor units)')}</span>
                    <TextField
                      type="number"
                      min={0}
                      placeholder={adminT('Not set')}
                      value={plan.priceMinor ?? ''}
                      onChange={e => updatePlan(index, { priceMinor: e.target.value === '' ? null : Number(e.target.value) })}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '1 1 140px' }}>
                    <span>{adminT('Promo (minor units)')}</span>
                    <TextField
                      type="number"
                      min={0}
                      placeholder={adminT('None')}
                      value={plan.promotionalPriceMinor ?? ''}
                      onChange={e => updatePlan(index, { promotionalPriceMinor: e.target.value === '' ? null : Number(e.target.value) })}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '0 1 96px' }}>
                    <span>{adminT('Currency')}</span>
                    <TextField
                      maxLength={3}
                      placeholder="INR"
                      value={plan.currency || ''}
                      onChange={e => updatePlan(index, { currency: e.target.value ? e.target.value.toUpperCase() : null })}
                    />
                  </label>
                  <label className="adm-field" style={{ flex: '1 1 170px' }}>
                    <span>{adminT('Renewal policy')}</span>
                    <select
                      className="adm-select"
                      value={plan.renewalPolicy || 'manual'}
                      onChange={e => updatePlan(index, { renewalPolicy: e.target.value })}
                    >
                      {RENEWAL_OPTIONS.map(([val, label]) => (
                        <option key={val} value={val}>{adminT(label)}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginTop: 4 }}>
                  <label className="row" style={{ gap: 8, fontSize: 'var(--fs-footnote)' }}>
                    <input
                      type="checkbox"
                      checked={plan.enabled !== false}
                      onChange={e => updatePlan(index, { enabled: e.target.checked })}
                    />
                    {adminT('Enabled')}
                  </label>
                  <label className="row" style={{ gap: 8, fontSize: 'var(--fs-footnote)' }}>
                    <input
                      type="checkbox"
                      checked={plan.visible !== false}
                      onChange={e => updatePlan(index, { visible: e.target.checked })}
                    />
                    {adminT('Visible to users')}
                  </label>
                  <label className="row" style={{ gap: 8, fontSize: 'var(--fs-footnote)' }}>
                    <input
                      type="checkbox"
                      checked={plan.trialAvailable !== false}
                      onChange={e => updatePlan(index, { trialAvailable: e.target.checked })}
                    />
                    {adminT('Trial eligible')}
                  </label>
                </div>
                <div className="adm-actions" style={{ position: 'sticky', bottom: -18, padding: '12px 0 4px', background: 'var(--surface-1)' }}>
                  <Button type="button" variant="primary" disabled={!!busy} onClick={saveConfig}>{busy === 'save-config' ? adminT('Saving…') : adminT('Save plan changes')}</Button>
                  <Button type="button" disabled={!!busy} onClick={() => setEditingPlanIndex(null)}>{adminT('Cancel')}</Button>
                </div>
                </div>
                </div>, document.body)}
              </div>
            )
          })}
        </div>

        <div className="adm-actions" style={{ marginTop: 12 }}>
          <Button type="button" variant="primary" disabled={!!busy} onClick={saveConfig}>
            {busy === 'save-config' ? adminT('Saving…') : adminT('Save trial & plan configuration')}
          </Button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 4px' }}>{adminT('Grant manual subscription access')}</h3>
        <div className="adm-lead">
          {adminT('Grants audited manual access without recording a payment. Use Payments to record verified offline receipts.')}
        </div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          {!userLookupErr && userList.length > 0 && (
            <label className="adm-field" style={{ flex: '1 1 200px' }}>
              <span>{adminT('User')}</span>
              <select
                className="adm-select"
                value={grant.userId}
                onChange={e => setGrant(g => ({ ...g, userId: e.target.value, manualUserId: '' }))}
              >
                <option value="">{adminT('Choose user…')}</option>
                {userList.map(u => (
                  <option key={u.id} value={u.id}>{u.name} · {u.id}</option>
                ))}
              </select>
            </label>
          )}
          <label className="adm-field" style={{ flex: '1 1 160px' }}>
            <span>{userList.length > 0 && !userLookupErr ? adminT('Or user ID') : adminT('User ID')}</span>
            <TextField
              value={grant.manualUserId}
              onChange={e => setGrant(g => ({ ...g, manualUserId: e.target.value }))}
              placeholder="usr_..."
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 180px' }}>
            <span>{adminT('Plan or custom duration')}</span>
            <select
              className="adm-select"
              value={grant.planId}
              onChange={e => setGrant(g => ({ ...g, planId: e.target.value }))}
            >
              {(data?.plans || planDraft).map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
              <option value="">{adminT('Custom duration (days)')}</option>
            </select>
          </label>
          {!grant.planId && (
            <label className="adm-field" style={{ flex: '0 1 130px' }}>
              <span>{adminT('Days (1–3660)')}</span>
              <TextField
                type="number"
                min={1}
                max={3660}
                value={grant.days}
                onChange={e => setGrant(g => ({ ...g, days: e.target.value }))}
              />
            </label>
          )}
          <label className="adm-field" style={{ flex: '2 1 220px' }}>
            <span>{adminT('Audit reason')}</span>
            <TextField
              maxLength={240}
              value={grant.reason}
              onChange={e => setGrant(g => ({ ...g, reason: e.target.value }))}
              placeholder={adminT('Reason for manual grant')}
            />
          </label>
        </div>
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!grantTargetUserId || !!busy} onClick={grantAccess}>
            {busy === 'grant' ? adminT('Granting…') : adminT('Grant manual access')}
          </Button>
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: '0 0 2px' }}>{adminT('Subscribers & subscription history')}</h3>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Extend active access or cancel subscriptions with full audit tracking.')}
            </div>
          </div>
          <span className="adm-pill">{adminT('{0} shown', filteredSubs.length)}</span>
        </div>

        <div className="adm-search">
          <Icon name="magnifier" />
          <input
            value={subSearch}
            onChange={e => setSubSearch(e.target.value)}
            placeholder={adminT('Search by user name, user ID, or plan')}
            aria-label={adminT('Search subscriptions')}
          />
          {subSearch && (
            <button
              type="button"
              className="adm-search-clear"
              aria-label={adminT('Clear search')}
              onClick={() => setSubSearch('')}
            >
              <Icon name="xmark" />
            </button>
          )}
        </div>

        <div className="adm-chips" role="group" aria-label={adminT('Subscription filters')} style={{ margin: '8px 0 12px' }}>
          {SUB_FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={'chip' + (subFilter === id ? ' on' : '')}
              aria-pressed={subFilter === id}
              onClick={() => setSubFilter(id)}
            >
              {adminT(label)}
            </button>
          ))}
        </div>

        {extendTarget && (
          <div className="adm-result" style={{ marginBottom: 12 }}>
            <b>{adminT('Custom extend · {0} ({1})', extendTarget.userName || extendTarget.userId, extendTarget.planName)}</b>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              <label className="adm-field" style={{ flex: '0 1 130px', margin: 0 }}>
                <span>{adminT('Days (1–3660)')}</span>
                <TextField
                  type="number"
                  min={1}
                  max={3660}
                  value={extendTarget.days}
                  onChange={e => setExtendTarget(t => ({ ...t, days: e.target.value }))}
                />
              </label>
              <label className="adm-field" style={{ flex: '1 1 220px', margin: 0 }}>
                <span>{adminT('Audit reason')}</span>
                <TextField
                  maxLength={240}
                  value={extendTarget.reason}
                  placeholder={adminT('Reason for extension')}
                  onChange={e => setExtendTarget(t => ({ ...t, reason: e.target.value }))}
                />
              </label>
            </div>
            <div className="adm-actions">
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={!!busy}
                onClick={() => quickExtend(extendTarget, extendTarget.days, extendTarget.reason)}
              >
                {adminT('Apply extension')}
              </Button>
              <Button type="button" size="sm" onClick={() => setExtendTarget(null)}>
                {adminT('Cancel')}
              </Button>
            </div>
          </div>
        )}

        <label className="adm-field" style={{ maxWidth: 360 }}>
          <span>{adminT('Optional cancellation reason (used when cancelling a row)')}</span>
          <TextArea
            rows={1}
            maxLength={240}
            value={cancelReason}
            onChange={e => setCancelReason(e.target.value)}
            placeholder={adminT('e.g. Requested by member')}
          />
        </label>

        {filteredSubs.length === 0 ? (
          <div className="adm-empty">{adminT('No subscription records match the current filters.')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-notify-table">
              <thead>
                <tr>
                  <th>{adminT('User')}</th>
                  <th>{adminT('Plan')}</th>
                  <th>{adminT('Kind')}</th>
                  <th>{adminT('Status')}</th>
                  <th>{adminT('Started')}</th>
                  <th>{adminT('Expires')}</th>
                  <th>{adminT('Contacts')}</th>
                  <th>{adminT('Audit note')}</th>
                  <th>{adminT('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredSubs.map(row => {
                  const statusTone = row.status === 'active' ? 'ok' : row.status === 'expired' ? 'warn' : 'bad'
                  const auditNote = row.adminReason || row.adminExtension?.reason || row.adminCancellation?.reason || '—'
                  return (
                    <tr key={row.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>
                          {onOpenUser ? (
                            <button
                              type="button"
                              className="btn ghost xs"
                              style={{ padding: 0, minHeight: 'auto', textAlign: 'start', textDecoration: 'underline' }}
                              onClick={() => onOpenUser(row.userId)}
                            >
                              {row.userName || row.userId}
                            </button>
                          ) : (row.userName || row.userId)}
                        </div>
                        <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{row.userId}</div>
                      </td>
                      <td>{row.planName || row.planId}</td>
                      <td><span className="adm-pill">{row.kind}</span></td>
                      <td><span className={'adm-pill ' + statusTone}>{row.status}</span></td>
                      <td>{fmtTime(row.startedAt)}</td>
                      <td>{fmtTime(row.expiresAt)}</td>
                      <td>{row.contactsVerified ? adminT('Verified') : adminT('Pending')}</td>
                      <td>{auditNote}</td>
                      <td>
                        {row.status === 'active' ? (
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <Button
                              type="button"
                              size="sm"
                              disabled={!!busy}
                              onClick={() => quickExtend(row, 7, adminT('Extended +7 days'))}
                            >
                              {adminT('+7 days')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={!!busy}
                              onClick={() => setExtendTarget({ id: row.id, userName: row.userName, userId: row.userId, planName: row.planName, days: '30', reason: '' })}
                            >
                              {adminT('Custom')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              disabled={!!busy}
                              onClick={() => requestCancel(row)}
                            >
                              {adminT('Cancel')}
                            </Button>
                          </div>
                        ) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
