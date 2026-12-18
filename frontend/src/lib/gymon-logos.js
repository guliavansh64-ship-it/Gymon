import { useSyncExternalStore } from 'react'
import { accentPair, cleanHex } from './accent.js'
import { isOn } from './modules.js'
import { seasonNow } from './season-clock.js'
import { activeSeason, available, seasonAccent, seasonChoice } from './seasonal.js'

// The 18 GymOn logos extracted from the uploaded seasonal/festival icon sheet.
// Festivals are evaluated before broad seasons so single-day or multi-day celebrations
// (e.g. Christmas Dec 12-26, New Year Dec 27-Jan 7, Diwali, Holi, Independence Day, Halloween)
// automatically take precedence over the surrounding Winter / Summer / Monsoon season.

const MAHASHIVRATRI_DATES = [
  '2025-02-26', '2026-02-15', '2027-03-06', '2028-02-23',
  '2029-02-11', '2030-03-02', '2031-02-20', '2032-03-09',
]

const HOLI_DATES = [
  '2025-03-14', '2026-03-04', '2027-03-22', '2028-03-11',
  '2029-02-28', '2030-03-19', '2031-03-09', '2032-03-27',
]

const RAKSHA_BANDHAN_DATES = [
  '2025-08-09', '2026-08-28', '2027-08-17', '2028-08-05',
  '2029-08-24', '2030-08-13', '2031-08-02', '2032-08-21',
]

const GANESH_CHATURTHI_RANGES = [
  ['2025-08-27', '2025-09-06'],
  ['2026-09-14', '2026-09-24'],
  ['2027-09-04', '2027-09-14'],
  ['2028-08-23', '2028-09-02'],
  ['2029-09-11', '2029-09-21'],
  ['2030-09-01', '2030-09-11'],
  ['2031-08-21', '2031-08-31'],
  ['2032-09-08', '2032-09-18'],
]

const NAVRATRI_RANGES = [
  ['2025-09-22', '2025-10-01'],
  ['2026-10-11', '2026-10-19'],
  ['2027-10-01', '2027-10-09'],
  ['2028-09-19', '2028-09-27'],
  ['2029-10-08', '2029-10-16'],
  ['2030-09-27', '2030-10-06'],
  ['2031-10-16', '2031-10-24'],
  ['2032-10-04', '2032-10-13'],
]

const DIWALI_RANGES = [
  ['2025-10-18', '2025-10-22'],
  ['2026-11-06', '2026-11-10'],
  ['2027-10-27', '2027-10-31'],
  ['2028-10-15', '2028-10-19'],
  ['2029-11-03', '2029-11-07'],
  ['2030-10-24', '2030-10-28'],
  ['2031-11-12', '2031-11-16'],
  ['2032-10-31', '2032-11-04'],
]

// Fallback Eid dates if an older runtime lacks islamic-umalqura ICU data.
const EID_FALLBACK_RANGES = [
  ['2025-03-30', '2025-04-01'], ['2025-06-06', '2025-06-08'],
  ['2026-03-20', '2026-03-22'], ['2026-05-27', '2026-05-29'],
  ['2027-03-09', '2027-03-11'], ['2027-05-16', '2027-05-18'],
  ['2028-02-27', '2028-02-29'], ['2028-05-05', '2028-05-07'],
]

const pad2 = n => String(n).padStart(2, '0')
const localIso = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const mdOf = d => (d.getMonth() + 1) * 100 + d.getDate()

function inMonthDayRange(from, to, d) {
  const x = mdOf(d), a = from[0] * 100 + from[1], b = to[0] * 100 + to[1]
  return a <= b ? x >= a && x <= b : x >= a || x <= b
}

function inIsoRanges(ranges, d) {
  const iso = localIso(d)
  return ranges.some(([from, to]) => iso >= from && iso <= to)
}

function nearSingleDates(dates, d, padDays = 1) {
  const dayMs = 86400000
  const cur = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return dates.some(iso => {
    const [y, m, day] = iso.split('-').map(Number)
    const target = new Date(y, m - 1, day).getTime()
    return Math.abs(cur - target) <= padDays * dayMs
  })
}

