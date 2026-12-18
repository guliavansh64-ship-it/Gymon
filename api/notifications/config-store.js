import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../durable.js';
import { deriveKey, seal, open } from '../integrations/crypto.js';
import { CHANNELS, EVENTS, VARIABLES, cloneDefaultEventChannels, cloneDefaultTemplates } from './events.js';

const PROVIDER_IDS = ['sms', 'whatsapp', 'email', 'smtp', 'in_app', 'push'];
const PRIORITIES = new Set(['HIGH', 'NORMAL', 'LOW']);
const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const timeOrNull = value => Number.isFinite(value) && value > 0 ? value : null;
const emailRe = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

function defaults() {
  return {
    v: 1,
    providers: {
      sms: { enabled: false, apiKey: null, simSlot: 0, priority: 'NORMAL', testPhone: '', lastTestAt: null, lastSuccessAt: null, lastError: null, usage: null, status: 'disconnected' },
      whatsapp: { enabled: false, apiKey: null, sessionId: 'default', testPhone: '', lastTestAt: null, lastSuccessAt: null, lastError: null, sessionStatus: 'UNKNOWN', wallet: null, pricing: null, status: 'disconnected' },
      email: { enabled: false, apiKey: null, senderName: 'GymOn', senderEmail: '', testRecipient: '', lastTestAt: null, lastSuccessAt: null, lastError: null, status: 'unavailable' },
      smtp: { enabled: false, host: '', port: 587, secure: false, username: '', password: null, senderName: 'GymOn', senderEmail: '', testRecipient: '', lastTestAt: null, lastSuccessAt: null, lastError: null, status: 'disconnected' },
      in_app: { enabled: true, lastTestAt: null, lastSuccessAt: null, lastError: null, status: 'connected' },
      push: { enabled: false, lastTestAt: null, lastSuccessAt: null, lastError: null, status: 'disconnected' },
    },
    events: cloneDefaultEventChannels(),
    templates: cloneDefaultTemplates(),
    reminders: { remind3Days: true, remind1Day: true, afterExpiryEnabled: true, afterExpiryDays: 3 },
  };
}

function safeError(value) {
  const text = cleanText(value, 200);
  return text ? text.replace(/(?:Bearer\s+|X-API-Key\s*[:=]\s*|AUTH\s+PLAIN\s+)\S+/ig, '[redacted]') : null;
}

