import { describe, expect, it } from 'vitest'
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  composePhoneWithCountry,
  countryByIso,
  splitPhoneByCountry,
} from './country-codes.js'

describe('country-codes', () => {
  it('defaults to India (+91) and includes all countries worldwide with unique ISO codes', () => {
    expect(DEFAULT_COUNTRY_CODE).toBe('IN')
    expect(countryByIso(DEFAULT_COUNTRY_CODE)).toEqual({
      iso: 'IN',
      name: 'India',
      dial: '+91',
      flag: '🇮🇳',
    })

    expect(COUNTRY_CODES.length).toBeGreaterThan(200)
    expect(COUNTRY_CODES[0].name).toBe('Afghanistan')
    expect(COUNTRY_CODES[0].dial).toBe('+93')
    expect(COUNTRY_CODES[COUNTRY_CODES.length - 1].name).toBe('Zimbabwe')
    expect(COUNTRY_CODES[COUNTRY_CODES.length - 1].dial).toBe('+263')

    const seenIso = new Set()
    for (const c of COUNTRY_CODES) {
      expect(c.iso).toMatch(/^[A-Z]{2}$/)
      expect(seenIso.has(c.iso)).toBe(false)
      seenIso.add(c.iso)
      expect(c.name.length).toBeGreaterThan(0)
      expect(c.dial).toMatch(/^\+[1-9]\d{0,3}$/)
      expect(c.flag.length).toBeGreaterThan(0)
    }

    for (const [iso, dial] of [
      ['IN', '+91'],
      ['US', '+1'],
      ['CA', '+1'],
      ['GB', '+44'],
      ['AE', '+971'],
      ['AU', '+61'],
      ['JP', '+81'],
      ['BR', '+55'],
      ['DE', '+49'],
      ['FR', '+33'],
      ['SG', '+65'],
      ['ZA', '+27'],
      ['RU', '+7'],
      ['KZ', '+7'],
      ['MA', '+212'],
      ['FI', '+358'],
    ]) {
      expect(countryByIso(iso).dial).toBe(dial)
    }
  })

  it('countryByIso normalizes case and falls back to India when unknown', () => {
    expect(countryByIso('us').iso).toBe('US')
    expect(countryByIso(' gb ').dial).toBe('+44')
    expect(countryByIso('ZZ').iso).toBe('IN')
    expect(countryByIso('').iso).toBe('IN')
    expect(countryByIso(null).iso).toBe('IN')
  })

  it('splitPhoneByCountry splits E.164 numbers and prefers canonical countries for shared codes', () => {
    expect(splitPhoneByCountry('+919876543210')).toEqual({
      iso: 'IN',
      dial: '+91',
      national: '9876543210',
    })
    expect(splitPhoneByCountry('+15551234567')).toEqual({
      iso: 'US',
      dial: '+1',
      national: '5551234567',
    })
    expect(splitPhoneByCountry('+447911123456')).toEqual({
      iso: 'GB',
      dial: '+44',
      national: '7911123456',
    })
    expect(splitPhoneByCountry('+61412345678')).toEqual({
      iso: 'AU',
      dial: '+61',
      national: '412345678',
    })
    expect(splitPhoneByCountry('+79161234567')).toEqual({
      iso: 'RU',
      dial: '+7',
      national: '9161234567',
    })
    expect(splitPhoneByCountry('+971 50 123-4567')).toEqual({
      iso: 'AE',
      dial: '+971',
      national: '501234567',
    })
    expect(splitPhoneByCountry('')).toEqual({
      iso: 'IN',
      dial: '+91',
      national: '',
    })
    expect(splitPhoneByCountry(null, 'GB')).toEqual({
      iso: 'GB',
      dial: '+44',
      national: '',
    })
    expect(splitPhoneByCountry('9876543210')).toEqual({
      iso: 'IN',
      dial: '+91',
      national: '9876543210',
    })
  })

  it('composePhoneWithCountry handles local digits, explicit +, 00 prefix, and invalid numbers', () => {
    expect(composePhoneWithCountry('', '+91')).toBe('')
    expect(composePhoneWithCountry('   ', '+91')).toBe('')
    expect(composePhoneWithCountry(null, '+91')).toBe('')

    expect(composePhoneWithCountry('9876543210', '+91')).toBe('+919876543210')
    expect(composePhoneWithCountry('98765-43210', '+91')).toBe('+919876543210')
    expect(composePhoneWithCountry('9123456789', '+91')).toBe('+919123456789')
    expect(composePhoneWithCountry('(555) 123-4567', '+1')).toBe('+15551234567')
    expect(composePhoneWithCountry('7911 123456', '+44')).toBe('+447911123456')

    expect(composePhoneWithCountry('+1 (555) 123-4567', '+91')).toBe('+15551234567')
    expect(composePhoneWithCountry('0044 7911 123456', '+91')).toBe('+447911123456')

    expect(composePhoneWithCountry('123', '+91')).toBeNull()
    expect(composePhoneWithCountry('+1 123', '+1')).toBeNull()
    expect(composePhoneWithCountry('00123', '+91')).toBeNull()
    expect(composePhoneWithCountry('abc', '+91')).toBeNull()
    expect(composePhoneWithCountry('1234567890123456', '+91')).toBeNull()
  })
})