function isEidDate(d) {
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      month: 'numeric', day: 'numeric',
    }).formatToParts(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0))
    const month = Number(parts.find(p => p.type === 'month')?.value)
    const day = Number(parts.find(p => p.type === 'day')?.value)
    // 1–3 Shawwal (Eid al-Fitr) and 10–12 Dhu al-Hijjah (Eid al-Adha)
    if ((month === 10 && day >= 1 && day <= 3) || (month === 12 && day >= 10 && day <= 12)) return true
    if (month && day) return false
  } catch {
    // Fallback below
  }
  return inIsoRanges(EID_FALLBACK_RANGES, d)
}

export const GYMON_LOGOS = [
  {
    id: 'default', label: 'Default', windowLabel: 'All Year', kind: 'default',
    hex: '#ff7a1a', src: 'gymon-logos/default.png',
    match: () => false,
  },
  // Specific festivals (evaluated in priority order)
  {
    id: 'christmas', label: 'Christmas', windowLabel: 'Dec 12 – 26', kind: 'festival',
    hex: '#e63946', src: 'gymon-logos/christmas.png', hiddenOutsideDec: true,
    match: d => inMonthDayRange([12, 12], [12, 26], d),
  },
  {
    id: 'new-year', label: 'New Year', windowLabel: 'Dec 27 – Jan 7', kind: 'festival',
    hex: '#f59e0b', src: 'gymon-logos/new-year.png',
    match: d => inMonthDayRange([12, 27], [1, 7], d),
  },
  {
    id: 'valentines-day', label: 'Valentine’s Day', windowLabel: 'Feb 14', kind: 'festival',
    hex: '#ff375f', src: 'gymon-logos/valentines-day.png',
    match: d => inMonthDayRange([2, 14], [2, 14], d),
  },
  {
    id: 'independence-day', label: 'Independence Day', windowLabel: 'Aug 15', kind: 'festival',
    hex: '#ff9933', src: 'gymon-logos/independence-day.png',
    match: d => inMonthDayRange([8, 15], [8, 15], d),
  },
  {
    id: 'halloween', label: 'Halloween', windowLabel: 'Oct 31', kind: 'festival',
    hex: '#ff7a1a', src: 'gymon-logos/halloween.png',
    match: d => inMonthDayRange([10, 31], [10, 31], d),
  },
  {
    id: 'eid', label: 'Eid', windowLabel: 'Variable', kind: 'festival',
    hex: '#10b981', src: 'gymon-logos/eid.png',
    match: isEidDate,
  },
  {
    id: 'mahashivratri', label: 'Mahashivratri', windowLabel: 'Feb – Mar', kind: 'festival',
    hex: '#3b82f6', src: 'gymon-logos/mahashivratri.png',
    match: d => nearSingleDates(MAHASHIVRATRI_DATES, d, 1),
  },
  {
    id: 'holi', label: 'Holi', windowLabel: 'Mar', kind: 'festival',
    hex: '#ec4899', src: 'gymon-logos/holi.png',
    match: d => nearSingleDates(HOLI_DATES, d, 1),
  },
  {
    id: 'raksha-bandhan', label: 'Raksha Bandhan', windowLabel: 'Aug', kind: 'festival',
    hex: '#ec4899', src: 'gymon-logos/raksha-bandhan.png',
    match: d => nearSingleDates(RAKSHA_BANDHAN_DATES, d, 1),
  },
  {
    id: 'ganesh-chaturthi', label: 'Ganesh Chaturthi', windowLabel: 'Aug – Sep', kind: 'festival',
    hex: '#f97316', src: 'gymon-logos/ganesh-chaturthi.png',
    match: d => inIsoRanges(GANESH_CHATURTHI_RANGES, d),
  },
  {
    id: 'navratri', label: 'Navratri', windowLabel: 'Sep – Oct', kind: 'festival',
    hex: '#a855f7', src: 'gymon-logos/navratri.png',
    match: d => inIsoRanges(NAVRATRI_RANGES, d),
  },
  {
    id: 'diwali', label: 'Diwali', windowLabel: 'Oct – Nov', kind: 'festival',
    hex: '#f59e0b', src: 'gymon-logos/diwali.png',
    match: d => inIsoRanges(DIWALI_RANGES, d),
  },
  // Broad seasons (evaluated after festivals)
  {
    id: 'winter', label: 'Winter', windowLabel: 'Dec – Feb', kind: 'season',
    hex: '#38bdf8', src: 'gymon-logos/winter.png',
    match: d => inMonthDayRange([12, 1], [2, 29], d),
  },
  {
    id: 'summer', label: 'Summer', windowLabel: 'Apr – Jun', kind: 'season',
    hex: '#f97316', src: 'gymon-logos/summer.png',
    match: d => inMonthDayRange([4, 1], [6, 30], d),
  },
  {
    id: 'monsoon', label: 'Monsoon', windowLabel: 'Jul – Sep', kind: 'season',
    hex: '#14b8a6', src: 'gymon-logos/monsoon.png',
    match: d => inMonthDayRange([7, 1], [9, 30], d),
  },
  // Special / selectable logos
  {
    id: 'pro', label: 'GymOn Pro', windowLabel: 'Premium', kind: 'special',
    hex: '#f59e0b', src: 'gymon-logos/pro.png',
    match: () => false,
  },
  {
    id: 'custom', label: 'Custom', windowLabel: 'User Choice', kind: 'special',
    hex: '#a855f7', src: 'gymon-logos/custom.png',
    match: () => false,
  },
]

