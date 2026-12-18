import crypto from 'node:crypto';
import { CHANNELS, EVENTS } from './events.js';
import { SmsGatewayService, SendDeskWhatsAppService, IndiaMailEmailService, SmtpEmailService, normalizePhone } from './providers.js';
import { ProviderError } from './errors.js';
import { NotificationTemplateService } from './template-service.js';

const safeText = (value, max = 300) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
const toDate = value => {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString().slice(0, 10);
  if (typeof value === 'string' && value) return value.slice(0, 10);
  return '';
};

const TITLE_BY_EVENT = {
  'user.registered': 'Welcome to GymOn',
  'trial.activated': 'Free trial activated',
  'trial.ending_3_days': 'Trial ending soon',
  'trial.ending_1_day': 'Trial ends tomorrow',
  'trial.expired': 'Trial ended',
  'trial.after_expiry': 'Your GymOn trial ended',
  'subscription.trial.activated': 'Free trial activated',
  'subscription.trial.reminder': 'Trial reminder',
  'subscription.trial.expired': 'Trial ended',
  'subscription.purchased': 'Subscription active',
  'subscription.activated': 'Subscription active',
  'subscription.expiring': 'Subscription expiring soon',
  'payment.succeeded': 'Payment received',
  'payment.confirmed': 'Payment confirmed',
  'payment.failed': 'Payment failed',
  'subscription.ending_3_days': 'Subscription ending soon',
  'subscription.ending_1_day': 'Subscription ends tomorrow',
  'subscription.expired': 'Subscription ended',
  'subscription.after_expiry': 'Subscription renewal',
  'subscription.renewed': 'Subscription renewed',
  'account.alert': 'Account alert',
  'admin.announcement': 'GymOn announcement',
};

export class NotificationManager {
  constructor({ config, logger, users, inApp = null, now = Date.now, fetchImpl = globalThis.fetch, smtpTransportImpl = null, pushSender = null }) {
    this.config = config;
    this.logger = logger;
    this.users = users;
    this.inApp = inApp;
    this.now = now;
    this.fetch = fetchImpl;
    this.smtpTransportImpl = smtpTransportImpl;
    this.pushSender = pushSender;
    this.templates = new NotificationTemplateService(config);
    this.email = new IndiaMailEmailService();
    this.processing = false;
    this.timers = new Map();
    this.testRates = new Map();
  }

