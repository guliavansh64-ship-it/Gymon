import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from '../durable.js';
import { deriveKey, seal, open } from '../integrations/crypto.js';

const DAY_MS = 86400000;
const RENEWAL_POLICIES = new Set(['manual', 'auto-free', 'cancel-at-end']);
const GATEWAY_PROVIDERS = new Set(['stripe', 'razorpay', 'zetpay', 'manual']);
const GATEWAY_MODES = new Set(['test', 'live']);
// zetpay.online hosts the browser widget; ZetAPI calls use the beta API host.
const DEFAULT_ZETPAY_BASE_URL = 'https://zetpay-beta.vercel.app';
const PAID_STATUSES = new Set(['success', 'succeeded', 'paid', 'completed', 'captured']);
const FAILED_STATUSES = new Set(['failed', 'failure', 'cancelled', 'canceled', 'expired', 'error']);
const isoDate = ms => new Date(ms).toISOString().slice(0, 10);
const text = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function normalizeGatewayBaseUrl(value, provider) {
  const raw = text(value, 240);
  if (!raw) return provider === 'zetpay' ? DEFAULT_ZETPAY_BASE_URL : '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed;
  try { parsed = new URL(withScheme); } catch {
    throw Object.assign(new Error('paymentGateway.baseUrl must be a valid https URL'), { status: 400, code: 'invalid-gateway-url' });
  }
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('paymentGateway.baseUrl must use https'), { status: 400, code: 'invalid-gateway-url' });
  }
  const cleanPath = parsed.pathname.replace(/\/api\/?$/i, '').replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

// GymOn's own subscription prices, in paise as the gateway takes them: ₹99 a week, ₹299 a month,
// ₹1,499 for six months and ₹2,499 a year. A price is a plan's, never the instance's, so an
// operator changes one with PUT /api/admin/subscriptions/config without touching this list.
export const GYMON_PLAN_PRICES = Object.freeze({
  weekly: 9900,
  monthly: 29900,
  'six-months': 149900,
  yearly: 249900,
});

export const DEFAULT_PLANS = Object.freeze([
  { id: 'weekly', name: 'Weekly', description: '', durationDays: 7, durationMonths: 0, currency: 'INR', priceMinor: GYMON_PLAN_PRICES.weekly, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: true, renewalPolicy: 'manual' },
  { id: 'monthly', name: 'Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: GYMON_PLAN_PRICES.monthly, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: true, renewalPolicy: 'manual' },
  { id: 'six-months', name: '6 Months', description: '', durationDays: 0, durationMonths: 6, currency: 'INR', priceMinor: GYMON_PLAN_PRICES['six-months'], promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: true, renewalPolicy: 'manual' },
  { id: 'yearly', name: 'Yearly', description: '', durationDays: 0, durationMonths: 12, currency: 'INR', priceMinor: GYMON_PLAN_PRICES.yearly, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: true, renewalPolicy: 'manual' },
]);

function addUtcMonths(timestamp, months) {
  const source = new Date(timestamp);
  const day = source.getUTCDate();
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1, source.getUTCHours(), source.getUTCMinutes(), source.getUTCSeconds(), source.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime();
}

function normalizePolicy(value, fallback = 'manual') {
  if (value === undefined || value === null || value === '') return fallback;
  const policy = text(value, 30).toLowerCase();
  if (!RENEWAL_POLICIES.has(policy)) {
    throw Object.assign(new Error('renewalPolicy must be manual, auto-free, or cancel-at-end'), { status: 400, code: 'invalid-renewal-policy' });
  }
  return policy;
}

function normalizePlans(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) throw Object.assign(new Error('plans must be a list of 1–20 entries'), { status: 400, code: 'invalid-plans' });
  const ids = new Set();
  return input.map(row => {
    const id = text(row?.id, 40).toLowerCase();
    const name = text(row?.name, 80);
    const durationDays = Number(row?.durationDays) || 0;
    const durationMonths = Number(row?.durationMonths) || 0;
    const priceMinor = row?.priceMinor == null || row?.priceMinor === '' ? null : Number(row.priceMinor);
    const promotionalPriceMinor = row?.promotionalPriceMinor == null || row?.promotionalPriceMinor === '' ? null : Number(row.promotionalPriceMinor);
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || ids.has(id)) throw Object.assign(new Error('plan IDs must be unique and use letters, numbers, hyphens or underscores'), { status: 400, code: 'invalid-plan-id' });
    if (!name || name.length > 80 || (durationDays > 0) === (durationMonths > 0) || durationDays > 3660 || durationMonths > 120) throw Object.assign(new Error('each plan needs a name and exactly one valid duration'), { status: 400, code: 'invalid-plan' });
    if (priceMinor !== null && (!Number.isSafeInteger(priceMinor) || priceMinor < 0 || priceMinor > 100000000)) throw Object.assign(new Error('plan price must be a non-negative integer number of minor currency units'), { status: 400, code: 'invalid-plan-price' });
    if (promotionalPriceMinor !== null && (!Number.isSafeInteger(promotionalPriceMinor) || promotionalPriceMinor < 0 || promotionalPriceMinor > 100000000 || (priceMinor !== null && promotionalPriceMinor > priceMinor))) throw Object.assign(new Error('promotional price must be a valid minor-unit amount no greater than the plan price'), { status: 400, code: 'invalid-promotional-price' });
    const currency = row?.currency == null || row.currency === '' ? null : text(row.currency, 3).toUpperCase();
    if (currency !== null && !/^[A-Z]{3}$/.test(currency)) throw Object.assign(new Error('currency must be a 3-letter currency code when explicitly selected'), { status: 400, code: 'invalid-currency' });
    if ((priceMinor !== null || promotionalPriceMinor !== null) && currency === null) throw Object.assign(new Error('set an explicit currency before storing a plan price'), { status: 400, code: 'currency-required' });
    const renewalPolicy = normalizePolicy(row?.renewalPolicy, 'manual');
    ids.add(id);
    return {
      id, name, description: text(row?.description, 500), durationDays, durationMonths,
      currency, priceMinor, promotionalPriceMinor, enabled: row?.enabled !== false,
      visible: row?.visible !== false, trialAvailable: row?.trialAvailable !== false,
      renewalPolicy,
    };
  });
}

function normalizeGateway(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rawProvider = input.provider == null || input.provider === '' ? null : text(input.provider, 40).toLowerCase();
  if (rawProvider !== null && !GATEWAY_PROVIDERS.has(rawProvider)) {
    throw Object.assign(new Error('paymentGateway.provider must be stripe, razorpay, zetpay, manual, or null'), { status: 400, code: 'invalid-payment-gateway' });
  }
  if (rawProvider === null) return null;
  const mode = input.mode === undefined || input.mode === '' ? 'test' : text(input.mode, 20).toLowerCase();
  if (!GATEWAY_MODES.has(mode)) {
    throw Object.assign(new Error('paymentGateway.mode must be test or live'), { status: 400, code: 'invalid-gateway-mode' });
  }
  const baseUrls = {};
  if (input.baseUrls && typeof input.baseUrls === 'object' && !Array.isArray(input.baseUrls)) {
    for (const profile of GATEWAY_MODES) {
      if (input.baseUrls[profile]) baseUrls[profile] = normalizeGatewayBaseUrl(input.baseUrls[profile], rawProvider);
    }
  }
  if (input.baseUrl) baseUrls[mode] = normalizeGatewayBaseUrl(input.baseUrl, rawProvider);
  if (!baseUrls[mode] && rawProvider === 'zetpay' && mode === 'live') baseUrls.live = DEFAULT_ZETPAY_BASE_URL;
  const baseUrl = baseUrls[mode] || '';
  return {
    provider: rawProvider,
    publicKey: text(input.publicKey, 200),
    ...(baseUrl ? { baseUrl } : {}),
    ...(Object.keys(baseUrls).length ? { baseUrls } : {}),
    mode,
    enabled: input.enabled !== false,
  };
}

function parseRangeTs(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function majorAmountToMinor(value) {
  const raw = typeof value === 'string' ? value.trim() : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] || '').padEnd(2, '0') || '0');
  const minor = whole * 100 + fraction;
  return Number.isSafeInteger(minor) ? minor : null;
}

