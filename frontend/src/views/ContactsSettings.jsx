import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { DEFAULT_COUNTRY_CODE, composePhoneWithCountry, countryByIso, splitPhoneByCountry } from '../lib/country-codes.js'
import { useStore } from '../store/useStore.js'
import { looksLikeEmail } from '../components/PasswordAuth.jsx'
import CountryPhoneInput from '../components/CountryPhoneInput.jsx'
import { localContactsView, saveLocalContacts, clearLocalContacts } from '../lib/local-account.js'
import { Button, Section } from '../components/ui.jsx'

const dateTime = value => value ? new Date(value).toLocaleString() : ''

export default function ContactsSettings() {
  const user = useStore(s => s.user)
  const [data, setData] = useState(null)
  const [email, setEmail] = useState('')
  const [countryIso, setCountryIso] = useState(DEFAULT_COUNTRY_CODE)
  const [phone, setPhone] = useState('')
  const [phoneCode, setPhoneCode] = useState('')
  const [prefs, setPrefs] = useState({ transactional: { sms: false, whatsapp: false, email: false }, marketing: false })
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const applyPhone = useCallback(rawPhone => {
    const split = splitPhoneByCountry(rawPhone || '')
    setCountryIso(prev => (rawPhone && countryByIso(prev).dial === split.dial ? prev : split.iso))
    setPhone(split.national)
  }, [])

  const load = useCallback(async () => {
    if (!user) {
      const answer = localContactsView()
      setData(answer)
      useStore.getState().setContacts(answer)
      setEmail(answer.contacts?.email?.address || '')
      applyPhone(answer.contacts?.phone?.number || '')
      return
    }
    const answer = await api('/api/account/contacts')
    setData(answer)
    useStore.getState().setContacts(answer)
    setEmail(answer.contacts?.email?.address || '')
    applyPhone(answer.contacts?.phone?.pendingNumber || answer.contacts?.phone?.number || '')
    setPrefs(answer.preferences || { transactional: { sms: false, whatsapp: false, email: false }, marketing: false })
  }, [user?.id, applyPhone])
  useEffect(() => { load().catch(e => setError(e.message || t('Could not load contact settings.'))) }, [load])

  const act = async (name, fn) => {
    setBusy(name); setError(''); setNotice('')
    try { await fn() }
    catch (e) { setError(e?.message || t('Request failed.')) }
    finally { setBusy('') }
  }
  const saveContacts = ev => {
    ev?.preventDefault?.()
    return act('save', async () => {
      const cleanEmail = email.trim()
      if (!cleanEmail || !looksLikeEmail(cleanEmail)) {
        setError(t('Enter a valid email address.'))
        return
      }
      const cleanPhone = composePhoneWithCountry(phone, countryByIso(countryIso).dial)
      if (!cleanPhone) {
        setError(t('Enter a valid phone number (7 to 15 digits, optional leading +).'))
        return
      }
      if (!user) {
        const result = saveLocalContacts({ email: cleanEmail, phone: cleanPhone })
        setData(result)
        useStore.getState().setContacts(result)
        setEmail(result.contacts?.email?.address || cleanEmail)
        applyPhone(result.contacts?.phone?.number || cleanPhone)
        setNotice(t('Contact details saved.'))
        return
      }
      const payload = { email: cleanEmail, phone: cleanPhone }
      const result = await api('/api/account/contacts', {
        method: 'PUT',
        body: JSON.stringify(payload),
      })
      clearLocalContacts()
      setData(result)
      useStore.getState().setContacts(result)
      setEmail(result.contacts?.email?.address || cleanEmail)
      applyPhone(result.contacts?.phone?.number || cleanPhone)
      setNotice(t('Contact details saved.'))
    })
  }
  const startPhone = () => act('phone-start', async () => {
    const cleanPhone = composePhoneWithCountry(phone, countryByIso(countryIso).dial)
    if (!cleanPhone) {
      setError(t('Enter a valid phone number (7 to 15 digits, optional leading +).'))
      return
    }
    setPhoneCode('')
    const result = await api('/api/account/contacts/phone/start', { method: 'POST', body: JSON.stringify({ phone: cleanPhone }) })
    setNotice(t('Verification SMS accepted ({0}).', result.status || 'accepted'))
    await load()
  })
  const verifyPhone = () => act('phone-verify', async () => {
    const result = await api('/api/account/contacts/phone/verify', { method: 'POST', body: JSON.stringify({ code: phoneCode }) })
    setData(result)
    useStore.getState().setContacts(result)
    applyPhone(result.contacts?.phone?.number || '')
    setPhoneCode('')
    setNotice(t('Mobile verified.'))
  })
  const savePreferences = () => act('prefs', async () => {
    const result = await api('/api/account/notification-preferences', { method: 'PUT', body: JSON.stringify(prefs) })
    setPrefs(result.preferences)
    setData(current => ({ ...current, ...result }))
    setNotice(t('Notification preferences saved.'))
  })
  const setTransactional = (channel, value) => setPrefs(current => ({ ...current, transactional: { ...current.transactional, [channel]: value } }))

  if (!data) return <Section><div className="dim small">{t('Loading…')}</div></Section>
  const emailContact = data.contacts?.email || {}
  const phoneContact = data.contacts?.phone || {}
  const available = data.deliveryAvailability || {}
  return <>
    {error && <div className="card" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)', marginBottom: 12 }}>{error}</div>}
    {notice && <div className="card" role="status" style={{ borderColor: 'var(--green)', marginBottom: 12 }}>{notice}</div>}
    <Section title={t('Contact details')} footer={t('Your Gmail address and phone number are saved on your profile for account recovery and free trial eligibility without requiring any paid external messaging service.')}>
      <form onSubmit={saveContacts} noValidate style={{ padding: '12px 4px' }}>
        {!user && (
          <div className="dim small" style={{ marginBottom: 12 }}>
            {t('Saved on this device. Contacts sync automatically when you sign in or connect to a server.')}
          </div>
        )}
        <div style={{ marginBottom: 14 }}>
          <label htmlFor="contacts-email" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>{t('Gmail address')}</label>
          <div className="dim small" style={{ marginBottom: 8 }}>
            {emailContact.address
              ? t('Saved: {0}', emailContact.address)
              : t('Not saved yet')}
          </div>
          <input
            id="contacts-email"
            className="field"
            type="email"
            inputMode="email"
            maxLength={254}
            autoComplete="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="name@gmail.com"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          {emailContact.verifiedAt && emailContact.source !== 'self-attested' && (
            <div className="dim small" style={{ marginTop: 6 }}>{t('Verified {0}', dateTime(emailContact.verifiedAt))}</div>
          )}
        </div>

        <div style={{ marginBottom: 14 }}>
          <label htmlFor="contacts-phone" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>{t('Phone number')}</label>
          <div className="dim small" style={{ marginBottom: 8 }}>
            {phoneContact.number
              ? t('Saved: {0}', phoneContact.number)
              : t('Not saved yet')}
          </div>
          <CountryPhoneInput
            id="contacts-phone"
            inputClassName="field"
            name="tel"
            autoComplete="tel"
            maxLength={32}
            placeholder="9876543210"
            countryIso={countryIso}
            value={phone}
            disabled={!!busy}
            onChange={({ iso, national }) => {
              setCountryIso(iso)
              setPhone(national)
            }}
          />
          {phoneContact.verifiedAt && phoneContact.source !== 'self-attested' && (
            <div className="dim small" style={{ marginTop: 6 }}>{t('Verified {0}', dateTime(phoneContact.verifiedAt))}</div>
          )}
        </div>

        <Button type="submit" variant="primary" disabled={!!busy}>
          {busy === 'save' ? t('Saving…') : t('Save contacts')}
        </Button>

        {user && available.sms && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--sep)' }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('Optional SMS verification')}</div>
            <Button type="button" disabled={!!busy || !phone.trim()} onClick={startPhone}>
              {busy === 'phone-start' ? t('Sending…') : phoneContact.pending ? t('Resend mobile code') : t('Send mobile verification code')}
            </Button>
            {phoneContact.pending && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 10, flexWrap: 'wrap' }}>
                <label className="lrow-m" style={{ flex: '1 1 150px' }}>
                  <span className="lrow-t">{t('6-digit code')}</span>
                  <input className="field" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={phoneCode} onChange={e => setPhoneCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
                </label>
                <Button type="button" disabled={!!busy || phoneCode.length !== 6} onClick={verifyPhone}>{busy === 'phone-verify' ? t('Checking…') : t('Verify mobile')}</Button>
              </div>
            )}
          </div>
        )}
      </form>
    </Section>

    {user && <Section title={t('Transactional notification preferences')} footer={t('Only administrator-enabled events and channels are sent. SMS/WhatsApp/email preferences are separate from marketing consent. Essential verification messages are not disabled by marketing opt-out.')}>
      {['sms', 'whatsapp', 'email'].map(channel => <label key={channel} className="lrow" style={{ cursor: 'pointer' }}>
        <span className="lrow-i"><span aria-hidden="true">{channel === 'sms' ? '✉' : channel === 'whatsapp' ? '◉' : '＠'}</span></span>
        <span className="lrow-m"><span className="lrow-t">{t(channel === 'sms' ? 'SMS notices' : channel === 'whatsapp' ? 'WhatsApp notices' : 'Email notices')}</span><span className="lrow-s">{t('Optional transactional service updates; verified contact required.')}</span></span>
        <input type="checkbox" checked={prefs.transactional?.[channel] === true} onChange={e => setTransactional(channel, e.target.checked)} aria-label={t('Allow {0} notices', channel)} />
      </label>)}
      <label className="lrow" style={{ cursor: 'pointer' }}>
        <span className="lrow-i"><span aria-hidden="true">◎</span></span>
        <span className="lrow-m"><span className="lrow-t">{t('Promotional messages')}</span><span className="lrow-s">{t('GymOn does not send promotional campaigns through this system yet. Opting out does not affect account or security messages.')}</span></span>
        <input type="checkbox" checked={prefs.marketing === true} onChange={e => setPrefs(current => ({ ...current, marketing: e.target.checked }))} aria-label={t('Allow promotional messages')} />
      </label>
      <div style={{ padding: '10px 4px' }}><Button variant="primary" disabled={!!busy} onClick={savePreferences}>{busy === 'prefs' ? t('Saving…') : t('Save notification preferences')}</Button></div>
    </Section>}
  </>
}
