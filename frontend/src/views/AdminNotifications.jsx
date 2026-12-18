import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { Button } from '../components/ui.jsx'
import QrCanvas from '../components/QrCanvas.jsx'
import '../admin.css'

const CHANNELS = ['sms', 'whatsapp', 'email', 'in_app', 'push']
const CHANNEL_LABELS = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email', in_app: 'In-App', push: 'Push' }
const EVENTS = [
  ['user.registered', 'User registered'],
  ['trial.activated', 'Free trial activated'],
  ['trial.ending_3_days', 'Trial ending in 3 days'],
  ['trial.ending_1_day', 'Trial ending tomorrow'],
  ['trial.expired', 'Trial expired'],
  ['trial.after_expiry', 'Trial follow-up'],
  ['subscription.trial.activated', 'Subscription trial activated'],
  ['subscription.trial.reminder', 'Subscription trial expiring'],
  ['subscription.trial.expired', 'Subscription trial expired'],
  ['subscription.purchased', 'Subscription purchased'],
  ['subscription.activated', 'Subscription activated'],
  ['subscription.expiring', 'Subscription expiring'],
  ['payment.succeeded', 'Payment successful'],
  ['payment.confirmed', 'Payment confirmed'],
  ['subscription.ending_3_days', 'Subscription ending in 3 days'],
  ['subscription.ending_1_day', 'Subscription ending tomorrow'],
  ['subscription.expired', 'Subscription expired'],
  ['subscription.after_expiry', 'Subscription follow-up'],
  ['subscription.renewed', 'Subscription renewed'],
  ['payment.failed', 'Payment failed'],
  ['contact.email_verification', 'Email verification'],
  ['contact.phone_verification', 'Mobile OTP verification'],
  ['account.alert', 'Security / account alert'],
  ['admin.announcement', 'Admin announcement'],
]
const VARIABLES = ['{{user_name}}', '{{user_email}}', '{{user_phone}}', '{{plan_name}}', '{{plan_price}}', '{{expiry_date}}', '{{remaining_days}}', '{{renewal_link}}', '{{transaction_id}}', '{{announcement_content}}']
const SAMPLE = {
  user_name: 'GymOn Admin', user_email: 'admin@example.test', user_phone: '+919876543210',
  plan_name: 'Monthly', plan_price: '₹299', expiry_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
  remaining_days: '3', renewal_link: typeof window !== 'undefined' ? window.location.origin : '', transaction_id: 'TEST-ONLY',
}
const dateTime = value => value ? new Date(value).toLocaleString() : '—'
const emptyForm = {
  sms: { enabled: false, apiKey: '', simSlot: 0, priority: 'NORMAL', testPhone: '' },
  whatsapp: { enabled: false, apiKey: '', sessionId: 'default', testPhone: '' },
  smtp: { enabled: false, host: '', port: 587, secure: false, username: '', password: '', senderName: 'GymOn', senderEmail: '', testRecipient: '' },
  in_app: { enabled: true },
  push: { enabled: false },
}

function Toggle({ checked, onChange, label, disabled = false }) {
  return <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, minHeight: 38 }}>
    <input type="checkbox" checked={!!checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    {label}
  </label>
}

function Field({ label, value, onChange, type = 'text', placeholder = '', disabled = false, autoComplete = 'off' }) {
  return <label className="adm-field">
    <span>{label}</span>
    <input className="field" type={type} value={value ?? ''} placeholder={placeholder} disabled={disabled} autoComplete={autoComplete} onChange={e => onChange(e.target.value)} />
  </label>
}

function Status({ value }) {
  const state = String(value || 'disconnected').toLowerCase()
  const tone = ['connected', 'delivered', 'accepted', 'working'].includes(state) ? 'ok' : ['unavailable', 'pending', 'scan_qr_code', 'starting'].includes(state) ? 'warn' : 'bad'
  return <span className={'adm-pill ' + tone}>{adminT(value || 'disconnected')}</span>
}

function ProviderFacts({ provider }) {
  return <div className="adm-status" style={{ marginBottom: 8 }}>
    <Status value={provider?.status} />
    <span>{adminT('Last test: {0}', dateTime(provider?.lastTestAt))}</span>
    <span>{adminT('Last successful request: {0}', dateTime(provider?.lastSuccessAt))}</span>
    {provider?.lastError && <span style={{ color: 'var(--red)' }}>{adminT('Last error: {0}', provider.lastError)}</span>}
  </div>
}

