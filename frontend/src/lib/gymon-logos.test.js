// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  BRAND_STORAGE_KEY,
  GYMON_LOGOS,
  LOGO_BRAND_LOCKED,
  applyGymonBrandAssets,
  gymonLogoById,
  logoColorsMode,
  resolveGymonAccent,
  resolveGymonLogo,
  shownGymonLogos,
} from './gymon-logos.js'

const d = iso => {
  const [y, m, day] = iso.split('-').map(Number)
  return new Date(y, m - 1, day, 12, 0, 0)
}

describe('gymon-logos', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-gymon-theme')
    document.documentElement.style.cssText = ''
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('locks branding and ships all 18 PNG assets referenced by GYMON_LOGOS', () => {
    expect(LOGO_BRAND_LOCKED).toBe(true)
    expect(GYMON_LOGOS).toHaveLength(18)
    const publicDir = resolve(process.cwd(), 'public') + '/'
    for (const item of GYMON_LOGOS) {
      expect(existsSync(publicDir + item.src)).toBe(true)
    }
    expect(gymonLogoById('unknown').id).toBe('default')
    expect(gymonLogoById('default').hex).toBe('#ff7a1a')
  })

  it('resolves broad seasons and default fallbacks', () => {
    expect(resolveGymonLogo(null, d('2026-12-06')).id).toBe('winter')
    expect(resolveGymonLogo(null, d('2026-04-15')).id).toBe('summer')
    expect(resolveGymonLogo(null, d('2026-07-15')).id).toBe('monsoon')
    expect(resolveGymonLogo(null, d('2026-03-25')).id).toBe('default')
  })

  it('prioritizes festivals ahead of broad seasons', () => {
    expect(resolveGymonLogo(null, d('2026-12-20')).id).toBe('christmas')
    expect(resolveGymonLogo(null, d('2026-12-28')).id).toBe('new-year')
    expect(resolveGymonLogo(null, d('2027-01-03')).id).toBe('new-year')
    expect(resolveGymonLogo(null, d('2026-02-14')).id).toBe('valentines-day')
    expect(resolveGymonLogo(null, d('2026-02-15')).id).toBe('mahashivratri')
    expect(resolveGymonLogo(null, d('2026-03-04')).id).toBe('holi')
    expect(resolveGymonLogo(null, d('2026-03-20')).id).toBe('eid')
    expect(resolveGymonLogo(null, d('2026-05-27')).id).toBe('eid')
    expect(resolveGymonLogo(null, d('2026-08-15')).id).toBe('independence-day')
    expect(resolveGymonLogo(null, d('2026-08-28')).id).toBe('raksha-bandhan')
    expect(resolveGymonLogo(null, d('2026-09-16')).id).toBe('ganesh-chaturthi')
    expect(resolveGymonLogo(null, d('2026-10-12')).id).toBe('navratri')
    expect(resolveGymonLogo(null, d('2026-10-31')).id).toBe('halloween')
    expect(resolveGymonLogo(null, d('2026-11-08')).id).toBe('diwali')
  })

  it('hides christmas logo outside December and reveals all 18 in December', () => {
    expect(shownGymonLogos(d('2026-06-15')).some(x => x.id === 'christmas')).toBe(false)
    expect(shownGymonLogos(d('2026-12-06')).some(x => x.id === 'christmas')).toBe(true)
    expect(shownGymonLogos(d('2026-12-06'))).toHaveLength(18)
  })

  it('ignores seasonal theme preferences and manual logo overrides while keeping christmas hidden outside December', () => {
    expect(resolveGymonLogo({ seasonal: { halloween: 'on' } }, d('2026-05-10')).id).toBe('summer')
    expect(resolveGymonLogo({ seasonal: { halloween: 'off' } }, d('2026-10-31')).id).toBe('halloween')
    expect(resolveGymonLogo({ seasonal: { halloween: 'off' } }, d('2026-10-25')).id).toBe('halloween')
    expect(resolveGymonLogo({ seasonal: { logoTheme: 'pro' } }, d('2026-12-06')).id).toBe('winter')
    expect(resolveGymonLogo({ modules: { seasonal: false } }, d('2026-12-06')).id).toBe('winter')
    expect(resolveGymonLogo({ modules: { seasonal: false }, seasonal: { logoTheme: 'pro' } }, d('2026-12-06')).id).toBe('winter')
    expect(resolveGymonLogo({ seasonal: { logoTheme: 'christmas' } }, d('2026-06-15')).id).toBe('summer')
    expect(resolveGymonLogo({ seasonal: { christmas: 'on' } }, d('2026-06-15')).id).toBe('summer')
    expect(resolveGymonLogo({ seasonal: { halloween: 'on' } }, d('2026-12-20')).id).toBe('christmas')
  })

  it('applies favicon, touch icon, root dataset attributes, and persists splash cache only when persist is true', () => {
    document.head.innerHTML = '<link rel="icon" href="icon-180.png"><link rel="apple-touch-icon" href="icon-180.png">'
    document.body.innerHTML = '<div id="boot"><img src="gymon-logos/default.png"></div>'
    const logo = gymonLogoById('diwali')
    applyGymonBrandAssets(logo, { persist: true, theme: 'light', accent: 'sky' })
    expect(document.documentElement.dataset.gymonTheme).toBe('diwali')
    expect(document.querySelector('link[rel="icon"]').getAttribute('href')).toBe('gymon-logos/diwali.png')
    expect(document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href')).toBe('gymon-logos/diwali.png')
    expect(document.querySelector('#boot img').getAttribute('src')).toBe('gymon-logos/diwali.png')

    const saved = JSON.parse(localStorage.getItem(BRAND_STORAGE_KEY))
    expect(saved).toMatchObject({
      id: 'diwali',
      src: 'gymon-logos/diwali.png',
      hex: '#f59e0b',
      theme: 'light',
      bg: '#f2f2f7',
      accent: '#0a84ff',
    })
    expect(typeof saved.date).toBe('string')
    expect(saved.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(typeof saved.updatedAt).toBe('number')

    // Calling with persist: false (e.g. AdminApp dark mode) must not overwrite User Panel splash snapshot
    applyGymonBrandAssets(gymonLogoById('winter'), { persist: false, theme: 'dark', accent: '#38bdf8' })
    const afterAdmin = JSON.parse(localStorage.getItem(BRAND_STORAGE_KEY))
    expect(afterAdmin.id).toBe('diwali')
    expect(afterAdmin.theme).toBe('light')
  })

  it('automatically resolves seasonal/festival accent colors and ignores user overrides when locked', () => {
    expect(logoColorsMode(null)).toBe('auto')
    expect(resolveGymonAccent(null, 'brand', d('2026-12-07'))).toBe('#38bdf8') // Winter
    expect(resolveGymonAccent({}, 'brand', d('2026-12-20'))).toBe('#e63946') // Christmas festival
    expect(resolveGymonAccent({}, 'brand', d('2026-12-31'))).toBe('#f59e0b') // New Year
    expect(resolveGymonAccent({}, 'brand', d('2026-05-10'))).toBe('#f97316') // Summer
    expect(resolveGymonAccent({}, 'brand', d('2026-08-01'))).toBe('#14b8a6') // Monsoon
    // Out of season & no festival -> preserves user's own accent automatically
    expect(resolveGymonAccent({}, 'brand', d('2026-03-25'))).toBe('brand')
    // Locked branding ignores logoColors, seasonal module off, and manual logo overrides
    expect(resolveGymonAccent({ seasonal: { logoColors: false } }, 'sky', d('2026-12-07'))).toBe('#38bdf8')
    expect(resolveGymonAccent({ modules: { seasonal: false } }, 'sky', d('2026-12-07'))).toBe('#38bdf8')
    expect(resolveGymonAccent({ modules: { seasonal: false }, seasonal: { logoTheme: 'pro' } }, 'sky', d('2026-12-07'))).toBe('#38bdf8')
    expect(resolveGymonAccent({ seasonal: { logoTheme: 'default', logoColors: true } }, 'sky', d('2026-03-25'))).toBe('sky')
    // Hidden christmas colors outside December never leak
    expect(resolveGymonAccent({ seasonal: { christmasColors: true, logoColors: false } }, 'brand', d('2026-06-15'))).toBe('#f97316')
    expect(resolveGymonAccent({ seasonal: { christmasColors: true, logoColors: true } }, 'brand', d('2026-03-25'))).toBe('brand')
  })

  it('index.html pre-paint script applies saved gym_brand_v1 snapshot with relative logo path before mount', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
    localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({
      id: 'pro',
      src: 'gymon-logos/pro.png',
      hex: '#f59e0b',
      theme: 'light',
      bg: '#f2f2f7',
      accent: '#0a84ff',
      updatedAt: Date.now(),
    }))
    document.head.innerHTML = '<meta name="theme-color" content="#0c0e12"><link rel="icon" href="gymon-logos/default.png"><link rel="apple-touch-icon" href="gymon-logos/default.png">'
    document.body.innerHTML = '<div id="boot"><img src="gymon-logos/default.png"></div><div id="root"></div>'
    new Function(script)()

    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.gymonTheme).toBe('pro')
    expect(document.documentElement.style.getPropertyValue('--boot-bg')).toBe('#f2f2f7')
    expect(document.documentElement.style.getPropertyValue('--boot-acc')).toBe('#0a84ff')
    expect(document.querySelector('meta[name="theme-color"]').getAttribute('content')).toBe('#f2f2f7')
    expect(document.querySelector('link[rel="icon"]').getAttribute('href')).toBe('gymon-logos/pro.png')
    expect(document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href')).toBe('gymon-logos/pro.png')
    expect(document.querySelector('#boot img').getAttribute('src')).toBe('gymon-logos/pro.png')
    expect(document.querySelector('#boot').style.background).toBeTruthy()
  })

  it('index.html pre-paint script ignores stale gym_brand_v1 snapshots from a different local date', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
    localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({
      id: 'christmas',
      src: 'gymon-logos/christmas.png',
      hex: '#e63946',
      theme: 'dark',
      bg: '#0c0e12',
      accent: '#e63946',
      date: '1999-01-01',
      updatedAt: Date.now(),
    }))
    document.head.innerHTML = '<meta name="theme-color" content="#0c0e12"><link rel="icon" href="gymon-logos/default.png"><link rel="apple-touch-icon" href="gymon-logos/default.png">'
    document.body.innerHTML = '<div id="boot"><img src="gymon-logos/default.png"></div><div id="root"></div>'
    new Function(script)()

    expect(document.documentElement.dataset.gymonTheme).toBe('default')
    expect(document.documentElement.style.getPropertyValue('--boot-acc')).toBe('#ff7a1a')
    expect(document.querySelector('link[rel="icon"]').getAttribute('href')).toBe('gymon-logos/default.png')
    expect(document.querySelector('#boot img').getAttribute('src')).toBe('gymon-logos/default.png')
  })
})
