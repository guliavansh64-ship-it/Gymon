import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextArea, TextField } from '../components/ui.jsx'

const LOGO_MODES = ['auto', 'light', 'dark', 'monochrome']
const THEMES = ['dark', 'light', 'auto', 'system']
const KNOWN_LANGS = ['en', 'it', 'es', 'fr', 'de', 'pt', 'hi', 'ar', 'ja', 'ko', 'zh']

const EMPTY_DRAFT = {
  brand: {
    appName: 'GymOn',
    logoMode: 'auto',
    themeDefault: 'dark',
    seasonalEnabled: true,
    websiteUrl: '',
    supportEmail: '',
    supportPhone: '',
    socialLinks: [],
  },
  localization: {
    defaultLang: 'en',
    availableLangs: [],
  },
  system: {
    maintenanceMode: false,
    maintenanceMessage: '',
    registrationEnabled: true,
  },
}

function hydrateDraft(settings) {
  return {
    brand: {
      appName: settings?.brand?.appName || 'GymOn',
      logoMode: settings?.brand?.logoMode || 'auto',
      themeDefault: settings?.brand?.themeDefault || 'dark',
      seasonalEnabled: settings?.brand?.seasonalEnabled !== false,
      websiteUrl: settings?.brand?.websiteUrl || '',
      supportEmail: settings?.brand?.supportEmail || '',
      supportPhone: settings?.brand?.supportPhone || '',
      socialLinks: Array.isArray(settings?.brand?.socialLinks)
        ? settings.brand.socialLinks.map(l => ({ label: l.label || '', url: l.url || '' }))
        : [],
    },
    localization: {
      defaultLang: settings?.localization?.defaultLang || 'en',
      availableLangs: Array.isArray(settings?.localization?.availableLangs) ? [...settings.localization.availableLangs] : [],
    },
    system: {
      maintenanceMode: !!settings?.system?.maintenanceMode,
      maintenanceMessage: settings?.system?.maintenanceMessage || '',
      registrationEnabled: settings?.system?.registrationEnabled !== false,
    },
  }
}