export default function AdminNotifications() {
  useLang()
  const [tab, setTab] = useState('services')
  const [config, setConfig] = useState(null)
  const [forms, setForms] = useState(emptyForm)
  const [inAppTestRecipient, setInAppTestRecipient] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [smsId, setSmsId] = useState('')
  const [smsStatus, setSmsStatus] = useState(null)
  const [waSessions, setWaSessions] = useState([])
  const [waState, setWaState] = useState(null)
  const [qr, setQr] = useState('')
  const [wallet, setWallet] = useState(null)
  const [walletAmount, setWalletAmount] = useState('100')
  const [customerMobile, setCustomerMobile] = useState('')
  const [walletOrder, setWalletOrder] = useState(null)
  const [templates, setTemplates] = useState(null)
  const [events, setEvents] = useState(null)
  const [selectedEvent, setSelectedEvent] = useState('trial.activated')
  const [selectedChannel, setSelectedChannel] = useState('sms')
  const [preview, setPreview] = useState('')
  const [history, setHistory] = useState([])
  const [historySummary, setHistorySummary] = useState(null)
  const [historyFilter, setHistoryFilter] = useState({ channel: '', status: '', user: '', from: '', to: '', reason: '' })
  const [subscriptionData, setSubscriptionData] = useState(null)
  const [adminUsers, setAdminUsers] = useState([])
  const [grant, setGrant] = useState({ userId: '', planId: 'monthly', days: '', reason: '' })
  const [planDraft, setPlanDraft] = useState(null)
  const [trialDraft, setTrialDraft] = useState({ trialEnabled: true, trialDays: 7 })
  const [reminderDraft, setReminderDraft] = useState({ remind3Days: true, remind1Day: true, afterExpiryEnabled: true, afterExpiryDays: 3 })
  const [announcementDraft, setAnnouncementDraft] = useState({ userIds: [], channels: [], content: '', sendAt: '', promotional: false })
  const [subscriptionSearch, setSubscriptionSearch] = useState('')
  const [subscriptionFilter, setSubscriptionFilter] = useState('all')
  const [cancelConfirm, setCancelConfirm] = useState('')

  const selectedTemplate = templates?.[selectedEvent]?.[selectedChannel] || { enabled: true, content: '' }
  const setForm = (provider, key, value) => setForms(current => ({ ...current, [provider]: { ...current[provider], [key]: value } }))
  const run = async (key, fn) => {
    setError(''); setNotice(''); setBusy(key)
    try { const result = await fn(); return result }
    catch (e) { setError(e?.message || adminT('Request failed.')); return null }
    finally { setBusy('') }
  }

  const loadConfig = useCallback(async () => {
    const data = await api('/api/admin/notifications')
    setConfig(data)
    setEvents(data.events)
    setTemplates(data.templates)
    setReminderDraft(data.reminders || { remind3Days: true, remind1Day: true, afterExpiryEnabled: true, afterExpiryDays: 3 })
    const smtp = data.providers?.smtp || {}
    setForms({
      sms: { enabled: !!data.providers?.sms?.enabled, apiKey: '', simSlot: data.providers?.sms?.simSlot ?? 0, priority: data.providers?.sms?.priority || 'NORMAL', testPhone: data.providers?.sms?.testPhone || '' },
      whatsapp: { enabled: !!data.providers?.whatsapp?.enabled, apiKey: '', sessionId: data.providers?.whatsapp?.sessionId || 'default', testPhone: data.providers?.whatsapp?.testPhone || '' },
      smtp: {
        enabled: !!smtp.enabled,
        host: smtp.host || '',
        port: smtp.port ?? 587,
        secure: !!smtp.secure,
        username: smtp.username || '',
        password: '',
        senderName: smtp.senderName || 'GymOn',
        senderEmail: smtp.senderEmail || '',
        testRecipient: smtp.testRecipient || '',
      },
      in_app: { enabled: data.providers?.in_app ? data.providers.in_app.enabled !== false : true },
      push: { enabled: !!data.providers?.push?.enabled },
    })
  }, [])
  const loadSubscriptions = useCallback(async () => {
    const [data, users] = await Promise.all([api('/api/admin/subscriptions'), api('/api/admin/users')])
    setSubscriptionData(data)
    setAdminUsers(users.users || [])
    // Preserve existing price metadata even though the current editor does not let admins change it.
    setPlanDraft((data.plans || []).map(row => ({ ...row })))
    setTrialDraft({ trialEnabled: data.config?.trialEnabled !== false, trialDays: data.config?.trialDays || 7 })
  }, [])
  const loadHistory = useCallback(async (filter = historyFilter) => {
    const q = new URLSearchParams({ limit: '200' })
    if (filter.channel) q.set('channel', filter.channel)
    if (filter.status) q.set('status', filter.status)
    if (filter.user) q.set('user', filter.user)
    if (filter.from) q.set('from', String(Date.parse(filter.from + 'T00:00:00Z')))
    if (filter.to) q.set('to', String(Date.parse(filter.to + 'T23:59:59Z')))
    const data = await api('/api/admin/notifications/deliveries?' + q.toString())
    setHistory(data.deliveries || [])
    setHistorySummary(data.summary || null)
  }, [historyFilter])

  useEffect(() => {
    Promise.all([loadConfig(), loadSubscriptions()]).catch(e => setError(e?.message || adminT('Could not load notification settings.')))
  }, [loadConfig, loadSubscriptions])
  useEffect(() => { if (tab === 'history') loadHistory().catch(e => setError(e?.message || adminT('Could not load notification history.'))) }, [tab, loadHistory])
  useEffect(() => {
    if (!qr) return undefined
    let alive = true
    const check = async () => {
      try {
        const state = await api('/api/admin/notifications/whatsapp/status')
        if (!alive) return
        setWaState(state)
        if (state.connected) setQr('')
      } catch { /* transient provider loss is displayed on the next explicit refresh */ }
    }
    const timer = setInterval(check, 5000)
    return () => { alive = false; clearInterval(timer) }
  }, [qr])

  const saveProvider = async provider => {
    const input = { ...forms[provider] }
    if (provider === 'smtp') {
      if (!input.password?.trim()) delete input.password
      input.port = Number(input.port) || 587
    } else if (!input.apiKey?.trim()) {
      delete input.apiKey
    }
    const labels = {
      sms: 'SMS Gateway',
      whatsapp: 'SendDesk',
      smtp: 'SMTP Email',
      in_app: 'In-App Notifications',
      push: 'Push Notifications',
    }
    const result = await run('save-' + provider, async () => {
      const data = await api('/api/admin/notifications/provider', { method: 'PUT', body: JSON.stringify({ provider, settings: input }) })
      setNotice(adminT('{0} settings saved.', adminT(labels[provider] || provider)))
      await loadConfig()
      return data
    })
    return result
  }
  const testConnection = provider => run('connect-' + provider, async () => {
    const data = await api('/api/admin/notifications/test-connection', { method: 'POST', body: JSON.stringify({ provider }) })
    if (provider === 'sms') setNotice(adminT('SMS Gateway connection test succeeded. Device {0}.', data.result?.deviceOnline ? adminT('online') : data.result?.deviceOnline === false ? adminT('offline') : adminT('status unknown')))
    else if (provider === 'whatsapp') { setWaSessions(data.result || []); setNotice(adminT('SendDesk API connection test succeeded.')) }
    else if (provider === 'smtp') setNotice(adminT('SMTP connection test succeeded ({0}:{1}).', data.result?.host || forms.smtp?.host, data.result?.port || forms.smtp?.port))
    else if (provider === 'in_app') setNotice(adminT('In-App notification store check succeeded.'))
    else setNotice(adminT('Push notification service check succeeded.'))
    await loadConfig()
    return data
  })
  const sendProviderTest = (channel, explicitRecipient = undefined) => run('test-' + channel, async () => {
    const contentMap = {
      sms: 'GymOn test SMS. No account change was made.',
      whatsapp: 'GymOn test WhatsApp message. No account change was made.',
      email: 'GymOn test email via SMTP. No account change was made.',
      in_app: 'GymOn test in-app notification. No account change was made.',
      push: 'GymOn test push notification. No account change was made.',
    }
    const content = contentMap[channel] || 'GymOn test notification. No account change was made.'
    const payload = { channel, content, event: 'user.registered' }
    if (explicitRecipient) payload.recipient = explicitRecipient
    const data = await api('/api/admin/notifications/test-message', { method: 'POST', body: JSON.stringify(payload) })
    setNotice(adminT('{0} test accepted with status: {1}.', adminT(CHANNEL_LABELS[channel] || channel), data.delivery?.status || 'accepted'))
    await Promise.all([loadConfig(), loadHistory()])
    return data
  })
  const retryDelivery = row => run('retry-' + row.id, async () => {
    const data = await api('/api/admin/notifications/retry', { method: 'POST', body: JSON.stringify({ id: row.id }) })
    setNotice(adminT('Retry triggered for {0}: status {1}.', row.id, data.delivery?.status || 'retried'))
    await loadHistory()
    return data
  })
  const fetchSmsStatus = () => run('sms-status', async () => {
    const data = await api('/api/admin/notifications/sms/status?id=' + encodeURIComponent(smsId))
    setSmsStatus(data)
    setNotice(adminT('SMS provider status: {0}.', data.providerStatus || data.status))
    return data
  })
  const refreshWa = () => run('wa-status', async () => {
    const [status, sessions] = await Promise.all([
      api('/api/admin/notifications/whatsapp/status'), api('/api/admin/notifications/whatsapp/sessions'),
    ])
    setWaState(status); setWaSessions(sessions.sessions || [])
    if (status.connected) setQr('')
    setNotice(adminT('SendDesk session: {0}.', status.status))
  })
  const startWa = () => run('wa-start', async () => {
    const started = await api('/api/admin/notifications/whatsapp/start', { method: 'POST', body: '{}' })
    setWaState({ sessionId: started.sessionId, status: started.status, connected: started.status === 'WORKING' })
    if (started.status !== 'WORKING') {
      const code = await api('/api/admin/notifications/whatsapp/qr')
      setQr(code.qr)
    } else setQr('')
    setNotice(started.status === 'WORKING' ? adminT('WhatsApp session is connected.') : adminT('Session started. Scan the QR code with WhatsApp → Linked devices.'))
  })
  const getQr = () => run('wa-qr', async () => {
    const data = await api('/api/admin/notifications/whatsapp/qr')
    setQr(data.qr)
    setNotice(adminT('Pairing code loaded. Keep this page private; the QR code grants access to the WhatsApp session.'))
  })
  const stopWa = () => run('wa-stop', async () => {
    const data = await api('/api/admin/notifications/whatsapp/stop', { method: 'POST', body: '{}' })
    setQr(''); setWaState({ sessionId: data.sessionId, status: data.status, connected: false })
    setNotice(adminT('SendDesk session stopped.'))
  })
  const loadWallet = () => run('wallet', async () => {
    const data = await api('/api/admin/notifications/whatsapp/wallet')
    setWallet(data)
    setNotice(adminT('Wallet balance and pricing refreshed from SendDesk.'))
  })
  const createWalletOrder = () => run('wallet-order', async () => {
    const data = await api('/api/admin/notifications/whatsapp/wallet/order', { method: 'POST', body: JSON.stringify({ amount: Number(walletAmount), customerMobile }) })
    setWalletOrder(data)
    setNotice(data.paymentUrl ? adminT('SendDesk wallet recharge order created. Review the payment details before continuing.') : adminT('Recharge order created; SendDesk did not return a verified payment URL.'))
  })
  const verifyWalletOrder = () => run('wallet-verify', async () => {
    if (!walletOrder?.orderId) throw new Error(adminT('Create or enter a wallet order first.'))
    const result = await api('/api/admin/notifications/whatsapp/wallet/verify-order', { method: 'POST', body: JSON.stringify({ orderId: walletOrder.orderId }) })
    setWallet(prev => ({ ...prev, balance: result.balance ?? prev?.balance }))
    setNotice(adminT('SendDesk wallet order status: {0}.', result.status))
  })

  const currentContent = selectedTemplate.content || ''
  const updateSelectedTemplate = patch => setTemplates(current => ({
    ...current,
    [selectedEvent]: { ...current[selectedEvent], [selectedChannel]: { ...current[selectedEvent]?.[selectedChannel], ...patch } },
  }))
  const saveTemplate = () => run('save-template', async () => {
    const data = await api('/api/admin/notifications/templates', { method: 'PUT', body: JSON.stringify({ templates }) })
    setTemplates(data.templates)
    setNotice(adminT('Notification template saved.'))
  })
  const restoreTemplates = () => run('restore-templates', async () => {
    const data = await api('/api/admin/notifications/templates/restore', { method: 'POST', body: '{}' })
    setTemplates(data.templates)
    setNotice(adminT('Default GymOn templates restored.'))
  })
  const previewTemplate = () => run('preview', async () => {
    const data = await api('/api/admin/notifications/preview', { method: 'POST', body: JSON.stringify({ event: selectedEvent, channel: selectedChannel, content: currentContent, variables: SAMPLE }) })
    setPreview(data.preview)
  })
  const testTemplate = () => run('test-template', async () => {
    const data = await api('/api/admin/notifications/test-message', { method: 'POST', body: JSON.stringify({ channel: selectedChannel, event: selectedEvent, content: preview || currentContent }) })
    setNotice(adminT('Test message status: {0}. Sent only to this provider\'s saved admin test recipient.', data.delivery?.status || 'accepted'))
    await loadHistory()
  })
  const saveEventRules = () => run('save-events', async () => {
    const data = await api('/api/admin/notifications/events', { method: 'PUT', body: JSON.stringify({ events }) })
    setEvents(data.events)
    setNotice(adminT('Event channel settings saved.'))
  })
  const saveReminderSettings = () => run('save-reminders', async () => {
    const data = await api('/api/admin/notifications/reminders', { method: 'PUT', body: JSON.stringify({ reminders: reminderDraft }) })
    setReminderDraft(data.reminders)
    setNotice(adminT('Automatic reminder schedule saved.'))
  })
  const queueAnnouncement = () => run('queue-announcement', async () => {
    const data = await api('/api/admin/notifications/announcements', { method: 'POST', body: JSON.stringify(announcementDraft) })
    setNotice(adminT('{0} channel deliveries queued for {1} selected users. {2} user(s) skipped by consent or channel configuration.', data.queued, data.selected, data.skipped))
    setAnnouncementDraft(current => ({ ...current, content: '', sendAt: '' }))
    await loadHistory()
    return data
  })

  const savePlanSettings = () => run('save-plans', async () => {
    const plans = (planDraft || []).map(row => ({ ...row }))
    const data = await api('/api/admin/subscriptions/config', { method: 'PUT', body: JSON.stringify({ ...trialDraft, plans }) })
    setSubscriptionData(current => ({ ...current, ...data }))
    setPlanDraft(data.plans.map(row => ({ ...row })))
    setNotice(adminT('Trial and plan settings saved. Existing price metadata is preserved; online checkout remains disabled.'))
  })
  const grantAccess = () => run('grant', async () => {
    if (!grant.userId) throw new Error(adminT('Choose a user first.'))
    const data = await api('/api/admin/subscriptions/grant', { method: 'POST', body: JSON.stringify({ userId: grant.userId, planId: grant.planId, days: grant.days ? Number(grant.days) : undefined, reason: grant.reason }) })
    setNotice(adminT('Manual {0} access granted to {1}. No payment was recorded.', data.subscription.planName, adminUsers.find(u => u.id === grant.userId)?.name || grant.userId))
    setGrant({ ...grant, reason: '' })
    await loadSubscriptions()
  })
  const extendSubscription = row => run('extend-' + row.id, async () => {
    await api('/api/admin/subscriptions/extend', { method: 'POST', body: JSON.stringify({ subscriptionId: row.id, days: 7, reason: 'Extended from subscription management' }) })
    setNotice(adminT('{0} extended by 7 days.', row.planName))
    await loadSubscriptions()
  })
  const cancelSubscription = row => run('cancel-' + row.id, async () => {
    await api('/api/admin/subscriptions/cancel', { method: 'POST', body: JSON.stringify({ subscriptionId: row.id, reason: 'Cancelled from subscription management' }) })
    setCancelConfirm('')
    setNotice(adminT('{0} cancelled.', row.planName))
    await loadSubscriptions()
  })

  const filteredHistory = useMemo(() => {
    const q = historyFilter.reason.trim().toLowerCase()
    if (!q) return history
    return history.filter(row => `${row.providerStatus || ''} ${row.error || ''} ${row.providerMessageId || ''}`.toLowerCase().includes(q))
  }, [history, historyFilter.reason])
  const filteredSubscriptions = (subscriptionData?.subscriptions || []).filter(row => {
    const q = subscriptionSearch.trim().toLowerCase()
    const matchesSearch = !q || `${row.userName} ${row.userId} ${row.planName}`.toLowerCase().includes(q)
    const matchesStatus = subscriptionFilter === 'all' || (subscriptionFilter === 'trial' ? row.kind === 'trial' : row.status === subscriptionFilter)
    return matchesSearch && matchesStatus
  })
  const serviceCardStyle = { marginBottom: 14 }
  const keyPlaceholder = p => p?.hasApiKey ? adminT('Saved securely {0} — enter a new key to rotate it', p.maskedApiKey || '••••••••') : adminT('Enter provider API key')
  const passwordPlaceholder = p => (p?.hasPassword || p?.hasApiKey) ? adminT('Saved securely {0} — enter a new password to rotate it', p.maskedPassword || '••••••••') : adminT('Enter SMTP password')
  const templateChannelReady = selectedChannel === 'email'
    ? !!(config?.providers?.smtp?.enabled || config?.providers?.email?.enabled)
    : !!config?.providers?.[selectedChannel]?.enabled

  return <div className="adm-notifications">
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '4px 0 14px' }}>
      {[
        ['services', 'Notification Services'], ['templates', 'Templates & Channels'], ['broadcast', 'Announcements'], ['history', 'Delivery History'], ['subscriptions', 'Subscriptions & Trial'],
      ].map(([id, label]) => <button key={id} type="button" className={'chip' + (tab === id ? ' on' : '')} onClick={() => setTab(id)}>{adminT(label)}</button>)}
      <Button type="button" size="sm" icon="reset" onClick={() => { loadConfig().catch(e => setError(e.message)); loadSubscriptions().catch(e => setError(e.message)); if (tab === 'history') loadHistory().catch(e => setError(e.message)) }}>{adminT('Refresh')}</Button>
    </div>
    {error && <div className="adm-result bad" role="alert"><b>{adminT('Action failed')}</b>{error}</div>}
    {notice && <div className="adm-result ok" role="status"><b>{adminT('Result')}</b>{notice}</div>}

    {tab === 'services' && <>
      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('SMS Gateway Official')}</h2><Status value={config?.providers?.sms?.status} /></div>
        <div className="adm-lead">{adminT('Server-to-server SMS through the documented Android SIM gateway. API keys stay on this server and are never returned after saving.')}</div>
        <ProviderFacts provider={config?.providers?.sms} />
        <Toggle checked={forms.sms?.enabled} onChange={value => setForm('sms', 'enabled', value)} label={adminT('Enable SMS')} />
        <Field label={adminT('API key')} type="password" value={forms.sms?.apiKey} onChange={value => setForm('sms', 'apiKey', value)} placeholder={keyPlaceholder(config?.providers?.sms)} autoComplete="new-password" />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <label className="adm-field" style={{ flex: '1 1 160px' }}><span>{adminT('Default SIM slot')}</span><select className="adm-select" value={forms.sms?.simSlot ?? 0} onChange={e => setForm('sms', 'simSlot', Number(e.target.value))}><option value={0}>0 · SIM 1</option><option value={1}>1 · SIM 2</option></select></label>
          <label className="adm-field" style={{ flex: '1 1 160px' }}><span>{adminT('Default priority')}</span><select className="adm-select" value={forms.sms?.priority || 'NORMAL'} onChange={e => setForm('sms', 'priority', e.target.value)}><option>NORMAL</option><option>HIGH</option><option>LOW</option></select></label>
        </div>
        <Field label={adminT('Admin test phone')} value={forms.sms?.testPhone} onChange={value => setForm('sms', 'testPhone', value)} placeholder="+919876543210" />
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={() => saveProvider('sms')}>{busy === 'save-sms' ? adminT('Saving…') : adminT('Save SMS settings')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.sms?.hasApiKey} onClick={() => testConnection('sms')}>{busy === 'connect-sms' ? adminT('Testing…') : adminT('Test connection / usage')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.sms?.hasApiKey || !config?.providers?.sms?.testPhone} onClick={() => sendProviderTest('sms')}>{busy === 'test-sms' ? adminT('Sending…') : adminT('Send test SMS')}</Button>
        </div>
        {config?.providers?.sms?.usage && <div className="adm-result">
          <b>{adminT('Gateway device & daily usage')}</b>
          {adminT('Device')}: {config.providers.sms.usage.deviceOnline === true ? adminT('online') : config.providers.sms.usage.deviceOnline === false ? adminT('offline') : adminT('unknown')} · {adminT('SIM slots active')}: {config.providers.sms.usage.activeSimSlots ?? adminT('unknown')} · {adminT('Sent today')}: {config.providers.sms.usage.sentToday ?? adminT('unknown')} / {config.providers.sms.usage.dailyLimit ?? adminT('unknown')} · {adminT('Battery')}: {config.providers.sms.usage.batteryPercent == null ? adminT('unknown') : `${config.providers.sms.usage.batteryPercent}%`}
        </div>}
        <div className="adm-hint">{adminT("Delivery lookup: enter the request ID returned by Send SMS. The gateway phone must be powered, connected to mobile service and the internet, with the provider's Android app running, SMS permissions/SIM selection configured, and background battery restrictions disabled. An offline phone cannot send.")}</div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><input className="field" style={{ flex: '1 1 180px' }} value={smsId} onChange={e => setSmsId(e.target.value)} placeholder={adminT('SMS request ID')} /><Button type="button" disabled={!smsId || !!busy} onClick={fetchSmsStatus}>{adminT('Check delivery status')}</Button></div>
        {smsStatus && <div className="adm-result">{adminT('Request {0}:', smsStatus.requestId)} <b style={{ display: 'inline' }}>{smsStatus.providerStatus || smsStatus.status}</b>{smsStatus.deliveredAt ? ` · ${adminT('delivered')} ${dateTime(smsStatus.deliveredAt)}` : ''}</div>}
        <div className="adm-hint">{adminT('API documentation:')} <a href="https://smsgatewayoffical.online/developers" target="_blank" rel="noreferrer">{adminT('SMS Gateway Official developer guide')}</a></div>
      </div>

      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('WhatsApp · SendDesk')}</h2><Status value={waState?.status || config?.providers?.whatsapp?.status} /></div>
        <div className="adm-lead">{adminT("All API calls are made by GymOn's backend. SendDesk's detailed endpoint schemas are used for chatId/text and url/filename/caption; the conflicting overview names are not used.")}</div>
        <ProviderFacts provider={config?.providers?.whatsapp} />
        <div className="adm-result"><b>{adminT('SendDesk WhatsApp gateway')}</b>{adminT('GymOn sends through the SendDesk session configured below. The published transport uses Baileys/WhatsApp Web rather than Meta’s official Business Platform. Use an account you control, obtain recipient consent, and follow WhatsApp and local messaging rules.')}</div>
        <Field label={adminT('API key')} type="password" value={forms.whatsapp?.apiKey} onChange={value => setForm('whatsapp', 'apiKey', value)} placeholder={keyPlaceholder(config?.providers?.whatsapp)} autoComplete="new-password" />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label={adminT('Session ID')} value={forms.whatsapp?.sessionId} onChange={value => setForm('whatsapp', 'sessionId', value)} placeholder="default" />
          <Field label={adminT('Admin test phone')} value={forms.whatsapp?.testPhone} onChange={value => setForm('whatsapp', 'testPhone', value)} placeholder="+919876543210" />
          <Toggle checked={forms.whatsapp?.enabled} onChange={value => setForm('whatsapp', 'enabled', value)} label={adminT('Enable WhatsApp')} />
        </div>
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={() => saveProvider('whatsapp')}>{busy === 'save-whatsapp' ? adminT('Saving…') : adminT('Save WhatsApp settings')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={() => testConnection('whatsapp')}>{busy === 'connect-whatsapp' ? adminT('Testing…') : adminT('Test connection / sessions')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={startWa}>{adminT('Pair WhatsApp')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={getQr}>{adminT('Get QR code')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={refreshWa}>{adminT('Refresh session status')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={stopWa}>{adminT('Stop session')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.enabled || !config?.providers?.whatsapp?.testPhone} onClick={() => sendProviderTest('whatsapp')}>{busy === 'test-whatsapp' ? adminT('Sending…') : adminT('Send test WhatsApp')}</Button>
        </div>
        {waState && <div className="adm-result"><b>{adminT('Session {0} · {1}', waState.sessionId || 'default', waState.status)}</b>{waState.phone ? adminT('Connected phone: {0}', waState.phone) : waState.connected ? adminT('Session is connected.') : adminT('Session is not connected yet.')}</div>}
        {waSessions.length > 0 && <div className="adm-hint">{adminT('Sessions:')} {waSessions.map(session => `${session.sessionId} (${session.status})`).join(' · ')}</div>}
        {qr && <div className="adm-result" style={{ textAlign: 'center' }}><b>{adminT('WhatsApp pairing QR')}</b><p>{adminT('Open WhatsApp on the gateway phone → Linked devices → Link a device. Do not share this QR.')}</p><QrCanvas value={qr} size={256} className="senddesk-qr" /></div>}
        <div className="row between" style={{ marginTop: 10, flexWrap: 'wrap', gap: 8 }}><h3 style={{ margin: 0 }}>{adminT('SendDesk wallet')}</h3><Button type="button" size="sm" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey} onClick={loadWallet}>{adminT('Refresh balance & pricing')}</Button></div>
        {(wallet || config?.providers?.whatsapp?.wallet) && <div className="adm-result"><b>{adminT('Live wallet balance')}</b>₹{wallet?.balance?.balance ?? config.providers.whatsapp.wallet?.balance ?? '—'} {wallet?.balance?.lowBalance ? `· ${adminT('low balance')}` : ''} · {wallet?.pricing?.costPerMessage ?? config.providers.whatsapp.pricing?.costPerMessage ?? '—'} INR/{adminT('message')} · {adminT('minimum recharge')} ₹{wallet?.pricing?.minimumRecharge ?? config.providers.whatsapp.pricing?.minimumRecharge ?? 100} · {adminT('low-balance threshold')} ₹{wallet?.pricing?.lowBalanceThreshold ?? config.providers.whatsapp.pricing?.lowBalanceThreshold ?? 10}</div>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}><input className="field" type="number" min="100" step="1" value={walletAmount} onChange={e => setWalletAmount(e.target.value)} aria-label={adminT('Recharge amount in rupees')} /><input className="field" value={customerMobile} onChange={e => setCustomerMobile(e.target.value)} placeholder={adminT('Customer mobile (optional)')} /><Button type="button" disabled={!!busy || !config?.providers?.whatsapp?.hasApiKey || Number(walletAmount) < 100} onClick={createWalletOrder}>{adminT('Create ₹100+ recharge order')}</Button></div>
        {walletOrder && <div className="adm-result"><b>{adminT('Wallet order {0}', walletOrder.orderId)}</b>₹{walletOrder.amount} · {walletOrder.mode || adminT('mode unknown')}{walletOrder.paymentUrl && <div><a href={walletOrder.paymentUrl} target="_blank" rel="noreferrer">{adminT('Open SendDesk recharge checkout')}</a></div>}<div className="adm-actions"><Button type="button" disabled={!!busy} onClick={verifyWalletOrder}>{adminT('Verify recharge status')}</Button></div></div>}
        <div className="adm-hint">{adminT('The SendDesk wallet order/recharge is separate from GymOn customer subscriptions. Verifying it does not activate a GymOn plan.')}</div>
        <div className="adm-hint">{adminT('API documentation:')} <a href="https://senddesk.toolsnetwork.online/docs" target="_blank" rel="noreferrer">{adminT('SendDesk developer guide')}</a></div>
      </div>

      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('Email · SMTP')}</h2><Status value={config?.providers?.smtp?.status} /></div>
        <div className="adm-lead">{adminT('Standard SMTP email transport encrypted on this server. Passwords are encrypted at rest and never returned after saving.')}</div>
        <ProviderFacts provider={config?.providers?.smtp} />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Toggle checked={forms.smtp?.enabled} onChange={value => setForm('smtp', 'enabled', value)} label={adminT('Enable SMTP Email')} />
          <Toggle checked={forms.smtp?.secure} onChange={value => setForm('smtp', 'secure', value)} label={adminT('Use implicit TLS (port 465)')} />
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label={adminT('SMTP host')} value={forms.smtp?.host} onChange={value => setForm('smtp', 'host', value)} placeholder="smtp.example.org" />
          <Field label={adminT('SMTP port')} type="number" value={forms.smtp?.port} onChange={value => setForm('smtp', 'port', value)} placeholder="587" />
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label={adminT('SMTP username')} value={forms.smtp?.username} onChange={value => setForm('smtp', 'username', value)} placeholder="noreply@example.org" />
          <Field label={adminT('SMTP password')} type="password" value={forms.smtp?.password} onChange={value => setForm('smtp', 'password', value)} placeholder={passwordPlaceholder(config?.providers?.smtp)} autoComplete="new-password" />
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label={adminT('Sender name')} value={forms.smtp?.senderName} onChange={value => setForm('smtp', 'senderName', value)} placeholder="GymOn" />
          <Field label={adminT('Sender email')} type="email" value={forms.smtp?.senderEmail} onChange={value => setForm('smtp', 'senderEmail', value)} placeholder="noreply@example.org" />
          <Field label={adminT('Admin test recipient')} type="email" value={forms.smtp?.testRecipient} onChange={value => setForm('smtp', 'testRecipient', value)} placeholder="admin@example.org" />
        </div>
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={() => saveProvider('smtp')}>{busy === 'save-smtp' ? adminT('Saving…') : adminT('Save SMTP settings')}</Button>
          <Button type="button" disabled={!!busy || !forms.smtp?.host} onClick={() => testConnection('smtp')}>{busy === 'connect-smtp' ? adminT('Testing…') : adminT('Test SMTP connection')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.smtp?.enabled || !config?.providers?.smtp?.testRecipient} onClick={() => sendProviderTest('email', forms.smtp?.testRecipient)}>{busy === 'test-email' ? adminT('Sending…') : adminT('Send test email')}</Button>
        </div>
      </div>

      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('Email · IndiaMail')}</h2><Status value="unavailable" /></div>
        <div className="adm-result bad"><b>{adminT('Not configured — provider unreachable')}</b>{adminT('IndiaMail could not be inspected: the host serves a certificate that does not match its name, a TLS connection ends early and plain HTTP returns nothing. Its base URL, authentication, send endpoint, body, HTML support, error codes and delivery tracking are therefore unknown. GymOn will not guess SMTP, Gmail OAuth or a REST contract, and will not save an IndiaMail API key until the documentation can be read.')}</div>
        <Field label={adminT('API key')} value="" onChange={() => {}} disabled placeholder={adminT('Unavailable until IndiaMail API docs are verified')} />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}><Field label={adminT('Sender name')} value="GymOn" onChange={() => {}} disabled /><Field label={adminT('Sender email')} value="" onChange={() => {}} disabled placeholder={adminT('Not yet documented')} /><Field label={adminT('Admin test recipient')} value="" onChange={() => {}} disabled placeholder={adminT('Not yet documented')} /></div>
        <div className="adm-actions"><Button type="button" disabled>{adminT('Save Email settings')}</Button><Button type="button" disabled>{adminT('Test connection')}</Button><Button type="button" disabled>{adminT('Send test email')}</Button></div>
        <div className="adm-hint">{adminT('Documentation:')} <a href="https://indiamail.toolsnetwork.online/?i=1#developers" target="_blank" rel="noreferrer">{adminT('IndiaMail developer page')}</a></div>
      </div>

      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('In-App Notification Inbox')}</h2><Status value={config?.providers?.in_app?.status} /></div>
        <div className="adm-lead">{adminT('Local server-stored in-app inbox notifications. Requires zero external credentials and works offline-first when users sync.')}</div>
        <ProviderFacts provider={config?.providers?.in_app} />
        <Toggle checked={forms.in_app?.enabled} onChange={value => setForm('in_app', 'enabled', value)} label={adminT('Enable In-App notifications')} />
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
          <label className="adm-field" style={{ flex: '1 1 220px' }}>
            <span>{adminT('Test user (for admin test send)')}</span>
            <select className="adm-select" value={inAppTestRecipient} onChange={e => setInAppTestRecipient(e.target.value)}>
              <option value="">{adminT('Choose user…')}</option>
              {adminUsers.map(u => <option key={u.id} value={u.id}>{u.name} · {u.id}</option>)}
            </select>
          </label>
          <Field label={adminT('Or test user ID')} value={inAppTestRecipient} onChange={setInAppTestRecipient} placeholder="usr_..." />
        </div>
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={() => saveProvider('in_app')}>{busy === 'save-in_app' ? adminT('Saving…') : adminT('Save In-App settings')}</Button>
          <Button type="button" disabled={!!busy} onClick={() => testConnection('in_app')}>{busy === 'connect-in_app' ? adminT('Testing…') : adminT('Test In-App store')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.in_app?.enabled || !inAppTestRecipient.trim()} onClick={() => sendProviderTest('in_app', inAppTestRecipient.trim())}>{busy === 'test-in_app' ? adminT('Sending…') : adminT('Send test In-App')}</Button>
        </div>
      </div>

      <div className="card" style={serviceCardStyle}>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>{adminT('Push Notifications')}</h2><Status value={config?.providers?.push?.status} /></div>
        <div className="adm-lead">{adminT('Web Push delivery channel using registered device subscriptions and server VAPID keys when configured.')}</div>
        <ProviderFacts provider={config?.providers?.push} />
        <Toggle checked={forms.push?.enabled} onChange={value => setForm('push', 'enabled', value)} label={adminT('Enable Push notifications')} />
        <div className="adm-actions">
          <Button type="button" variant="primary" disabled={!!busy} onClick={() => saveProvider('push')}>{busy === 'save-push' ? adminT('Saving…') : adminT('Save Push settings')}</Button>
          <Button type="button" disabled={!!busy} onClick={() => testConnection('push')}>{busy === 'connect-push' ? adminT('Testing…') : adminT('Test Push service')}</Button>
          <Button type="button" disabled={!!busy || !config?.providers?.push?.enabled} onClick={() => sendProviderTest('push')}>{busy === 'test-push' ? adminT('Sending…') : adminT('Send test Push')}</Button>
        </div>
      </div>
    </>}

    {tab === 'templates' && <>
      <div className="card">
        <h2 style={{ margin: '0 0 4px' }}>{adminT('Event channel rules')}</h2>
        <div className="adm-lead">{adminT('An event must be enabled here, the provider must be enabled, and the user must have consented to that transactional channel. Contact OTPs are essential and do not depend on marketing opt-out.')}</div>
        <div style={{ overflowX: 'auto' }}><table className="adm-notify-table"><thead><tr><th>{adminT('Event')}</th>{CHANNELS.map(c => <th key={c}>{adminT(CHANNEL_LABELS[c])}</th>)}</tr></thead><tbody>
          {(events ? EVENTS : []).map(([id, label]) => <tr key={id}><th scope="row">{adminT(label)}</th>{CHANNELS.map(channel => <td key={channel}><input type="checkbox" checked={!!events?.[id]?.[channel]} disabled={!events} aria-label={adminT('{0} via {1}', adminT(label), adminT(CHANNEL_LABELS[channel]))} onChange={e => setEvents(current => ({ ...current, [id]: { ...current[id], [channel]: e.target.checked } }))} /></td>)}</tr>)}
        </tbody></table></div>
        <div className="adm-actions"><Button type="button" variant="primary" disabled={!events || !!busy} onClick={saveEventRules}>{busy === 'save-events' ? adminT('Saving…') : adminT('Save channel rules')}</Button></div>
      </div>
      <div className="card">
        <h2 style={{ margin: '0 0 4px' }}>{adminT('Automatic subscription reminders')}</h2>
        <div className="adm-lead">{adminT('The server scheduler applies these dates using server timestamps. Event channel rules, provider status and each user’s preferences still apply.')}</div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Toggle checked={reminderDraft.remind3Days} onChange={value => setReminderDraft(v => ({ ...v, remind3Days: value }))} label={adminT('3 days before expiry')} />
          <Toggle checked={reminderDraft.remind1Day} onChange={value => setReminderDraft(v => ({ ...v, remind1Day: value }))} label={adminT('1 day before expiry')} />
          <Toggle checked={reminderDraft.afterExpiryEnabled} onChange={value => setReminderDraft(v => ({ ...v, afterExpiryEnabled: value }))} label={adminT('One follow-up after expiry')} />
          <label className="adm-field" style={{ width: 190 }}><span>{adminT('Follow-up delay (days)')}</span><input className="field" type="number" min="1" max="90" value={reminderDraft.afterExpiryDays} onChange={e => setReminderDraft(v => ({ ...v, afterExpiryDays: Number(e.target.value) }))} /></label>
        </div>
        <div className="adm-actions"><Button type="button" variant="primary" disabled={!!busy} onClick={saveReminderSettings}>{adminT('Save reminder schedule')}</Button></div>
      </div>
      <div className="card">
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><div><h2 style={{ margin: '0 0 4px' }}>{adminT('Notification templates')}</h2><div className="adm-lead">{adminT('GymOn-branded plain text templates with validated variables across SMS, WhatsApp, Email (SMTP), In-App, and Push.')}</div></div><Button type="button" size="sm" disabled={!!busy} onClick={restoreTemplates}>{adminT('Restore default templates')}</Button></div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="adm-field" style={{ flex: '1 1 220px' }}><span>{adminT('Notification event')}</span><select className="adm-select" value={selectedEvent} onChange={e => { setSelectedEvent(e.target.value); setPreview('') }}>{EVENTS.map(([id, label]) => <option key={id} value={id}>{adminT(label)}</option>)}</select></label>
          <label className="adm-field" style={{ flex: '1 1 150px' }}><span>{adminT('Channel')}</span><select className="adm-select" value={selectedChannel} onChange={e => { setSelectedChannel(e.target.value); setPreview('') }}>{CHANNELS.map(channel => <option key={channel} value={channel}>{adminT(CHANNEL_LABELS[channel])}</option>)}</select></label>
        </div>
        <Toggle checked={selectedTemplate.enabled !== false} onChange={value => updateSelectedTemplate({ enabled: value })} label={adminT('Template enabled')} />
        <label className="adm-field" style={{ marginTop: 10 }}><span>{adminT('Message content')}</span><textarea className="field" rows={5} maxLength={selectedChannel === 'sms' ? 1200 : 4000} value={currentContent} onChange={e => updateSelectedTemplate({ content: e.target.value })} /></label>
        <div className="adm-hint">{adminT('Allowed variables:')} {VARIABLES.map(v => <code key={v} style={{ marginInlineEnd: 5 }}>{v}</code>)}</div>
        <div className="adm-actions"><Button type="button" variant="primary" disabled={!templates || !!busy} onClick={saveTemplate}>{adminT('Save template')}</Button><Button type="button" disabled={!!busy} onClick={previewTemplate}>{adminT('Preview')}</Button><Button type="button" disabled={!templateChannelReady || !!busy} onClick={testTemplate}>{adminT('Send admin test to saved test recipient')}</Button></div>
        {preview && <div className="adm-result"><b>{adminT('Preview')}</b><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{preview}</pre></div>}
      </div>
    </>}

    {tab === 'broadcast' && <div className="card">
      <h2 style={{ margin: '0 0 4px' }}>{adminT('Individual and bulk announcements')}</h2>
      <div className="adm-lead">{adminT('Announcements enter GymOn’s durable queue and honor channel rules, verified destinations, notification preferences, promotional opt-out and provider availability. Promotional messages require each recipient’s marketing consent.')}</div>
      <label className="adm-field"><span>{adminT('Recipients (up to 500)')}</span><select className="adm-select" multiple size="8" value={announcementDraft.userIds} onChange={e => setAnnouncementDraft(v => ({ ...v, userIds: [...e.target.selectedOptions].map(o => o.value) }))}>{adminUsers.map(user => <option key={user.id} value={user.id}>{user.name} · {user.id}</option>)}</select></label>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', margin: '8px 0' }}>{CHANNELS.map(channel => <Toggle key={channel} checked={announcementDraft.channels.includes(channel)} onChange={checked => setAnnouncementDraft(v => ({ ...v, channels: checked ? [...new Set([...v.channels, channel])] : v.channels.filter(item => item !== channel) }))} label={adminT(CHANNEL_LABELS[channel])} />)}<Toggle checked={announcementDraft.promotional} onChange={value => setAnnouncementDraft(v => ({ ...v, promotional: value }))} label={adminT('Promotional content')} /></div>
      <label className="adm-field"><span>{adminT('Announcement')}</span><textarea className="field" rows={5} maxLength={announcementDraft.channels.includes('sms') ? 1200 : 4000} value={announcementDraft.content} onChange={e => setAnnouncementDraft(v => ({ ...v, content: e.target.value }))} placeholder={adminT('Write the message to send to selected users.')} /></label>
      <Field label={adminT('Schedule time (leave blank to queue now)')} type="datetime-local" value={announcementDraft.sendAt} onChange={value => setAnnouncementDraft(v => ({ ...v, sendAt: value ? new Date(value).toISOString() : '' }))} />
      <div className="adm-actions"><Button type="button" variant="primary" disabled={!!busy || !announcementDraft.userIds.length || !announcementDraft.channels.length || !announcementDraft.content.trim()} onClick={queueAnnouncement}>{busy === 'queue-announcement' ? adminT('Queueing…') : adminT('Queue announcement')}</Button></div>
    </div>}

    {tab === 'history' && <div className="card">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><div><h2 style={{ margin: '0 0 4px' }}>{adminT('Unified delivery history')}</h2><div className="adm-lead">{adminT('Only explicit SMS Gateway delivery receipts are reported as delivered. SendDesk accepted/pending results stay pending or accepted.')}</div></div><Button type="button" size="sm" icon="reset" disabled={!!busy} onClick={() => loadHistory().catch(e => setError(e.message))}>{adminT('Refresh')}</Button></div>
      {historySummary && <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>{Object.entries(historySummary).map(([key, value]) => <span key={key} className="adm-pill">{key}: {value}</span>)}</div>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select className="adm-select" style={{ flex: '1 1 120px' }} value={historyFilter.channel} onChange={e => setHistoryFilter(f => ({ ...f, channel: e.target.value }))}><option value="">{adminT('All channels')}</option>{CHANNELS.map(c => <option key={c} value={c}>{adminT(CHANNEL_LABELS[c])}</option>)}</select>
        <select className="adm-select" style={{ flex: '1 1 120px' }} value={historyFilter.status} onChange={e => setHistoryFilter(f => ({ ...f, status: e.target.value }))}><option value="">{adminT('All statuses')}</option>{['pending', 'accepted', 'delivered', 'failed', 'unknown'].map(s => <option key={s}>{s}</option>)}</select>
        <input className="field" style={{ flex: '1 1 120px' }} placeholder={adminT('User ID or name')} value={historyFilter.user} onChange={e => setHistoryFilter(f => ({ ...f, user: e.target.value }))} />
        <input className="field" style={{ flex: '1 1 140px' }} placeholder={adminT('Provider status or error reason')} value={historyFilter.reason} onChange={e => setHistoryFilter(f => ({ ...f, reason: e.target.value }))} />
        <input className="field" type="date" aria-label={adminT('From date')} value={historyFilter.from} onChange={e => setHistoryFilter(f => ({ ...f, from: e.target.value }))} />
        <input className="field" type="date" aria-label={adminT('To date')} value={historyFilter.to} onChange={e => setHistoryFilter(f => ({ ...f, to: e.target.value }))} />
        <Button type="button" disabled={!!busy} onClick={() => loadHistory(historyFilter).catch(e => setError(e.message))}>{adminT('Apply filters')}</Button>
      </div>
      {filteredHistory.length === 0 ? <div className="adm-empty">{adminT('No notification deliveries match these filters.')}</div> : <div style={{ overflowX: 'auto', marginTop: 12 }}><table className="adm-notify-table"><thead><tr><th>{adminT('User')}</th><th>{adminT('Event')}</th><th>{adminT('Channel')}</th><th>{adminT('Recipient')}</th><th>{adminT('Provider ID / Response')}</th><th>{adminT('Scheduled')}</th><th>{adminT('Sent/requested')}</th><th>{adminT('Status')}</th><th>{adminT('Error / retry')}</th></tr></thead><tbody>
        {filteredHistory.map(row => {
          const canRetry = row.status === 'failed' || row.status === 'unknown'
          return <tr key={row.id}>
            <td>{row.userName || row.userId || adminT('Admin test')}</td>
            <td>{row.event}</td>
            <td>{adminT(CHANNEL_LABELS[row.channel] || row.channel)}</td>
            <td>{row.recipient}</td>
            <td>{[row.providerMessageId, row.providerStatus].filter(Boolean).join(' · ') || '—'}</td>
            <td>{dateTime(row.scheduledAt)}</td>
            <td>{dateTime(row.requestedAt)}</td>
            <td><Status value={row.status} /></td>
            <td>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span>{row.error || adminT('retry {0}', row.retryCount || 0)}</span>
                {canRetry && (
                  <Button type="button" size="sm" disabled={!!busy} onClick={() => retryDelivery(row)}>
                    {busy === 'retry-' + row.id ? adminT('Retrying…') : adminT('Retry')}
                  </Button>
                )}
              </div>
            </td>
          </tr>
        })}
      </tbody></table></div>}
    </div>}

    {tab === 'subscriptions' && <>
      <div className="card">
        <h2 style={{ margin: '0 0 10px' }}>{adminT('Subscription overview')}</h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{[
          ['Subscribers', subscriptionData?.stats?.totalSubscribers], ['Active subscriptions', subscriptionData?.stats?.activeSubscriptions],
          ['Expired subscriptions', subscriptionData?.stats?.expiredSubscriptions], ['Active trials', subscriptionData?.stats?.activeTrials],
          ['Expired trials', subscriptionData?.stats?.expiredTrials], ['Expiring within 7 days', subscriptionData?.stats?.upcomingExpirations],
        ].map(([label, value]) => <div className="adm-result" key={label} style={{ flex: '1 1 145px', minWidth: 120 }}><b>{value ?? '—'}</b>{adminT(label)}</div>)}</div>
        <div className="adm-hint">{adminT('Verified payment revenue: {0} minor currency units · no online payment gateway is configured.', subscriptionData?.stats?.revenueMinor ?? 0)}</div>
      </div>
      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><div><h2 style={{ margin: '0 0 4px' }}>{adminT('Free trial and plans')}</h2><div className="adm-lead">{adminT('Trial and plans are server-managed. A trial is one per account and requires verified email and mobile. Core workout tracking and login remain usable without a plan.')}</div></div><Button type="button" size="sm" disabled={!planDraft || !!busy} onClick={() => setPlanDraft(rows => [...rows, { id: `custom-${Date.now()}`, name: 'New plan', durationDays: 30, durationMonths: 0, currency: null, priceMinor: null, enabled: false }])}>{adminT('Add plan')}</Button></div>
        <div className="adm-result bad"><b>{adminT('Online GymOn checkout disabled')}</b>{adminT('No GymOn payment gateway has been selected or configured. Plan prices below are admin configuration only; no payment is accepted and no subscription is activated by a client-side success screen. SendDesk wallet recharge is unrelated to GymOn plan payments.')}</div>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}><Toggle checked={trialDraft.trialEnabled} onChange={value => setTrialDraft(v => ({ ...v, trialEnabled: value }))} label={adminT('Enable new free trials')} /><label className="adm-field" style={{ width: 160 }}><span>{adminT('Trial duration (days)')}</span><input className="field" type="number" min="1" max="90" value={trialDraft.trialDays} onChange={e => setTrialDraft(v => ({ ...v, trialDays: Number(e.target.value) }))} /></label></div>
        <div style={{ overflowX: 'auto' }}><table className="adm-notify-table"><thead><tr><th>{adminT('Plan name / description')}</th><th>{adminT('Plan ID')}</th><th>{adminT('Duration')}</th><th>{adminT('Price (minor units)')}</th><th>{adminT('Promo (minor units)')}</th><th>{adminT('Currency')}</th><th>{adminT('Enabled')}</th><th>{adminT('Visible')}</th><th>{adminT('Trial')}</th><th /></tr></thead><tbody>
          {(planDraft || []).map((plan, index) => <tr key={plan.id}><td><input className="field" maxLength={80} aria-label={`${plan.name} plan name`} value={plan.name} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, name: e.target.value } : item))} /><input className="field" maxLength={500} aria-label={`${plan.name} description`} placeholder={adminT('Description')} value={plan.description || ''} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, description: e.target.value } : item))} /></td><td><input className="field" maxLength={40} value={plan.id} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') } : item))} /></td><td><div className="row" style={{ gap: 5 }}><input className="field" type="number" min="1" max="3660" value={plan.durationDays || plan.durationMonths || 1} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? (item.durationMonths ? { ...item, durationMonths: Number(e.target.value), durationDays: 0 } : { ...item, durationDays: Number(e.target.value), durationMonths: 0 }) : item))} /><select className="adm-select" value={plan.durationMonths ? 'months' : 'days'} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? (e.target.value === 'months' ? { ...item, durationDays: 0, durationMonths: 1 } : { ...item, durationDays: 30, durationMonths: 0 }) : item))}><option value="days">{adminT('days')}</option><option value="months">{adminT('months')}</option></select></div></td><td><input className="field" type="number" min="0" aria-label={`${plan.name} price in minor units`} placeholder={adminT('Not set')} value={plan.priceMinor ?? ''} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, priceMinor: e.target.value === '' ? null : Number(e.target.value) } : item))} /></td><td><input className="field" type="number" min="0" aria-label={`${plan.name} promotional price in minor units`} placeholder={adminT('None')} value={plan.promotionalPriceMinor ?? ''} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, promotionalPriceMinor: e.target.value === '' ? null : Number(e.target.value) } : item))} /></td><td><input className="field" maxLength={3} aria-label={`${plan.name} currency`} placeholder="INR" value={plan.currency || ''} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, currency: e.target.value.toUpperCase() } : item))} /></td><td><input type="checkbox" aria-label={`${plan.name} enabled`} checked={plan.enabled !== false} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, enabled: e.target.checked } : item))} /></td><td><input type="checkbox" aria-label={`${plan.name} visible`} checked={plan.visible !== false} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, visible: e.target.checked } : item))} /></td><td><input type="checkbox" aria-label={`${plan.name} trial available`} checked={plan.trialAvailable !== false} onChange={e => setPlanDraft(rows => rows.map((item, i) => i === index ? { ...item, trialAvailable: e.target.checked } : item))} /></td><td><button type="button" className="adm-iconbtn" aria-label={`Remove ${plan.name}`} onClick={() => setPlanDraft(rows => rows.filter((_, i) => i !== index))}>×</button></td></tr>)}
        </tbody></table></div>
        <div className="adm-actions"><Button type="button" variant="primary" disabled={!planDraft || !!busy} onClick={savePlanSettings}>{adminT('Save trial & plan configuration')}</Button></div>
      </div>
      <div className="card">
        <h2 style={{ margin: '0 0 4px' }}>{adminT('Admin access grant')}</h2>
        <div className="adm-lead">{adminT('Manual access is audited and is not a payment record. Only grant access after your own offline process; automated gateway payment verification is not configured.')}</div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select className="adm-select" style={{ flex: '1 1 180px' }} value={grant.userId} onChange={e => setGrant(g => ({ ...g, userId: e.target.value }))}><option value="">{adminT('Choose user')}</option>{adminUsers.map(user => <option key={user.id} value={user.id}>{user.name} · {user.id}</option>)}</select>
          <select className="adm-select" style={{ flex: '1 1 150px' }} value={grant.planId} onChange={e => setGrant(g => ({ ...g, planId: e.target.value, days: '' }))}><option value="">{adminT('Custom duration')}</option>{(subscriptionData?.plans || []).map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select>
          {!grant.planId && <input className="field" type="number" min="1" max="3660" placeholder={adminT('Days')} value={grant.days} onChange={e => setGrant(g => ({ ...g, days: e.target.value }))} />}
          <input className="field" placeholder={adminT('Reason (audit log)')} maxLength={240} value={grant.reason} onChange={e => setGrant(g => ({ ...g, reason: e.target.value }))} />
          <Button type="button" variant="primary" disabled={!grant.userId || !!busy} onClick={grantAccess}>{adminT('Grant manual access')}</Button>
        </div>
      </div>
      <div className="card">
        <h2 style={{ margin: '0 0 4px' }}>{adminT('Subscription history')}</h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '10px 0' }}><input className="field" placeholder={adminT('Search user or user ID')} value={subscriptionSearch} onChange={e => setSubscriptionSearch(e.target.value)} /><select className="adm-select" value={subscriptionFilter} onChange={e => setSubscriptionFilter(e.target.value)}><option value="all">{adminT('All statuses')}</option><option value="active">{adminT('Active')}</option><option value="expired">{adminT('Expired')}</option><option value="trial">{adminT('Trials')}</option></select></div>
        {filteredSubscriptions.length ? <div style={{ overflowX: 'auto' }}><table className="adm-notify-table"><thead><tr><th>{adminT('User')}</th><th>{adminT('Plan')}</th><th>{adminT('Type')}</th><th>{adminT('Status')}</th><th>{adminT('Started')}</th><th>{adminT('Expires')}</th><th>{adminT('Contact verified')}</th><th>{adminT('Audit reason')}</th><th>{adminT('Admin actions')}</th></tr></thead><tbody>
          {filteredSubscriptions.map(row => <tr key={row.id}><td>{row.userName} · {row.userId}</td><td>{row.planName}</td><td>{row.kind}</td><td>{row.status}</td><td>{dateTime(row.startedAt)}</td><td>{dateTime(row.expiresAt)}</td><td>{row.contactsVerified ? adminT('Yes') : adminT('No')}</td><td>{row.adminReason || row.adminExtension?.reason || row.adminCancellation?.reason || '—'}</td><td>{row.status === 'active' && <><Button type="button" size="sm" disabled={!!busy} onClick={() => extendSubscription(row)}>{adminT('Extend 7 days')}</Button>{cancelConfirm === row.id ? <Button type="button" size="sm" disabled={!!busy} onClick={() => cancelSubscription(row)}>{adminT('Confirm cancel')}</Button> : <Button type="button" size="sm" disabled={!!busy} onClick={() => setCancelConfirm(row.id)}>{adminT('Cancel')}</Button>}</>}</td></tr>)}
        </tbody></table></div> : <div className="adm-empty">{adminT('No GymOn subscription or trial history yet.')}</div>}
        <div className="adm-hint">{adminT('Payment records: {0} · gateway: disabled', (subscriptionData?.payments || []).length ? (subscriptionData?.payments || []).length : adminT('none recorded'))}</div>
      </div>
    </>}
  </div>
}