function capProvider(id, source = {}) {
  const base = defaults().providers[id];
  const out = { ...base, ...source };
  out.enabled = id === 'in_app' ? source.enabled !== false : source.enabled === true;
  out.apiKey = typeof source.apiKey === 'string' ? source.apiKey.slice(0, 8192) : null;
  if (id === 'sms') {
    out.simSlot = source.simSlot === 1 ? 1 : 0;
    out.priority = PRIORITIES.has(String(source.priority || '').toUpperCase()) ? String(source.priority).toUpperCase() : 'NORMAL';
    out.testPhone = cleanText(source.testPhone, 80);
    out.usage = plainObject(source.usage) ? {
      status: cleanText(source.usage.status, 40) || null,
      smsBalance: cleanText(source.usage.smsBalance, 60) || null,
      dailyLimit: Number.isFinite(source.usage.dailyLimit) ? Math.max(0, source.usage.dailyLimit) : null,
      sentToday: Number.isFinite(source.usage.sentToday) ? Math.max(0, source.usage.sentToday) : null,
      deviceOnline: typeof source.usage.deviceOnline === 'boolean' ? source.usage.deviceOnline : null,
      batteryPercent: Number.isFinite(source.usage.batteryPercent) ? Math.max(0, Math.min(100, source.usage.batteryPercent)) : null,
      activeSimSlots: Number.isInteger(source.usage.activeSimSlots) ? Math.max(0, source.usage.activeSimSlots) : null,
    } : null;
  } else if (id === 'whatsapp') {
    out.enabled = source.enabled === true;
    const sessionId = cleanText(source.sessionId || 'default', 60);
    out.sessionId = /^[A-Za-z0-9_-]{1,60}$/.test(sessionId) ? sessionId : 'default';
    out.testPhone = cleanText(source.testPhone, 80);
    out.sessionStatus = cleanText(source.sessionStatus || 'UNKNOWN', 40) || 'UNKNOWN';
    out.wallet = plainObject(source.wallet) ? {
      balance: Number.isFinite(source.wallet.balance) ? source.wallet.balance : null,
      currency: cleanText(source.wallet.currency || 'INR', 8),
      lowBalance: typeof source.wallet.lowBalance === 'boolean' ? source.wallet.lowBalance : null,
    } : null;
    out.pricing = plainObject(source.pricing) ? {
      rate: cleanText(source.pricing.rate, 100) || null,
      costPerMessage: Number.isFinite(source.pricing.costPerMessage) ? source.pricing.costPerMessage : null,
      minimumRecharge: Number.isFinite(source.pricing.minimumRecharge) ? source.pricing.minimumRecharge : null,
      lowBalanceThreshold: Number.isFinite(source.pricing.lowBalanceThreshold) ? source.pricing.lowBalanceThreshold : null,
      currency: cleanText(source.pricing.currency || 'INR', 8),
    } : null;
  } else if (id === 'smtp') {
    out.apiKey = null;
    out.host = cleanText(source.host, 255);
    out.port = Number.isInteger(Number(source.port)) && Number(source.port) >= 1 && Number(source.port) <= 65535 ? Number(source.port) : 587;
    out.secure = source.secure === true;
    out.username = cleanText(source.username, 254);
    out.password = typeof source.password === 'string' && source.password.length > 0 ? source.password.slice(0, 4096) : null;
    out.senderName = cleanText(source.senderName || 'GymOn', 80) || 'GymOn';
    out.senderEmail = cleanText(source.senderEmail, 254);
    out.testRecipient = cleanText(source.testRecipient, 254);
    out.status = out.host ? (source.status === 'connected' ? 'connected' : 'disconnected') : 'disconnected';
  } else if (id === 'in_app') {
    out.apiKey = null;
    out.status = out.enabled ? 'connected' : 'disconnected';
  } else if (id === 'push') {
    out.apiKey = null;
    out.status = out.enabled ? 'connected' : 'disconnected';
  } else {
    // IndiaMail intentionally cannot be configured until its real API contract is verified.
    out.enabled = false;
    out.apiKey = null;
    out.senderName = cleanText(source.senderName || 'GymOn', 80) || 'GymOn';
    out.senderEmail = cleanText(source.senderEmail, 254);
    out.testRecipient = cleanText(source.testRecipient, 254);
    out.status = 'unavailable';
  }
  out.lastTestAt = timeOrNull(source.lastTestAt);
  out.lastSuccessAt = timeOrNull(source.lastSuccessAt);
  out.lastError = safeError(source.lastError);
  if (id === 'sms' || id === 'whatsapp') out.status = out.apiKey ? (source.status === 'connected' ? 'connected' : 'disconnected') : 'disconnected';
  return out;
}

function capEvents(value) {
  const defaultsMap = cloneDefaultEventChannels();
  if (!plainObject(value)) return defaultsMap;
  for (const event of EVENTS) {
    const channels = plainObject(value[event]) ? value[event] : {};
    for (const channel of CHANNELS) defaultsMap[event][channel] = channels[channel] === true;
  }
  return defaultsMap;
}

export function validateTemplateContent(value, max = 2000) {
  if (typeof value !== 'string') return { ok: false, error: 'template must be text' };
  const content = value.trim();
  if (!content || content.length > max) return { ok: false, error: `template must be 1–${max} characters` };
  const token = /{{\s*([^{}\s]+)\s*}}/g;
  for (const match of content.matchAll(token)) {
    if (!VARIABLES.includes(match[1])) return { ok: false, error: `unknown template variable: ${match[1]}` };
  }
  const withoutKnown = content.replace(/{{\s*([^{}\s]+)\s*}}/g, (full, name) => (VARIABLES.includes(name) ? '' : full));
  if (/{{|}}/.test(withoutKnown)) return { ok: false, error: 'template contains an invalid variable' };
  return { ok: true, content };
}

