import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminDownload } from '../lib/admin-download.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'

const STATUS_FILTERS = [
  ['', 'All'],
  ['succeeded', 'Paid / Succeeded'],
  ['pending', 'Pending'],
  ['failed', 'Failed'],
  ['refunded', 'Refunded'],
  ['partial_refund', 'Partial refund'],
]

const METHOD_OPTIONS = [
  ['', 'All methods'],
  ['manual', 'Manual'],
  ['online', 'Online gateway'],
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank_transfer', 'Bank transfer'],
  ['card_terminal', 'Card terminal'],
  ['cheque', 'Cheque'],
]

const MANUAL_METHODS = [
  ['manual', 'Manual receipt'],
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank_transfer', 'Bank transfer'],
  ['card_terminal', 'Card terminal'],
  ['cheque', 'Cheque'],
]

const fmtTime = ts => (ts ? new Date(ts).toLocaleString() : '—')

function formatMoney(minor, currency) {
  const n = Number(minor)
  if (!Number.isFinite(n)) return '0'
  if (!currency || currency === 'UNKNOWN' || currency === 'MIXED') return `${n} ${adminT('minor')}`
  try {
    const fmt = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2
    return fmt.format(n / (10 ** digits))
  } catch {
    return `${currency} ${n}`
  }
}

function statusPillTone(status, refundStatus) {
  const s = String(status || '').toLowerCase()
  if (refundStatus === 'partial') return 'warn'
  if (s === 'paid' || s === 'succeeded' || s === 'success') return 'ok'
  if (s === 'pending') return 'warn'
  return 'bad'
}

function isPaidStatus(status) {
  const s = String(status || '').toLowerCase()
  return s === 'paid' || s === 'succeeded' || s === 'success'
}

