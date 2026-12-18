import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, appRouteUrl } from '../lib/api.js'
import { isNativePaymentApp, openHostedPayment } from '../lib/payment-browser.js'
import { extractPaymentReturnParams, readPendingCheckout, stripPaymentReturnParams, subscribeAppResume, writePendingCheckout } from '../lib/pending-checkout.js'
import { t } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { Button, Section } from '../components/ui.jsx'
import { BrandMark } from '../components/BrandLogo.jsx'

const money = (minor, currency) => {
  if (!Number.isSafeInteger(minor) || !currency) return t('Unavailable')
  try {
    const fmt = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    return fmt.format(minor / (10 ** fmt.resolvedOptions().maximumFractionDigits))
  } catch { return `${currency} ${(minor / 100).toFixed(2)}` }
}
const duration = plan => plan.durationDays
  ? `${plan.durationDays} ${t('days')}`
  : `${plan.durationMonths} ${plan.durationMonths === 1 ? t('month') : t('months')}`

const dateTime = value => Number.isFinite(Number(value)) && Number(value) > 0
  ? new Date(Number(value)).toLocaleString()
  : t('Unavailable')

export default function PaymentCheckout() {
  const { planId = '' } = useParams()
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const user = useStore(s => s.user)
  const [summary, setSummary] = useState(null)
  const [pending, setPending] = useState(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [activated, setActivated] = useState(null)

  const load = useCallback(async () => {
    if (!user) return
    const data = await api('/api/subscription')
    setSummary(data)
    setPending(readPendingCheckout(user.id, planId))
  }, [user?.id, planId])

  const verify = useCallback(async ({ paymentId, orderId, background = false } = {}) => {
    if (!user || (!paymentId && !orderId)) return null
    if (!background) {
      setBusy(true)
      setError('')
    }
    try {
      const result = await api('/api/subscription/checkout/verify', {
        method: 'POST',
        body: JSON.stringify({ ...(paymentId ? { paymentId } : {}), ...(orderId ? { orderId } : {}) }),
      })
      setSummary(result)
      if (result.paid) {
        writePendingCheckout(null)
        setPending(null)
        setStatus('')
        setActivated(result)
        return result
      } else if (result.status === 'failed') {
        writePendingCheckout(null)
        setPending(null)
        setError(result.payment?.failureReason || t('Payment was not completed. You have not been charged by GymOn.'))
        return result
      } else {
        setStatus(t('Payment is pending provider verification. Your plan will activate after verification.'))
        setPending(readPendingCheckout(user.id, planId))
        return result
      }
    } catch (e) {
      if (!background) setError(e?.message || t('Could not verify payment status.'))
      return null
    } finally {
      if (!background) setBusy(false)
    }
  }, [user?.id, planId])

  useEffect(() => {
    if (!user) return
    load().catch(e => setError(e?.message || t('Could not load subscription plans.')))
  }, [user?.id, load])

  useEffect(() => {
    const { paymentId, orderId } = extractPaymentReturnParams(search)
    if (paymentId || orderId) {
      verify({ paymentId, orderId }).finally(stripPaymentReturnParams)
    }
  }, [search, verify])

  useEffect(() => {
    if (!pending || !user || (!pending.paymentId && !pending.orderId)) return undefined
    const unsubscribe = subscribeAppResume(() => {
      void verify({ paymentId: pending.paymentId, orderId: pending.orderId, background: true })
    })
    if (!pending.native) return unsubscribe
    let stopped = false
    let timer = null
    let attempts = 0
    const poll = async () => {
      if (stopped) return
      const result = await verify({ paymentId: pending.paymentId, orderId: pending.orderId, background: true })
      attempts += 1
      if (stopped || result?.paid || result?.status === 'failed') return
      if (attempts >= 48) {
        setStatus(t('Payment is still pending. Use Check payment status to refresh the verified result.'))
        return
      }
      timer = setTimeout(poll, 2500)
    }
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
      unsubscribe()
    }
  }, [pending?.native, pending?.paymentId, pending?.orderId, user?.id, verify])

  const plan = useMemo(() => summary?.plans?.find(row => row.id === planId), [summary, planId])
  const original = plan?.priceMinor
  const amount = plan?.promotionalPriceMinor ?? original
  const discount = Number.isSafeInteger(original) && Number.isSafeInteger(amount) && original > amount ? original - amount : 0
  const gateway = summary?.config?.paymentGateway
  const pendingUrl = pending?.paymentUrl
  const activePaidPlan = !!plan && summary?.current?.kind === 'paid' && summary.current.planId === plan.id

  if (activated) return <main className="checkout-activated-screen">
    <section className="checkout-activated-card" role="status" aria-live="polite">
      <BrandMark height={42} />
      <div className="adm-pill ok" style={{ marginTop: 18 }}>{t('Payment verified')}</div>
      <h1>{t('Subscription active')}</h1>
      <p>{t('Payment confirmed. Your subscription is active.')}</p>
      <dl>
        <div><dt>{t('Plan')}</dt><dd>{activated.subscription?.planName || plan?.name || t('Subscription')}</dd></div>
        <div><dt>{t('Started')}</dt><dd>{dateTime(activated.subscription?.startedAt)}</dd></div>
        <div><dt>{t('Expires')}</dt><dd>{dateTime(activated.subscription?.expiresAt)}</dd></div>
        {activated.payment?.amountMinor != null && activated.payment?.currency && <div><dt>{t('Paid')}</dt><dd>{money(activated.payment.amountMinor, activated.payment.currency)}</dd></div>}
      </dl>
      <Button variant="primary" onClick={() => navigate('/settings/subscription', { replace: true })}>{t('Done')}</Button>
    </section>
  </main>

  const openPaymentLink = async (ev, url) => {
    ev.preventDefault()
    if (!url) return
    try {
      if (await isNativePaymentApp()) await openHostedPayment(url)
      else window.location.assign(url)
    } catch (e) {
      setError(e?.message || t('Could not start payment checkout.'))
    }
  }

  const start = async () => {
    if (!user || !plan || busy) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const nativeCheckout = await isNativePaymentApp()
      const returnUrl = appRouteUrl(`/checkout/${encodeURIComponent(plan.id)}`)
      const result = await api('/api/subscription/checkout', {
        method: 'POST',
        body: JSON.stringify({ planId: plan.id, redirectUrl: returnUrl, ...(nativeCheckout ? { useEmbedded: true } : {}) }),
      })
      const next = {
        userId: user.id,
        paymentId: result.payment?.id || '',
        orderId: result.orderId || result.payment?.gatewayRef || result.payment?.id || '',
        paymentUrl: result.paymentUrl || result.payment?.paymentUrl || null,
        planId: plan.id,
        planName: plan.name,
        amountMinor: result.payment?.amountMinor ?? amount,
        currency: result.payment?.currency || plan.currency,
        ...(nativeCheckout ? { native: true } : {}),
      }
      writePendingCheckout(next)
      setPending(next)
      if (!next.paymentUrl) throw new Error(t('The payment provider did not return a checkout link. No subscription has been activated.'))
      if (nativeCheckout) {
        await openHostedPayment(next.paymentUrl)
        setStatus(t('Payment opened in your browser. GymOn will verify the result here.'))
      } else {
        window.location.assign(next.paymentUrl)
      }
    } catch (e) {
      setError(e?.message || t('Could not start payment checkout.'))
    } finally { setBusy(false) }
  }

  if (!user) return <div className="narrow" style={{ padding: '8px 0 24px' }}>
    <Section title={t('Payment')}>
      <div role="alert" style={{ marginBottom: 12 }}>{t('Sign in to purchase a subscription plan.')}</div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => navigate('/login', { state: { from: `/checkout/${encodeURIComponent(planId)}` } })}>{t('Sign in')}</Button>
        <Button onClick={() => navigate('/settings/subscription')}>{t('Back to subscription plans')}</Button>
      </div>
    </Section>
  </div>

  return <div className="narrow" style={{ padding: '8px 0 24px' }}>
    {error && <div className="card" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)', marginBottom: 12 }}>{error}</div>}
    {status && <div className="card" role="status" style={{ borderColor: 'var(--green)', marginBottom: 12 }}>{status}</div>}
    <Section title={t('Secure payment')} footer={t('Payments are verified by the payment provider on GymOn servers. A redirect or screenshot alone never activates a subscription.')}>
      <div className="card" style={{ padding: 18 }}>
        <div style={{ marginBottom: 18 }}><BrandMark height={32} /></div>
        {!summary ? <div>
          <div role="status">{t('Loading plan and payment details…')}</div>
          {error && <div style={{ marginTop: 10 }}>
            <Button size="sm" onClick={() => { setError(''); load().catch(e => setError(e?.message || t('Could not load subscription plans.'))) }}>{t('Try again')}</Button>
          </div>}
        </div> : !plan ? <div role="alert">{t('This subscription plan is unavailable. It may have been disabled or removed.')}</div> : <>
          <div className="row between" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div><h2 style={{ margin: 0 }}>{plan.name}</h2><div className="dim small">{duration(plan)}</div>{plan.description && <p className="dim">{plan.description}</p>}</div>
            <span className={'adm-pill ' + (activePaidPlan ? 'ok' : 'warn')}>
              {activePaidPlan ? t('Active') : pending ? t('Payment pending') : t('Not paid')}
            </span>
          </div>
          <div style={{ borderTop: '1px solid var(--sep)', marginTop: 12, paddingTop: 12 }}>
            {discount > 0 && <div className="row between dim small"><span>{t('Original price')}</span><span style={{ textDecoration: 'line-through' }}>{money(original, plan.currency)}</span></div>}
            {discount > 0 && <div className="row between dim small"><span>{t('Discount')}</span><span>−{money(discount, plan.currency)}</span></div>}
            <div className="row between" style={{ fontWeight: 700, fontSize: '1.15em', marginTop: 8 }}><span>{t('Total due')}</span><span>{money(amount, plan.currency)}</span></div>
          </div>
          <div className="adm-lead" style={{ marginTop: 14 }}>
            {gateway?.provider ? t('Payment method: {0} ({1} mode)', gateway.provider.toUpperCase(), gateway.mode || 'test') : t('Online payments are not currently configured.')}
          </div>
          {pending && <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {pendingUrl && <a className="btn primary sm" href={pendingUrl} rel="noopener noreferrer" onClick={ev => openPaymentLink(ev, pendingUrl)}>{t('Continue payment')}</a>}
            <Button size="sm" variant="primary" disabled={busy} onClick={() => verify({ paymentId: pending.paymentId, orderId: pending.orderId })}>{busy ? t('Checking…') : t('Check payment status')}</Button>
          </div>}
          {!pending && !activePaidPlan && <Button variant="primary" disabled={busy || !(summary.hostedCheckoutEnabled ?? summary.checkoutEnabled) || !Number.isSafeInteger(amount) || amount <= 0} onClick={start}>
            {busy ? t('Preparing secure checkout…') : t('Continue to payment')}
          </Button>}
          {!(summary.hostedCheckoutEnabled ?? summary.checkoutEnabled) && <div className="dim small" style={{ marginTop: 8 }}>{gateway?.hostedCheckoutReason || gateway?.reason || t('The administrator must configure a supported payment provider before checkout is available.')}</div>}
        </>}
        <div className="dim small" style={{ marginTop: 14 }}>{t('Secure provider checkout · GymOn stores the verified transaction result and subscription expiry date.')}</div>
      </div>
      <Button style={{ marginTop: 12 }} onClick={() => navigate('/settings/subscription')}>{t('Back to subscription plans')}</Button>
    </Section>
  </div>
}
