/* Admin-managed auth policy, brand/site customization, localization, and system settings.
   Stored atomically in DATA_DIR/admin-settings.json. */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../durable.js';
import { normalizeEmail } from '../password.js';

export const DEFAULT_SETTINGS = Object.freeze({
  auth: Object.freeze({
    passwordLoginEnabled: null,
    guestAccessEnabled: null,
    inviteOnly: null,
    mobilePairingEnabled: true,
    googleSignInEnabled: false,
    minPasswordLength: 10,
    sessionDays: 90,
    maxPasskeys: 16,
  }),
  brand: Object.freeze({
    appName: 'GymOn',
    logoMode: 'auto',
    themeDefault: 'dark',
    seasonalEnabled: true,
    websiteUrl: '',
    supportEmail: '',
    supportPhone: '',
    socialLinks: Object.freeze([]),
  }),
  localization: Object.freeze({
    defaultLang: 'en',
    availableLangs: Object.freeze([]),
  }),
  system: Object.freeze({
    maintenanceMode: false,
    maintenanceMessage: '',
    registrationEnabled: true,
  }),
});

const LOGO_MODES = new Set(['auto', 'light', 'dark', 'monochrome']);
const THEMES = new Set(['dark', 'light', 'auto', 'system']);
const LANG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const PHONE_RE = /^[+\d\s().-]{5,32}$/;

const cloneDefaults = () => ({
  auth: { ...DEFAULT_SETTINGS.auth },
  brand: { ...DEFAULT_SETTINGS.brand, socialLinks: [] },
  localization: { ...DEFAULT_SETTINGS.localization, availableLangs: [] },
  system: { ...DEFAULT_SETTINGS.system },
});

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cleanText(raw, maxLen) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if ([...s].length > maxLen) return null;
  return s;
}

function validateHttpUrl(raw, maxLen = 300) {
  if (typeof raw !== 'string') return { ok: false, error: 'URL must be a string' };
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > maxLen) return { ok: false, error: `URL must be at most ${maxLen} characters` };
  let parsed;
  try { parsed = new URL(s); } catch {
    return { ok: false, error: 'invalid URL format' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'URL must use https: or http:' };
  }
  return { ok: true, value: parsed.href };
}

function validateNullableBool(v, field) {
  if (v !== null && typeof v !== 'boolean') {
    return { ok: false, error: `${field} must be a boolean or null`, code: 'invalid-auth-setting' };
  }
  return { ok: true, value: v };
}

function validateBool(v, field, code) {
  if (typeof v !== 'boolean') {
    return { ok: false, error: `${field} must be a boolean`, code };
  }
  return { ok: true, value: v };
}

function validateIntRange(v, min, max, field, code) {
  if (!Number.isInteger(v) || v < min || v > max) {
    return { ok: false, error: `${field} must be an integer between ${min} and ${max}`, code };
  }
  return { ok: true, value: v };
}

function validateAuthPatch(patch, base) {
  if (!isPlainObject(patch)) return { ok: false, error: 'auth settings must be an object', code: 'invalid-auth' };
  const next = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS.auth)) {
      return { ok: false, error: `unknown auth setting: ${k}`, code: 'unknown-setting' };
    }
    if (k === 'passwordLoginEnabled' || k === 'guestAccessEnabled' || k === 'inviteOnly') {
      const r = validateNullableBool(v, `auth.${k}`);
      if (!r.ok) return r;
      next[k] = r.value;
    } else if (k === 'mobilePairingEnabled' || k === 'googleSignInEnabled') {
      const r = validateBool(v, `auth.${k}`, 'invalid-auth-setting');
      if (!r.ok) return r;
      next[k] = r.value;
    } else if (k === 'minPasswordLength') {
      const r = validateIntRange(v, 8, 128, 'auth.minPasswordLength', 'invalid-password-length');
      if (!r.ok) return r;
      next[k] = r.value;
    } else if (k === 'sessionDays') {
      const r = validateIntRange(v, 1, 365, 'auth.sessionDays', 'invalid-session-days');
      if (!r.ok) return r;
      next[k] = r.value;
    } else if (k === 'maxPasskeys') {
      const r = validateIntRange(v, 1, 32, 'auth.maxPasskeys', 'invalid-max-passkeys');
      if (!r.ok) return r;
      next[k] = r.value;
    }
  }
  return { ok: true, value: next };
}

