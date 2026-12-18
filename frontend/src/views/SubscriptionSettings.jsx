import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../lib/api.js'
import { isNativePaymentApp, openHostedPayment } from '../lib/payment-browser.js'
import { extractPaymentReturnParams, readPendingCheckout, stripPaymentReturnParams, subscribeAppResume, writePendingCheckout } from '../lib/pending-checkout.js'
import { t } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { Button, Section } from '../components/ui.jsx'

const day = 86400000
const formatDate = value => value ? new Date(value).toLocaleString() : '-'
const money = (minor, currency) => {
  if (minor == null) return t('Not configured')
  if (minor === 0) return t('Free')
  if (!currency) return t('Price unavailable')
  try {
    const format = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    return format.format(minor / (10 ** format.resolvedOptions().maximumFractionDigits))
  } catch { return t('Price unavailable') }
}

function formatDuration(plan) {
  if (plan.durationDays) return `${plan.durationDays} ${t('days')}`
  return plan.durationMonths === 1 ? `1 ${t('month')}` : `${plan.durationMonths} ${t('months')}`
}

export default function SubscriptionSettings() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const [data, setData] = useState(null)
  const [pendingCheckout, setPendingCheckout] = useState(null)
  const pendingRef = useRef(null)
  pendingRef.current = pendingCheckout
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [now, setNow] = useState(Date.now())

  const load = useCallback(async () => {
    if (!user) return
    setData(await api('/api/subscription'))
  }, [user?.id])

  const verifyCheckout = useCallback(async ({ paymentId, orderId, silentPending = false, background = false } = {}) => {
    if (!user || (!paymentId && !orderId)) return null
    if (!background) {
      setBusy('verify')
      setError('')
    }
    try {
      const result = await api('/api/subscription/checkout/verify', {
        method: 'POST',
        body: JSON.stringify({
          ...(paymentId ? { paymentId } : {}),
          ...(orderId ? { orderId } : {}),
        }),
      })
      setData(result)
      if (result.paid) {
        const currentPending = pendingRef.current
        writePendingCheckout(null)
        setPendingCheckout(null)
        const planName = result.subscription?.planName || t('Subscription')
        const amountMinor = result.payment?.amountMinor ?? currentPending?.amountMinor
        const currency = result.payment?.currency || currentPending?.currency
        setNotice(amountMinor != null && currency
          ? t('Payment completed: {0}. {1} is now active.', money(amountMinor, currency), planName)
          : t('Payment completed. {0} is now active.', planName))
      } else if (result.status === 'failed') {
        writePendingCheckout(null)
        setPendingCheckout(null)
        setError(result.payment?.failureReason || t('Payment was not completed. Please try again.'))
      } else if (!silentPending) {
        setNotice(t('Payment is still pending verification. Complete payment and tap Verify payment again.'))
      }
      return result
    } catch (e) {
      if (!background) setError(e?.message || t('Could not verify payment status.'))
      return null
    } finally {
      if (!background) setBusy('')
    }
  }, [user?.id])

  useEffect(() => {
    if (!user) {
      setData(null)
      setPendingCheckout(null)
      setError('')
      return
    }
    const savedPending = readPendingCheckout(user.id)
    setPendingCheckout(savedPending)
    const { paymentId: returnPaymentId, orderId: returnOrderId } = extractPaymentReturnParams()
    if (returnPaymentId || returnOrderId) {
      verifyCheckout({ paymentId: returnPaymentId, orderId: returnOrderId }).finally(stripPaymentReturnParams)
      return
    }
    load().catch(e => setError(e.message || t('Could not load subscription status.')))
  }, [user?.id, load, verifyCheckout])

  useEffect(() => {
    if (!user || !pendingCheckout || (!pendingCheckout.paymentId && !pendingCheckout.orderId)) return undefined
    const unsubscribe = subscribeAppResume(() => {
      void verifyCheckout({
        paymentId: pendingCheckout.paymentId,
        orderId: pendingCheckout.orderId,
        silentPending: true,
        background: true,
      })
    })
    if (!pendingCheckout.native) return unsubscribe
    let stopped = false
    let timer = null
    let attempts = 0
    const poll = async () => {
      if (stopped) return
      const result = await verifyCheckout({
        paymentId: pendingCheckout.paymentId,
        orderId: pendingCheckout.orderId,
        silentPending: true,
        background: true,
      })
      attempts += 1
      if (stopped || result?.paid || result?.status === 'failed' || attempts >= 40) return
      timer = setTimeout(poll, 3000)
    }
    timer = setTimeout(poll, 3000)
    return () => {
      stopped = true
      clearTimeout(timer)
      unsubscribe()
    }
  }, [user?.id, pendingCheckout?.native, pendingCheckout?.paymentId, pendingCheckout?.orderId, verifyCheckout])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])

  const activateTrial = async () => {
    setBusy('trial'); setError(''); setNotice('')
    try {
      const result = await api('/api/subscription/trial', { method: 'POST', body: '{}' })
      setData(result)
      setNotice(t('Your free trial is active until {0}.', formatDate(result.subscription?.expiresAt)))
    } catch (e) { setError(e.message || t('Could not start the free trial.')) }
    finally { setBusy('') }
  }

  const activatePlan = async planId => {
    if (!user) {
      setError(t('Sign in to activate a subscription. Guest mode does not activate membership plans.'))
      return
    }
    setBusy(planId); setError(''); setNotice('')
    try {
      const result = await api('/api/subscription/activate', { method: 'POST', body: JSON.stringify({ planId }) })
      setData(result)
      setNotice(t('{0} is now active.', result.subscription?.planName || t('Plan')))
    } catch (e) { setError(e.message || t('Could not activate the selected plan.')) }
    finally { setBusy('') }
  }

  const startCheckout = async plan => {
    if (!user || busy) return
    nav(`/checkout/${encodeURIComponent(plan.id)}`)
  }

  const openPaymentLink = async (ev, url) => {
    ev.preventDefault()
    if (!url || busy) return
    setError('')
    try {
      if (await isNativePaymentApp()) await openHostedPayment(url)
      else window.location.assign(url)
    } catch (e) {
      setError(e?.message || t('Could not start payment checkout.'))
    }
  }

  const cancelPlan = async () => {
    if (!user) return
    setBusy('cancel'); setError(''); setNotice('')
    try {
      const result = await api('/api/subscription/cancel', { method: 'POST', body: '{}' })
      setData(result)
      setNotice(t('Your plan has been cancelled.'))
    } catch (e) { setError(e.message || t('Could not cancel the active plan.')) }
    finally { setBusy('') }
  }

  if (!user) {
    return <>
      <Section title={t('GymOn subscription')} footer={t('Workout tracking remains free to use. Subscription activation is tied to a signed-in account and server verification.')}>
        {error && <div className="card" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)', marginBottom: 12 }}>{error}</div>}
        <div className="adm-empty">{t('Sign in to view subscription plans and manage your membership. Guest mode does not activate subscription plans.')}</div>
        <Button variant="primary" onClick={() => nav('/login', { state: { from: '/settings/subscription' } })}>{t('Sign in')}</Button>
      </Section>
    </>
  }

  if (!data) {
    return <>
      {error && <div className="card" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)', marginBottom: 12 }}>{error}</div>}
      <Section>
        <div className="dim small">{t('Loading…')}</div>
        {error && <div style={{ marginTop: 10 }}>
          <Button size="sm" onClick={() => { setError(''); load().catch(e => setError(e.message || t('Could not load subscription status.'))) }}>{t('Try again')}</Button>
        </div>}
      </Section>
    </>
  }

  const current = data.current
  const remaining = current ? Math.max(0, current.expiresAt - now) : 0
  const remainingDays = Math.ceil(remaining / day)
  const trialAlreadyUsed = (data.history || []).some(row => row.kind === 'trial')
  const contactReady = data.contactVerified?.email && data.contactVerified?.phone
  const kindLabel = current?.kind === 'trial'
    ? t('Free trial')
    : current?.kind === 'manual'
      ? t('Admin-granted access')
      : current?.kind === 'free'
        ? t('Free plan')
        : t('Subscription')

  const gateway = data.config?.paymentGateway
  const canHostedCheckout = data.hostedCheckoutEnabled ?? data.checkoutEnabled
  const gatewayLabel = gateway?.provider === 'zetpay'
    ? 'ZETpay UPI'
    : (gateway?.provider ? gateway.provider.toUpperCase() : '')
  const hasPaidPlans = (data.plans || []).some(p => {
    const minor = p.promotionalPriceMinor ?? p.priceMinor
    return Number.isSafeInteger(minor) && minor > 0 && !!p.currency
  })
  const hasUnpricedPlans = (data.plans || []).some(p => {
    const amount = p.promotionalPriceMinor ?? p.priceMinor
    return !Number.isSafeInteger(amount) || amount < 0 || !p.currency
  })
  const footerCopy = canHostedCheckout && hasPaidPlans
    ? t('Paid plans are processed securely via {0}; workout tracking remains free to use.', gatewayLabel || t('payment gateway'))
    : hasPaidPlans
      ? t('Paid plans are unavailable until the administrator configures online checkout. Workout tracking remains free to use.')
      : hasUnpricedPlans
        ? t('Plans without a configured price cannot be activated. Ask the administrator to configure pricing.')
        : t('GymOn workout tracking and login remain free to use. Plans explicitly priced at zero may be switched according to admin settings.')

  return <>
    {error && <div className="card" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)', marginBottom: 12 }}>{error}</div>}
    {notice && <div className="card" role="status" style={{ borderColor: 'var(--green)', marginBottom: 12 }}>{notice}</div>}
    {pendingCheckout && (
      <div className="card" role="region" aria-label={t('Pending payment verification')} style={{ borderColor: 'var(--acc)', marginBottom: 12 }}>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 4 }}>
          <h3 style={{ margin: 0 }}>{t('Complete {0} payment', pendingCheckout.planName || t('plan'))}</h3>
          <span className="adm-pill warn">{t('Pending verification')}</span>
        </div>
        <div className="adm-lead" style={{ marginBottom: 8 }}>
          {pendingCheckout.amountMinor && pendingCheckout.currency
            ? t('Amount due: {0}. Complete payment in {1} and tap Verify payment.', money(pendingCheckout.amountMinor, pendingCheckout.currency), gateway?.provider === 'zetpay' ? 'ZETpay' : (gatewayLabel || t('your payment provider')))
            : t('Complete payment in {0} and tap Verify payment.', gateway?.provider === 'zetpay' ? 'ZETpay' : (gatewayLabel || t('your payment provider')))}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {pendingCheckout.paymentUrl && (
            <a className="btn primary sm" href={pendingCheckout.paymentUrl} rel="noopener noreferrer" onClick={ev => openPaymentLink(ev, pendingCheckout.paymentUrl)}>
              {t('Open payment page')}
            </a>
          )}
          <Button size="sm" onClick={() => nav(`/checkout/${encodeURIComponent(pendingCheckout.planId)}`)}>
            {t('Open payment details')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!!busy}
            onClick={() => verifyCheckout({ paymentId: pendingCheckout.paymentId, orderId: pendingCheckout.orderId })}
          >
            {busy === 'verify' ? t('Verifying…') : t('Verify payment')}
          </Button>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() => { writePendingCheckout(null); setPendingCheckout(null) }}
          >
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    )}
    <Section title={t('GymOn subscription')} footer={footerCopy}>
      {current ? <div className="card" style={{ margin: '8px 0' }}>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0 }}>{current.planName}</h2>
          <span className="adm-pill ok">{current.status}</span>
        </div>
        <div className="adm-lead">{kindLabel} · {remainingDays} {t('days remaining')}</div>
        <div>{t('Started')}: {formatDate(current.startedAt)}</div>
        <div style={{ marginBottom: 10 }}>{t('Expires')}: {formatDate(current.expiresAt)}</div>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={cancelPlan}>
          {busy === 'cancel' ? t('Cancelling…') : t('Cancel plan')}
        </Button>
      </div> : <div className="adm-empty">{t('No active trial or subscription.')}</div>}

      <div className="card" style={{ margin: '10px 0' }}>
        <h3 style={{ margin: '0 0 4px' }}>{t('{0}-day eligible free trial', data.config?.trialDays || 7)}</h3>
        <div className="adm-lead">{data.config?.trialEnabled ? t('The administrator currently allows a {0}-day trial.', data.config.trialDays) : t('Free trials are currently disabled by the administrator.')}</div>
        {data.trialEligible
          ? <Button variant="primary" disabled={!!busy} onClick={activateTrial}>{busy === 'trial' ? t('Starting…') : t('Start free trial')}</Button>
          : trialAlreadyUsed
            ? <div className="dim small">{t('This account has already used its free trial.')}</div>
            : !data.config?.trialEnabled
              ? <div className="dim small">{t('Ask the GymOn administrator about trial availability.')}</div>
              : !contactReady
                ? <div>
                  <div className="dim small" style={{ marginBottom: 8 }}>{t('Add your Gmail address and phone number before starting a free trial.')}</div>
                  <Button onClick={() => nav('/settings/contacts')}>{t('Add Gmail & phone')}</Button>
                </div>
                : current ? <div className="dim small">{t('An active subscription already exists.')}</div>
                  : <div className="dim small">{t('The trial is not currently available for this account.')}</div>}
      </div>

      <div className="card" style={{ margin: '10px 0' }}>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0 }}>{t('Plans')}</h3>
          {hasPaidPlans
            ? <span className="adm-pill ok">{canHostedCheckout ? (gatewayLabel || t('Online checkout')) : t('Gateway required')}</span>
            : hasUnpricedPlans
              ? <span className="adm-pill warn">{t('Pricing required')}</span>
              : <span className="adm-pill ok">{t('Free self-serve')}</span>}
        </div>
        <div className="adm-lead">
          {canHostedCheckout && hasPaidPlans
            ? t('Choose a plan below and pay securely with {0} to activate your subscription.', gatewayLabel || t('online checkout'))
            : hasPaidPlans
              ? t('Paid plans are unavailable until the administrator configures online checkout.')
              : hasUnpricedPlans
                ? t('Plans without a configured price cannot be activated. Ask the administrator to configure pricing.')
                : data.selfServeEnabled === false
                  ? t('Free plan switching is currently disabled by the administrator.')
                  : t('Plans explicitly priced at zero may be switched according to admin settings.')}
        </div>
        {(data.plans || []).map(plan => {
          const isCurrent = !!current && current.kind !== 'trial' && current.planId === plan.id
          const effectiveMinor = plan.promotionalPriceMinor ?? plan.priceMinor
          const isConfigured = Number.isSafeInteger(effectiveMinor) && effectiveMinor >= 0 && !!plan.currency
          const isPaid = isConfigured && effectiveMinor > 0
          return (
            <div key={plan.id} className="row between" style={{ gap: 10, padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
              <div>
                <div style={{ fontWeight: 600 }}>{plan.name}</div>
                <div className="dim small">{formatDuration(plan)}</div>
                {plan.description && <div className="dim small">{plan.description}</div>}
              </div>
              <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                {plan.promotionalPriceMinor != null && plan.currency
                  ? <>
                    <div className="dim small" style={{ textDecoration: 'line-through' }}>{money(plan.priceMinor, plan.currency)}</div>
                    <div>{money(plan.promotionalPriceMinor, plan.currency)}</div>
                  </>
                  : <div>{money(plan.priceMinor, plan.currency)}</div>}
                {isCurrent
                  ? <span className="adm-pill ok">{t('Active')}</span>
                  : !isConfigured
                    ? <span className="adm-pill warn">{t('Price not configured')}</span>
                  : isPaid
                    ? (canHostedCheckout
                      ? <Button size="sm" variant="primary" disabled={!!busy} onClick={() => startCheckout(plan)}>
                        {busy === plan.id ? t('Starting payment…') : (gateway?.provider === 'zetpay' ? t('Pay with ZETpay') : t('Pay & subscribe'))}
                      </Button>
                      : <span className="adm-pill warn">{t('Gateway required')}</span>)
                    : data.selfServeEnabled === false
                      ? <span className="adm-pill warn">{t('Unavailable')}</span>
                      : <Button size="sm" variant="primary" disabled={!!busy} onClick={() => activatePlan(plan.id)}>
                        {busy === plan.id ? t('Activating…') : current ? t('Switch plan') : t('Activate plan')}
                      </Button>}
              </div>
            </div>
          )
        })}
        {!(data.plans || []).length && <div className="adm-empty">{t('No plans are currently enabled.')}</div>}
      </div>
    </Section>

    <Section title={t('Subscription history')}>
      {(data.history || []).length ? (data.history || []).map(row => <div key={row.id} className="row between" style={{ gap: 8, padding: '10px 2px', borderBottom: '1px solid var(--sep)' }}>
        <div><div style={{ fontWeight: 600 }}>{row.planName}</div><div className="dim small">{row.kind} · {row.status} · {formatDate(row.startedAt)}</div></div>
        <div className="small" style={{ textAlign: 'right' }}>{t('Expires')} {formatDate(row.expiresAt)}</div>
      </div>) : <div className="adm-empty">{t('There is no subscription history yet.')}</div>}
    </Section>
  </>
}
