// The home-screen icon of the phone app (Settings → Look & Home → App icon). The phone itself keeps
// the choice: iOS its alternate icon, Android which launcher alias is on (AppIconPlugin.swift /
// AppIconPlugin.java). Nothing goes into the synced state, so two phones can wear different icons.
// A browser has no icon to change: there this answers null and the row stays away.
import { MOBILE } from './mobile.js'
import { platformNow } from './platform-now.js'
import { APP_ICON_IDS } from './app-icon-variants.js'
import { LOGO_BRAND_LOCKED } from './gymon-logos.js'

export const SEASONAL_APP_ICON_IDS = [
  'default',
  'christmas',
  'new-year',
  'valentines-day',
  'independence-day',
  'halloween',
  'eid',
  'mahashivratri',
  'holi',
  'raksha-bandhan',
  'ganesh-chaturthi',
  'navratri',
  'diwali',
  'winter',
  'summer',
  'monsoon',
]

const isKnownAppIcon = name => SEASONAL_APP_ICON_IDS.includes(name) || APP_ICON_IDS.includes(name)

// Kept inside an object: a Capacitor plugin proxy answers `then` with a native call that never
// settles, so a promise resolved with the bare proxy would hang (the Coach hang, #42).
let pluginP = null
const iconPlugin = () => pluginP || (pluginP = (async () => {
  if (!MOBILE || !platformNow()) return null
  const { registerPlugin } = await import('@capacitor/core')
  return { p: registerPlugin('AppIcon') }
})().catch(() => null))

/** { name } of the icon on the home screen now (or the one about to be), or null without the option. */
export async function appIconState() {
  try {
    const w = await iconPlugin()
    if (!w) return null
    const r = await w.p.getIcon()
    if (!r || !r.supported) return null
    return { name: isKnownAppIcon(r.name) ? r.name : 'default' }
  } catch {
    return null
  }
}

/**
 * Switches the icon. Resolves { name, later }: `later` on Android, where the launcher only takes
 * the new icon once the app is in the background. Throws when the phone refused.
 */
export async function setAppIcon(name) {
  if (!isKnownAppIcon(name)) throw new Error('unknown icon')
  const w = await iconPlugin()
  if (!w) throw new Error('no app icon plugin')
  const r = await w.p.setIcon({ name })
  return { name: r?.name || name, later: !!r?.later }
}

export function _resetAppIconForTests() { pluginP = null }

const MANUAL_ICON_KEY = 'gym_app_icon_manual_v1'
const AUTO_ICON_KEY = 'gym_auto_app_icon_v1'

const LOGO_TO_NATIVE_ICON = {
  default: 'default',
  christmas: 'christmas',
  'new-year': 'new-year',
  'valentines-day': 'valentines-day',
  'independence-day': 'independence-day',
  halloween: 'halloween',
  eid: 'eid',
  mahashivratri: 'mahashivratri',
  holi: 'holi',
  'raksha-bandhan': 'raksha-bandhan',
  'ganesh-chaturthi': 'ganesh-chaturthi',
  navratri: 'navratri',
  diwali: 'diwali',
  winter: 'winter',
  summer: 'summer',
  monsoon: 'monsoon',
  pro: 'default',
  custom: 'default',
}

/** Maps an active GymOn logo id (`activeGymon.id`) to a native home-screen icon id (`SEASONAL_APP_ICON_IDS`). */
export function nativeAppIconForLogo(logoId) {
  return LOGO_TO_NATIVE_ICON[logoId] || 'default'
}

export function markManualAppIcon(id) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(MANUAL_ICON_KEY, String(id || '1'))
  } catch { /* storage unavailable */ }
}

export function clearManualAppIcon() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(MANUAL_ICON_KEY)
  } catch { /* storage unavailable */ }
}

/**
 * Automatically updates the native home-screen launcher icon on mobile when the seasonal/festival
 * logo changes. When branding is locked, ignores/clears manual icon overrides and always syncs.
 */
export async function syncAutoAppIcon(logoId) {
  if (!MOBILE || !platformNow()) return null
  if (LOGO_BRAND_LOCKED) {
    clearManualAppIcon()
  } else {
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem(MANUAL_ICON_KEY)) return null
    } catch { /* storage unavailable */ }
  }
  const target = nativeAppIconForLogo(logoId)
  let lastAuto = null
  try {
    if (typeof localStorage !== 'undefined') lastAuto = localStorage.getItem(AUTO_ICON_KEY)
  } catch { /* storage unavailable */ }
  const state = await appIconState()
  if (!state) return null
  const shouldSwitch = LOGO_BRAND_LOCKED
    ? state.name !== target
    : (state.name !== target && (state.name === lastAuto || state.name === 'default' || !lastAuto))
  if (shouldSwitch) {
    try {
      const r = await setAppIcon(target)
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(AUTO_ICON_KEY, target)
      } catch { /* storage unavailable */ }
      return r
    } catch {
      return null
    }
  }
  return state
}