function validateBrandPatch(patch, base) {
  if (!isPlainObject(patch)) return { ok: false, error: 'brand settings must be an object', code: 'invalid-brand' };
  const next = { ...base, socialLinks: base.socialLinks.map(item => ({ ...item })) };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS.brand)) {
      return { ok: false, error: `unknown brand setting: ${k}`, code: 'unknown-setting' };
    }
    if (k === 'appName') {
      const clean = cleanText(v, 60);
      if (!clean || [...clean].length < 1) {
        return { ok: false, error: 'brand.appName must be 1 to 60 characters', code: 'invalid-app-name' };
      }
      next.appName = clean;
    } else if (k === 'logoMode') {
      if (typeof v !== 'string' || !LOGO_MODES.has(v)) {
        return { ok: false, error: 'brand.logoMode must be auto, light, dark, or monochrome', code: 'invalid-logo-mode' };
      }
      next.logoMode = v;
    } else if (k === 'themeDefault') {
      if (typeof v !== 'string' || !THEMES.has(v)) {
        return { ok: false, error: 'brand.themeDefault must be dark, light, auto, or system', code: 'invalid-theme' };
      }
      next.themeDefault = v;
    } else if (k === 'seasonalEnabled') {
      const r = validateBool(v, 'brand.seasonalEnabled', 'invalid-brand-setting');
      if (!r.ok) return r;
      next.seasonalEnabled = r.value;
    } else if (k === 'websiteUrl') {
      const r = validateHttpUrl(v);
      if (!r.ok) return { ok: false, error: `brand.websiteUrl: ${r.error}`, code: 'invalid-url' };
      next.websiteUrl = r.value;
    } else if (k === 'supportEmail') {
      if (typeof v !== 'string') return { ok: false, error: 'brand.supportEmail must be a string', code: 'invalid-email' };
      const trimmed = v.trim();
      if (!trimmed) {
        next.supportEmail = '';
      } else {
        const email = normalizeEmail(trimmed);
        if (!email) return { ok: false, error: 'brand.supportEmail is not a valid email address', code: 'invalid-email' };
        next.supportEmail = email;
      }
    } else if (k === 'supportPhone') {
      if (typeof v !== 'string') return { ok: false, error: 'brand.supportPhone must be a string', code: 'invalid-phone' };
      const clean = cleanText(v, 32);
      if (clean === null) return { ok: false, error: 'brand.supportPhone must be at most 32 characters', code: 'invalid-phone' };
      if (!clean) {
        next.supportPhone = '';
      } else {
        const digits = clean.replace(/\D/g, '').length;
        if (!PHONE_RE.test(clean) || digits < 5) {
          return { ok: false, error: 'brand.supportPhone format is invalid', code: 'invalid-phone' };
        }
        next.supportPhone = clean;
      }
    } else if (k === 'socialLinks') {
      if (!Array.isArray(v) || v.length > 10) {
        return { ok: false, error: 'brand.socialLinks must be an array of at most 10 items', code: 'invalid-social-links' };
      }
      const links = [];
      for (const item of v) {
        if (!isPlainObject(item)) {
          return { ok: false, error: 'each social link must be an object { label, url }', code: 'invalid-social-links' };
        }
        const label = cleanText(item.label, 40);
        if (!label) {
          return { ok: false, error: 'social link label must be 1 to 40 characters', code: 'invalid-social-links' };
        }
        const urlRes = validateHttpUrl(item.url);
        if (!urlRes.ok || !urlRes.value) {
          return { ok: false, error: `social link url: ${urlRes.ok ? 'url is required' : urlRes.error}`, code: 'invalid-url' };
        }
        links.push({ label, url: urlRes.value });
      }
      next.socialLinks = links;
    }
  }
  return { ok: true, value: next };
}