function capTemplates(value) {
  const out = cloneDefaultTemplates();
  if (!plainObject(value)) return out;
  for (const event of EVENTS) {
    const rows = plainObject(value[event]) ? value[event] : {};
    for (const channel of CHANNELS) {
      const row = plainObject(rows[channel]) ? rows[channel] : {};
      const checked = validateTemplateContent(row.content, channel === 'sms' ? 1200 : 4000);
      if (checked.ok) out[event][channel] = { enabled: row.enabled !== false, content: checked.content };
    }
  }
  return out;
}

export class NotificationConfigStore {
  constructor({ dir, secret }) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'config.json');
    this.key = deriveKey(secret);
    this.state = this.#load();
  }

  #aad(provider, field = 'apiKey') { return `gymon-notifications:v1:${provider}:${field}`; }

  #load() {
    const base = defaults();
    let raw;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return base; }
    const doc = plainObject(raw) ? raw : {};
    const providers = {};
    for (const id of PROVIDER_IDS) {
      const saved = plainObject(doc.providers?.[id]) ? doc.providers[id] : {};
      let apiKey = null;
      let password = null;
      if (typeof saved.apiKey === 'string') apiKey = open(this.key, saved.apiKey, this.#aad(id));
      if (id === 'smtp' && typeof saved.password === 'string') password = open(this.key, saved.password, this.#aad('smtp', 'password'));
      providers[id] = capProvider(id, { ...saved, apiKey, ...(id === 'smtp' ? { password } : {}) });
    }
    const reminders = plainObject(doc.reminders) ? doc.reminders : {};
    return {
      v: 1, providers, events: capEvents(doc.events), templates: capTemplates(doc.templates),
      reminders: {
        remind3Days: reminders.remind3Days !== false,
        remind1Day: reminders.remind1Day !== false,
        afterExpiryEnabled: reminders.afterExpiryEnabled !== false,
        afterExpiryDays: Number.isInteger(reminders.afterExpiryDays) && reminders.afterExpiryDays >= 1 && reminders.afterExpiryDays <= 90 ? reminders.afterExpiryDays : 3,
      },
    };
  }

  #persist() {
    const providers = {};
    for (const id of PROVIDER_IDS) {
      const { apiKey, password, ...rest } = this.state.providers[id];
      providers[id] = {
        ...rest,
        apiKey: apiKey ? seal(this.key, apiKey, this.#aad(id)) : null,
        ...(id === 'smtp' ? { password: password ? seal(this.key, password, this.#aad('smtp', 'password')) : null } : {}),
      };
    }
    atomicWrite(this.file, JSON.stringify({ v: 1, providers, events: this.state.events, templates: this.state.templates, reminders: this.state.reminders }), 0o600);
  }

  #provider(id) {
    if (!PROVIDER_IDS.includes(id)) throw Object.assign(new Error('unknown notification provider'), { status: 404, code: 'unknown-provider' });
    return this.state.providers[id];
  }

  getSecret(id) {
    const p = this.#provider(id);
    return id === 'smtp' ? (p.password || null) : (p.apiKey || null);
  }

  getProvider(id) {
    const p = this.#provider(id);
    if (id === 'smtp') {
      return {
        enabled: p.enabled,
        hasApiKey: !!p.password,
        maskedApiKey: p.password ? '••••••••' : '',
        hasPassword: !!p.password,
        maskedPassword: p.password ? '••••••••' : '',
        host: p.host,
        port: p.port,
        secure: p.secure,
        username: p.username,
        senderName: p.senderName,
        senderEmail: p.senderEmail,
        testRecipient: p.testRecipient,
        lastTestAt: p.lastTestAt,
        lastSuccessAt: p.lastSuccessAt,
        lastError: p.lastError,
        status: p.status,
      };
    }
    return {
      enabled: p.enabled,
      hasApiKey: !!p.apiKey,
      maskedApiKey: p.apiKey ? '••••••••' : '',
      ...(id === 'sms' ? { simSlot: p.simSlot, priority: p.priority, testPhone: p.testPhone, usage: p.usage } : {}),
      ...(id === 'whatsapp' ? { sessionId: p.sessionId, testPhone: p.testPhone, sessionStatus: p.sessionStatus, wallet: p.wallet, pricing: p.pricing } : {}),
      ...(id === 'email' ? { senderName: p.senderName, senderEmail: p.senderEmail, testRecipient: p.testRecipient, status: 'unavailable' } : {}),
      lastTestAt: p.lastTestAt,
      lastSuccessAt: p.lastSuccessAt,
      lastError: p.lastError,
      status: id === 'email' ? 'unavailable' : p.status,
    };
  }

  getAll() {
    return {
      providers: Object.fromEntries(PROVIDER_IDS.map(id => [id, this.getProvider(id)])),
      events: structuredClone(this.state.events),
      templates: structuredClone(this.state.templates),
      reminders: structuredClone(this.state.reminders),
    };
  }

  saveProvider(id, patch = {}) {
    const current = this.#provider(id);
    if (id === 'email') throw Object.assign(new Error('IndiaMail configuration is blocked until its actual API documentation can be verified.'), { status: 409, code: 'documentation-unavailable' });
    if (!plainObject(patch)) throw Object.assign(new Error('provider settings must be an object'), { status: 400, code: 'invalid-settings' });
    const next = { ...current };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (id === 'smtp') {
      if (patch.host !== undefined) {
        const host = cleanText(patch.host, 255);
        if (host && /\s/.test(host)) throw Object.assign(new Error('SMTP host must not contain spaces'), { status: 400, code: 'invalid-smtp-host' });
        next.host = host;
      }
      if (patch.port !== undefined) {
        const port = Number(patch.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('SMTP port must be between 1 and 65535'), { status: 400, code: 'invalid-port' });
        next.port = port;
      }
      if (patch.secure !== undefined) {
        if (typeof patch.secure !== 'boolean') throw Object.assign(new Error('secure must be a boolean'), { status: 400, code: 'invalid-settings' });
        next.secure = patch.secure;
      }
      if (patch.username !== undefined) next.username = cleanText(patch.username, 254);
      if (typeof patch.password === 'string' && patch.password.length > 0) {
        if (patch.password.length > 4096) throw Object.assign(new Error('SMTP password is too long'), { status: 400, code: 'invalid-password' });
        next.password = patch.password;
      }
      if (patch.clearPassword === true || patch.clearApiKey === true) next.password = null;
      if (patch.senderName !== undefined) next.senderName = cleanText(patch.senderName, 80) || 'GymOn';
      if (patch.senderEmail !== undefined) {
        const addr = cleanText(patch.senderEmail, 254);
        if (addr && !emailRe.test(addr)) throw Object.assign(new Error('enter a valid SMTP sender email address'), { status: 400, code: 'invalid-email' });
        next.senderEmail = addr;
      }
      if (patch.testRecipient !== undefined) {
        const addr = cleanText(patch.testRecipient, 254);
        if (addr && !emailRe.test(addr)) throw Object.assign(new Error('enter a valid SMTP test recipient email address'), { status: 400, code: 'invalid-email' });
        next.testRecipient = addr;
      }
      if (next.enabled && !next.host) throw Object.assign(new Error('configure an SMTP host before enabling SMTP email'), { status: 409, code: 'missing-smtp-host' });
      next.status = 'disconnected';
      next.lastError = null;
      this.state.providers[id] = capProvider(id, next);
      this.#persist();
      return this.getProvider(id);
    }
    if (id === 'in_app' || id === 'push') {
      next.status = next.enabled ? 'connected' : 'disconnected';
      next.lastError = null;
      this.state.providers[id] = capProvider(id, next);
      this.#persist();
      return this.getProvider(id);
    }
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      if (patch.apiKey.length > 4096) throw Object.assign(new Error('API key is too long'), { status: 400, code: 'invalid-api-key' });
      next.apiKey = patch.apiKey.trim();
    }
    if (patch.clearApiKey === true) next.apiKey = null;
    if (id === 'sms') {
      if (patch.simSlot !== undefined) {
        if (patch.simSlot !== 0 && patch.simSlot !== 1) throw Object.assign(new Error('SIM slot must be 0 or 1'), { status: 400, code: 'invalid-sim-slot' });
        next.simSlot = patch.simSlot;
      }
      if (patch.priority !== undefined) {
        const priority = String(patch.priority).toUpperCase();
        if (!PRIORITIES.has(priority)) throw Object.assign(new Error('priority must be HIGH, NORMAL or LOW'), { status: 400, code: 'invalid-priority' });
        next.priority = priority;
      }
      if (patch.testPhone !== undefined) next.testPhone = cleanText(patch.testPhone, 80);
    } else {
      if (patch.sessionId !== undefined) {
        const sessionId = cleanText(patch.sessionId, 60);
        if (!/^[A-Za-z0-9_-]{1,60}$/.test(sessionId)) throw Object.assign(new Error('invalid SendDesk session ID'), { status: 400, code: 'invalid-session' });
        next.sessionId = sessionId;
      }
      if (patch.testPhone !== undefined) next.testPhone = cleanText(patch.testPhone, 80);
    }
    if (next.enabled && !next.apiKey) throw Object.assign(new Error('save an API key before enabling this provider'), { status: 409, code: 'missing-key' });
    next.status = 'disconnected';
    next.lastError = null;
    this.state.providers[id] = capProvider(id, next);
    this.#persist();
    return this.getProvider(id);
  }

  updateProviderState(id, patch = {}) {
    const current = this.#provider(id);
    const next = { ...current, ...patch };
    this.state.providers[id] = capProvider(id, next);
    this.#persist();
    return this.getProvider(id);
  }

  updateEvents(value) {
    this.state.events = capEvents(value);
    this.#persist();
    return structuredClone(this.state.events);
  }

  updateReminders(value = {}) {
    if (!plainObject(value)) throw Object.assign(new Error('reminder settings must be an object'), { status: 400, code: 'invalid-reminders' });
    const current = this.state.reminders;
    for (const key of ['remind3Days', 'remind1Day', 'afterExpiryEnabled']) {
      if (value[key] !== undefined && typeof value[key] !== 'boolean') throw Object.assign(new Error(`${key} must be a boolean`), { status: 400, code: 'invalid-reminders' });
    }
    if (value.afterExpiryDays !== undefined && (!Number.isInteger(value.afterExpiryDays) || value.afterExpiryDays < 1 || value.afterExpiryDays > 90)) throw Object.assign(new Error('afterExpiryDays must be between 1 and 90'), { status: 400, code: 'invalid-reminder-days' });
    this.state.reminders = { ...current, ...value };
    this.#persist();
    return structuredClone(this.state.reminders);
  }

  updateTemplates(value) {
    if (!plainObject(value)) throw Object.assign(new Error('templates must be an object'), { status: 400, code: 'invalid-templates' });
    for (const event of EVENTS) {
      if (!plainObject(value[event])) continue;
      for (const channel of CHANNELS) {
        if (!plainObject(value[event][channel]) || value[event][channel].content === undefined) continue;
        const check = validateTemplateContent(value[event][channel].content, channel === 'sms' ? 1200 : 4000);
        if (!check.ok) throw Object.assign(new Error(`${event}/${channel}: ${check.error}`), { status: 400, code: 'invalid-template' });
      }
    }
    // Merge per event and per channel so saving one channel keeps its siblings intact.
    const merged = structuredClone(this.state.templates);
    for (const event of EVENTS) {
      if (!plainObject(value[event])) continue;
      merged[event] = { ...(merged[event] || {}) };
      for (const channel of CHANNELS) {
        const row = value[event][channel];
        if (!plainObject(row)) continue;
        merged[event][channel] = { ...(merged[event][channel] || {}), ...row };
      }
    }
    this.state.templates = capTemplates(merged);
    this.#persist();
    return structuredClone(this.state.templates);
  }

  restoreTemplates() {
    this.state.templates = cloneDefaultTemplates();
    this.#persist();
    return structuredClone(this.state.templates);
  }
}