  #defaultTitle(event) {
    return TITLE_BY_EVENT[event] || 'GymOn notification';
  }

  providerIdForChannel(channel) {
    if (channel === 'email' && this.config.state.providers.smtp?.enabled && this.config.state.providers.smtp?.host) {
      return 'smtp';
    }
    return channel;
  }

  providerEnabled(channel) {
    const providers = this.config.state.providers;
    if (channel === 'email' || channel === 'smtp') return !!(providers.smtp?.enabled && providers.smtp?.host);
    if (channel === 'in_app') return !!providers.in_app?.enabled && !!this.inApp;
    if (channel === 'push') return !!providers.push?.enabled && typeof this.pushSender === 'function';
    return !!providers[channel]?.enabled;
  }

  client(channel) {
    if (channel === 'sms') {
      const p = this.config.state.providers.sms;
      return new SmsGatewayService({ apiKey: p.apiKey, fetchImpl: this.fetch });
    }
    if (channel === 'whatsapp') {
      const p = this.config.state.providers.whatsapp;
      return new SendDeskWhatsAppService({ apiKey: p.apiKey, sessionId: p.sessionId, fetchImpl: this.fetch });
    }
    if (channel === 'smtp') {
      const p = this.config.state.providers.smtp;
      return new SmtpEmailService({
        host: p.host, port: p.port, secure: p.secure, username: p.username, password: p.password,
        senderName: p.senderName, senderEmail: p.senderEmail, transportImpl: this.smtpTransportImpl,
      });
    }
    if (channel === 'email') {
      if (this.config.state.providers.smtp?.enabled && this.config.state.providers.smtp?.host) {
        return this.client('smtp');
      }
      return this.email;
    }
    if (channel === 'in_app') return this.inApp;
    return null;
  }

  async testConnection(provider) {
    const p = this.config.state.providers[provider];
    if (!p || provider === 'email') throw new ProviderError('IndiaMail API contract is not verified.', { status: 503, code: 'documentation-unavailable' });
    const now = this.now();
    if (provider === 'in_app') {
      if (!this.inApp) throw new ProviderError('In-app notification store is not configured.', { status: 503, code: 'service-disabled' });
      const result = { enabled: p.enabled, available: true };
      this.config.updateProviderState('in_app', { lastTestAt: now, lastSuccessAt: now, lastError: null, status: p.enabled ? 'connected' : 'disconnected' });
      return { ok: true, provider: 'in_app', result, testedAt: now };
    }
    if (provider === 'push') {
      if (typeof this.pushSender !== 'function') throw new ProviderError('Web Push sender is not configured on this instance.', { status: 503, code: 'service-disabled' });
      return { ok: true, provider: 'push', result: { available: true }, testedAt: now };
    }
    const service = this.client(provider);
    try {
      let result;
      if (provider === 'sms') result = await service.getBalance();
      else if (provider === 'whatsapp') result = await service.listSessions();
      else if (provider === 'smtp') result = await service.testConnection();
      const testedAt = this.now();
      this.config.updateProviderState(provider, {
        lastTestAt: testedAt, lastSuccessAt: testedAt, lastError: null, status: 'connected',
        ...(provider === 'sms' ? { usage: result } : {}),
      });
      return { ok: true, provider, result, testedAt };
    } catch (error) {
      this.config.updateProviderState(provider, {
        lastTestAt: this.now(), lastError: error?.message || 'Connection test failed.', status: 'disconnected',
      });
      throw error;
    }
  }

  eventVariables(user, data = {}) {
    const contacts = user?.contacts || {};
    const active = this.users().find(x => x.id === user?.id) || user || {};
    return {
      user_name: safeText(active.name, 80),
      user_email: contacts.email?.verifiedAt ? safeText(contacts.email.address, 254) : '',
      user_phone: contacts.phone?.verifiedAt ? safeText(contacts.phone.number, 80) : '',
      plan_name: safeText(data.plan_name ?? data.planName ?? '', 100),
      plan_price: safeText(data.plan_price ?? data.planPrice ?? '', 60),
      expiry_date: toDate(data.expiry_date ?? data.expiryDate),
      remaining_days: Number.isFinite(data.remaining_days) ? String(Math.max(0, Math.min(3650, Math.floor(data.remaining_days)))) : '',
      renewal_link: safeText(data.renewal_link ?? data.renewalLink ?? '', 400),
      transaction_id: safeText(data.transaction_id ?? data.transactionId ?? '', 100),
      announcement_content: safeText(data.announcement_content ?? '', 4000),
    };
  }

  recipient(user, channel) {
    const contacts = user?.contacts || {};
    if (channel === 'sms' || channel === 'whatsapp') {
      const row = contacts.phone;
      if (!row?.verifiedAt || !normalizePhone(row.number)) return null;
      return normalizePhone(row.number);
    }
    if (channel === 'email') {
      const row = contacts.email;
      if (!row?.verifiedAt || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(row.address || ''))) return null;
      return row.address;
    }
    if (channel === 'in_app' || channel === 'push') {
      return user?.id && !user.disabled ? user.id : null;
    }
    return null;
  }

  consented(user, channel, event, data = {}) {
    if (event.startsWith('contact.')) return true;
    const pref = user?.notificationPreferences;
    if (event === 'admin.announcement' && data.promotional === true && pref?.marketing !== true) return false;
    if (channel === 'in_app') return pref?.transactional?.in_app !== false;
    return pref?.transactional?.[channel] === true;
  }

  async #deliver({ channel, user, recipient, event, text, variables = {}, dedupeKey = null }) {
    const p = this.config.state.providers[this.providerIdForChannel(channel)];
    if (channel === 'sms') {
      return await this.client('sms').sendSms({ phoneNumber: recipient, message: text, simSlot: p.simSlot, priority: p.priority });
    }
    if (channel === 'whatsapp') {
      return await this.client('whatsapp').sendText({ phoneNumber: recipient, text, sessionId: p.sessionId });
    }
    if (channel === 'email') {
      const subject = safeText(variables.title || this.#defaultTitle(event), 160);
      return await this.client('email').send({ to: recipient, subject, text });
    }
    if (channel === 'in_app') {
      if (!this.inApp) throw new ProviderError('In-app notification store is not available.', { status: 503, code: 'service-disabled' });
      const item = this.inApp.pushForUser(user.id, {
        event,
        title: safeText(variables.title || this.#defaultTitle(event), 160),
        body: text,
        campaignId: variables.campaignId || null,
        expiresAt: Number.isFinite(variables.expiresAt) ? variables.expiresAt : null,
        dedupeKey,
      });
      return { status: 'delivered', messageId: item.id, providerStatus: 'STORED' };
    }
    if (channel === 'push') {
      if (typeof this.pushSender !== 'function') throw new ProviderError('Web Push sender is not configured.', { status: 503, code: 'service-disabled' });
      return await this.pushSender({ user, event, title: safeText(variables.title || this.#defaultTitle(event), 160), text });
    }
    throw new ProviderError('Unsupported notification channel.', { status: 400, code: 'invalid-channel' });
  }

  async enqueueEvent(user, event, idempotencyKey, data = {}, options = {}) {
    if (!EVENTS.includes(event) || !user?.id) return { skipped: true, reason: 'invalid-event' };
    const key = `${safeText(idempotencyKey, 180)}:${user.id}`;
    if (this.logger.hasEvent(key)) return { duplicate: true, queued: 0 };
    const eventChannels = this.config.state.events[event] || {};
    const variables = this.eventVariables(user, data);
    // Keep contact addresses out of the durable queue; re-read from the user record when sending.
    const queueVariables = Object.fromEntries(['plan_name', 'plan_price', 'expiry_date', 'remaining_days', 'renewal_link', 'transaction_id']
      .map(name => [name, variables[name]]));
    if (data.title) queueVariables.title = safeText(data.title, 160);
    if (data.campaignId) queueVariables.campaignId = safeText(data.campaignId, 100);
    if (typeof data.promotional === 'boolean') queueVariables.promotional = data.promotional;
    if (Number.isFinite(data.expiresAt)) queueVariables.expiresAt = data.expiresAt;

    let queued = 0;
    for (const channel of CHANNELS) {
      if (Array.isArray(options.channels) && !options.channels.includes(channel)) continue;
      if (!options.ignoreEventChannelRule && !eventChannels[channel]) continue;
      if (!this.config.state.templates[event]?.[channel]?.enabled || !this.providerEnabled(channel)) continue;
      if (!this.consented(user, channel, event, data)) continue;
      const recipient = this.recipient(user, channel);
      if (!recipient) continue;
      const rendered = this.templates.render(event, channel, variables);
      if (!rendered) continue;
      const result = this.logger.enqueue({
        dedupeKey: `${key}:${channel}`, event, channel, userId: user.id,
        variables: {
          ...queueVariables,
          ...(event === 'admin.announcement' || event === 'account.alert'
            ? { announcement_content: safeText(data.announcement_content, channel === 'sms' ? 1200 : 4000) }
            : {}),
        },
        nextAt: options.scheduledAt,
      });
      if (result.queued) queued += 1;
    }
    if (queued > 0) this.logger.markEvent(key);
    return { queued, duplicate: false };
  }

  async testSend(channel, { recipient, event, variables, content } = {}) {
    const normalizedChannel = channel === 'smtp' ? 'email' : channel;
    if (!CHANNELS.includes(normalizedChannel)) throw new ProviderError('Unknown notification channel.', { status: 400, code: 'invalid-channel' });
    const providerId = channel === 'smtp' ? 'smtp' : this.providerIdForChannel(normalizedChannel);
    const p = this.config.state.providers[providerId];
    if (!p?.enabled || (providerId === 'smtp' && !p.host) || (normalizedChannel === 'in_app' && !this.inApp)) {
      throw new ProviderError('Enable and configure this notification service first.', { status: 409, code: 'service-disabled' });
    }
    const target = safeText(
      recipient || (normalizedChannel === 'email' ? p.testRecipient : normalizedChannel === 'in_app' ? 'admin-test' : p.testPhone),
      254,
    );
    if (!target) throw new ProviderError('Set an admin-controlled test recipient first.', { status: 400, code: 'missing-test-recipient' });
    const ev = EVENTS.includes(event) ? event : 'user.registered';
    const sample = {
      user_name: 'GymOn Admin', user_email: target.includes('@') ? target : '', user_phone: target.includes('@') ? '' : target,
      plan_name: 'Test plan', plan_price: '₹0', expiry_date: new Date(this.now() + 86400000).toISOString().slice(0, 10),
      remaining_days: 1, renewal_link: '', transaction_id: 'TEST-ONLY', announcement_content: 'Test notification',
    };
    const variablesForTest = { ...sample, ...(variables && typeof variables === 'object' ? variables : {}) };
    const message = typeof content === 'string'
      ? this.templates.renderContent(content, normalizedChannel, variablesForTest)
      : this.templates.render(ev, normalizedChannel, variablesForTest);
    if (!message) throw new ProviderError('A valid test message is required.', { status: 400, code: 'invalid-template' });
    const rateKey = `${providerId}:${target}`;
    const allowedAt = this.testRates.get(rateKey) || 0;
    if (allowedAt > this.now()) throw new ProviderError('Wait before sending another test message to this recipient.', { status: 429, code: 'test-rate-limited' });
    this.testRates.set(rateKey, this.now() + 10000);
    if (this.testRates.size > 1000) for (const [key, until] of this.testRates) if (until <= this.now()) this.testRates.delete(key);

    const delivery = this.logger.begin({ id: 'test', dedupeKey: `admin-test:${this.now()}:${crypto.randomBytes(6).toString('hex')}`, channel: normalizedChannel, event: 'admin.test', userId: '' }, {
      userId: null, userName: 'GymOn admin test', event: 'admin.test', channel: normalizedChannel, recipient: target, templateId: ev, provider: providerId,
    });
    try {
      let result;
      if (normalizedChannel === 'sms') result = await this.client('sms').sendSms({ phoneNumber: target, message, simSlot: p.simSlot, priority: p.priority });
      else if (normalizedChannel === 'whatsapp') result = await this.client('whatsapp').sendText({ phoneNumber: target, text: message, sessionId: p.sessionId });
      else if (normalizedChannel === 'email') result = await this.client(providerId).send({ to: target, subject: safeText(variablesForTest.title || this.#defaultTitle(ev), 160), text: message });
      else if (normalizedChannel === 'in_app') {
        const userObj = this.users().find(u => u.id === target);
        if (!userObj) throw new ProviderError('Select an existing user ID for in-app test send.', { status: 400, code: 'missing-user' });
        result = await this.#deliver({ channel: 'in_app', user: userObj, recipient: target, event: ev, text: message, variables: variablesForTest });
      } else {
        throw new ProviderError('Test send is not available for this channel.', { status: 400, code: 'invalid-channel' });
      }
      const saved = this.logger.updateDelivery(delivery.id, {
        status: result.status || 'accepted', providerMessageId: result.requestId || result.messageId || null,
        providerStatus: result.providerStatus || result.deliveryReceipt || null,
        deliveredAt: result.status === 'delivered' ? this.now() : null,
      });
      this.config.updateProviderState(providerId, { lastTestAt: this.now(), lastSuccessAt: this.now(), lastError: null, status: 'connected' });
      this.logger.discardJob({ id: 'test' });
      return { ok: true, delivery: saved, providerResult: result };
    } catch (error) {
      this.logger.updateDelivery(delivery.id, { status: error.outcomeUnknown ? 'unknown' : 'failed', error: error.message, providerStatus: error.code });
      this.config.updateProviderState(providerId, { lastTestAt: this.now(), lastError: error.message, status: 'disconnected' });
      this.logger.discardJob({ id: 'test' });
      throw error;
    }
  }

  async retryDelivery(deliveryId) {
    const row = this.logger.get(deliveryId);
    if (!row) throw new ProviderError('Delivery record not found.', { status: 404, code: 'delivery-not-found' });
    if (!this.logger.eligibleForRetry(deliveryId)) {
      throw new ProviderError('Only failed non-OTP deliveries can be retried.', { status: 409, code: 'delivery-not-retryable' });
    }
    const user = this.users().find(item => item.id === row.userId);
    if (!user || user.disabled) throw new ProviderError('Target user is missing or disabled.', { status: 404, code: 'missing-user' });
    if (!this.providerEnabled(row.channel)) throw new ProviderError('Notification provider for this channel is not enabled.', { status: 409, code: 'service-disabled' });
    const recipient = this.recipient(user, row.channel);
    if (!recipient) throw new ProviderError('User does not have a valid verified contact for this channel.', { status: 409, code: 'missing-recipient' });
    const varsInput = row.retryVariables || {};
    if (!this.consented(user, row.channel, row.event, varsInput)) {
      throw new ProviderError('User has opted out of this notification channel.', { status: 409, code: 'consent-withdrawn' });
    }
    const variables = this.eventVariables(user, varsInput);
    const text = this.templates.render(row.event, row.channel, variables);
    if (!text) throw new ProviderError('Notification template is disabled or invalid.', { status: 400, code: 'invalid-template' });

    const providerId = this.providerIdForChannel(row.channel);
    const nextRetryCount = (Number.isInteger(row.retryCount) ? row.retryCount : 0) + 1;
    try {
      const result = await this.#deliver({
        channel: row.channel, user, recipient, event: row.event, text, variables: varsInput, dedupeKey: row.dedupeKey,
      });
      const updated = this.logger.updateDelivery(row.id, {
        status: result.status || 'accepted',
        providerMessageId: result.requestId || result.messageId || null,
        providerStatus: result.providerStatus || result.deliveryReceipt || null,
        deliveredAt: result.status === 'delivered' ? this.now() : null,
        error: null,
        retryCount: nextRetryCount,
      });
      this.config.updateProviderState(providerId, { lastSuccessAt: this.now(), lastError: null, status: 'connected' });
      return { ok: true, delivery: updated, providerResult: result };
    } catch (error) {
      this.logger.updateDelivery(row.id, {
        status: error.outcomeUnknown ? 'unknown' : 'failed',
        error: error.message,
        providerStatus: error.code,
        retryCount: nextRetryCount,
      });
      this.config.updateProviderState(providerId, { lastError: error.message, status: 'disconnected' });
      throw error;
    }
  }

  async processQueue({ channels = null } = {}) {
    if (this.processing) return;
    this.processing = true;
    try {
      const filterSet = Array.isArray(channels) ? new Set(channels) : null;
      for (const job of this.logger.dueJobs(this.now())) {
        if (filterSet && !filterSet.has(job.channel)) continue;
        const user = this.users().find(row => row.id === job.userId);
        const providerId = this.providerIdForChannel(job.channel);
        const recipient = this.recipient(user, job.channel);
        if (!user || !recipient || !this.consented(user, job.channel, job.event, job.variables || {}) || !this.providerEnabled(job.channel)) {
          this.logger.finishJob(job);
          continue;
        }
        const variables = this.eventVariables(user, job.variables || {});
        const text = this.templates.render(job.event, job.channel, variables);
        if (!text) {
          this.logger.finishJob(job);
          continue;
        }
        if (job.channel !== 'in_app') {
          const delayKey = `${job.channel}:${user.id}`;
          const until = this.timers.get(delayKey) || 0;
          if (until > this.now()) continue;
          this.timers.set(delayKey, this.now() + 1000);
        }
        const row = this.logger.begin(job, {
          userId: user.id, userName: user.name, event: job.event, channel: job.channel,
          recipient, templateId: job.event, provider: providerId, variables: job.variables || {},
        });
        try {
          const result = await this.#deliver({
            channel: job.channel, user, recipient, event: job.event, text, variables: job.variables || {}, dedupeKey: job.dedupeKey,
          });
          this.logger.updateDelivery(row.id, {
            status: result.status || 'accepted', providerMessageId: result.requestId || result.messageId || null,
            providerStatus: result.providerStatus || result.deliveryReceipt || null,
            deliveredAt: result.status === 'delivered' ? this.now() : null,
          });
          this.logger.finishJob(job);
          this.config.updateProviderState(providerId, { lastSuccessAt: this.now(), lastError: null, status: 'connected' });
        } catch (error) {
          this.logger.updateDelivery(row.id, {
            status: error.outcomeUnknown ? 'unknown' : error.retryAfterMs ? 'pending' : 'failed',
            error: error.message, providerStatus: error.code, retryCount: job.attempts + (error.retryAfterMs ? 1 : 0),
          });
          if (error.retryAfterMs) this.logger.finishJob(job, { retryAfterMs: error.retryAfterMs });
          else this.logger.finishJob(job);
          this.config.updateProviderState(providerId, { lastError: error.message, status: 'disconnected' });
        }
      }
    } finally {
      this.processing = false;
    }
  }

  start(intervalMs = 5000) {
    if (this.queueTimer) return;
    this.queueTimer = setInterval(() => this.processQueue().catch(() => {}), intervalMs);
    this.queueTimer.unref?.();
    this.processQueue().catch(() => {});
  }

  stop() { clearInterval(this.queueTimer); this.queueTimer = null; }
}