const LOGO_BY_ID = Object.fromEntries(GYMON_LOGOS.map(l => [l.id, l]))

export const gymonLogoById = id => LOGO_BY_ID[id] || LOGO_BY_ID.default

export function logoAvailable(entry, now = seasonNow()) {
  if (!entry) return false
  return !entry.hiddenOutsideDec || now.getMonth() === 11
}

export function shownGymonLogos(now = seasonNow()) {
  return GYMON_LOGOS.filter(entry => logoAvailable(entry, now))
}

/**
 * Resolves the active GymOn logo automatically according to manual selection, active seasonal
 * theme settings, current festival date windows, and current season.
 */
export const LOGO_BRAND_LOCKED = true
export const BRAND_STORAGE_KEY = 'gym_brand_v1'

export function resolveGymonLogo(S, now = seasonNow()) {
  const prefs = LOGO_BRAND_LOCKED ? null : S
  const seasonal = prefs?.seasonal || {}
  const manual = seasonal.logoTheme
  if (manual && manual !== 'auto' && LOGO_BY_ID[manual] && logoAvailable(LOGO_BY_ID[manual], now)) {
    return { ...LOGO_BY_ID[manual], reason: 'manual' }
  }
  if (prefs && !isOn(prefs, 'seasonal')) {
    return { ...LOGO_BY_ID.default, reason: 'default' }
  }

  // Festivals first (honouring 'off' if disabled in seasonal settings).
  for (const entry of GYMON_LOGOS) {
    if (entry.kind !== 'festival') continue
    if (!logoAvailable(entry, now)) continue
    if (prefs && (entry.id === 'christmas' || entry.id === 'halloween') && seasonChoice(prefs, entry.id) === 'off') continue
    if (seasonal[entry.id] === 'off') continue
    if (entry.match(now)) return { ...entry, reason: 'festival' }
  }

  // Explicit 'On' overrides for built-in themes when no festival is matching today.
  if (seasonal.christmas === 'on' && available('christmas', now)) {
    return { ...LOGO_BY_ID.christmas, reason: 'theme' }
  }
  if (seasonal.halloween === 'on') {
    return { ...LOGO_BY_ID.halloween, reason: 'theme' }
  }

  // If Halloween seasonal decorations are showing (e.g. Oct 1-30 with no festival override), match it.
  const activeOverlay = activeSeason(prefs, now)
  if (activeOverlay === 'halloween') {
    return { ...LOGO_BY_ID.halloween, reason: 'theme' }
  }

  // Broad seasons next.
  for (const entry of GYMON_LOGOS) {
    if (entry.kind !== 'season') continue
    if (seasonal[entry.id] === 'off') continue
    if (entry.match(now)) return { ...entry, reason: 'season' }
  }

  return { ...LOGO_BY_ID.default, reason: 'default' }
}

