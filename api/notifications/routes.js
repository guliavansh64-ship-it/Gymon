import crypto from 'node:crypto';
import { CHANNELS, EVENTS, VARIABLES } from './events.js';
import { ProviderError } from './errors.js';

const safeString = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fail = (status, error, code) => { throw new ProviderError(error, { status, code }); };

export function notificationRoutes({ json, readBody, requireAdmin, system, audit = () => {} }) {
  const guard = (permissionOrFn, maybeFn) => {
    const permission = typeof permissionOrFn === 'string' ? permissionOrFn : null;
    const fn = typeof permissionOrFn === 'function' ? permissionOrFn : maybeFn;
    return async (req, res) => {
      const admin = requireAdmin(req, res, permission);
      if (!admin) return;
      try { await fn(req, res, admin); }
      catch (error) {
        if (error?.status) return json(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
        throw error;
      }
    };
  };
  const clientFor = (channel) => system.manager.client(channel);

  return {
    'GET /api/admin/notifications': guard('notifications.read', async (_req, res) => {
      json(res, 200, {
        ...system.config.getAll(),
        deliveries: system.logger?.summary?.() || {},
        campaigns: system.campaigns ? system.campaigns.list({ limit: 50 }) : [],
        indiaMail: { available: false, docsUrl: 'https://indiamail.toolsnetwork.online/?i=1#developers' },
      });
    }),

    'PUT /api/admin/notifications/provider': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const provider = safeString(body.provider, 20);
      const saved = system.config.saveProvider(provider, body.settings || {});
      audit(req, 'admin.notification.provider', { user: admin, msg: `${provider}:${saved.enabled ? 'enabled' : 'disabled'}` });
      json(res, 200, { provider: saved });
    }),

    'POST /api/admin/notifications/test-connection': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const provider = safeString(body.provider, 20);
      const result = await system.manager.testConnection(provider);
      audit(req, 'admin.notification.test-connection', { user: admin, msg: provider });
      json(res, 200, result);
    }),

    'POST /api/admin/notifications/test-message': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const channel = safeString(body.channel, 20);
      if (!CHANNELS.includes(channel)) return json(res, 400, { error: 'unknown channel' });
      const settings = system.config.state.providers[channel];
      const requested = safeString(body.recipient, 254);
      const allowedRecipient = channel === 'email' ? settings.testRecipient : settings.testPhone;
      // Test sends cannot target arbitrary users: the configured, admin-controlled test address
      // is the only destination accepted, even if the browser sends a different one.
      const recipient = requested && requested === allowedRecipient ? requested : allowedRecipient;
      if (!recipient) return json(res, 400, { error: 'configure a test recipient first' });
      const content = safeString(body.content, channel === 'sms' ? 1200 : 4000);
      const result = await system.manager.testSend(channel, { recipient, event: EVENTS.includes(body.event) ? body.event : 'user.registered', content, variables: body.variables });
      audit(req, 'admin.notification.test-message', { user: admin, msg: `${channel}:${result.delivery?.status || 'accepted'}` });
      json(res, 200, result);
    }),

    'GET /api/admin/notifications/sms/status': guard('notifications.read', async (req, res, admin) => {
      const url = new URL(req.url, 'http://x');
      const id = safeString(url.searchParams.get('id'), 120);
      if (!id) return json(res, 400, { error: 'request ID required' });
      const result = await clientFor('sms').getStatus(id);
      system.config.updateProviderState('sms', { lastSuccessAt: Date.now(), lastError: null, status: 'connected' });
      audit(req, 'admin.notification.sms-status', { user: admin, msg: result.status || 'unknown' });
      json(res, 200, result);
    }),

    'GET /api/admin/notifications/whatsapp/sessions': guard('notifications.manage', async (_req, res) => json(res, 200, { sessions: await clientFor('whatsapp').listSessions() })),
    'POST /api/admin/notifications/whatsapp/start': guard('notifications.manage', async (req, res, admin) => {
      const p = system.config.state.providers.whatsapp;
      const result = await clientFor('whatsapp').startSession(p.sessionId);
      system.config.updateProviderState('whatsapp', { sessionStatus: result.status || 'STARTING', lastSuccessAt: Date.now(), lastError: null });
      audit(req, 'admin.notification.whatsapp.start', { user: admin, msg: result.status || 'started' });
      json(res, 200, result);
    }),
    'GET /api/admin/notifications/whatsapp/qr': guard('notifications.manage', async (_req, res) => {
      const p = system.config.state.providers.whatsapp;
      const qr = await clientFor('whatsapp').getQr(p.sessionId);
      json(res, 200, qr, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    }),
    'GET /api/admin/notifications/whatsapp/status': guard('notifications.manage', async (_req, res) => {
      const p = system.config.state.providers.whatsapp;
      const result = await clientFor('whatsapp').sessionStatus(p.sessionId);
      system.config.updateProviderState('whatsapp', {
        sessionStatus: result.status, lastSuccessAt: Date.now(), lastError: null,
        status: result.connected ? 'connected' : 'disconnected',
      });
      json(res, 200, result);
    }),
    'POST /api/admin/notifications/whatsapp/stop': guard('notifications.manage', async (req, res, admin) => {
      const p = system.config.state.providers.whatsapp;
      const result = await clientFor('whatsapp').stopSession(p.sessionId);
      system.config.updateProviderState('whatsapp', { sessionStatus: result.status, status: 'disconnected', lastSuccessAt: Date.now(), lastError: null });
      audit(req, 'admin.notification.whatsapp.stop', { user: admin, msg: result.status });
      json(res, 200, result);
    }),
    'GET /api/admin/notifications/whatsapp/wallet': guard('notifications.manage', async (_req, res) => {
      const service = clientFor('whatsapp');
      const [balance, pricing] = await Promise.all([service.walletBalance(), service.walletPricing()]);
      system.config.updateProviderState('whatsapp', { wallet: balance, pricing, lastSuccessAt: Date.now(), lastError: null });
      json(res, 200, { balance, pricing });
    }),
    'POST /api/admin/notifications/whatsapp/wallet/order': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const result = await clientFor('whatsapp').createWalletOrder({ amount: body.amount, customerMobile: body.customerMobile });
      audit(req, 'admin.notification.whatsapp.wallet-order', { user: admin, msg: `₹${result.amount}` });
      json(res, 200, result);
    }),
    'POST /api/admin/notifications/whatsapp/wallet/verify-order': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const result = await clientFor('whatsapp').verifyWalletOrder(body.orderId);
      audit(req, 'admin.notification.whatsapp.wallet-verify', { user: admin, msg: result.status });
      json(res, 200, result);
    }),
    'POST /api/admin/notifications/whatsapp/check-number': guard('notifications.manage', async (req, res) => {
      const body = await readBody(req);
      const p = system.config.state.providers.whatsapp;
      json(res, 200, await clientFor('whatsapp').checkNumber(body.phone, p.sessionId));
    }),

    'PUT /api/admin/notifications/events': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      if (!body.events || typeof body.events !== 'object') return json(res, 400, { error: 'event channel settings required' });
      const events = system.config.updateEvents(body.events);
      audit(req, 'admin.notification.events', { user: admin, msg: 'channel rules updated' });
      json(res, 200, { events });
    }),
    'PUT /api/admin/notifications/reminders': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const reminders = system.config.updateReminders(body.reminders);
      audit(req, 'admin.notification.reminders', { user: admin, msg: 'reminder schedule updated' });
      json(res, 200, { reminders });
    }),
    'POST /api/admin/notifications/announcements': guard('campaigns.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const userIds = Array.isArray(body.userIds) ? [...new Set(body.userIds.filter(id => typeof id === 'string').map(id => id.trim()).filter(Boolean))] : [];
      const channels = Array.isArray(body.channels) ? [...new Set(body.channels)] : [];
      const content = safeString(body.content, 4000);
      if (!userIds.length || userIds.length > 500) return json(res, 400, { error: 'select between 1 and 500 users' });
      if (!channels.length || channels.some(channel => !CHANNELS.includes(channel))) return json(res, 400, { error: 'select at least one supported channel' });
      if (!content) return json(res, 400, { error: 'announcement text is required' });
      if (channels.includes('sms') && content.length > 1200) return json(res, 400, { error: 'SMS announcements are limited to 1200 characters' });
      if (body.promotional !== undefined && typeof body.promotional !== 'boolean') return json(res, 400, { error: 'promotional must be a boolean' });
      let scheduledAt = Date.now();
      if (body.sendAt !== undefined && body.sendAt !== null && body.sendAt !== '') {
        scheduledAt = typeof body.sendAt === 'number' ? body.sendAt : Date.parse(String(body.sendAt));
        if (!Number.isFinite(scheduledAt)) return json(res, 400, { error: 'sendAt must be a valid timestamp' });
        if (scheduledAt > Date.now() + 90 * 86400000) return json(res, 400, { error: 'announcements can be scheduled up to 90 days ahead' });
        scheduledAt = Math.max(Date.now(), scheduledAt);
      }
      const users = system.manager.users();
      const selected = userIds.map(id => users.find(user => user.id === id));
      if (selected.some(user => !user)) return json(res, 404, { error: 'one or more selected users were not found' });
      const campaignId = crypto.randomUUID();
      let queued = 0, skipped = 0;
      for (const user of selected) {
        if (user.disabled) { skipped += 1; continue; }
        const result = await system.manager.enqueueEvent(user, 'admin.announcement', `announcement:${campaignId}`, {
          announcement_content: content, promotional: body.promotional === true,
        }, { channels, scheduledAt });
        queued += result.queued || 0;
        if (!result.queued) skipped += 1;
      }
      audit(req, 'admin.notification.announcement', { user: admin, msg: `${campaignId}:${selected.length} users:${queued} channel deliveries` });
      json(res, 200, { campaignId, selected: selected.length, queued, skipped, scheduledAt });
    }),
    'PUT /api/admin/notifications/templates': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      try {
        const templates = system.config.updateTemplates(body.templates);
        audit(req, 'admin.notification.templates', { user: admin, msg: 'templates updated' });
        json(res, 200, { templates });
      } catch (error) {
        if (error?.status) return json(res, error.status, { error: error.message, code: error.code });
        throw error;
      }
    }),
    'POST /api/admin/notifications/templates/restore': guard('notifications.manage', async (req, res, admin) => {
      const templates = system.config.restoreTemplates();
      audit(req, 'admin.notification.templates.restore', { user: admin });
      json(res, 200, { templates });
    }),
    'GET /api/admin/notifications/deliveries': guard('notifications.read', async (req, res) => {
      const query = new URL(req.url, 'http://x').searchParams;
      const channel = safeString(query.get('channel'), 20);
      const status = safeString(query.get('status'), 20);
      if (channel && !CHANNELS.includes(channel)) return json(res, 400, { error: 'invalid channel' });
      if (status && !['pending', 'accepted', 'delivered', 'failed', 'unknown'].includes(status)) return json(res, 400, { error: 'invalid status' });
      const rows = system.logger.list({
        channel, status, user: safeString(query.get('user'), 80),
        from: Number(query.get('from')) || null, to: Number(query.get('to')) || null,
        limit: Number(query.get('limit')) || 100,
      });
      json(res, 200, { deliveries: rows, summary: system.logger.summary() });
    }),
    'POST /api/admin/notifications/retry': guard('notifications.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const id = safeString(body.id || body.deliveryId, 100);
      if (!id) return json(res, 400, { error: 'delivery id is required', code: 'missing-id' });
      const result = await system.manager.retryDelivery(id);
      audit(req, 'admin.notification.retry', { user: admin, msg: `${id}:${result.delivery?.status || 'retried'}` });
      json(res, 200, result);
    }),

    'POST /api/admin/notifications/preview': guard('notifications.read', async (req, res) => {
      const body = await readBody(req);
      if (!EVENTS.includes(body.event) || !CHANNELS.includes(body.channel)) return json(res, 400, { error: 'event and channel are required' });
      const content = safeString(body.content, body.channel === 'sms' ? 1200 : 4000);
      const checked = system.manager.templates.validate(content, body.channel);
      if (!checked.ok) return json(res, 400, { error: checked.error });
      const variables = body.variables && typeof body.variables === 'object' ? body.variables : {};
      const rendered = checked.content.replace(/{{\s*([^{}\s]+)\s*}}/g, (_all, key) => VARIABLES.includes(key) ? safeString(String(variables[key] ?? ''), 500) : '');
      json(res, 200, { preview: rendered });
    }),

    'GET /api/admin/campaigns': guard('campaigns.manage', async (req, res) => {
      if (!system.campaigns) return fail(503, 'campaign manager unavailable', 'service-disabled');
      const query = new URL(req.url, 'http://x').searchParams;
      const status = safeString(query.get('status'), 20);
      const limit = Number(query.get('limit')) || 100;
      json(res, 200, { campaigns: system.campaigns.list({ status, limit }) });
    }),
    'POST /api/admin/campaigns': guard('campaigns.manage', async (req, res, admin) => {
      if (!system.campaigns) return fail(503, 'campaign manager unavailable', 'service-disabled');
      const body = await readBody(req);
      const campaign = system.campaigns.create(body, { adminId: admin.id });
      audit(req, 'admin.campaign.create', { user: admin, msg: `${campaign.id}:${campaign.target}` });
      json(res, 201, { campaign });
    }),
    'PUT /api/admin/campaigns/{id}': guard('campaigns.manage', async (req, res, admin) => {
      if (!system.campaigns) return fail(503, 'campaign manager unavailable', 'service-disabled');
      const body = await readBody(req);
      const campaign = system.campaigns.update(req.campaignId, body);
      audit(req, 'admin.campaign.update', { user: admin, msg: campaign.id });
      json(res, 200, { campaign });
    }),
    'DELETE /api/admin/campaigns/{id}': guard('campaigns.manage', async (req, res, admin) => {
      if (!system.campaigns) return fail(503, 'campaign manager unavailable', 'service-disabled');
      const result = system.campaigns.delete(req.campaignId);
      audit(req, 'admin.campaign.delete', { user: admin, msg: req.campaignId });
      json(res, 200, result);
    }),
    'POST /api/admin/campaigns/{id}/publish': guard('campaigns.manage', async (req, res, admin) => {
      if (!system.campaigns) return fail(503, 'campaign manager unavailable', 'service-disabled');
      const result = await system.campaigns.publishCampaign(req.campaignId);
      audit(req, 'admin.campaign.publish', { user: admin, msg: `${result.campaign.id}:${result.queued}/${result.targeted}` });
      json(res, 200, result);
    }),
  };
}
