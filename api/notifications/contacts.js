import crypto from 'node:crypto';
import { normalizeEmail } from '../password.js';
import { normalizePhone, SmsGatewayService } from './providers.js';
import { ProviderError } from './errors.js';
import { NotificationTemplateService } from './template-service.js';

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_SENDS_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;
const HOUR_MS = 3600000;
const safe = (value, max = 300) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const timingMatches = (a, b) => {
  const x = Buffer.from(String(a || ''), 'hex'), y = Buffer.from(String(b || ''), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

export class ContactVerificationService {
  constructor({ db, saveDb, secret, config, deliveryLogger, notifications = null, subscriptions = null, now = Date.now, fetchImpl = globalThis.fetch }) {
    this.db = db;
    this.saveDb = saveDb;
    this.secret = String(secret);
    this.config = config;
    this.deliveryLogger = deliveryLogger;
    this.notifications = notifications;
    this.subscriptions = subscriptions;
    this.templates = new NotificationTemplateService(config);
    this.now = now;
    this.fetch = fetchImpl;
  }

  #codeHash(userId, channel, code) {
    return crypto.createHmac('sha256', this.secret).update(`gymon-contact:${userId}:${channel}:${code}`).digest('hex');
  }

  #phoneE164(raw) {
    const value = normalizePhone(raw);
    if (!value || !value.startsWith('+') || !/^\+[1-9]\d{9,14}$/.test(value)) return null;
    return value;
  }

  #canonicalPhone(raw) {
    if (typeof raw !== 'string') return null;
    const compact = raw.trim().slice(0, 80).replace(/[\s().-]/g, '');
    if (!compact) return null;
    if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact;
    if (/^\d{7,15}$/.test(compact)) return compact;
    return null;
  }

  #phoneMatchKey(canonical) {
    return canonical ? canonical.replace(/^\+/, '') : null;
  }

  #ensure(user) {
    if (!user.contacts || typeof user.contacts !== 'object') user.contacts = {};
    if (!user.notificationPreferences || typeof user.notificationPreferences !== 'object') {
      user.notificationPreferences = { transactional: { sms: false, whatsapp: false, email: false }, marketing: false };
    }
    if (!user.notificationPreferences.transactional || typeof user.notificationPreferences.transactional !== 'object') {
      user.notificationPreferences.transactional = { sms: false, whatsapp: false, email: false };
    }
    return user;
  }

  #taken(channel, value, except) {
    const norm = channel === 'email' ? normalizeEmail(value) : this.#phoneMatchKey(this.#canonicalPhone(value));
    if (!norm) return false;
    const now = this.now();
    return this.db.users.some(user => {
      if (user.id === except) return false;
      const row = user.contacts?.[channel] || {};
      const stored = channel === 'email' ? normalizeEmail(row.address) : this.#phoneMatchKey(this.#canonicalPhone(row.number));
      const signInEmail = channel === 'email' ? normalizeEmail(user.email) : null;
      const challengeActive = Number.isFinite(row.challenge?.expiresAt) && row.challenge.expiresAt > now;
      const challengeValue = channel === 'phone'
        ? (row.challenge?.number || (!row.verifiedAt ? row.number : null))
        : (row.challenge?.address || (!row.verifiedAt ? row.address : null));
      const pending = challengeActive && (channel === 'email' ? normalizeEmail(challengeValue) : this.#phoneMatchKey(this.#canonicalPhone(challengeValue)));
      // A verified contact stays reserved permanently; an unverified challenge reserves only
      // its destination, and only until its OTP expires. Old unverified values are not permanent
      // reservations after a failed or expired verification attempt.
      return (!!row.verifiedAt && stored === norm) || (pending && pending === norm) || (signInEmail && signInEmail === norm);
    });
  }

  view(user) {
    this.#ensure(user);
    const email = user.contacts.email || {};
    const phone = user.contacts.phone || {};
    const emailAddress = safe(email.address, 254);
    const phoneNumber = safe(phone.number, 32);
    const verificationTemplate = this.templates.get('contact.phone_verification', 'sms');
    const verificationTemplateReady = typeof verificationTemplate === 'string' && /{{\s*transaction_id\s*}}/.test(verificationTemplate);
    return {
      contacts: {
        email: {
          address: emailAddress,
          verifiedAt: Number.isFinite(email.verifiedAt) ? email.verifiedAt : null,
          savedAt: Number.isFinite(email.savedAt) ? email.savedAt : null,
          source: email.source || null,
          pending: !!email.challenge,
        },
        phone: {
          number: phoneNumber,
          verifiedAt: Number.isFinite(phone.verifiedAt) ? phone.verifiedAt : null,
          savedAt: Number.isFinite(phone.savedAt) ? phone.savedAt : null,
          source: phone.source || null,
          pending: Number.isFinite(phone.challenge?.expiresAt) && phone.challenge.expiresAt > this.now(),
          pendingNumber: safe(phone.challenge?.number || (phone.challenge && !phone.verifiedAt ? phone.number : ''), 32) || null,
        },
      },
      missingContacts: !(emailAddress && phoneNumber),
      selfServeContactSave: true,
      preferences: {
        transactional: Object.fromEntries(['sms', 'whatsapp', 'email'].map(channel => [channel, user.notificationPreferences.transactional[channel] === true])),
        marketing: user.notificationPreferences.marketing === true,
      },
      deliveryAvailability: {
        sms: !!this.config.state.providers.sms.enabled && !!this.config.getSecret('sms')
          && this.config.state.events?.['contact.phone_verification']?.sms === true
          && verificationTemplateReady,
        email: false,
        emailReason: 'IndiaMail API documentation could not be verified; email verification delivery is disabled.',
      },
    };
  }

  saveContacts(user, { email, phone } = {}) {
    this.#ensure(user);
    const hasEmail = email !== undefined;
    const hasPhone = phone !== undefined;
    if (!hasEmail && !hasPhone) {
      throw new ProviderError('Provide an email address or phone number.', { status: 400, code: 'missing-contacts' });
    }
    let normalizedEmail = null;
    if (hasEmail) {
      normalizedEmail = normalizeEmail(email);
      if (!normalizedEmail) throw new ProviderError('Enter a valid email address.', { status: 400, code: 'invalid-email' });
      if (this.#taken('email', normalizedEmail, user.id)) {
        throw new ProviderError('This email address is already linked to another GymOn account.', { status: 409, code: 'contact-taken' });
      }
    }
    let normalizedPhone = null;
    if (hasPhone) {
      normalizedPhone = this.#canonicalPhone(phone);
      if (!normalizedPhone) throw new ProviderError('Enter a valid phone number (7–15 digits or E.164 format).', { status: 400, code: 'invalid-phone' });
      if (this.#taken('phone', normalizedPhone, user.id)) {
        throw new ProviderError('This phone number is already linked to another GymOn account.', { status: 409, code: 'contact-taken' });
      }
    }
    const now = this.now();
    if (normalizedEmail) {
      const prev = user.contacts.email || {};
      const same = normalizeEmail(prev.address) === normalizedEmail && Number.isFinite(prev.verifiedAt);
      user.contacts.email = {
        address: normalizedEmail,
        verifiedAt: same ? prev.verifiedAt : now,
        savedAt: now,
        source: 'self-attested',
      };
    }
    if (normalizedPhone) {
      const prev = user.contacts.phone || {};
      const prevCanon = this.#canonicalPhone(prev.number);
      const same = this.#phoneMatchKey(prevCanon) === this.#phoneMatchKey(normalizedPhone) && Number.isFinite(prev.verifiedAt);
      user.contacts.phone = {
        number: normalizedPhone,
        verifiedAt: same ? prev.verifiedAt : now,
        savedAt: now,
        source: 'self-attested',
      };
    }
    this.saveDb();
    return this.view(user);
  }

  async begin(user, channel, rawValue) {
    this.#ensure(user);
    if (channel === 'email') throw new ProviderError('IndiaMail email verification is unavailable until its actual API documentation can be verified.', { status: 503, code: 'documentation-unavailable' });
    if (channel !== 'phone') throw new ProviderError('Unsupported contact channel.', { status: 400, code: 'invalid-channel' });
    if (this.config.state.events?.['contact.phone_verification']?.sms !== true) throw new ProviderError('SMS contact verification is disabled by the GymOn administrator.', { status: 503, code: 'verification-disabled' });
    const verificationTemplate = this.templates.get('contact.phone_verification', 'sms');
    if (!verificationTemplate) throw new ProviderError('The SMS contact verification template is disabled.', { status: 503, code: 'verification-template-disabled' });
    if (!/{{\s*transaction_id\s*}}/.test(verificationTemplate)) throw new ProviderError('The SMS contact verification template must include the verification code variable.', { status: 503, code: 'verification-template-invalid' });
    const value = this.#phoneE164(rawValue);
    if (!value) throw new ProviderError('Use an international mobile number in E.164 form, such as +919876543210.', { status: 400, code: 'invalid-phone' });
    if (this.#taken('phone', value, user.id)) throw new ProviderError('This phone number is already linked to another GymOn account.', { status: 409, code: 'contact-taken' });
    if (!this.config.state.providers.sms.enabled || !this.config.getSecret('sms')) throw new ProviderError('SMS verification is unavailable until the SMS Gateway is configured and enabled.', { status: 503, code: 'sms-unavailable' });
    const now = this.now();
    const current = user.contacts.phone || {};
    const recent = Array.isArray(current.sentAt) ? current.sentAt.filter(at => now - at < HOUR_MS) : [];
    if (recent.length >= MAX_SENDS_HOUR) throw new ProviderError('Too many verification messages; try again later.', { status: 429, code: 'rate-limited' });
    if (current.lastSentAt && now - current.lastSentAt < RESEND_MS) throw new ProviderError('Wait before requesting another verification code.', { status: 429, code: 'resend-wait' });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const challenge = { hash: this.#codeHash(user.id, 'phone', code), number: value, expiresAt: now + OTP_TTL_MS, attempts: 0, createdAt: now };
    // Keep an already verified number active while the replacement is pending. The challenge
    // owns the destination until its OTP succeeds; an unverified number is written only on success.
    user.contacts.phone = { ...current, challenge, lastSentAt: now, sentAt: [...recent, now] };
    this.saveDb();
    const provider = this.config.state.providers.sms;
    const service = new SmsGatewayService({ apiKey: this.config.getSecret('sms'), fetchImpl: this.fetch });
    const delivery = this.deliveryLogger.begin({ id: 'otp', dedupeKey: `contact-phone:${user.id}:${now}`, event: 'contact.phone_verification', channel: 'sms', userId: user.id, variables: {} }, {
      userId: user.id, userName: user.name, event: 'contact.phone_verification', channel: 'sms', recipient: value,
      templateId: 'contact.phone_verification', provider: 'sms',
    });
    try {
      const message = this.templates.render('contact.phone_verification', 'sms', {
        user_name: safe(user.name, 80), transaction_id: code,
      });
      if (!message || !message.includes(code)) throw new ProviderError('The SMS contact verification template must include the verification code variable.', { status: 503, code: 'verification-template-invalid' });
      const result = await service.sendSms({
        phoneNumber: value, message,
        simSlot: provider.simSlot, priority: 'HIGH',
      });
      this.deliveryLogger.updateDelivery(delivery.id, {
        status: result.status || 'accepted', providerMessageId: result.requestId,
        providerStatus: result.deliveryReceipt || result.providerStatus, deliveredAt: result.status === 'delivered' ? now : null,
      });
      this.config.updateProviderState('sms', { lastSuccessAt: now, lastError: null, status: 'connected' });
      return { sent: true, expiresAt: challenge.expiresAt, status: result.status, requestId: result.requestId };
    } catch (error) {
      this.deliveryLogger.updateDelivery(delivery.id, { status: error.outcomeUnknown ? 'unknown' : 'failed', error: error.message, providerStatus: error.code });
      this.config.updateProviderState('sms', { lastError: error.message, status: 'disconnected' });
      if (!error.outcomeUnknown) {
        delete user.contacts.phone.challenge;
        this.saveDb();
      }
      throw error;
    }
  }

  verify(user, channel, rawCode) {
    this.#ensure(user);
    if (!['phone', 'email'].includes(channel)) throw new ProviderError('Unsupported contact channel.', { status: 400, code: 'invalid-channel' });
    const row = user.contacts[channel];
    const code = safe(rawCode, 12);
    if (!row?.challenge || !/^\d{6}$/.test(code)) throw new ProviderError('Verification code is invalid or expired.', { status: 400, code: 'invalid-code' });
    const challenge = row.challenge;
    const phoneToVerify = channel === 'phone'
      ? this.#phoneE164(challenge.number || (!row.verifiedAt ? row.number : null))
      : null;
    if (channel === 'phone' && !phoneToVerify) throw new ProviderError('Verification code is invalid or expired.', { status: 400, code: 'invalid-code' });
    const now = this.now();
    if (challenge.expiresAt <= now || challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
      delete row.challenge;
      this.saveDb();
      throw new ProviderError('Verification code is invalid or expired.', { status: 400, code: 'invalid-code' });
    }
    const hash = this.#codeHash(user.id, channel, code);
    if (!timingMatches(hash, row.challenge.hash)) {
      row.challenge.attempts += 1;
      if (row.challenge.attempts >= MAX_VERIFY_ATTEMPTS) delete row.challenge;
      this.saveDb();
      throw new ProviderError('Verification code is invalid or expired.', { status: 400, code: 'invalid-code' });
    }
    if (channel === 'phone') row.number = phoneToVerify;
    row.verifiedAt = now;
    delete row.challenge;
    this.saveDb();
    if (user.contacts?.email?.verifiedAt && user.contacts?.phone?.verifiedAt) {
      // Contact verification is GymOn's activation event: only start an eligible trial once
      // both required, verified destinations exist. activateTrial enforces backend eligibility.
      try { this.subscriptions?.activateTrial(user.id); } catch (error) {
        if (!['trial-disabled', 'trial-used', 'subscription-active', 'contacts-unverified'].includes(error?.code)) throw error;
      }
    }
    const createdAt = Date.parse(user.created || '');
    if (Number.isFinite(createdAt) && now - createdAt <= 7 * 86400000) {
      this.notifications?.enqueueEvent(user, 'user.registered', `user-registered:${user.id}`, {}).catch(() => {});
    }
    return { verified: true, verifiedAt: now };
  }

  getPreferences(user) {
    return this.view(user).preferences;
  }

  updatePreferences(user, input = {}) {
    this.#ensure(user);
    const transactional = input?.transactional;
    if (transactional && typeof transactional === 'object') {
      for (const channel of ['sms', 'whatsapp', 'email', 'in_app', 'push']) {
        if (transactional[channel] !== undefined && typeof transactional[channel] !== 'boolean') throw new ProviderError(`${channel} preference must be boolean.`, { status: 400, code: 'invalid-preference' });
        if (transactional[channel] !== undefined) user.notificationPreferences.transactional[channel] = transactional[channel];
      }
    }
    // Marketing consent is a separate switch; turning it off never suppresses OTP/security messages.
    if (input.marketing !== undefined) {
      if (typeof input.marketing !== 'boolean') throw new ProviderError('marketing preference must be boolean.', { status: 400, code: 'invalid-preference' });
      user.notificationPreferences.marketing = input.marketing;
    }
    this.saveDb();
    return this.view(user);
  }

  adminContactSummary(users = this.db.users, { filter = '', q = '' } = {}) {
    const list = Array.isArray(users) ? users : [];
    const counts = {
      total: list.length,
      emailVerified: 0,
      emailUnverified: 0,
      emailMissing: 0,
      phoneVerified: 0,
      phoneUnverified: 0,
      phoneMissing: 0,
    };
    const rows = [];
    for (const user of list) {
      if (!user) continue;
      const email = user.contacts?.email || {};
      const phone = user.contacts?.phone || {};
      const emailAddress = safe(email.address, 254);
      const phoneNumber = safe(phone.number, 32);
      const emailVerified = !!emailAddress && Number.isFinite(email.verifiedAt);
      const phoneVerified = !!phoneNumber && Number.isFinite(phone.verifiedAt);

      if (!emailAddress) counts.emailMissing += 1;
      else if (emailVerified) counts.emailVerified += 1;
      else counts.emailUnverified += 1;

      if (!phoneNumber) counts.phoneMissing += 1;
      else if (phoneVerified) counts.phoneVerified += 1;
      else counts.phoneUnverified += 1;

      rows.push({
        id: user.id,
        name: safe(user.name, 80),
        disabled: !!user.disabled,
        email: {
          address: emailAddress || null,
          verified: emailVerified,
          verifiedAt: emailVerified ? email.verifiedAt : null,
          source: email.source || null,
          verifiedBy: email.verifiedBy || null,
          exceptionReason: email.exceptionReason || null,
        },
        phone: {
          number: phoneNumber || null,
          verified: phoneVerified,
          verifiedAt: phoneVerified ? phone.verifiedAt : null,
          source: phone.source || null,
          verifiedBy: phone.verifiedBy || null,
          exceptionReason: phone.exceptionReason || null,
        },
      });
    }

    const normFilter = safe(filter, 40).toLowerCase().replace(/_/g, '-');
    const query = safe(q, 100).toLowerCase();
    const filtered = rows.filter(row => {
      if (normFilter === 'email-verified' && !row.email.verified) return false;
      if (normFilter === 'email-unverified' && (!row.email.address || row.email.verified)) return false;
      if (normFilter === 'email-missing' && !!row.email.address) return false;
      if (normFilter === 'phone-verified' && !row.phone.verified) return false;
      if (normFilter === 'phone-unverified' && (!row.phone.number || row.phone.verified)) return false;
      if (normFilter === 'phone-missing' && !!row.phone.number) return false;
      if ((normFilter === 'verified' || normFilter === 'both-verified') && (!row.email.verified || !row.phone.verified)) return false;
      if (normFilter === 'unverified' && row.email.verified && row.phone.verified) return false;
      if (query) {
        const hay = `${row.id} ${row.name} ${row.email.address || ''} ${row.phone.number || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return { counts, users: filtered };
  }

  adminVerifyException(user, { channel, reason, adminUsername } = {}) {
    if (!user) throw new ProviderError('User not found.', { status: 404, code: 'missing-user' });
    this.#ensure(user);
    if (channel !== 'email' && channel !== 'phone') {
      throw new ProviderError('Unsupported contact channel.', { status: 400, code: 'invalid-channel' });
    }
    const cleanReason = safe(reason, 240);
    if (cleanReason.length < 5) {
      throw new ProviderError('Provide an audit reason of at least 5 characters.', { status: 400, code: 'invalid-reason' });
    }
    const admin = safe(adminUsername, 80);
    if (!admin) {
      throw new ProviderError('Admin username is required for verification exceptions.', { status: 400, code: 'invalid-admin' });
    }
    const row = user.contacts[channel] || {};
    const contactValue = channel === 'email' ? normalizeEmail(row.address) : this.#canonicalPhone(row.number);
    if (!contactValue) {
      throw new ProviderError(`User must have a saved ${channel} before recording an admin verification exception.`, { status: 400, code: 'missing-contact' });
    }
    if (this.#taken(channel, contactValue, user.id)) {
      throw new ProviderError(`This ${channel} is already linked to another GymOn account.`, { status: 409, code: 'contact-taken' });
    }
    const now = this.now();
    user.contacts[channel] = {
      ...row,
      ...(channel === 'email' ? { address: contactValue } : { number: contactValue }),
      verifiedAt: now,
      source: 'admin-exception',
      verifiedBy: admin,
      exceptionReason: cleanReason,
    };
    delete user.contacts[channel].challenge;
    this.saveDb();
    return {
      verified: true,
      channel,
      verifiedAt: now,
      source: 'admin-exception',
      verifiedBy: admin,
      exceptionReason: cleanReason,
      ...this.view(user),
    };
  }
}