/** How logo-matched theme colors behave: 'auto' (default), true (always match), or false (off). */
export function logoColorsMode(S) {
  const v = S?.seasonal?.logoColors
  return v === true || v === false ? v : 'auto'
}

/**
 * Resolves the effective app accent automatically:
 * 1) Explicit seasonal overlay colors (Spooky / Festive colors switch) if turned on.
 * 2) Active logo accent when logoColors is true, or in 'auto' whenever a season/festival or manual logo is active.
 * 3) The user's own accent fallback otherwise.
 */
export function resolveGymonAccent(S, fallbackAccent, now = seasonNow(), logo = resolveGymonLogo(S, now)) {
  const prefs = LOGO_BRAND_LOCKED ? null : S
  const explicitSeason = prefs ? seasonAccent(prefs, now) : null
  if (explicitSeason) return explicitSeason
  const mode = logoColorsMode(prefs)
  const seasonalAllowed = !prefs || isOn(prefs, 'seasonal')
  const autoMatch = mode === 'auto' && (seasonalAllowed || logo?.reason === 'manual') && logo?.id !== 'default' && logo?.reason !== 'default'
  if (mode === true || autoMatch) return logo?.hex || fallbackAccent
  return fallbackAccent
}

/** Updates browser favicon, Apple touch icon, root dataset, and optionally persists the splash cache. */
export function applyGymonBrandAssets(logo, opts = {}) {
  if (typeof document === 'undefined' || !logo) return
  const { persist = false, theme, accent } = opts && typeof opts === 'object' ? opts : {}
  const de = document.documentElement
  de.dataset.gymonTheme = logo.id
  de.style.setProperty('--gymon-theme-hex', logo.hex || '#ff7a1a')
  for (const rel of ['icon', 'apple-touch-icon']) {
    const el = document.querySelector(`link[rel="${rel}"]`)
    if (el && el.getAttribute('href') !== logo.src) el.setAttribute('href', logo.src)
  }
  const bootImg = document.querySelector('#boot img')
  if (bootImg && bootImg.getAttribute('src') !== logo.src) bootImg.setAttribute('src', logo.src)
  if (persist === true) {
    const resolvedTheme = theme === 'light' || theme === 'dark'
      ? theme
      : (de.dataset.theme === 'light' ? 'light' : 'dark')
    const bg = resolvedTheme === 'light' ? '#f2f2f7' : '#0c0e12'
    const resolvedAccent = cleanHex(accent) || (accent ? accentPair(accent).accent : null) || logo.hex || '#ff7a1a'
    try {
      localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({
        id: logo.id,
        src: logo.src,
        hex: logo.hex || '#ff7a1a',
        theme: resolvedTheme,
        bg,
        accent: resolvedAccent,
        date: localIso(seasonNow()),
        updatedAt: Date.now(),
      }))
    } catch { /* storage blocked or unavailable */ }
  }
}

/** Milliseconds until the next local midnight so open tabs roll over to new festivals/seasons automatically. */
export function msUntilNextMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1)
  return Math.max(1000, next.getTime() - now.getTime())
}

// Reactive current-logo store so BrandLogo, BrandMark, favicons, and standalone AdminPortal
// update immediately whenever S.seasonal, active theme, or the local date changes.
let currentLogo = null
const logoSubs = new Set()
export const getActiveGymonLogo = () => currentLogo || (currentLogo = resolveGymonLogo(null))
export function setActiveGymonLogo(nextLogo) {
  if (!nextLogo) return
  const cur = getActiveGymonLogo()
  if (cur.id === nextLogo.id && cur.reason === nextLogo.reason) return
  currentLogo = nextLogo
  logoSubs.forEach(fn => fn())
}
export const subscribeGymonLogo = fn => { logoSubs.add(fn); return () => logoSubs.delete(fn) }
export function useActiveGymonLogo(overrideId = null) {
  const active = useSyncExternalStore(subscribeGymonLogo, getActiveGymonLogo, getActiveGymonLogo)
  return overrideId ? gymonLogoById(overrideId) : active
}