function verifyWebhookHmac({ provider, rawBody, signature, secret }) {
  if (typeof signature !== 'string' || !signature.trim() || typeof secret !== 'string' || !secret) return false;
  const sig = signature.trim();
  const rawBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const rawStr = rawBuf.toString('utf8');

  // Stripe-style signature header: `t=<unix_ts>,v1=<hex64>` signed over `${t}.${rawBody}`.
  if (/(?:^|,)\s*t=/.test(sig)) {
    let ts = null;
    const v1s = [];
    for (const part of sig.split(',')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 't' && /^\d+$/.test(v)) ts = v;
      else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) v1s.push(v.toLowerCase());
    }
    if (!ts || !v1s.length) return false;
    const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawStr}`).digest();
    return v1s.some(hex => {
      const got = Buffer.from(hex, 'hex');
      return got.length === expected.length && crypto.timingSafeEqual(got, expected);
    });
  }

  // Stripe strictly requires timestamped `t=...,v1=...`; Razorpay / generic HMAC use 64-char hex digest.
  if (provider === 'stripe') return false;
  const hex = sig.replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBuf).digest();
  const got = Buffer.from(hex, 'hex');
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

export class SubscriptionSystem {
  #secrets = Object.create(null);
  #secretsFile = null;
  #secretsKey = null;

  constructor({ db, saveDb, users, notifications, now = Date.now, dataDir = null, secret = null, fetchImpl = globalThis.fetch }) {
    this.db = db;
    this.saveDb = saveDb;
    this.users = users;
    this.notifications = notifications;
    this.now = now;
    this.fetch = fetchImpl;
    if (!Array.isArray(db.productPlans)) db.productPlans = structuredClone(DEFAULT_PLANS);
    else db.productPlans = db.productPlans.map(plan => ({ renewalPolicy: 'manual', ...plan }));
    // A plan left unpriced by an earlier version (the price was never set anywhere) takes the
    // listed price for its id, once. A price an operator has set, even a promotional one, is
    // never overwritten here: only `null` is filled.
    for (const plan of db.productPlans) {
      if (plan.priceMinor != null || plan.currency) continue;
      const listed = GYMON_PLAN_PRICES[plan.id];
      if (listed == null) continue;
      plan.priceMinor = listed;
      plan.currency = 'INR';
    }

    if (!db.productConfig || typeof db.productConfig !== 'object' || Array.isArray(db.productConfig)) {
      db.productConfig = { trialEnabled: true, trialDays: 7, renewalPolicy: 'manual', paymentGateway: null };
    }
    db.productConfig.trialEnabled = db.productConfig.trialEnabled !== false;
    db.productConfig.trialDays = Number.isInteger(db.productConfig.trialDays) && db.productConfig.trialDays >= 1 && db.productConfig.trialDays <= 90 ? db.productConfig.trialDays : 7;
    db.productConfig.renewalPolicy = RENEWAL_POLICIES.has(db.productConfig.renewalPolicy) ? db.productConfig.renewalPolicy : 'manual';
    try { db.productConfig.paymentGateway = normalizeGateway(db.productConfig.paymentGateway); } catch { db.productConfig.paymentGateway = null; }
    if (!Array.isArray(db.productSubscriptions)) db.productSubscriptions = [];
    if (!Array.isArray(db.productPayments)) db.productPayments = [];

    if (dataDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      this.#secretsFile = path.join(dataDir, 'payment-secrets.json');
      this.#secretsKey = this.#resolveSecretsKey(dataDir, secret);
      this.#loadSecrets();
    }
  }

  #resolveSecretsKey(dataDir, secret) {
    if (typeof secret === 'string' && secret.length >= 16) return deriveKey(secret);
    const instanceSecretFile = path.join(dataDir, 'secret');
    try {
      const existing = fs.readFileSync(instanceSecretFile, 'utf8').trim();
      if (existing.length >= 16) return deriveKey(existing);
    } catch { /* fall back to dedicated key file */ }
    const keyFile = path.join(dataDir, 'payment-secrets.key');
    try {
      const stored = fs.readFileSync(keyFile, 'utf8').trim();
      if (stored.length >= 16) return deriveKey(stored);
    } catch { /* generate dedicated key */ }
    const generated = crypto.randomBytes(32).toString('hex');
    atomicWrite(keyFile, generated, 0o600);
    return deriveKey(generated);
  }

  #aad(provider) { return `gymon-payments:v1:${provider}:webhookSecret`; }
  #apiKeySlot(provider) { return `${provider}:apiKey`; }
  #modeApiKeySlot(provider, mode) { return `${provider}:${mode}:apiKey`; }
  #apiKeyAad(provider, mode = null) { return `gymon-payments:v1:${mode ? this.#modeApiKeySlot(provider, mode) : this.#apiKeySlot(provider)}`; }

  #loadSecrets() {
    if (!this.#secretsFile || !this.#secretsKey) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.#secretsFile, 'utf8'));
      const saved = raw?.secrets && typeof raw.secrets === 'object' ? raw.secrets : {};
      for (const provider of GATEWAY_PROVIDERS) {
        if (typeof saved[provider] === 'string') {
          const opened = open(this.#secretsKey, saved[provider], this.#aad(provider));
          if (opened) this.#secrets[provider] = opened;
        }
        const keySlot = this.#apiKeySlot(provider);
        if (typeof saved[keySlot] === 'string') {
          const openedKey = open(this.#secretsKey, saved[keySlot], this.#apiKeyAad(provider));
          if (openedKey) this.#secrets[keySlot] = openedKey;
        }
      }
      for (const mode of GATEWAY_MODES) {
        const slot = this.#modeApiKeySlot('zetpay', mode);
        if (typeof saved[slot] === 'string') {
          const openedKey = open(this.#secretsKey, saved[slot], this.#apiKeyAad('zetpay', mode));
          if (openedKey) this.#secrets[slot] = openedKey;
        }
      }
      // The previous format stored one ZetAPI key with no environment tag. Bind it to the
      // environment that was selected when the instance first loads it, preserving its value.
      const legacySlot = this.#apiKeySlot('zetpay');
      const initialMode = this.db.productConfig.paymentGateway?.mode === 'test' ? 'test' : 'live';
      const targetSlot = this.#modeApiKeySlot('zetpay', initialMode);
      if (this.#secrets[legacySlot] && !this.#secrets[targetSlot]) {
        this.#secrets[targetSlot] = this.#secrets[legacySlot];
        this.#secrets[legacySlot] = null;
        this.#persistSecrets();
      }
    } catch { /* secrets file absent or unreadable */ }
  }

  #persistSecrets() {
    if (!this.#secretsFile || !this.#secretsKey) return;
    const sealed = {};
    for (const provider of GATEWAY_PROVIDERS) {
      if (typeof this.#secrets[provider] === 'string' && this.#secrets[provider]) {
        sealed[provider] = seal(this.#secretsKey, this.#secrets[provider], this.#aad(provider));
      }
      const keySlot = this.#apiKeySlot(provider);
      if (typeof this.#secrets[keySlot] === 'string' && this.#secrets[keySlot]) {
        sealed[keySlot] = seal(this.#secretsKey, this.#secrets[keySlot], this.#apiKeyAad(provider));
      }
      if (provider === 'zetpay') {
        for (const mode of GATEWAY_MODES) {
          const slot = this.#modeApiKeySlot(provider, mode);
          if (typeof this.#secrets[slot] === 'string' && this.#secrets[slot]) {
            sealed[slot] = seal(this.#secretsKey, this.#secrets[slot], this.#apiKeyAad(provider, mode));
          }
        }
      }
    }
    atomicWrite(this.#secretsFile, JSON.stringify({ v: 1, secrets: sealed }), 0o600);
  }

  #getWebhookSecret(provider) {
    const gw = text(provider, 40).toLowerCase();
    return this.#secrets[gw] || null;
  }

  #getApiKey(provider) {
    const gw = text(provider, 40).toLowerCase();
    if (gw === 'zetpay') {
      const mode = this.db.productConfig.paymentGateway?.mode === 'live' ? 'live' : 'test';
      return this.#secrets[this.#modeApiKeySlot(gw, mode)] || null;
    }
    return this.#secrets[this.#apiKeySlot(gw)] || null;
  }

  #publicGateway() {
    const gw = this.db.productConfig.paymentGateway;
    if (!gw || !gw.provider) return null;
    const hasApiKey = !!this.#getApiKey(gw.provider);
    const hasWebhookSecret = !!this.#getWebhookSecret(gw.provider);
    const missingKeyReason = gw.provider === 'zetpay' && !hasApiKey
      ? 'ZETpay API key has not been configured yet.'
      : null;
    const missingBaseUrlReason = gw.provider === 'zetpay' && !gw.baseUrl
      ? `ZETpay ${gw.mode || 'test'} API base URL has not been configured.`
      : null;
    const hostedCheckoutReason = gw.provider !== 'zetpay'
      ? `${gw.provider.toUpperCase()} hosted checkout is not implemented for this GymOn instance.`
      : (missingKeyReason || missingBaseUrlReason || null);
    return {
      provider: gw.provider,
      publicKey: gw.publicKey || '',
      ...(gw.baseUrl ? { baseUrl: gw.baseUrl } : {}),
      ...(gw.baseUrls ? { baseUrls: { ...gw.baseUrls } } : {}),
      mode: gw.mode || 'test',
      enabled: gw.enabled !== false && !missingKeyReason && !missingBaseUrlReason,
      hostedCheckoutEnabled: gw.enabled !== false && !hostedCheckoutReason,
      hasWebhookSecret,
      hasApiKey,
      ...(hostedCheckoutReason ? { hostedCheckoutReason } : {}),
    };
  }

  #isCheckoutEnabled() {
    const gw = this.db.productConfig.paymentGateway;
    if (!gw || !gw.provider || gw.enabled === false) return false;
    if (gw.provider === 'zetpay' && (!this.#getApiKey('zetpay') || !gw.baseUrl)) return false;
    return true;
  }

  #isHostedCheckoutEnabled() {
    return this.#isCheckoutEnabled() && this.db.productConfig.paymentGateway?.provider === 'zetpay';
  }

  config() {
    return {
      trialEnabled: this.db.productConfig.trialEnabled,
      trialDays: this.db.productConfig.trialDays,
      renewalPolicy: this.db.productConfig.renewalPolicy || 'manual',
      selfServeEnabled: this.db.productConfig.selfServeEnabled !== false,
      paymentGateway: this.#publicGateway(),
    };
  }

  plans({ enabledOnly = false } = {}) {
    const list = this.db.productPlans.map(row => ({ renewalPolicy: 'manual', ...row }));
    return enabledOnly ? list.filter(row => row.enabled) : list;
  }

  #user(id) { return this.users().find(row => row.id === id) || null; }

  #computePlanExpiry(plan, startMs) {
    return plan.durationDays ? startMs + plan.durationDays * DAY_MS : addUtcMonths(startMs, plan.durationMonths);
  }

  current(userId) {
    const now = this.now();
    return this.db.productSubscriptions.filter(row => row.userId === userId && row.status === 'active' && row.expiresAt > now)
      .sort((a, b) => b.expiresAt - a.expiresAt)[0] || null;
  }

  history(userId) {
    return this.db.productSubscriptions.filter(row => row.userId === userId).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map(row => ({ ...row }));
  }

  contactReady(user) {
    return !!user?.contacts?.email?.verifiedAt && !!user?.contacts?.phone?.verifiedAt;
  }

  reconcileExpired(now = this.now()) {
    const timestamp = Number.isFinite(now) ? now : this.now();
    const expiredIds = [];
    const renewedIds = [];
    let changed = false;

    // Snapshot initial array so newly appended auto-renewals are not re-evaluated in the same pass.
    const existing = this.db.productSubscriptions.slice();
    for (const sub of existing) {
      if (!sub || sub.status !== 'active' || !Number.isFinite(sub.expiresAt) || sub.expiresAt > timestamp) continue;
      sub.status = 'expired';
      sub.expiredAt = sub.expiresAt;
      sub.updatedAt = timestamp;
      expiredIds.push(sub.id);
      changed = true;

      const user = this.#user(sub.userId);
      const plan = this.db.productPlans.find(row => row.id === sub.planId);
      const policy = plan?.renewalPolicy || this.db.productConfig.renewalPolicy || 'manual';
      const hasOtherActive = this.db.productSubscriptions.some(
        other => other.id !== sub.id && other.userId === sub.userId && other.status === 'active' && other.expiresAt > timestamp,
      );
      const effectivePrice = plan?.promotionalPriceMinor != null ? plan.promotionalPriceMinor : plan?.priceMinor;
      const isFreePlan = sub.kind === 'free' && !!plan && plan.enabled && Number.isSafeInteger(effectivePrice) && effectivePrice === 0 && /^[A-Z]{3}$/.test(plan.currency || '');

      if (policy === 'auto-free' && isFreePlan && user && !user.disabled && !hasOtherActive && !sub.cancelAtPeriodEnd) {
        const nextExpiry = this.#computePlanExpiry(plan, timestamp);
        const renewed = {
          id: 'sub_' + crypto.randomBytes(10).toString('base64url'),
          userId: sub.userId,
          kind: 'free',
          planId: plan.id,
          planName: plan.name,
          planPrice: 'Free',
          currency: plan.currency || null,
          status: 'active',
          startedAt: timestamp,
          expiresAt: nextExpiry,
          createdAt: timestamp,
          updatedAt: timestamp,
          createdBy: sub.userId,
          source: 'auto-free-renewal',
          renewedFrom: sub.id,
          paymentId: null,
        };
        sub.renewedTo = renewed.id;
        this.db.productSubscriptions.push(renewed);
        renewedIds.push(renewed.id);
        if (user) {
          this.notifications?.enqueueEvent(user, 'subscription.renewed', `subscription:${sub.id}:renewed`, {
            plan_name: renewed.planName,
            plan_price: 'Free',
            expiry_date: isoDate(renewed.expiresAt),
          }).catch(() => {});
        }
      } else if (user) {
        const event = sub.kind === 'trial' ? 'subscription.trial.expired' : 'subscription.expired';
        this.notifications?.enqueueEvent(user, event, `subscription:${sub.id}:expired`, {
          plan_name: sub.planName || '',
          plan_price: sub.planPrice || '',
          expiry_date: isoDate(sub.expiresAt),
          remaining_days: 0,
          transaction_id: sub.paymentId || '',
        }).catch(() => {});
      }
    }

    if (changed) this.saveDb();
    return { expiredCount: expiredIds.length, renewedCount: renewedIds.length, expiredIds, renewedIds };
  }

  summary(userId) {
    this.reconcileExpired();
    const user = this.#user(userId);
    const hadTrial = this.db.productSubscriptions.some(row => row.userId === userId && row.kind === 'trial');
    const current = this.current(userId);
    const now = this.now();
    return {
      config: this.config(),
      plans: this.plans({ enabledOnly: true }).filter(row => row.visible).map(({ id, name, description, durationDays, durationMonths, currency, priceMinor, promotionalPriceMinor, trialAvailable, renewalPolicy }) => ({ id, name, description, durationDays, durationMonths, currency, priceMinor, promotionalPriceMinor, trialAvailable, renewalPolicy })),
      current: current ? { ...current, remainingMs: Math.max(0, current.expiresAt - now), remainingDays: Math.ceil(Math.max(0, current.expiresAt - now) / DAY_MS) } : null,
      history: this.history(userId),
      contactVerified: { email: !!user?.contacts?.email?.verifiedAt, phone: !!user?.contacts?.phone?.verifiedAt },
      trialEligible: !!this.db.productConfig.trialEnabled && !hadTrial && this.contactReady(user) && !current,
      checkoutEnabled: this.#isCheckoutEnabled(),
      hostedCheckoutEnabled: this.#isHostedCheckoutEnabled(),
      selfServeEnabled: this.db.productConfig.selfServeEnabled !== false,
    };
  }

  setConfig({ trialEnabled, trialDays, renewalPolicy, paymentGateway, plans, selfServeEnabled } = {}) {
    if (trialEnabled !== undefined && typeof trialEnabled !== 'boolean') throw Object.assign(new Error('trialEnabled must be a boolean'), { status: 400, code: 'invalid-trial-setting' });
    if (trialDays !== undefined && (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 90)) throw Object.assign(new Error('trialDays must be between 1 and 90'), { status: 400, code: 'invalid-trial-days' });
    if (selfServeEnabled !== undefined && typeof selfServeEnabled !== 'boolean') throw Object.assign(new Error('selfServeEnabled must be a boolean'), { status: 400, code: 'invalid-self-serve-setting' });
    if (renewalPolicy !== undefined) this.db.productConfig.renewalPolicy = normalizePolicy(renewalPolicy, 'manual');
    if (plans !== undefined) this.db.productPlans = normalizePlans(plans);
    if (trialEnabled !== undefined) this.db.productConfig.trialEnabled = trialEnabled;
    if (trialDays !== undefined) this.db.productConfig.trialDays = trialDays;
    if (selfServeEnabled !== undefined) this.db.productConfig.selfServeEnabled = selfServeEnabled;
    if (paymentGateway !== undefined) {
      if (paymentGateway === null) {
        this.db.productConfig.paymentGateway = null;
      } else {
        const oldGateway = this.db.productConfig.paymentGateway;
        const gatewayInput = { ...paymentGateway };
        if (gatewayInput.provider === 'zetpay') {
          gatewayInput.mode = gatewayInput.mode || oldGateway?.mode || 'test';
          gatewayInput.baseUrls = {
            ...(oldGateway?.baseUrls || {}),
            ...(gatewayInput.baseUrls || {}),
          };
          if (gatewayInput.baseUrl) gatewayInput.baseUrls[gatewayInput.mode] = gatewayInput.baseUrl;
        }
        const normalized = normalizeGateway(gatewayInput);
        this.db.productConfig.paymentGateway = normalized;
        if (normalized?.provider) {
          const rawSecret = typeof paymentGateway.webhookSecret === 'string'
            ? paymentGateway.webhookSecret
            : (typeof paymentGateway.secret === 'string' ? paymentGateway.secret : null);
          let secretsDirty = false;
          if (rawSecret && rawSecret.trim()) {
            this.#secrets[normalized.provider] = rawSecret.trim().slice(0, 2048);
            secretsDirty = true;
          } else if (paymentGateway.clearWebhookSecret === true) {
            delete this.#secrets[normalized.provider];
            secretsDirty = true;
          }
          const rawApiKey = typeof paymentGateway.apiKey === 'string' ? paymentGateway.apiKey : null;
          const keySlot = normalized.provider === 'zetpay'
            ? this.#modeApiKeySlot(normalized.provider, normalized.mode)
            : this.#apiKeySlot(normalized.provider);
          if (rawApiKey && rawApiKey.trim()) {
            this.#secrets[keySlot] = rawApiKey.trim().slice(0, 2048);
            secretsDirty = true;
          } else if (paymentGateway.clearApiKey === true) {
            delete this.#secrets[keySlot];
            secretsDirty = true;
          }
          if (secretsDirty) this.#persistSecrets();
        }
      }
    }
    this.saveDb();
    return { config: this.config(), plans: this.plans() };
  }

  deletePlan(planId, now = this.now()) {
    this.reconcileExpired(now);
    const id = text(planId, 40).toLowerCase();
    const idx = this.db.productPlans.findIndex(row => row.id === id);
    if (idx < 0) throw Object.assign(new Error('plan not found'), { status: 404, code: 'missing-plan' });
    if (this.db.productPlans.length <= 1) {
      throw Object.assign(new Error('cannot delete the last remaining plan'), { status: 409, code: 'last-plan' });
    }
    const timestamp = Number.isFinite(now) ? now : this.now();
    const hasActive = this.db.productSubscriptions.some(row => row.planId === id && row.status === 'active' && row.expiresAt > timestamp);
    if (hasActive) {
      throw Object.assign(new Error('cannot delete a plan with active subscriptions; disable it instead'), { status: 409, code: 'plan-has-active-subscriptions' });
    }
    this.db.productPlans.splice(idx, 1);
    this.saveDb();
    return { deleted: true, planId: id, plans: this.plans() };
  }

  activateTrial(userId) {
    const user = this.#user(userId);
    if (!user) throw Object.assign(new Error('no such user'), { status: 404, code: 'missing-user' });
    if (!this.db.productConfig.trialEnabled) throw Object.assign(new Error('free trials are disabled'), { status: 409, code: 'trial-disabled' });
    if (!this.contactReady(user)) throw Object.assign(new Error('verify both email and mobile before starting the trial'), { status: 403, code: 'contacts-unverified' });
    if (this.db.productSubscriptions.some(row => row.userId === userId && row.kind === 'trial')) throw Object.assign(new Error('this account has already used its free trial'), { status: 409, code: 'trial-used' });
    if (this.current(userId)) throw Object.assign(new Error('an active subscription already exists'), { status: 409, code: 'subscription-active' });
    const startedAt = this.now();
    const days = this.db.productConfig.trialDays;
    const row = {
      id: 'sub_' + crypto.randomBytes(10).toString('base64url'), userId, kind: 'trial', planId: 'trial', planName: `${days}-day free trial`,
      planPrice: '', currency: null, status: 'active', startedAt, expiresAt: startedAt + days * DAY_MS,
      createdAt: startedAt, updatedAt: startedAt, createdBy: userId, source: 'server-trial', paymentId: null,
    };
    this.db.productSubscriptions.push(row);
    this.saveDb();
    this.notifications?.enqueueEvent(user, 'trial.activated', `subscription:${row.id}:activated`, {
      plan_name: row.planName, expiry_date: isoDate(row.expiresAt), remaining_days: days,
    }).catch(() => {});
    return { ...row };
  }

  activateFreePlan(userId, planId, now = this.now()) {
    const user = this.#user(userId);
    if (!user) throw Object.assign(new Error('no such user'), { status: 404, code: 'missing-user' });
    const id = text(planId, 40).toLowerCase();
    if (this.db.productConfig.selfServeEnabled === false) {
      throw Object.assign(new Error('Free self-service plan switching is disabled by the administrator.'), { status: 403, code: 'free-self-serve-disabled' });
    }
    const plan = this.db.productPlans.find(row => row.id === id && row.enabled && row.visible);
    if (!plan) throw Object.assign(new Error('selected plan is not available'), { status: 400, code: 'invalid-plan' });
    const effectivePrice = plan.promotionalPriceMinor != null ? plan.promotionalPriceMinor : plan.priceMinor;
    // A paid plan must never fall through to the free activation path. This guard
    // applies even when checkout is misconfigured or disabled; otherwise a
    // gateway outage turns a paid plan into a free subscription.
    // An unset price is not a free plan. Only an explicit zero price marks a
    // plan as free; missing legacy configuration must fail closed.
    if (effectivePrice === null || !Number.isSafeInteger(effectivePrice) || effectivePrice < 0 || !/^[A-Z]{3}$/.test(plan.currency || '')) {
      throw Object.assign(new Error('This plan has no configured price. Ask the administrator to configure it before activation.'), { status: 409, code: 'plan-not-priced' });
    }
    if (effectivePrice !== 0) {
      const checkoutReady = this.#isCheckoutEnabled();
      throw Object.assign(
        new Error(checkoutReady
          ? 'Selected plan requires completing payment checkout.'
          : 'This paid plan cannot be activated until online checkout is configured.'),
        { status: checkoutReady ? 402 : 503, code: checkoutReady ? 'paid-plan-requires-checkout' : 'payment-gateway-unconfigured' },
      );
    }
    const timestamp = Number.isFinite(now) ? now : this.now();
    for (const existing of this.db.productSubscriptions) {
      if (existing.userId === userId && existing.status === 'active' && existing.expiresAt > timestamp) {
        existing.status = 'superseded';
        existing.updatedAt = timestamp;
      }
    }
    const expiresAt = this.#computePlanExpiry(plan, timestamp);
    const record = {
      id: 'sub_' + crypto.randomBytes(10).toString('base64url'),
      userId,
      kind: 'free',
      planId: plan.id,
      planName: plan.name,
      planPrice: 'Free',
      currency: plan.currency || null,
      status: 'active',
      startedAt: timestamp,
      expiresAt,
      createdAt: timestamp,
      updatedAt: timestamp,
      createdBy: userId,
      source: 'self-serve-free',
      paymentId: null,
    };
    this.db.productSubscriptions.push(record);
    this.saveDb();
    return { ...record };
  }

  cancelByUser(userId, now = this.now()) {
    const timestamp = Number.isFinite(now) ? now : this.now();
    const row = this.db.productSubscriptions
      .filter(item => item.userId === userId && item.status === 'active' && item.expiresAt > timestamp)
      .sort((a, b) => b.expiresAt - a.expiresAt)[0] || null;
    if (!row) throw Object.assign(new Error('active subscription not found'), { status: 404, code: 'missing-subscription' });
    row.status = 'cancelled';
    row.updatedAt = timestamp;
    row.cancelledBy = userId;
    this.saveDb();
    return { ...row };
  }

  beginCheckout(userId, planId, gateway = undefined) {
    const user = this.#user(userId);
    if (!user) throw Object.assign(new Error('no such user'), { status: 404, code: 'missing-user' });
    const gw = this.db.productConfig.paymentGateway;
    if (!gw || !gw.provider || gw.enabled === false) {
      throw Object.assign(
        new Error('Online checkout is disabled because no GymOn payment gateway has been selected or configured.'),
        { status: 503, code: 'payment-gateway-unconfigured' },
      );
    }
    if (gateway !== undefined && gateway !== null && gateway !== '') {
      const requested = text(gateway, 40).toLowerCase();
      if (!GATEWAY_PROVIDERS.has(requested) || requested !== gw.provider) {
        throw Object.assign(new Error('Selected payment gateway is not enabled.'), { status: 400, code: 'invalid-payment-gateway' });
      }
    }
    const id = text(planId, 40).toLowerCase();
    const plan = this.db.productPlans.find(row => row.id === id && row.enabled && row.visible);
    if (!plan) throw Object.assign(new Error('selected plan is not available'), { status: 400, code: 'invalid-plan' });
    const amountMinor = plan.promotionalPriceMinor != null ? plan.promotionalPriceMinor : plan.priceMinor;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !plan.currency) {
      throw Object.assign(new Error('selected plan does not have a valid paid price and currency'), { status: 400, code: 'plan-not-priced' });
    }
    if (gw.provider === 'zetpay') {
      if (plan.currency !== 'INR') throw Object.assign(new Error('ZETpay UPI checkout requires an INR plan.'), { status: 400, code: 'unsupported-payment-currency' });
      if (amountMinor < 100 || amountMinor > 500000) throw Object.assign(new Error('ZETpay accepts payment amounts from ₹1 to ₹5,000.'), { status: 400, code: 'zetpay-amount-out-of-range' });
    }
    const now = this.now();
    const payment = {
      id: 'pay_' + crypto.randomBytes(10).toString('base64url'),
      userId,
      planId: plan.id,
      planName: plan.name,
      amountMinor,
      currency: plan.currency,
      method: gw.provider === 'manual' ? 'manual' : 'online',
      gateway: gw.provider,
      gatewayRef: null,
      status: 'pending',
      refundStatus: 'none',
      refundedMinor: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.db.productPayments.push(payment);
    this.saveDb();
    return { ...payment };
  }

  #activatePaidPayment(payment, gatewayRef, now) {
    if (payment.status === 'paid' || payment.status === 'refunded') {
      const existingSub = this.db.productSubscriptions.find(row => row.paymentId === payment.id) || null;
      return { handled: true, duplicate: true, payment: { ...payment }, subscription: existingSub ? { ...existingSub } : null };
    }
    if (payment.status === 'failed') {
      throw Object.assign(new Error('failed payment cannot be transitioned to paid'), { status: 409, code: 'invalid-payment-transition' });
    }
    const plan = this.db.productPlans.find(row => row.id === payment.planId);
    if (!plan) throw Object.assign(new Error('plan for payment no longer exists'), { status: 404, code: 'missing-plan' });

    payment.status = 'paid';
    payment.gatewayRef = gatewayRef || payment.gatewayRef;
    payment.paidAt = now;
    payment.updatedAt = now;

    for (const existing of this.db.productSubscriptions) {
      if (existing.userId === payment.userId && existing.status === 'active' && existing.expiresAt > now) {
        existing.status = 'superseded';
        existing.updatedAt = now;
      }
    }
    const expiresAt = this.#computePlanExpiry(plan, now);
    const sub = {
      id: 'sub_' + crypto.randomBytes(10).toString('base64url'),
      userId: payment.userId,
      kind: 'paid',
      planId: plan.id,
      planName: plan.name,
      planPrice: `${payment.currency} ${(payment.amountMinor / 100).toFixed(2)}`,
      currency: payment.currency,
      status: 'active',
      startedAt: now,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      createdBy: payment.userId,
      source: `gateway-${payment.gateway}`,
      paymentId: payment.id,
    };
    this.db.productSubscriptions.push(sub);
    this.saveDb();

    const user = this.#user(payment.userId);
    if (user) {
      this.notifications?.enqueueEvent(user, 'payment.confirmed', `payment:${payment.id}:confirmed`, {
        plan_name: sub.planName,
        plan_price: sub.planPrice,
        expiry_date: isoDate(sub.expiresAt),
        transaction_id: payment.id,
      }).catch(() => {});
    }
    return { handled: true, duplicate: false, payment: { ...payment }, subscription: { ...sub } };
  }

  #failPayment(payment, gatewayRef, reason, now) {
    if (payment.status === 'paid' || payment.status === 'refunded' || payment.status === 'failed') {
      return { handled: true, duplicate: true, payment: { ...payment }, subscription: null };
    }
    payment.status = 'failed';
    payment.gatewayRef = gatewayRef || payment.gatewayRef;
    payment.failureReason = text(reason || 'Payment failed', 200);
    payment.updatedAt = now;
    this.saveDb();
    const user = this.#user(payment.userId);
    if (user) {
      this.notifications?.enqueueEvent(user, 'payment.failed', `payment:${payment.id}:failed`, {
        plan_name: payment.planName,
        transaction_id: payment.id,
      }).catch(() => {});
    }
    return { handled: true, duplicate: false, payment: { ...payment }, subscription: null };
  }

  async #zetpayRequest(method, endpoint, { body } = {}) {
    const apiKey = this.#getApiKey('zetpay');
    if (!apiKey) {
      throw Object.assign(new Error('ZETpay API key is not configured.'), { status: 503, code: 'zetpay-api-key-missing' });
    }
    if (typeof this.fetch !== 'function') {
      throw Object.assign(new Error('HTTP client unavailable for payment gateway request.'), { status: 503, code: 'payment-gateway-unavailable' });
    }
    const gw = this.db.productConfig.paymentGateway;
    const rawBaseUrl = gw?.baseUrls?.[gw?.mode] || gw?.baseUrl;
    if (!rawBaseUrl) throw Object.assign(new Error(`ZETpay ${gw?.mode || 'test'} API base URL is not configured.`), { status: 503, code: 'zetpay-base-url-missing' });
    const baseUrl = normalizeGatewayBaseUrl(rawBaseUrl, 'zetpay');
    const url = `${baseUrl}${endpoint}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await this.fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          'X-ZetAPI-Key': apiKey,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const rawText = await res.text();
      let data = null;
      try { data = rawText ? JSON.parse(rawText) : {}; } catch { data = null; }
      if (!res.ok || (data && data.success === false)) {
        const msg = text(data?.message || data?.error || `ZETpay returned HTTP ${res.status}`, 200).replaceAll(apiKey, '***');
        throw Object.assign(new Error(msg || `ZETpay returned HTTP ${res.status}`), {
          status: res.status >= 400 && res.status < 500 ? 502 : 503,
          code: 'payment-gateway-error',
        });
      }
      if (!data || typeof data !== 'object') {
        throw Object.assign(new Error('ZETpay returned an unreadable response.'), { status: 502, code: 'payment-gateway-error' });
      }
      return data;
    } catch (error) {
      if (error?.status) throw error;
      const reason = text(error?.cause?.code || error?.cause?.message || error?.message || 'network failure', 160).replaceAll(apiKey, '***');
      throw Object.assign(new Error(`Could not reach ZETpay (${reason}).`), { status: 502, code: 'payment-gateway-unreachable' });
    } finally {
      clearTimeout(timer);
    }
  }

  async startCheckout(userId, planId, { gateway = undefined, origin = '', redirectUrl = '', useEmbedded = false } = {}) {
    const gw = this.db.productConfig.paymentGateway;
    if (gw?.provider === 'zetpay' && gw.enabled !== false && !this.#getApiKey('zetpay')) {
      throw Object.assign(new Error('ZETpay API key is not configured.'), { status: 503, code: 'zetpay-api-key-missing' });
    }
    const created = this.beginCheckout(userId, planId, gateway);
    if (created.gateway !== 'zetpay') {
      const row = this.db.productPayments.find(item => item.id === created.id);
      if (row && row.status === 'pending') {
        row.status = 'failed';
        row.failureReason = `${created.gateway} checkout is not implemented for this GymOn instance.`;
        row.updatedAt = this.now();
        this.saveDb();
      }
      throw Object.assign(new Error(`${created.gateway.toUpperCase()} checkout is not configured for hosted payments on this GymOn instance.`), { status: 503, code: 'payment-provider-unsupported' });
    }

    const row = this.db.productPayments.find(item => item.id === created.id);
    const user = this.#user(userId);
    let safeRedirectUrl = '';
    for (const candidate of [redirectUrl, origin]) {
      if (!candidate) continue;
      try {
        const parsed = new URL(String(candidate));
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          safeRedirectUrl = candidate === redirectUrl
            ? parsed.toString()
            : `${parsed.origin}/#/checkout/${encodeURIComponent(row.planId)}`;
          break;
        }
      } catch { /* ignore invalid redirect candidate */ }
    }

    const phoneDigits = String(user?.contacts?.phone?.number || '').replace(/\D/g, '').slice(-10);
    const payload = {
      amount: Number((row.amountMinor / 100).toFixed(2)),
      title: text(`GymOn ${row.planName} subscription`, 100),
      ...(/^[6-9]\d{9}$/.test(phoneDigits) ? { customer_mobile: phoneDigits } : {}),
      ...(useEmbedded === true ? { useEmbedded: true } : {}),
      ...(safeRedirectUrl ? { redirect_url: safeRedirectUrl } : {}),
    };

    try {
      const res = await this.#zetpayRequest('POST', '/api/developer/create-order', { body: payload });
      const info = res?.data && typeof res.data === 'object' ? res.data : res;
      const rawUrl = String(info?.payment_url || info?.paymentUrl || res?.payment_url || '').trim();
      let validUrl = null;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:') validUrl = parsed.toString();
      } catch { validUrl = null; }
      if (!validUrl) {
        throw Object.assign(new Error('ZETpay did not return a valid HTTPS payment_url.'), { status: 502, code: 'payment-gateway-error' });
      }
      const orderId = text(info?.order_id || info?.orderId || res?.order_id || row.id, 160) || row.id;
      row.gatewayRef = orderId;
      row.method = 'upi';
      row.paymentUrl = validUrl;
      row.updatedAt = this.now();
      this.saveDb();
      return { payment: { ...row }, paymentUrl: validUrl, orderId };
    } catch (error) {
      if (row && row.status === 'pending') {
        row.status = 'failed';
        row.failureReason = text(error?.message || 'Gateway checkout initialization failed', 200);
        row.updatedAt = this.now();
        this.saveDb();
      }
      throw error;
    }
  }

  async verifyCheckout({ userId = null, paymentId = '', orderId = '', allowAnyUser = false } = {}) {
    const pid = text(paymentId, 100);
    const oid = text(orderId, 160);
    if (!pid && !oid) {
      throw Object.assign(new Error('paymentId or orderId is required'), { status: 400, code: 'missing-payment-id' });
    }
    const payment = this.db.productPayments.find(row => {
      if (!allowAnyUser && row.userId !== userId) return false;
      return (pid && row.id === pid) || (oid && (row.gatewayRef === oid || row.id === oid));
    });
    if (!payment) throw Object.assign(new Error('payment record not found'), { status: 404, code: 'payment-not-found' });

    if (payment.status === 'paid' || payment.status === 'refunded') {
      const existingSub = this.db.productSubscriptions.find(row => row.paymentId === payment.id) || null;
      return { ok: true, verified: true, paid: true, duplicate: true, status: payment.status, payment: { ...payment }, subscription: existingSub ? { ...existingSub } : null };
    }
    if (payment.status === 'failed') {
      return { ok: true, verified: true, paid: false, status: 'failed', payment: { ...payment }, subscription: null };
    }
    if (payment.gateway !== 'zetpay') {
      return { ok: true, verified: false, paid: false, status: payment.status, payment: { ...payment }, subscription: null };
    }

    const lookupOrderId = payment.gatewayRef || payment.id;
    const res = await this.#zetpayRequest('GET', `/api/developer/order-status/${encodeURIComponent(lookupOrderId)}`);
    const info = res?.data && typeof res.data === 'object' ? res.data : res;
    const remoteStatus = text(info?.status ?? res?.status ?? '', 40).toLowerCase();
    const hasRemoteAmount = info?.amount !== undefined && info?.amount !== null && info?.amount !== '';
    if (info?.amount !== undefined && info?.amount !== null && info?.amount !== '') {
      const remoteMinor = majorAmountToMinor(info.amount);
      if (remoteMinor === null || remoteMinor !== payment.amountMinor) {
        throw Object.assign(new Error('gateway payment amount does not match pending transaction'), { status: 400, code: 'payment-mismatch' });
      }
    }
    const remoteCurrency = text(info?.currency || info?.currency_code || '', 3).toUpperCase();
    if (remoteStatus === 'success' && (!hasRemoteAmount || payment.currency !== 'INR')) {
      throw Object.assign(new Error('ZETpay success response must include the exact amount for an INR transaction.'), { status: 400, code: 'payment-mismatch' });
    }
    if (remoteCurrency && remoteCurrency !== payment.currency) {
      throw Object.assign(new Error('gateway payment currency does not match pending transaction'), { status: 400, code: 'payment-mismatch' });
    }
    const gatewayRef = text(info?.transaction_id || info?.utr || info?.gatewayRef || lookupOrderId, 160) || payment.gatewayRef;
    const now = this.now();

    if (remoteStatus === 'success') {
      const settled = this.#activatePaidPayment(payment, gatewayRef, now);
      return { ok: true, verified: true, paid: true, duplicate: settled.duplicate, status: 'paid', payment: settled.payment, subscription: settled.subscription };
    }
    if (remoteStatus === 'failed') {
      const failed = this.#failPayment(payment, gatewayRef, info?.message || res?.message || 'Payment failed', now);
      return { ok: true, verified: true, paid: false, status: 'failed', payment: failed.payment, subscription: null };
    }
    payment.updatedAt = now;
    this.saveDb();
    return { ok: true, verified: true, paid: false, status: remoteStatus || 'pending', payment: { ...payment }, subscription: null };
  }

  verifyWebhook({ provider, rawBody, signature, payload, secret } = {}) {
    const gw = text(provider || this.db.productConfig.paymentGateway?.provider || '', 40).toLowerCase();
    if (!GATEWAY_PROVIDERS.has(gw)) {
      throw Object.assign(new Error('unsupported payment provider'), { status: 400, code: 'invalid-payment-gateway' });
    }
    const signingSecret = typeof secret === 'string' && secret ? secret : this.#getWebhookSecret(gw);
    if (!signingSecret) {
      throw Object.assign(new Error('webhook signing secret is not configured'), { status: 503, code: 'webhook-secret-missing' });
    }
    const raw = (typeof rawBody === 'string' || Buffer.isBuffer(rawBody))
      ? rawBody
      : (typeof payload === 'string' ? payload : (payload && typeof payload === 'object' ? JSON.stringify(payload) : ''));
    if (!raw || (typeof raw === 'string' ? raw.length === 0 : raw.length === 0)) {
      throw Object.assign(new Error('webhook body is required'), { status: 400, code: 'empty-webhook-body' });
    }
    if (!verifyWebhookHmac({ provider: gw, rawBody: raw, signature, secret: signingSecret })) {
      throw Object.assign(new Error('invalid webhook signature'), { status: 401, code: 'invalid-webhook-signature' });
    }

    let evt;
    try {
      evt = (payload && typeof payload === 'object' && !Buffer.isBuffer(payload)) ? payload : JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw);
    } catch {
      throw Object.assign(new Error('invalid webhook JSON payload'), { status: 400, code: 'invalid-webhook-payload' });
    }
    if (!evt || typeof evt !== 'object') {
      throw Object.assign(new Error('invalid webhook payload'), { status: 400, code: 'invalid-webhook-payload' });
    }

    const eventType = text(evt.type || evt.event || evt.status || '', 80).toLowerCase();
    const isPaid = ['payment.succeeded', 'payment.paid', 'payment.confirmed', 'checkout.session.completed', 'payment_intent.succeeded', 'charge.succeeded', 'payment.captured', 'order.paid', 'paid', 'succeeded'].includes(eventType)
      || ['paid', 'succeeded'].includes(text(evt.status, 40).toLowerCase());
    const isFailed = ['payment.failed', 'payment_intent.payment_failed', 'checkout.session.expired', 'charge.failed', 'failed'].includes(eventType)
      || text(evt.status, 40).toLowerCase() === 'failed';
    if (!isPaid && !isFailed) return { handled: false, ignored: true, eventType };

    const gatewayRef = text(
      evt.gatewayRef || evt.data?.object?.payment_intent || evt.data?.object?.id || evt.payload?.payment?.entity?.id || evt.order_id || evt.id || '',
      160,
    ) || null;
    const paymentId = text(
      evt.paymentId || evt.data?.object?.metadata?.paymentId || evt.data?.object?.client_reference_id
      || evt.payload?.payment?.entity?.notes?.paymentId || evt.payload?.order?.entity?.notes?.paymentId
      || evt.metadata?.paymentId || evt.notes?.paymentId || evt.order_id || '',
      100,
    );

    const payment = this.db.productPayments.find(row => (paymentId && row.id === paymentId) || (gatewayRef && row.gatewayRef === gatewayRef));
    if (!payment) throw Object.assign(new Error('payment record not found'), { status: 404, code: 'payment-not-found' });

    const claimedAmount = evt.amountMinor ?? evt.data?.object?.amount_total ?? evt.payload?.payment?.entity?.amount;
    if (claimedAmount !== undefined && claimedAmount !== null && Number(claimedAmount) !== payment.amountMinor) {
      throw Object.assign(new Error('webhook payment amount does not match pending transaction'), { status: 400, code: 'payment-mismatch' });
    }
    const claimedCurrency = evt.currency ?? evt.data?.object?.currency ?? evt.payload?.payment?.entity?.currency;
    if (gw === 'zetpay' && isPaid && (claimedAmount === undefined || claimedAmount === null || !claimedCurrency)) {
      throw Object.assign(new Error('ZETpay paid webhook must include the verified amount and currency.'), { status: 400, code: 'payment-mismatch' });
    }
    if (claimedCurrency && String(claimedCurrency).toUpperCase() !== payment.currency) {
      throw Object.assign(new Error('webhook payment currency does not match pending transaction'), { status: 400, code: 'payment-mismatch' });
    }

    const now = this.now();
    return isPaid
      ? this.#activatePaidPayment(payment, gatewayRef, now)
      : this.#failPayment(payment, gatewayRef, evt.reason || evt.error || 'Payment failed', now);
  }

  recordManualPayment({ userId, planId, amountMinor, currency, method = 'manual', reference = '', adminId = null, reason = '' } = {}) {
    const user = this.#user(userId);
    if (!user) throw Object.assign(new Error('no such user'), { status: 404, code: 'missing-user' });
    const id = text(planId, 40).toLowerCase();
    const plan = this.db.productPlans.find(row => row.id === id);
    if (!plan) throw Object.assign(new Error('selected plan was not found'), { status: 400, code: 'invalid-plan' });
    const amount = Number(amountMinor);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000) {
      throw Object.assign(new Error('amountMinor must be a positive integer number of minor currency units'), { status: 400, code: 'invalid-amount' });
    }
    const curr = text(currency || plan.currency || '', 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(curr)) {
      throw Object.assign(new Error('currency must be a 3-letter ISO currency code'), { status: 400, code: 'invalid-currency' });
    }
    const cleanMethod = text(method || 'manual', 40).toLowerCase() || 'manual';
    const cleanRef = text(reference, 120) || null;
    const cleanAdmin = text(adminId, 80) || null;
    const cleanReason = text(reason, 240);
    const now = this.now();

    const payment = {
      id: 'pay_' + crypto.randomBytes(10).toString('base64url'),
      userId,
      planId: plan.id,
      planName: plan.name,
      amountMinor: amount,
      currency: curr,
      method: cleanMethod,
      gateway: 'manual',
      gatewayRef: cleanRef,
      reference: cleanRef,
      status: 'paid',
      refundStatus: 'none',
      refundedMinor: 0,
      adminId: cleanAdmin,
      reason: cleanReason,
      createdAt: now,
      paidAt: now,
      updatedAt: now,
    };

    for (const existing of this.db.productSubscriptions) {
      if (existing.userId === userId && existing.status === 'active' && existing.expiresAt > now) {
        existing.status = 'superseded';
        existing.updatedAt = now;
      }
    }
    const expiresAt = this.#computePlanExpiry(plan, now);
    const sub = {
      id: 'sub_' + crypto.randomBytes(10).toString('base64url'),
      userId,
      kind: 'paid',
      planId: plan.id,
      planName: plan.name,
      planPrice: `${curr} ${(amount / 100).toFixed(2)}`,
      currency: curr,
      status: 'active',
      startedAt: now,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      createdBy: cleanAdmin || userId,
      source: 'manual-payment',
      paymentId: payment.id,
      ...(cleanReason ? { adminReason: cleanReason } : {}),
    };

    this.db.productPayments.push(payment);
    this.db.productSubscriptions.push(sub);
    this.saveDb();
    this.notifications?.enqueueEvent(user, 'payment.confirmed', `payment:${payment.id}:confirmed`, {
      plan_name: sub.planName,
      plan_price: sub.planPrice,
      expiry_date: isoDate(sub.expiresAt),
      transaction_id: payment.id,
    }).catch(() => {});

    return { payment: { ...payment }, subscription: { ...sub } };
  }

  refundPayment({ paymentId, amountMinor, reason, adminId } = {}) {
    const payment = this.db.productPayments.find(row => row.id === text(paymentId, 100));
    if (!payment) throw Object.assign(new Error('payment not found'), { status: 404, code: 'payment-not-found' });
    const status = String(payment.status || '').toLowerCase();
    if (payment.refundStatus === 'full' || status === 'refunded') {
      throw Object.assign(new Error('payment has already been fully refunded'), { status: 409, code: 'already-refunded' });
    }
    if (!PAID_STATUSES.has(status)) {
      throw Object.assign(new Error('only paid transactions can be refunded'), { status: 409, code: 'payment-not-paid' });
    }
    const alreadyRefunded = Number.isSafeInteger(payment.refundedMinor) ? payment.refundedMinor : 0;
    const remaining = payment.amountMinor - alreadyRefunded;
    if (remaining <= 0) throw Object.assign(new Error('payment has already been fully refunded'), { status: 409, code: 'already-refunded' });

    const refundAmount = amountMinor === undefined || amountMinor === null ? remaining : Number(amountMinor);
    if (!Number.isSafeInteger(refundAmount) || refundAmount <= 0 || refundAmount > remaining) {
      throw Object.assign(new Error('refund amount must be between 1 and the remaining refundable amount'), { status: 400, code: 'invalid-refund-amount' });
    }
    const cleanReason = text(reason, 240);
    if (!cleanReason) throw Object.assign(new Error('refund reason is required'), { status: 400, code: 'reason-required' });

    const now = this.now();
    const cleanAdmin = text(adminId, 80) || null;
    payment.refundedMinor = alreadyRefunded + refundAmount;
    payment.refundStatus = payment.refundedMinor >= payment.amountMinor ? 'full' : 'partial';
    if (payment.refundStatus === 'full') {
      payment.status = 'refunded';
      for (const sub of this.db.productSubscriptions) {
        if (sub.paymentId === payment.id && sub.status === 'active') {
          sub.status = 'cancelled';
          sub.updatedAt = now;
          sub.adminCancellation = { reason: `Refund: ${cleanReason}`, adminId: cleanAdmin, at: now };
        }
      }
    }
    payment.refundedAt = now;
    payment.refundedBy = cleanAdmin;
    payment.refundReason = cleanReason;
    if (!Array.isArray(payment.refunds)) payment.refunds = [];
    payment.refunds.push({ amountMinor: refundAmount, reason: cleanReason, by: cleanAdmin, at: now });
    payment.updatedAt = now;
    this.saveDb();
    return { ...payment };
  }

  grantManual({ userId, planId, days, reason, adminId }) {
    const user = this.#user(userId);
    if (!user) throw Object.assign(new Error('no such user'), { status: 404, code: 'missing-user' });
    const plan = this.db.productPlans.find(row => row.id === planId);
    const customDays = Number.isInteger(days) && days >= 1 && days <= 3660 ? days : 0;
    if (!plan && !customDays) throw Object.assign(new Error('select a plan or a valid manual duration'), { status: 400, code: 'invalid-plan' });
    const current = this.current(userId);
    if (current) current.status = 'superseded';
    const now = this.now();
    const durationDays = customDays || plan.durationDays || 0;
    const expiresAt = durationDays ? now + durationDays * DAY_MS : addUtcMonths(now, plan.durationMonths);
    const record = {
      id: 'sub_' + crypto.randomBytes(10).toString('base64url'), userId,
      kind: 'manual', planId: plan?.id || 'manual', planName: plan?.name || `Manual ${durationDays}-day access`,
      planPrice: '', currency: plan?.currency || null, status: 'active', startedAt: now, expiresAt,
      createdAt: now, updatedAt: now, createdBy: adminId, source: 'admin-manual-grant', paymentId: null,
      adminReason: text(reason, 240),
    };
    this.db.productSubscriptions.push(record);
    this.saveDb();
    // Manual grants are audited, not treated as a paid checkout.
    return { ...record };
  }

  extend({ subscriptionId, days, reason, adminId }) {
    if (!Number.isInteger(days) || days < 1 || days > 3660) throw Object.assign(new Error('extension must be 1–3660 days'), { status: 400, code: 'invalid-extension' });
    const row = this.db.productSubscriptions.find(item => item.id === subscriptionId && item.status === 'active');
    if (!row) throw Object.assign(new Error('active subscription not found'), { status: 404, code: 'missing-subscription' });
    const now = this.now();
    row.expiresAt = Math.max(row.expiresAt, now) + days * DAY_MS;
    row.updatedAt = now;
    row.adminExtension = { days, reason: text(reason, 240), adminId, at: now };
    this.saveDb();
    return { ...row };
  }

  cancel({ subscriptionId, reason, adminId }) {
    const row = this.db.productSubscriptions.find(item => item.id === subscriptionId && item.status === 'active');
    if (!row) throw Object.assign(new Error('active subscription not found'), { status: 404, code: 'missing-subscription' });
    row.status = 'cancelled';
    row.updatedAt = this.now();
    row.adminCancellation = { reason: text(reason, 240), adminId, at: row.updatedAt };
    this.saveDb();
    return { ...row };
  }

  listPayments({ status = '', q = '', from = null, to = null, method = '' } = {}) {
    const cleanStatus = text(status, 30).toLowerCase();
    const cleanMethod = text(method, 40).toLowerCase();
    const query = text(q, 100).toLowerCase();
    const lo = parseRangeTs(from);
    const hi = parseRangeTs(to);
    const users = query ? new Map(this.users().map(u => [u.id, u.name || ''])) : null;

    const filtered = this.db.productPayments.filter(row => {
      const rowStatus = String(row.status || '').toLowerCase();
      if (cleanStatus) {
        if (cleanStatus === 'paid') {
          if (!PAID_STATUSES.has(rowStatus)) return false;
        } else if (cleanStatus === 'refunded') {
          if (rowStatus !== 'refunded' && !(Number.isSafeInteger(row.refundedMinor) && row.refundedMinor > 0)) return false;
        } else if (rowStatus !== cleanStatus) {
          return false;
        }
      }
      if (cleanMethod && String(row.method || '').toLowerCase() !== cleanMethod) return false;
      const ts = row.createdAt || row.paidAt || 0;
      if (lo !== null && ts < lo) return false;
      if (hi !== null && ts > hi) return false;
      if (query) {
        const hay = [
          row.id, row.userId, users?.get(row.userId) || '', row.planId, row.planName,
          row.gateway, row.gatewayRef, row.reference, row.method,
        ].join(' ').toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return filtered
      .slice(-500)
      .reverse()
      .sort((a, b) => (b.createdAt || b.paidAt || 0) - (a.createdAt || a.paidAt || 0))
      .map(row => ({ ...row }));
  }

  paymentReconciliation({ from = null, to = null } = {}) {
    const now = this.now();
    const weekAgo = now - 7 * DAY_MS;
    const monthAgo = now - 30 * DAY_MS;
    const lo = parseRangeTs(from);
    const hi = parseRangeTs(to);

    const makeBucket = (extra = {}) => ({
      ...extra,
      totalRevenueMinor: 0,
      monthlyRevenueMinor: 0,
      weeklyRevenueMinor: 0,
      refundedMinor: 0,
      netRevenueMinor: 0,
      paidCount: 0,
      pendingCount: 0,
      failedCount: 0,
      refundedCount: 0,
    });

    const totals = makeBucket();
    const byCurrency = {};

    for (const row of this.db.productPayments) {
      const ts = Number.isFinite(row.paidAt) ? row.paidAt : (Number.isFinite(row.createdAt) ? row.createdAt : 0);
      if (lo !== null && ts < lo) continue;
      if (hi !== null && ts > hi) continue;

      const curr = text(row.currency || 'UNKNOWN', 10).toUpperCase() || 'UNKNOWN';
      if (!byCurrency[curr]) byCurrency[curr] = makeBucket({ currency: curr });
      const bucket = byCurrency[curr];

      const status = String(row.status || '').toLowerCase();
      const amount = Number.isSafeInteger(row.amountMinor) ? row.amountMinor : 0;
      const refunded = Number.isSafeInteger(row.refundedMinor) ? row.refundedMinor : 0;
      const wasPaid = PAID_STATUSES.has(status) || status === 'refunded';

      if (PAID_STATUSES.has(status)) {
        totals.paidCount += 1;
        bucket.paidCount += 1;
      } else if (status === 'pending') {
        totals.pendingCount += 1;
        bucket.pendingCount += 1;
      } else if (status === 'failed') {
        totals.failedCount += 1;
        bucket.failedCount += 1;
      }

      if (status === 'refunded' || refunded > 0) {
        totals.refundedCount += 1;
        bucket.refundedCount += 1;
      }

      if (wasPaid) {
        const net = Math.max(0, amount - refunded);
        totals.totalRevenueMinor += amount;
        totals.refundedMinor += refunded;
        totals.netRevenueMinor += net;
        bucket.totalRevenueMinor += amount;
        bucket.refundedMinor += refunded;
        bucket.netRevenueMinor += net;
        if (ts >= monthAgo && ts <= now) {
          totals.monthlyRevenueMinor += net;
          bucket.monthlyRevenueMinor += net;
        }
        if (ts >= weekAgo && ts <= now) {
          totals.weeklyRevenueMinor += net;
          bucket.weeklyRevenueMinor += net;
        }
      }
    }

    return { ...totals, byCurrency };
  }

  adminSnapshot() {
    this.reconcileExpired();
    const users = new Map(this.users().map(row => [row.id, row]));
    const now = this.now();
    const subscriptions = this.db.productSubscriptions;
    const active = subscriptions.filter(row => row.status === 'active' && row.expiresAt > now);
    const payments = this.db.productPayments;
    const gw = this.#publicGateway();
    return {
      config: this.config(),
      plans: this.plans(),
      stats: {
        totalSubscribers: new Set(subscriptions.filter(row => row.kind !== 'trial').map(row => row.userId)).size,
        activeSubscriptions: active.filter(row => row.kind !== 'trial').length,
        expiredSubscriptions: subscriptions.filter(row => row.kind !== 'trial' && (row.status === 'expired' || (row.status === 'active' && row.expiresAt <= now))).length,
        activeTrials: active.filter(row => row.kind === 'trial').length,
        expiredTrials: subscriptions.filter(row => row.kind === 'trial' && (row.status === 'expired' || (row.status === 'active' && row.expiresAt <= now))).length,
        upcomingExpirations: active.filter(row => row.expiresAt - now <= 7 * DAY_MS).length,
        revenueMinor: payments
          .filter(row => PAID_STATUSES.has(String(row.status).toLowerCase()) || String(row.status).toLowerCase() === 'refunded')
          .reduce((sum, row) => {
            const amt = Number.isSafeInteger(row.amountMinor) ? row.amountMinor : 0;
            const ref = Number.isSafeInteger(row.refundedMinor) ? row.refundedMinor : 0;
            return sum + Math.max(0, amt - ref);
          }, 0),
      },
      reconciliation: this.paymentReconciliation(),
      subscriptions: subscriptions.slice(-2000).sort((a, b) => b.createdAt - a.createdAt).map(row => ({
        ...row, userName: users.get(row.userId)?.name || '(deleted user)',
        contactsVerified: this.contactReady(users.get(row.userId)),
      })),
      payments: this.listPayments(),
      paymentGateway: gw
        ? {
          enabled: gw.enabled,
          provider: gw.provider,
          mode: gw.mode,
          publicKey: gw.publicKey,
          ...(gw.baseUrl ? { baseUrl: gw.baseUrl } : {}),
          hasWebhookSecret: gw.hasWebhookSecret,
          hasApiKey: gw.hasApiKey,
          reason: gw.enabled ? (gw.reason || null) : 'Selected GymOn payment gateway is disabled.',
        }
        : { enabled: false, provider: null, mode: 'test', publicKey: '', hasWebhookSecret: false, hasApiKey: false, reason: 'No GymOn payment gateway has been selected or configured.' },
    };
  }
}

export const utcDate = isoDate;