function validateLocalizationPatch(patch, base) {
  if (!isPlainObject(patch)) {
    return { ok: false, error: 'localization settings must be an object', code: 'invalid-localization' };
  }
  const next = { ...base, availableLangs: [...base.availableLangs] };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS.localization)) {
      return { ok: false, error: `unknown localization setting: ${k}`, code: 'unknown-setting' };
    }
    if (k === 'defaultLang') {
      const clean = cleanText(v, 16);
      if (!clean || !LANG_RE.test(clean)) {
        return { ok: false, error: 'localization.defaultLang must be a valid language code', code: 'invalid-lang' };
      }
      next.defaultLang = clean.toLowerCase();
    } else if (k === 'availableLangs') {
      if (!Array.isArray(v) || v.length > 32) {
        return { ok: false, error: 'localization.availableLangs must be an array of at most 32 language codes', code: 'invalid-lang' };
      }
      const seen = new Set();
      const langs = [];
      for (const item of v) {
        const clean = cleanText(item, 16);
        if (!clean || !LANG_RE.test(clean)) {
          return { ok: false, error: 'localization.availableLangs contains an invalid language code', code: 'invalid-lang' };
        }
        const low = clean.toLowerCase();
        if (!seen.has(low)) { seen.add(low); langs.push(low); }
      }
      next.availableLangs = langs;
    }
  }
  return { ok: true, value: next };
}

function validateSystemPatch(patch, base) {
  if (!isPlainObject(patch)) {
    return { ok: false, error: 'system settings must be an object', code: 'invalid-system' };
  }
  const next = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS.system)) {
      return { ok: false, error: `unknown system setting: ${k}`, code: 'unknown-setting' };
    }
    if (k === 'maintenanceMode' || k === 'registrationEnabled') {
      const r = validateBool(v, `system.${k}`, 'invalid-system-setting');
      if (!r.ok) return r;
      next[k] = r.value;
    } else if (k === 'maintenanceMessage') {
      if (typeof v !== 'string') {
        return { ok: false, error: 'system.maintenanceMessage must be a string', code: 'invalid-maintenance-message' };
      }
      const clean = cleanText(v, 500);
      if (clean === null) {
        return { ok: false, error: 'system.maintenanceMessage must be at most 500 characters', code: 'invalid-maintenance-message' };
      }
      next.maintenanceMessage = clean;
    }
  }
  return { ok: true, value: next };
}

function diffSection(current, defaults, keys) {
  const out = {};
  for (const k of keys) {
    if (JSON.stringify(current[k]) !== JSON.stringify(defaults[k])) {
      out[k] = Array.isArray(current[k]) ? current[k].map(x => (isPlainObject(x) ? { ...x } : x)) : current[k];
    }
  }
  return Object.keys(out).length ? out : null;
}