export default function AdminSettingsPanel({ tick = 0, onSaved = null }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [effective, setEffective] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [resultMsg, setResultMsg] = useState('')
  const [langInput, setLangInput] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api('/api/admin/settings')
      setDraft(hydrateDraft(res?.settings))
      setEffective(res?.effective || null)
    } catch (e) {
      setError(e?.message || adminT('Failed to load settings'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load, tick])

  const setBrand = (k, v) => setDraft(d => ({ ...d, brand: { ...d.brand, [k]: v } }))
  const setLoc = (k, v) => setDraft(d => ({ ...d, localization: { ...d.localization, [k]: v } }))
  const setSys = (k, v) => setDraft(d => ({ ...d, system: { ...d.system, [k]: v } }))

  const addSocialRow = () => {
    setDraft(d => {
      if (d.brand.socialLinks.length >= 10) return d
      return { ...d, brand: { ...d.brand, socialLinks: [...d.brand.socialLinks, { label: '', url: '' }] } }
    })
  }

  const updateSocialRow = (idx, patch) => {
    setDraft(d => ({
      ...d,
      brand: {
        ...d.brand,
        socialLinks: d.brand.socialLinks.map((row, i) => i === idx ? { ...row, ...patch } : row),
      },
    }))
  }

  const removeSocialRow = idx => {
    setDraft(d => ({
      ...d,
      brand: {
        ...d.brand,
        socialLinks: d.brand.socialLinks.filter((_, i) => i !== idx),
      },
    }))
  }

  const addLangsFromInput = raw => {
    const parts = String(raw || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
    if (!parts.length) return
    setDraft(d => {
      const next = [...d.localization.availableLangs]
      for (const code of parts) {
        if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(code)) {
          toast(adminT('Invalid language code: {0}', code))
          continue
        }
        if (!next.includes(code) && next.length < 32) next.push(code)
      }
      return { ...d, localization: { ...d.localization, availableLangs: next } }
    })
    setLangInput('')
  }

  const toggleLang = code => {
    setDraft(d => {
      const has = d.localization.availableLangs.includes(code)
      const next = has
        ? d.localization.availableLangs.filter(x => x !== code)
        : (d.localization.availableLangs.length < 32 ? [...d.localization.availableLangs, code] : d.localization.availableLangs)
      return { ...d, localization: { ...d.localization, availableLangs: next } }
    })
  }

  const saveMaintenanceMode = async next => {
    setError('')
    setResultMsg('')
    setSaving(true)
    try {
      const res = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ system: { maintenanceMode: !!next, maintenanceMessage: draft.system.maintenanceMessage.trim() } }),
      })
      if (res?.settings?.system) {
        setDraft(d => ({ ...d, system: { ...d.system, ...res.settings.system } }))
      }
      if (res?.effective) setEffective(res.effective)
      onSaved?.()
      const message = next ? adminT('Maintenance mode is now on.') : adminT('Maintenance mode is now off.')
      setResultMsg(message)
      toast(message)
    } catch (e) {
      setError(e?.message || adminT('Could not update maintenance mode'))
    } finally {
      setSaving(false)
    }
  }

  const onMaintenanceToggle = next => {
    if (next && !draft.system.maintenanceMode) {
      confirmSheet({
        title: adminT('Enable maintenance mode?'),
        message: adminT('This saves maintenance mode immediately. Users will see the maintenance notice; administrator access stays available.'),
        confirmText: adminT('Enable maintenance mode'),
        danger: true,
        onConfirm: () => saveMaintenanceMode(true),
      })
      return
    }
    if (!next && draft.system.maintenanceMode) {
      void saveMaintenanceMode(false)
      return
    }
    setSys('maintenanceMode', next)
  }

  const save = async e => {
    e.preventDefault()
    setError('')
    setResultMsg('')
    for (const row of draft.brand.socialLinks) {
      if (!row.label.trim() || !row.url.trim()) {
        setError(adminT('Each social link needs both a label and a URL, or remove the empty row.'))
        return
      }
    }

    setSaving(true)
    try {
      const payload = {
        brand: {
          ...draft.brand,
          appName: draft.brand.appName.trim(),
          websiteUrl: draft.brand.websiteUrl.trim(),
          supportEmail: draft.brand.supportEmail.trim(),
          supportPhone: draft.brand.supportPhone.trim(),
          socialLinks: draft.brand.socialLinks.map(l => ({ label: l.label.trim(), url: l.url.trim() })),
        },
        localization: {
          defaultLang: draft.localization.defaultLang.trim().toLowerCase(),
          availableLangs: draft.localization.availableLangs,
        },
        system: {
          maintenanceMode: !!draft.system.maintenanceMode,
          maintenanceMessage: draft.system.maintenanceMessage.trim(),
          registrationEnabled: !!draft.system.registrationEnabled,
        },
      }
      const res = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      })
      if (res?.settings) setDraft(hydrateDraft(res.settings))
      if (res?.effective) setEffective(res.effective)
      await useStore.getState().refreshConfig?.()
      onSaved?.()
      setResultMsg(adminT('Site & brand settings saved.'))
      toast(adminT('Settings saved'))
    } catch (e2) {
      setError(e2?.message || adminT('Could not save settings'))
    } finally {
      setSaving(false)
    }
  }

  return <form className="list" style={{ gap: 12 }} onSubmit={save}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('App & Brand Settings')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Configure site identity, default theme, localization, support contacts, and maintenance controls.')}
          </div>
        </div>
        <Button type="button" size="sm" icon="reset" disabled={loading || saving} onClick={load}>{adminT('Refresh')}</Button>
      </div>
      {error && <div className="adm-result bad" role="alert">{error}</div>}
      {resultMsg && <div className="adm-result ok" role="status">{resultMsg}</div>}
      {loading && <div className="adm-empty">{adminT('Loading settings…')}</div>}
    </div>

    <div className="card">
      <h3 style={{ margin: '0 0 8px' }}><Icon name="palette" /> {adminT('Brand & Appearance')}</h3>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="adm-field" style={{ flex: '2 1 200px' }}>
          <label>{adminT('App name')}</label>
          <TextField value={draft.brand.appName} maxLength={60} onChange={e => setBrand('appName', e.target.value)} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 150px' }}>
          <label>{adminT('Logo mode')}</label>
          <select className="adm-select" value={draft.brand.logoMode} onChange={e => setBrand('logoMode', e.target.value)}>
            {LOGO_MODES.map(m => <option key={m} value={m}>{adminT(m)}</option>)}
          </select>
        </div>
        <div className="adm-field" style={{ flex: '1 1 150px' }}>
          <label>{adminT('Default theme')}</label>
          <select className="adm-select" value={draft.brand.themeDefault} onChange={e => setBrand('themeDefault', e.target.value)}>
            {THEMES.map(th => <option key={th} value={th}>{adminT(th)}</option>)}
          </select>
        </div>
      </div>

      <div className="adm-hint">
        {adminT('Note: v59 mobile & calendar logo asset lock keeps the client app’s automatic calendar-driven logo selection locked locally while saving your preferred server brand logoMode here.')}
      </div>

      <div className="row between" style={{ margin: '8px 0 12px' }}>
        <div>
          <div className="small" style={{ fontWeight: 600 }}>{adminT('Seasonal themes enabled')}</div>
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{adminT('Allow festival & seasonal overlays on supported clients.')}</div>
        </div>
        <Switch checked={draft.brand.seasonalEnabled} aria-label={adminT('Seasonal themes enabled')} onChange={v => setBrand('seasonalEnabled', v)} />
      </div>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="adm-field" style={{ flex: '1 1 200px' }}>
          <label>{adminT('Website URL')}</label>
          <TextField value={draft.brand.websiteUrl} inputMode="url" placeholder="https://..." onChange={e => setBrand('websiteUrl', e.target.value)} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 200px' }}>
          <label>{adminT('Support email')}</label>
          <TextField type="email" value={draft.brand.supportEmail} onChange={e => setBrand('supportEmail', e.target.value)} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 180px' }}>
          <label>{adminT('Support phone')}</label>
          <TextField type="tel" value={draft.brand.supportPhone} onChange={e => setBrand('supportPhone', e.target.value)} />
        </div>
      </div>

      <div style={{ borderTop: 'var(--hair) solid var(--sep)', paddingTop: 10, marginTop: 6 }}>
        <div className="row between" style={{ marginBottom: 8 }}>
          <div className="adm-group-t" style={{ margin: 0 }}>{adminT('Social links ({0}/10)', draft.brand.socialLinks.length)}</div>
          <Button type="button" size="xs" icon="plus" disabled={draft.brand.socialLinks.length >= 10} onClick={addSocialRow}>
            {adminT('Add link')}
          </Button>
        </div>
        {!draft.brand.socialLinks.length && <div className="adm-empty">{adminT('No social links configured.')}</div>}
        {draft.brand.socialLinks.map((row, idx) => (
          <div key={idx} className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <TextField
              style={{ flex: '1 1 130px' }}
              value={row.label}
              maxLength={40}
              placeholder={adminT('Label')}
              aria-label={adminT('Social link label')}
              onChange={e => updateSocialRow(idx, { label: e.target.value })}
            />
            <TextField
              style={{ flex: '2 1 220px' }}
              value={row.url}
              inputMode="url"
              placeholder="https://..."
              aria-label={adminT('Social link URL')}
              onChange={e => updateSocialRow(idx, { url: e.target.value })}
            />
            <Button type="button" size="sm" variant="danger" icon="trash" aria-label={adminT('Remove link')} onClick={() => removeSocialRow(idx)} />
          </div>
        ))}
      </div>
    </div>

    <div className="card">
      <h3 style={{ margin: '0 0 8px' }}><Icon name="globe" /> {adminT('Localization')}</h3>
      <div className="adm-field">
        <label>{adminT('Default language code')}</label>
        <TextField list="adm-settings-langs" value={draft.localization.defaultLang} maxLength={16} onChange={e => setLoc('defaultLang', e.target.value)} />
        <datalist id="adm-settings-langs">
          {KNOWN_LANGS.map(l => <option key={l} value={l} />)}
        </datalist>
      </div>

      <div className="adm-group-t">{adminT('Available languages ({0})', draft.localization.availableLangs.length)}</div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
        {KNOWN_LANGS.map(code => {
          const on = draft.localization.availableLangs.includes(code)
          return (
            <button key={code} type="button" className={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => toggleLang(code)}>
              {code}
            </button>
          )
        })}
        {draft.localization.availableLangs.filter(c => !KNOWN_LANGS.includes(c)).map(code => (
          <button key={code} type="button" className="chip on" onClick={() => toggleLang(code)}>
            {code} ×
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <TextField
          style={{ flex: '1 1 200px' }}
          value={langInput}
          onChange={e => setLangInput(e.target.value)}
          placeholder={adminT('Add comma-separated codes (e.g. nl, pl, ja)')}
          aria-label={adminT('Additional language codes')}
        />
        <Button type="button" size="sm" onClick={() => addLangsFromInput(langInput)}>{adminT('Add languages')}</Button>
      </div>
    </div>

    <div className="card">
      <h3 style={{ margin: '0 0 8px' }}><Icon name="gear" /> {adminT('System & Availability')}</h3>
      <div className="row between" style={{ marginBottom: 10 }}>
        <div>
          <div className="small" style={{ fontWeight: 600 }}>{adminT('Maintenance mode')}</div>
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{adminT('Blocks normal usage and displays the maintenance message below.')}</div>
        </div>
        <Switch checked={draft.system.maintenanceMode} disabled={loading || saving} aria-label={adminT('Maintenance mode')} onChange={onMaintenanceToggle} />
      </div>
      <div className="adm-field">
        <label>{adminT('Maintenance message')}</label>
        <TextArea rows={2} maxLength={500} value={draft.system.maintenanceMessage} onChange={e => setSys('maintenanceMessage', e.target.value)} placeholder={adminT('Optional notice displayed during maintenance')} />
      </div>
      <div className="row between" style={{ marginBottom: 10 }}>
        <div>
          <div className="small" style={{ fontWeight: 600 }}>{adminT('New user registration enabled')}</div>
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{adminT('Controls whether new profiles can be created.')}</div>
        </div>
        <Switch checked={draft.system.registrationEnabled} aria-label={adminT('New user registration enabled')} onChange={v => setSys('registrationEnabled', v)} />
      </div>

      {effective && (
        <div className="adm-hint" style={{ marginBottom: 10 }}>
          {adminT('Effective policy: defaultLang={0}, registration={1}, passwordLogin={2}, inviteOnly={3}.',
            effective.defaultLang || 'en',
            effective.registrationEnabled ? adminT('on') : adminT('off'),
            effective.passwordLogin ? adminT('on') : adminT('off'),
            effective.inviteOnly ? adminT('on') : adminT('off'))}
        </div>
      )}

      <div className="adm-actions">
        <Button type="submit" variant="primary" disabled={loading || saving}>
          {saving ? adminT('Saving…') : adminT('Save settings')}
        </Button>
      </div>
    </div>
  </form>
}
