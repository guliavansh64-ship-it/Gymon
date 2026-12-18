import { useState } from 'react'
import { t } from '../lib/i18n.js'
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  composePhoneWithCountry,
  countryByIso,
  splitPhoneByCountry,
} from '../lib/country-codes.js'

export default function CountryPhoneInput({
  id,
  name = 'tel',
  inputClassName = 'input',
  countryIso = DEFAULT_COUNTRY_CODE,
  value = '',
  onChange,
  autoComplete = 'tel',
  maxLength = 32,
  placeholder = '9876543210',
  disabled = false,
}) {
  const [selectFocused, setSelectFocused] = useState(false)
  const country = countryByIso(countryIso)

  const handleCountryChange = e => {
    const nextCountry = countryByIso(e.target.value)
    const trimmed = String(value || '').trim()
    let nextNational = value
    if (trimmed.startsWith('+')) {
      nextNational = splitPhoneByCountry(trimmed, nextCountry.iso).national
    } else if (trimmed.startsWith('00')) {
      nextNational = splitPhoneByCountry('+' + trimmed.slice(2), nextCountry.iso).national
    }
    const full = composePhoneWithCountry(nextNational, nextCountry.dial)
    onChange?.({
      iso: nextCountry.iso,
      dial: nextCountry.dial,
      national: nextNational,
      full,
    })
  }

  const handleInputChange = e => {
    const raw = e.target.value
    const trimmed = raw.trim()
    let nextCountry = country
    if (trimmed.startsWith('+')) {
      const compact = trimmed.replace(/[\s().-]/g, '')
      const matched = splitPhoneByCountry(compact, country.iso)
      if (matched.dial && compact.startsWith(matched.dial) && matched.dial !== country.dial) {
        nextCountry = countryByIso(matched.iso)
      }
    }
    const full = composePhoneWithCountry(raw, nextCountry.dial)
    onChange?.({
      iso: nextCountry.iso,
      dial: nextCountry.dial,
      national: raw,
      full,
    })
  }

  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
      <div
        style={{
          position: 'relative',
          flex: '0 0 auto',
          minWidth: 96,
          background: 'var(--surface)',
          borderRadius: 'var(--r)',
          padding: '0 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          color: 'var(--label)',
          fontSize: 'var(--fs-body)',
          ...(selectFocused ? { boxShadow: 'inset 0 0 0 2px var(--acc)' } : null),
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          <span>{country.flag}</span>
          <span>{country.dial}</span>
        </span>
        <span
          aria-hidden="true"
          style={{
            fontSize: 'var(--fs-caption)',
            color: 'var(--label-2)',
            pointerEvents: 'none',
          }}
        >
          ▾
        </span>
        <select
          aria-label={t('Country code')}
          value={country.iso}
          disabled={disabled}
          onFocus={() => setSelectFocused(true)}
          onBlur={() => setSelectFocused(false)}
          onChange={handleCountryChange}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 0,
            cursor: disabled ? 'default' : 'pointer',
            fontSize: 'var(--fs-body)',
          }}
        >
          {COUNTRY_CODES.map(c => (
            <option key={c.iso} value={c.iso}>
              {`${c.flag} ${c.name} (${c.dial})`}
            </option>
          ))}
        </select>
      </div>
      <input
        id={id}
        className={inputClassName}
        type="tel"
        name={name}
        inputMode="tel"
        autoComplete={autoComplete}
        maxLength={maxLength}
        placeholder={placeholder || '9876543210'}
        value={value}
        disabled={disabled}
        onChange={handleInputChange}
        style={{ flex: 1, minWidth: 0 }}
      />
    </div>
  )
}
