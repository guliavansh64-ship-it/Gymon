import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NotificationConfigStore } from '../notifications/config-store.js';
import { notificationRoutes } from '../notifications/routes.js';

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-notification-routes-'));
  const config = new NotificationConfigStore({ dir, secret: 'route-test-secret-0123456789abcdef' });
  config.saveProvider('whatsapp', { apiKey: 'private-senddesk-key', enabled: false, testPhone: '+919876543210' });
  let sends = 0;
  const queuedEvents = [];
  const users = [{ id: 'u1', name: 'Mira', contacts: { phone: { number: '+919876543210', verifiedAt: 1 } }, notificationPreferences: { transactional: { sms: true, whatsapp: true, email: false }, marketing: false } }];
  const system = {
    config,
    manager: {
      users: () => users,
      enqueueEvent: async (...args) => { queuedEvents.push(args); return { queued: 1 }; },
      client: () => ({
        startSession: async () => ({ sessionId: 'default', status: 'SCAN_QR_CODE' }),
        getQr: async () => ({ qr: 'test-qr', format: 'raw' }),
        getStatus: async id => ({ requestId: id, status: 'delivered' }),
      }),
      testSend: async () => { sends += 1; return { ok: true, delivery: { status: 'pending' } }; },
    },
  };
  const json = (res, status, body, headers) => { Object.assign(res, { status, body, headers }); return body; };
  const routes = notificationRoutes({
    json, readBody: async req => req.body || {}, requireAdmin: () => ({ id: 'admin-1' }), system,
  });
  const call = async (route, req = {}) => {
    const res = {};
    await routes[route]({ url: route, ...req }, res);
    return res;
  };
  return { call, queuedEvents, get sends() { return sends; } };
}

test('admin API allows configured SendDesk test sends and QR pairing', async () => {
  const h = harness();
  const save = await h.call('PUT /api/admin/notifications/provider', { body: { provider: 'whatsapp', settings: { enabled: true, apiKey: 'private-senddesk-key', testPhone: '+919876543210' } } });
  assert.equal(save.status, 200);
  const testSend = await h.call('POST /api/admin/notifications/test-message', {
    body: { channel: 'whatsapp', recipient: '+919876543210', content: 'test' },
  });
  assert.notEqual(testSend.status, 409);

  const start = await h.call('POST /api/admin/notifications/whatsapp/start', { body: {} });
  assert.notEqual(start.status, 409);

  const qr = await h.call('GET /api/admin/notifications/whatsapp/qr');
  assert.notEqual(qr.status, 409);
  assert.equal(h.sends, 1);
});

test('SMS delivery status route and reminder settings update respond correctly', async () => {
  const h = harness();
  const missing = await h.call('GET /api/admin/notifications/sms/status', { url: '/api/admin/notifications/sms/status' });
  assert.equal(missing.status, 400);
  const status = await h.call('GET /api/admin/notifications/sms/status', { url: '/api/admin/notifications/sms/status?id=sms_123' });
  assert.equal(status.status, 200);
  assert.equal(status.body.status, 'delivered');
  const saved = await h.call('PUT /api/admin/notifications/reminders', { body: { reminders: { remind3Days: false, afterExpiryDays: 5 } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.reminders.remind3Days, false);
  assert.equal(saved.body.reminders.afterExpiryDays, 5);
});

test('bulk admin announcement is queued for the selected recipients and time', async () => {
  const h = harness();
  const sendAt = Date.now() + 60000;
  const result = await h.call('POST /api/admin/notifications/announcements', {
    body: { userIds: ['u1'], channels: ['sms'], content: 'GymOn service update', sendAt, promotional: false },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.queued, 1);
  assert.equal(h.queuedEvents.length, 1);
  assert.equal(h.queuedEvents[0][1], 'admin.announcement');
  assert.equal(h.queuedEvents[0][4].scheduledAt, sendAt);
});
