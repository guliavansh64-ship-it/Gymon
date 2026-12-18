import { useState } from 'react'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { composePhoneWithCountry, countryByIso, splitPhoneByCountry } from '../lib/country-codes.js'
import { readLocalContacts, saveLocalContacts, clearLocalContacts } from '../lib/local-account.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import CountryPhoneInput from './CountryPhoneInput.jsx'
import { looksLikeEmail } from './PasswordAuth.jsx'
import { Button } from './ui.jsx'

export function normalizePhoneInput(raw) {
  if (typeof raw !== 'string') return null
  const compact = raw.trim().replace(/[\s().-]/g, '')
  if (!compact) return null
  if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact
  if (/^\d{7,15}$/.test(compact)) return compact
  return null
}

export const normalizePhoneWithCountry = composePhoneWithCountry

function contactSaveError(e) {
  const code = e?.data?.code || e?.code
  if (code === 'invalid-email') return t('Enter a valid email address.')
  if (code === 'invalid-phone') return t('Enter a valid phone number (7 to 15 digits, optional leading +).')
  if (code === 'contact-taken') return t('That email address or phone number is already linked to another account.')
  return e?.message || t('Could not save contact details.')
}

export function ContactPromptSheet({ close, contacts: initialContacts }) {
  const stored = useStore(s => s.contacts)
  const user = useStore(s => s.user)
  const src = initialContacts ?? stored
  const local = !user && !src ? readLocalContacts() : null
  const [email, setEmail] = useState(() => src?.contacts?.email?.address || local?.email || '')
  const [countryIso, setCountryIso] = useState(() => splitPhoneByCountry(src?.contacts?.phone?.number || local?.phone || '').iso)
  const [phone, setPhone] = useState(() => splitPhoneByCountry(src?.contacts?.phone?.number || local?.phone || '').national)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async ev => {
    ev.preventDefault()
    if (busy) return
    const cleanEmail = email.trim()
    const cleanPhone = composePhoneWithCountry(phone, countryByIso(countryIso).dial)
    if (!cleanEmail || !looksLikeEmail(cleanEmail)) {
      setErr(t('Enter a valid email address.'))
      return
    }
    if (!cleanPhone) {
      setErr(t('Enter a valid phone number (7 to 15 digits, optional leading +).'))
      return
    }
    setErr('')
    if (!useStore.getState().user) {
      const saved = saveLocalContacts({ email: cleanEmail, phone: cleanPhone })
      useStore.getState().setContacts(saved)
      close?.()
      useUI.getState().toast(t('Contact details saved.'))
      return
    }
    setBusy(true)
    try {
      const res = await api('/api/account/contacts', {
        method: 'PUT',
        body: JSON.stringify({ email: cleanEmail, phone: cleanPhone }),
      })
      clearLocalContacts()
      useStore.getState().setContacts(res)
      close?.()
      useUI.getState().toast(t('Contact details saved.'))
    } catch (e) {
      setErr(contactSaveError(e))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <h3>{t('Add your contact details')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t('Add your Gmail address and phone number so your account is complete and eligible for free trial access.')}
    </div>
    <form onSubmit={submit} noValidate>
      <label className="small" htmlFor="contact-prompt-email" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
        {t('Gmail address')}
      </label>
      <input
        id="contact-prompt-email"
        className="input"
        type="email"
        name="email"
        inputMode="email"
        autoComplete="email"
        maxLength={254}
        placeholder="name@gmail.com"
        value={email}
        onChange={e => setEmail(e.target.value)}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <div style={{ height: 10 }} />
      <label className="small" htmlFor="contact-prompt-phone" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
        {t('Phone number')}
      </label>
      <CountryPhoneInput
        id="contact-prompt-phone"
        inputClassName="input"
        name="tel"
        autoComplete="tel"
        maxLength={32}
        placeholder="9876543210"
        countryIso={countryIso}
        value={phone}
        disabled={busy}
        onChange={({ iso, national }) => {
          setCountryIso(iso)
          setPhone(national)
        }}
      />
      {err && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 10 }}>{err}</div>}
      <div style={{ height: 14 }} />
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? t('Saving…') : t('Save contacts')}
      </Button>
    </form>
  </>
}

export function openContactPrompt(opts = {}) {
  return useUI.getState().openSheet(close => <ContactPromptSheet close={close} {...opts} />, { kind: 'center', locked: true })
}

export default ContactPromptSheet