export default function AdminPaymentsPanel({ users = null, plans = null, tick = 0, onOpenUser = null, onChanged = null }) {
  useLang()
  const [statusFilter, setStatusFilter] = useState('')
  const [query, setQuery] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [methodFilter, setMethodFilter] = useState('')
  const [data, setData] = useState(null)
  const [fetchedUsers, setFetchedUsers] = useState([])
  const [userLookupErr, setUserLookupErr] = useState(false)
  const [fetchedPlans, setFetchedPlans] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [refundDraft, setRefundDraft] = useState({ amountMinor: '', reason: '' })
  const [manualDraft, setManualDraft] = useState({
    userId: '',
    manualUserId: '',
    planId: '',
    amountMinor: '',
    currency: 'INR',
    method: 'manual',
    reference: '',
    reason: '',
  })
  const [gwDraft, setGwDraft] = useState({
    provider: '',
    mode: 'test',
    enabled: true,
    baseUrl: '',
    baseUrls: {},
    publicKey: '',
    apiKey: '',
    webhookSecret: '',
  })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [restricted, setRestricted] = useState(false)

  const buildQueryParams = useCallback(() => {
    const params = new URLSearchParams()
    if (statusFilter === 'succeeded') params.set('status', 'paid')
    else if (statusFilter === 'partial_refund') params.set('status', 'refunded')
    else if (statusFilter) params.set('status', statusFilter)
    if (query.trim()) params.set('q', query.trim())
    if (fromDate) params.set('from', `${fromDate}T00:00:00.000Z`)
    if (toDate) params.set('to', `${toDate}T23:59:59.999Z`)
    if (methodFilter) params.set('method', methodFilter)
    return params
  }, [statusFilter, query, fromDate, toDate, methodFilter])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setRestricted(false)
    try {
      const qs = buildQueryParams().toString()
      const res = await api('/api/admin/payments' + (qs ? '?' + qs : ''))
      setData(res)
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        setRestricted(true)
        setError(err?.message || adminT('You do not have permission to view payment records.'))
      } else {
        setError(err?.message || adminT('Could not load payments.'))
      }
    } finally {
      setLoading(false)
    }
  }, [buildQueryParams])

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

  useEffect(() => {
    if (Array.isArray(plans)) return
    let alive = true
    api('/api/admin/subscriptions')
      .then(res => {
        if (!alive) return
        const list = Array.isArray(res?.plans) ? res.plans : []
        setFetchedPlans(list)
        if (list.length > 0) {
          setManualDraft(d => {
            if (d.planId) return d
            const first = list[0]
            const amt = first.promotionalPriceMinor ?? first.priceMinor
            return {
              ...d,
              planId: first.id,
              ...(amt != null ? { amountMinor: String(amt) } : {}),
              ...(first.currency ? { currency: first.currency } : {}),
            }
          })
        }
      })
      .catch(() => {})
    return () => { alive = false }
  }, [plans, tick])

  const userList = Array.isArray(users) ? users : fetchedUsers
  const planList = Array.isArray(plans) ? plans : fetchedPlans

  const allPayments = Array.isArray(data?.payments) ? data.payments : []
  const payments = useMemo(() => {
    if (statusFilter === 'partial_refund') {
      return allPayments.filter(p => p.refundStatus === 'partial' || p.status === 'partial_refund')
    }
    return allPayments
  }, [allPayments, statusFilter])

  const selectedPayment = useMemo(
    () => payments.find(p => p.id === selectedId) || allPayments.find(p => p.id === selectedId) || null,
    [payments, allPayments, selectedId],
  )

  const rec = data?.reconciliation || {}
  const gateway = data?.paymentGateway || data?.gateway || {}
  const gatewayEnabled = !!gateway?.enabled && (gateway?.provider !== 'zetpay' || !!gateway?.hasApiKey)

  useEffect(() => {
    if (!data) return
    const g = data?.paymentGateway || data?.gateway || {}
    setGwDraft(prev => ({
      ...prev,
      provider: g.provider || '',
      mode: g.mode || 'test',
      enabled: g.provider ? g.enabled !== false : true,
      baseUrl: g.baseUrls?.[g.mode || 'test'] || g.baseUrl || '',
      baseUrls: g.baseUrls || {},
      publicKey: g.publicKey || '',
      apiKey: '',
      webhookSecret: '',
    }))
  }, [data])

  const saveGateway = async () => {
    if (busy) return
    setBusy('gateway')
    setError('')
    setNotice('')
    try {
      const payload = !gwDraft.provider
        ? { paymentGateway: null }
        : {
          paymentGateway: {
            provider: gwDraft.provider,
            mode: gwDraft.mode || 'test',
            enabled: !!gwDraft.enabled,
            ...(gwDraft.provider === 'zetpay' ? { baseUrl: gwDraft.baseUrl.trim(), baseUrls: gwDraft.baseUrls } : {}),
            publicKey: gwDraft.publicKey.trim(),
            ...(gwDraft.apiKey.trim() ? { apiKey: gwDraft.apiKey.trim() } : {}),
            ...(gwDraft.webhookSecret.trim() ? { webhookSecret: gwDraft.webhookSecret.trim() } : {}),
          },
        }
      await api('/api/admin/subscriptions/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      })
      setNotice(
        gwDraft.provider
          ? adminT('Saved {0} payment gateway configuration.', gwDraft.provider.toUpperCase())
          : adminT('Online payment gateway disabled.'),
      )
      setGwDraft(d => ({ ...d, apiKey: '', webhookSecret: '' }))
      await load()
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not save payment gateway settings.'))
    } finally {
      setBusy('')
    }
  }

  const verifyPendingPayment = async payment => {
    if (!payment || busy) return
    setBusy('verify:' + payment.id)
    setError('')
    setNotice('')
    try {
      const res = await api('/api/admin/payments/verify', {
        method: 'POST',
        body: JSON.stringify({ paymentId: payment.id, orderId: payment.gatewayRef || payment.id }),
      })
      setNotice(
        res?.paid
          ? adminT('Verified {0} as paid and activated subscription.', payment.id)
          : adminT('Checked {0}: gateway status is {1}.', payment.id, res?.status || 'pending'),
      )
      await load()
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not verify gateway transaction status.'))
    } finally {
      setBusy('')
    }
  }

  const paidCount = rec?.succeededCount ?? rec?.paidCount ?? 0
  const pendingCount = rec?.pendingCount ?? 0
  const failedCount = rec?.failedCount ?? 0
  const refundedCount = rec?.refundedCount ?? 0
  const partialRefundCount = rec?.partialRefundCount ?? allPayments.filter(p => p.refundStatus === 'partial' || p.status === 'partial_refund').length
  const fullRefundCount = allPayments.filter(p => String(p.status).toLowerCase() === 'refunded').length
  const totalCount = rec?.totalCount ?? (
    !statusFilter && !query.trim() && !methodFilter
      ? allPayments.length
      : paidCount + pendingCount + failedCount + fullRefundCount
  )

  const currencyEntries = Object.entries(rec?.byCurrency || {})
  const singleCurrency = currencyEntries.length === 1 ? currencyEntries[0][0] : null
  const grossMinor = rec?.grossRevenueMinor ?? rec?.totalRevenueMinor ?? 0
  const refundedMinor = rec?.refundedMinor ?? 0
  const netMinor = rec?.netRevenueMinor ?? 0

  const onSelectPlan = nextPlanId => {
    const found = planList.find(p => p.id === nextPlanId)
    const suggestedAmt = found ? (found.promotionalPriceMinor ?? found.priceMinor) : null
    setManualDraft(d => ({
      ...d,
      planId: nextPlanId,
      amountMinor: suggestedAmt != null ? String(suggestedAmt) : d.amountMinor,
      currency: found?.currency || d.currency || 'INR',
    }))
  }

  const exportCsv = async () => {
    if (busy) return
    setBusy('export')
    setError('')
    try {
      const qs = buildQueryParams().toString()
      await adminDownload('/api/admin/payments/export' + (qs ? '?' + qs : ''), 'gymon-payments.csv')
      setNotice(adminT('Payment ledger CSV downloaded.'))
    } catch (err) {
      setError(err?.message || adminT('Could not export payments CSV.'))
    } finally {
      setBusy('')
    }
  }

  const manualUserId = (manualDraft.manualUserId.trim() || manualDraft.userId).trim()
  const recordManualPayment = async () => {
    if (busy) return
    if (!manualUserId) {
      setError(adminT('Select or enter a user ID before recording an offline payment.'))
      return
    }
    if (!manualDraft.planId) {
      setError(adminT('Select a subscription plan for this offline payment.'))
      return
    }
    const amount = Number(manualDraft.amountMinor)
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setError(adminT('Amount (minor units) must be a positive integer.'))
      return
    }
    const currency = String(manualDraft.currency || '').trim().toUpperCase()
    if (!/^[A-Z]{3}$/.test(currency)) {
      setError(adminT('Currency must be a 3-letter ISO code (e.g. INR, USD).'))
      return
    }

    setBusy('record')
    setError('')
    setNotice('')
    try {
      const res = await api('/api/admin/payments/record', {
        method: 'POST',
        body: JSON.stringify({
          userId: manualUserId,
          planId: manualDraft.planId,
          amountMinor: amount,
          currency,
          method: manualDraft.method || 'manual',
          reference: manualDraft.reference.trim(),
          reason: manualDraft.reason.trim(),
        }),
      })
      setNotice(
        adminT(
          'Recorded audited offline payment {0} ({1}) and activated {2}.',
          res?.payment?.id || '',
          formatMoney(amount, currency),
          res?.subscription?.planName || manualDraft.planId,
        ),
      )
      setManualDraft(d => ({ ...d, reference: '', reason: '' }))
      await load()
      onChanged?.()
    } catch (err) {
      setError(err?.message || adminT('Could not record manual payment.'))
    } finally {
      setBusy('')
    }
  }

  const issueRefund = payment => {
    if (!payment || busy) return
    const reason = refundDraft.reason.trim()
    if (!reason) {
      setError(adminT('Provide an audit reason for the refund.'))
      return
    }
    const remaining = Math.max(0, (payment.amountMinor || 0) - (payment.refundedMinor || 0))
    const rawAmt = refundDraft.amountMinor.trim()
    const amountMinor = rawAmt === '' ? undefined : Number(rawAmt)
    if (amountMinor !== undefined && (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > remaining)) {
      setError(adminT('Refund amount must be an integer between 1 and {0} minor units.', remaining))
      return
    }

    const displayAmt = formatMoney(amountMinor ?? remaining, payment.currency)
    confirmSheet({
      title: adminT('Refund {0} for {1}?', displayAmt, payment.id),
      message: adminT(
        'This records a {0} refund with reason "{1}". A full refund also cancels the linked active subscription.',
        amountMinor && amountMinor < remaining ? adminT('partial') : adminT('full'),
        reason,
      ),
      confirmText: adminT('Process refund'),
      danger: true,
      onConfirm: async () => {
        setBusy('refund')
        setError('')
        setNotice('')
        try {
          const res = await api('/api/admin/payments/refund', {
            method: 'POST',
            body: JSON.stringify({
              paymentId: payment.id,
              ...(amountMinor !== undefined ? { amountMinor } : {}),
              reason,
            }),
          })
          setNotice(adminT('Refund recorded for {0} ({1}).', payment.id, res?.payment?.refundStatus || 'updated'))
          setRefundDraft({ amountMinor: '', reason: '' })
          await load()
          onChanged?.()
        } catch (err) {
          setError(err?.message || adminT('Could not process refund.'))
        } finally {
          setBusy('')
        }
      },
    })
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
              <Icon name="calculator" />
              <span>{adminT('Payments & Reconciliation')}</span>
            </h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Verified payment ledger, gateway configuration state, audited manual receipts, refunds, and CSV export. Revenue totals strictly reflect recorded server transactions.')}
            </div>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Button type="button" size="sm" icon="download" disabled={!!busy} onClick={exportCsv}>
              {busy === 'export' ? adminT('Exporting…') : adminT('Export CSV')}
            </Button>
            <Button type="button" size="sm" icon="reset" disabled={loading || !!busy} onClick={load}>
              {loading ? adminT('Loading…') : adminT('Refresh')}
            </Button>
          </div>
        </div>

        <div className={'adm-result ' + (gatewayEnabled ? 'ok' : 'bad')}>
          <b>
            {gatewayEnabled
              ? adminT('Payment gateway active: {0} ({1})', gateway.provider, gateway.mode || 'test')
              : adminT('Online payment gateway disabled')}
          </b>
          {gatewayEnabled
            ? adminT('Webhook signing secret {0}.', gateway.hasWebhookSecret ? adminT('configured') : adminT('not configured'))
            : (gateway?.reason || adminT('No GymOn payment gateway has been selected or configured. Online checkout is disabled; only audited offline receipts can be recorded manually.'))}
        </div>

        <div className="adm-analytics-metrics compact">
          <div className="adm-analytics-metric">
            <span>{adminT('Transactions')}</span>
            <strong>{totalCount}</strong>
            <small>{adminT('{0} paid · {1} pending · {2} failed', paidCount, pendingCount, failedCount)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Refunded count')}</span>
            <strong>{refundedCount}</strong>
            <small>{adminT('{0} partial refunds', partialRefundCount)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Gross revenue')}</span>
            <strong>
              {currencyEntries.length > 1
                ? adminT('Multi-currency')
                : singleCurrency
                  ? formatMoney(grossMinor, singleCurrency)
                  : '0'}
            </strong>
            <small>{adminT('Across paid & refunded records')}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Refunded total')}</span>
            <strong>
              {currencyEntries.length > 1
                ? adminT('Multi-currency')
                : singleCurrency
                  ? formatMoney(refundedMinor, singleCurrency)
                  : '0'}
            </strong>
            <small>{adminT('Completed & partial refunds')}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Net revenue')}</span>
            <strong>
              {currencyEntries.length > 1
                ? adminT('Multi-currency')
                : singleCurrency
                  ? formatMoney(netMinor, singleCurrency)
                  : '0'}
            </strong>
            <small>{adminT('Gross minus refunded')}</small>
          </div>
        </div>

        {currencyEntries.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <div className="adm-group-t">{adminT('Reconciliation breakdown by currency')}</div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {currencyEntries.map(([curr, bucket]) => (
                <div key={curr} className="adm-result" style={{ marginTop: 0, flex: '1 1 210px' }}>
                  <b>{curr}</b>
                  <div>
                    {adminT('Gross: {0} · Refunded: {1} · Net: {2}',
                      formatMoney(bucket.totalRevenueMinor ?? bucket.grossRevenueMinor ?? 0, curr),
                      formatMoney(bucket.refundedMinor ?? 0, curr),
                      formatMoney(bucket.netRevenueMinor ?? 0, curr))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
        {notice && <div className="adm-result ok" role="status"><b>{adminT('Updated')}</b>{notice}</div>}
      </div>

      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
          <div>
            <h3 style={{ margin: '0 0 2px' }}>{adminT('Online payment gateway (ZETpay / Stripe / Razorpay)')}</h3>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {adminT('Secrets are encrypted on the server and never sent back to clients. Configure ZETpay with your ZetAPI key and set INR plan prices under Subscriptions to accept UPI payments.')}
            </div>
          </div>
          {gateway.provider === 'zetpay' && (
            <span className={'adm-pill ' + (gateway.hasApiKey && gatewayEnabled ? 'ok' : 'warn')}>
              {gateway.hasApiKey ? adminT('ZETpay key saved') : adminT('API key missing')}
            </span>
          )}
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
          <label className="adm-field" style={{ flex: '1 1 170px' }}>
            <span>{adminT('Provider')}</span>
            <select
              className="adm-select"
              value={gwDraft.provider}
              onChange={e => setGwDraft(d => ({
                ...d,
                provider: e.target.value,
                baseUrl: e.target.value === 'zetpay' ? (d.baseUrls?.[d.mode] || '') : d.baseUrl,
              }))}
            >
              <option value="">{adminT('Disabled (free self-serve only)')}</option>
              <option value="zetpay">{adminT('ZETpay (UPI)')}</option>
              <option value="stripe">{adminT('Stripe')}</option>
              <option value="razorpay">{adminT('Razorpay')}</option>
              <option value="manual">{adminT('Manual')}</option>
            </select>
          </label>
          {gwDraft.provider && (
            <label className="adm-field" style={{ flex: '0 1 130px' }}>
              <span>{adminT('Mode')}</span>
              <select
                className="adm-select"
                value={gwDraft.mode}
                onChange={e => setGwDraft(d => ({
                  ...d,
                  mode: e.target.value,
                  baseUrl: d.baseUrls?.[e.target.value] || '',
                  apiKey: '',
                }))}
              >
                <option value="live">{adminT('Live')}</option>
                <option value="test">{adminT('Test')}</option>
              </select>
            </label>
          )}
          {gwDraft.provider && (
            <div className="row" style={{ gap: 8, alignItems: 'center', minHeight: 44, paddingTop: 14 }}>
              <Switch
                type="button"
                checked={!!gwDraft.enabled}
                disabled={!!busy}
                aria-label={adminT('Enable gateway checkout')}
                onChange={val => setGwDraft(d => ({ ...d, enabled: val }))}
              />
              <span style={{ fontSize: 'var(--fs-footnote)', fontWeight: 600 }}>{adminT('Checkout active')}</span>
            </div>
          )}
        </div>

        {gwDraft.provider === 'zetpay' && (
          <div style={{ marginTop: 4 }}>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="adm-field" style={{ flex: '1 1 240px' }}>
                <span>{adminT('ZETpay API Base URL')}</span>
                <TextField
                  value={gwDraft.baseUrl}
                  placeholder={adminT('Enter provider-approved {0} API base URL', gwDraft.mode)}
                  onChange={e => setGwDraft(d => ({
                    ...d,
                    baseUrl: e.target.value,
                    baseUrls: { ...d.baseUrls, [d.mode]: e.target.value },
                  }))}
                />
              </label>
              <label className="adm-field" style={{ flex: '1 1 240px' }}>
                <span>{adminT('{0} ZetAPI Key (X-ZetAPI-Key)', gwDraft.mode === 'test' ? adminT('Test') : adminT('Live'))}</span>
                <TextField
                  type="password"
                  autoComplete="off"
                  value={gwDraft.apiKey}
                  placeholder={gateway.hasApiKey && gateway.provider === 'zetpay' ? adminT('Saved securely for this mode (enter new key to replace)') : adminT('Paste this mode’s ZetAPI key')}
                  onChange={e => setGwDraft(d => ({ ...d, apiKey: e.target.value }))}
                />
              </label>
            </div>
            <div className="adm-hint" style={{ marginBottom: 8 }}>
              {adminT('Test and Live API URLs are stored separately. Confirm the correct URL with ZETpay before saving; GymOn does not assume a sandbox host.')}
            </div>
          </div>
        )}

        {gwDraft.provider && gwDraft.provider !== 'zetpay' && (
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <label className="adm-field" style={{ flex: '1 1 220px' }}>
              <span>{adminT('Public key / Merchant ID')}</span>
              <TextField
                value={gwDraft.publicKey}
                placeholder="pk_test_..."
                onChange={e => setGwDraft(d => ({ ...d, publicKey: e.target.value }))}
              />
            </label>
            <label className="adm-field" style={{ flex: '1 1 220px' }}>
              <span>{adminT('Webhook signing secret')}</span>
              <TextField
                type="password"
                autoComplete="off"
                value={gwDraft.webhookSecret}
                placeholder={gateway.hasWebhookSecret ? adminT('Saved securely (enter to replace)') : adminT('whsec_...')}
                onChange={e => setGwDraft(d => ({ ...d, webhookSecret: e.target.value }))}
              />
            </label>
          </div>
        )}

        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={saveGateway}>
            {busy === 'gateway' ? adminT('Saving…') : adminT('Save payment gateway')}
          </Button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 4px' }}>{adminT('Transaction history & filters')}</h3>
        <div className="adm-search">
          <Icon name="magnifier" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={adminT('Search transaction ID, user, plan, gateway ref, or receipt ref')}
            aria-label={adminT('Search payments')}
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

        <div className="adm-chips" role="group" aria-label={adminT('Payment status filters')} style={{ margin: '8px 0 10px' }}>
          {STATUS_FILTERS.map(([val, label]) => (
            <button
              key={val || 'all'}
              type="button"
              className={'chip' + (statusFilter === val ? ' on' : '')}
              aria-pressed={statusFilter === val}
              onClick={() => setStatusFilter(val)}
            >
              {adminT(label)}
            </button>
          ))}
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <label className="adm-field" style={{ flex: '1 1 160px' }}>
            <span>{adminT('Method')}</span>
            <select
              className="adm-select"
              value={methodFilter}
              onChange={e => setMethodFilter(e.target.value)}
            >
              {METHOD_OPTIONS.map(([val, label]) => (
                <option key={val || 'all'} value={val}>{adminT(label)}</option>
              ))}
            </select>
          </label>
          <label className="adm-field" style={{ flex: '1 1 150px' }}>
            <span>{adminT('From date')}</span>
            <TextField
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={e => setFromDate(e.target.value)}
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 150px' }}>
            <span>{adminT('To date')}</span>
            <TextField
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={e => setToDate(e.target.value)}
            />
          </label>
        </div>

        {loading && !data ? (
          <div className="adm-empty" role="status">{adminT('Loading payment transactions…')}</div>
        ) : payments.length === 0 ? (
          <div className="adm-empty">{adminT('No payment transactions match these filters.')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-notify-table">
              <thead>
                <tr>
                  <th>{adminT('Transaction ID')}</th>
                  <th>{adminT('User')}</th>
                  <th>{adminT('Plan')}</th>
                  <th>{adminT('Amount')}</th>
                  <th>{adminT('Method')}</th>
                  <th>{adminT('Gateway / Ref')}</th>
                  <th>{adminT('Status')}</th>
                  <th>{adminT('Refund status')}</th>
                  <th>{adminT('Date')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {payments.map(p => (
                  <tr key={p.id}>
                    <td><code style={{ fontSize: 'var(--fs-caption)' }}>{p.id}</code></td>
                    <td>
                      {onOpenUser ? (
                        <button
                          type="button"
                          className="btn ghost xs"
                          style={{ padding: 0, minHeight: 'auto', textAlign: 'start', textDecoration: 'underline' }}
                          onClick={() => onOpenUser(p.userId)}
                        >
                          {p.userName || p.userId}
                        </button>
                      ) : (p.userName || p.userId)}
                    </td>
                    <td>{p.planName || p.planId}</td>
                    <td>{formatMoney(p.amountMinor, p.currency)}</td>
                    <td>{p.method || '—'}</td>
                    <td>{[p.gateway, p.gatewayRef || p.reference].filter(Boolean).join(' · ') || '—'}</td>
                    <td>
                      <span className={'adm-pill ' + statusPillTone(p.status, p.refundStatus)}>
                        {p.status}
                      </span>
                    </td>
                    <td>
                      {p.refundStatus && p.refundStatus !== 'none'
                        ? `${p.refundStatus} (${formatMoney(p.refundedMinor || 0, p.currency)})`
                        : adminT('none')}
                    </td>
                    <td>{fmtTime(p.paidAt || p.createdAt)}</td>
                    <td>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setSelectedId(p.id === selectedId ? null : p.id)
                          setRefundDraft({ amountMinor: '', reason: '' })
                        }}
                      >
                        {p.id === selectedId ? adminT('Close') : adminT('Inspect')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedPayment && (
        <div className="card" role="region" aria-label={adminT('Transaction detail inspector')}>
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>{adminT('Transaction {0}', selectedPayment.id)}</h3>
            <Button type="button" size="sm" onClick={() => setSelectedId(null)}>{adminT('Close')}</Button>
          </div>
          <div style={{ marginTop: 8 }}>
            <div className="adm-kv"><span className="k">{adminT('User')}</span><span className="v">{selectedPayment.userName || selectedPayment.userId} ({selectedPayment.userId})</span></div>
            <div className="adm-kv"><span className="k">{adminT('Plan')}</span><span className="v">{selectedPayment.planName || selectedPayment.planId}</span></div>
            <div className="adm-kv"><span className="k">{adminT('Amount')}</span><span className="v">{formatMoney(selectedPayment.amountMinor, selectedPayment.currency)} ({selectedPayment.amountMinor} {selectedPayment.currency})</span></div>
            <div className="adm-kv"><span className="k">{adminT('Status')}</span><span className="v">{selectedPayment.status}</span></div>
            <div className="adm-kv"><span className="k">{adminT('Method / Gateway')}</span><span className="v">{[selectedPayment.method, selectedPayment.gateway].filter(Boolean).join(' · ') || '—'}</span></div>
            <div className="adm-kv"><span className="k">{adminT('Gateway / Receipt reference')}</span><span className="v">{selectedPayment.gatewayRef || selectedPayment.reference || '—'}</span></div>
            <div className="adm-kv"><span className="k">{adminT('Refund status')}</span><span className="v">{selectedPayment.refundStatus || 'none'} · {formatMoney(selectedPayment.refundedMinor || 0, selectedPayment.currency)}</span></div>
            <div className="adm-kv"><span className="k">{adminT('Created / Paid / Refunded')}</span><span className="v">{fmtTime(selectedPayment.createdAt)} / {fmtTime(selectedPayment.paidAt)} / {fmtTime(selectedPayment.refundedAt)}</span></div>
            {(selectedPayment.reason || selectedPayment.refundReason) && (
              <div className="adm-kv"><span className="k">{adminT('Reason')}</span><span className="v">{[selectedPayment.reason, selectedPayment.refundReason].filter(Boolean).join(' · ')}</span></div>
            )}
          </div>

          {selectedPayment.status === 'pending' && selectedPayment.gateway === 'zetpay' && (
            <div className="adm-actions" style={{ marginTop: 10 }}>
              <Button
                type="button"
                variant="primary"
                disabled={!!busy}
                onClick={() => verifyPendingPayment(selectedPayment)}
              >
                {busy === 'verify:' + selectedPayment.id ? adminT('Checking ZETpay…') : adminT('Verify payment status')}
              </Button>
            </div>
          )}

          {isPaidStatus(selectedPayment.status) && selectedPayment.refundStatus !== 'full' && (
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: 'var(--hair) solid var(--sep)' }}>
              <h4 style={{ margin: '0 0 6px' }}>{adminT('Issue refund')}</h4>
              <div className="adm-hint">
                {adminT('Remaining refundable balance: {0} ({1} minor units). Leave amount blank for a full remaining refund.',
                  formatMoney(Math.max(0, (selectedPayment.amountMinor || 0) - (selectedPayment.refundedMinor || 0)), selectedPayment.currency),
                  Math.max(0, (selectedPayment.amountMinor || 0) - (selectedPayment.refundedMinor || 0)))}
              </div>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <label className="adm-field" style={{ flex: '1 1 180px' }}>
                  <span>{adminT('Refund amount (minor units, optional)')}</span>
                  <TextField
                    type="number"
                    min={1}
                    max={Math.max(1, (selectedPayment.amountMinor || 0) - (selectedPayment.refundedMinor || 0))}
                    value={refundDraft.amountMinor}
                    placeholder={adminT('Blank = full remaining')}
                    onChange={e => setRefundDraft(d => ({ ...d, amountMinor: e.target.value }))}
                  />
                </label>
                <label className="adm-field" style={{ flex: '2 1 240px' }}>
                  <span>{adminT('Refund reason (required, audited)')}</span>
                  <TextField
                    maxLength={240}
                    value={refundDraft.reason}
                    placeholder={adminT('e.g. Duplicate payment or cancellation')}
                    onChange={e => setRefundDraft(d => ({ ...d, reason: e.target.value }))}
                  />
                </label>
              </div>
              <div className="adm-actions">
                <Button
                  type="button"
                  variant="danger"
                  disabled={!refundDraft.reason.trim() || !!busy}
                  onClick={() => issueRefund(selectedPayment)}
                >
                  {busy === 'refund' ? adminT('Refunding…') : adminT('Process refund')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <h3 style={{ margin: '0 0 4px' }}>{adminT('Record audited offline / manual payment')}</h3>
        <div className="adm-lead">
          {adminT('Records an offline or verified desk receipt (cash, UPI, bank transfer, card terminal) and activates the selected plan. Never use this to fake an unverified online gateway checkout.')}
        </div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          {!userLookupErr && userList.length > 0 && (
            <label className="adm-field" style={{ flex: '1 1 200px' }}>
              <span>{adminT('User')}</span>
              <select
                className="adm-select"
                value={manualDraft.userId}
                onChange={e => setManualDraft(d => ({ ...d, userId: e.target.value, manualUserId: '' }))}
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
              value={manualDraft.manualUserId}
              onChange={e => setManualDraft(d => ({ ...d, manualUserId: e.target.value }))}
              placeholder="usr_..."
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 180px' }}>
            <span>{adminT('Plan')}</span>
            <select
              className="adm-select"
              value={manualDraft.planId}
              onChange={e => onSelectPlan(e.target.value)}
            >
              <option value="">{adminT('Choose plan…')}</option>
              {planList.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className="adm-field" style={{ flex: '1 1 140px' }}>
            <span>{adminT('Amount (minor units)')}</span>
            <TextField
              type="number"
              min={1}
              value={manualDraft.amountMinor}
              placeholder="29900"
              onChange={e => setManualDraft(d => ({ ...d, amountMinor: e.target.value }))}
            />
          </label>
          <label className="adm-field" style={{ flex: '0 1 96px' }}>
            <span>{adminT('Currency')}</span>
            <TextField
              maxLength={3}
              value={manualDraft.currency}
              placeholder="INR"
              onChange={e => setManualDraft(d => ({ ...d, currency: e.target.value.toUpperCase() }))}
            />
          </label>
          <label className="adm-field" style={{ flex: '1 1 150px' }}>
            <span>{adminT('Method')}</span>
            <select
              className="adm-select"
              value={manualDraft.method}
              onChange={e => setManualDraft(d => ({ ...d, method: e.target.value }))}
            >
              {MANUAL_METHODS.map(([val, label]) => (
                <option key={val} value={val}>{adminT(label)}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="adm-field" style={{ flex: '1 1 200px' }}>
            <span>{adminT('Receipt / UTR / bank reference')}</span>
            <TextField
              maxLength={120}
              value={manualDraft.reference}
              placeholder={adminT('e.g. UTR-20261214-01')}
              onChange={e => setManualDraft(d => ({ ...d, reference: e.target.value }))}
            />
          </label>
          <label className="adm-field" style={{ flex: '2 1 240px' }}>
            <span>{adminT('Audit reason')}</span>
            <TextArea
              rows={1}
              maxLength={240}
              value={manualDraft.reason}
              placeholder={adminT('e.g. Verified cash/UPI receipt at reception')}
              onChange={e => setManualDraft(d => ({ ...d, reason: e.target.value }))}
            />
          </label>
        </div>

        {manualDraft.amountMinor && (
          <div className="adm-hint">
            {adminT('Formatted preview: {0}', formatMoney(Number(manualDraft.amountMinor), manualDraft.currency))}
          </div>
        )}

        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={recordManualPayment}>
            {busy === 'record' ? adminT('Recording…') : adminT('Record verified offline payment')}
          </Button>
        </div>
      </div>
    </div>
  )
}