export function createAdminSettings({ dataDir }) {
  const file = path.join(dataDir, 'admin-settings.json');
  let state = cloneDefaults();

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isPlainObject(parsed)) {
      const a = parsed.auth ? validateAuthPatch(parsed.auth, state.auth) : { ok: true, value: state.auth };
      const b = parsed.brand ? validateBrandPatch(parsed.brand, state.brand) : { ok: true, value: state.brand };
      const l = parsed.localization ? validateLocalizationPatch(parsed.localization, state.localization) : { ok: true, value: state.localization };
      const s = parsed.system ? validateSystemPatch(parsed.system, state.system) : { ok: true, value: state.system };
      if (a.ok && b.ok && l.ok && s.ok) {
        state = { auth: a.value, brand: b.value, localization: l.value, system: s.value };
      }
    }
  } catch { /* no persisted settings yet */ }

  const save = () => {
    atomicWrite(file, JSON.stringify(state, null, 2), 0o600);
  };

  function getAll() {
    return {
      auth: { ...state.auth },
      brand: { ...state.brand, socialLinks: state.brand.socialLinks.map(l => ({ ...l })) },
      localization: { ...state.localization, availableLangs: [...state.localization.availableLangs] },
      system: { ...state.system },
    };
  }

  function update(patch) {
    if (!isPlainObject(patch)) {
      return { ok: false, status: 400, error: 'settings patch must be an object', code: 'invalid-patch' };
    }
    const allowedTop = new Set(['auth', 'brand', 'localization', 'system', 'updatedAt']);
    for (const k of Object.keys(patch)) {
      if (!allowedTop.has(k)) {
        return { ok: false, status: 400, error: `unknown settings section: ${k}`, code: 'unknown-section' };
      }
    }
    const candidate = getAll();
    if (patch.auth !== undefined) {
      const r = validateAuthPatch(patch.auth, candidate.auth);
      if (!r.ok) return { ok: false, status: 400, error: r.error, code: r.code };
      candidate.auth = r.value;
    }
    if (patch.brand !== undefined) {
      const r = validateBrandPatch(patch.brand, candidate.brand);
      if (!r.ok) return { ok: false, status: 400, error: r.error, code: r.code };
      candidate.brand = r.value;
    }
    if (patch.localization !== undefined) {
      const r = validateLocalizationPatch(patch.localization, candidate.localization);
      if (!r.ok) return { ok: false, status: 400, error: r.error, code: r.code };
      candidate.localization = r.value;
    }
    if (patch.system !== undefined) {
      const r = validateSystemPatch(patch.system, candidate.system);
      if (!r.ok) return { ok: false, status: 400, error: r.error, code: r.code };
      candidate.system = r.value;
    }
    state = candidate;
    save();
    return { ok: true, settings: getAll() };
  }

  function publicSiteConfig(envOverrides = {}) {
    const out = {};

    const authDefaults = {
      ...DEFAULT_SETTINGS.auth,
      ...(typeof envOverrides?.passwordLoginEnabled === 'boolean' ? { passwordLoginEnabled: envOverrides.passwordLoginEnabled } : {}),
      ...(typeof envOverrides?.guestAccessEnabled === 'boolean' ? { guestAccessEnabled: envOverrides.guestAccessEnabled } : {}),
      ...(typeof envOverrides?.inviteOnly === 'boolean' ? { inviteOnly: envOverrides.inviteOnly } : {}),
    };
    const authDiff = {};
    for (const k of ['passwordLoginEnabled', 'guestAccessEnabled', 'inviteOnly']) {
      if (state.auth[k] !== null && state.auth[k] !== authDefaults[k]) {
        authDiff[k] = state.auth[k];
      }
    }
    for (const k of ['mobilePairingEnabled', 'googleSignInEnabled', 'minPasswordLength']) {
      if (state.auth[k] !== DEFAULT_SETTINGS.auth[k]) authDiff[k] = state.auth[k];
    }
    if (Object.keys(authDiff).length) out.auth = authDiff;

    const brandDiff = diffSection(state.brand, DEFAULT_SETTINGS.brand, Object.keys(DEFAULT_SETTINGS.brand));
    if (brandDiff) out.brand = brandDiff;

    const locDefaults = {
      ...DEFAULT_SETTINGS.localization,
      ...(typeof envOverrides?.defaultLang === 'string' && envOverrides.defaultLang ? { defaultLang: envOverrides.defaultLang.toLowerCase() } : {}),
    };
    const locDiff = diffSection(state.localization, locDefaults, Object.keys(DEFAULT_SETTINGS.localization));
    if (locDiff) out.localization = locDiff;

    const sysDiff = diffSection(state.system, DEFAULT_SETTINGS.system, Object.keys(DEFAULT_SETTINGS.system));
    if (sysDiff) out.system = sysDiff;

    return out;
  }

  return {
    getAll,
    update,
    publicSiteConfig,
  };
}
