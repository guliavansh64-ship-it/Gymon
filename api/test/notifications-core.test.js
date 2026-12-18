import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NotificationConfigStore, validateTemplateContent } from '../notifications/config-store.js';
import { NotificationDeliveryLogger } from '../notifications/delivery-logger.js';
import { NotificationManager } from '../notifications/manager.js';
import { NotificationScheduler } from '../notifications/scheduler.js';
import { SubscriptionSystem } from '../subscriptions/core.js';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-notifications-'));
  const secret = 'super-secret-test-key-0123456789abcdef';
  const config = new NotificationConfigStore({ dir, secret });
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json') });
  const users = [{ id: 'u1', name: 'Mira', contacts: {
    email: { address: 'mira@example.test', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 },
  }, notificationPreferences: { transactional: { sms: true, whatsapp: true, email: false }, marketing: false } }];
  const manager = new NotificationManager({ config, logger, users: () => users, fetchImpl: async () => { throw new Error('unexpected fetch'); } });
  return { dir, secret, config, logger, users, manager };
}

test('provider credentials are encrypted at rest and never returned to the admin view', () => {
  const f = fixture();
  f.config.saveProvider('sms', { apiKey: 'SMS-SECRET-123', enabled: true, simSlot: 1, priority: 'HIGH', testPhone: '+919876543210' });
  const raw = fs.readFileSync(path.join(f.dir, 'config.json'), 'utf8');
  assert.ok(!raw.includes('SMS-SECRET-123'));
  assert.equal(f.config.getProvider('sms').maskedApiKey, '••••••••');
  assert.equal(f.config.getProvider('sms').hasApiKey, true);
  assert.equal(f.config.getSecret('sms'), 'SMS-SECRET-123');
});

test('IndiaMail cannot be enabled or save an API key while official contract is unavailable', () => {
  const f = fixture();
  assert.throws(() => f.config.saveProvider('email', { apiKey: 'email-key', enabled: true }), error => error.code === 'documentation-unavailable');
  assert.equal(f.config.getProvider('email').hasApiKey, false);
  assert.equal(f.config.getProvider('email').enabled, false);
});

test('SendDesk can be enabled by the administrator and event channel rules are retained', () => {
  const f = fixture();
  f.config.saveProvider('whatsapp', { apiKey: 'wa-key', enabled: true });
  assert.equal(f.config.getProvider('whatsapp').enabled, true);
  assert.equal(f.config.getProvider('whatsapp').maskedApiKey, '••••••••');
  const events = structuredClone(f.config.state.events);
  events['trial.activated'].whatsapp = true;
  assert.equal(f.config.updateEvents(events)['trial.activated'].whatsapp, true);
});

test('templates reject unknown variables and accept the supported variable set', () => {
  assert.equal(validateTemplateContent('Hi {{user_name}} {{expiry_date}}').ok, true);
  assert.equal(validateTemplateContent('Hi {{env_SECRET}}').ok, false);
  assert.equal(validateTemplateContent('Hi {{user_name').ok, false);
});

test('event queue honors admin channel rules, user channel consent, and event-level dedupe', async () => {
  const f = fixture();
  f.config.saveProvider('sms', { apiKey: 'sms-key', enabled: true, testPhone: '+919876543210' });
  f.config.saveProvider('whatsapp', { apiKey: 'wa-key', enabled: false, testPhone: '+919876543210' });
  const events = structuredClone(f.config.state.events);
  events['trial.activated'].sms = true;
  events['trial.activated'].whatsapp = true;
  f.config.updateEvents(events);
  const first = await f.manager.enqueueEvent(f.users[0], 'trial.activated', 'sub:trial-1', { planName: 'Trial', expiryDate: '2030-01-01', remaining_days: 7 });
  const again = await f.manager.enqueueEvent(f.users[0], 'trial.activated', 'sub:trial-1', { planName: 'Trial' });
  assert.equal(first.queued, 1);
  assert.equal(again.duplicate, true);
  assert.equal(f.logger.state.jobs.length, 1);
  assert.equal(f.logger.state.jobs[0].channel, 'sms');
  assert.equal(f.logger.state.jobs.some(job => JSON.stringify(job).includes('mira@example.test')), false);
});

test('delivery logger does not retain OTP/message content and converts interrupted sends to unknown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-delivery-'));
  const file = path.join(dir, 'log.json');
  const logger = new NotificationDeliveryLogger({ file });
  const { id } = logger.enqueue({ dedupeKey: 'event-1', event: 'trial.activated', channel: 'sms', userId: 'u1', variables: { user_name: 'Mira' } });
  const job = logger.state.jobs.find(row => row.id === id);
  const row = logger.begin(job, { recipient: '+919876543210', userName: 'Mira', provider: 'sms' });
  assert.equal(logger.state.rows[0].status, 'pending');
  assert.equal(JSON.stringify(logger.state).includes('one-time password'), false);
  const recovered = new NotificationDeliveryLogger({ file });
  assert.equal(recovered.state.jobs.length, 0);
  assert.equal(recovered.state.rows[0].status, 'unknown');
  assert.equal(recovered.state.rows[0].id, row.id);
});

test('delivery summary can filter retained rows by request-time range without changing the global summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-delivery-summary-'));
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'log.json') });
  logger.state.rows = [
    { id: 'd1', requestedAt: 100, status: 'delivered' },
    { id: 'd2', requestedAt: 200, status: 'failed' },
    { id: 'd3', requestedAt: 300, status: 'unknown' },
  ];
  logger.state.jobs = [{ id: 'q1' }];
  assert.deepEqual(logger.summary(), { pending: 0, accepted: 0, delivered: 1, failed: 1, unknown: 1, queued: 1 });
  assert.deepEqual(logger.summary({ from: 200, to: 300 }), {
    pending: 0, accepted: 0, delivered: 0, failed: 1, unknown: 1, queued: 1, retainedRows: 2, historyLimit: 3000,
  });
});

test('admin plan edits preserve explicitly configured price metadata while checkout is disabled', () => {
  const plan = { id: 'monthly', name: 'Monthly', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 29900, promotionalPriceMinor: 24900, description: 'Monthly GymOn access', enabled: true, visible: false, trialAvailable: true };
  const db = { productPlans: [plan], productConfig: { trialEnabled: true, trialDays: 7 }, productSubscriptions: [], productPayments: [] };
  const sys = new SubscriptionSystem({ db, users: () => [], saveDb: () => {} });
  const saved = sys.setConfig({ plans: [{ ...plan, name: 'Monthly access' }] });
  assert.equal(saved.plans[0].name, 'Monthly access');
  assert.equal(saved.plans[0].currency, 'INR');
  assert.equal(saved.plans[0].priceMinor, 29900);
  assert.equal(saved.plans[0].promotionalPriceMinor, 24900);
  assert.equal(saved.plans[0].description, 'Monthly GymOn access');
  assert.equal(saved.plans[0].visible, false);
  assert.equal(sys.summary('u1').plans.length, 0);
  assert.equal(sys.summary('u1').checkoutEnabled, false);
});

test('invalid plan promotional prices are rejected server-side', () => {
  const db = { productPlans: undefined, productConfig: undefined, productSubscriptions: [], productPayments: [] };
  const sys = new SubscriptionSystem({ db, users: () => [], saveDb: () => {} });
  assert.throws(() => sys.setConfig({ plans: [{ id: 'bad', name: 'Bad', durationDays: 7, durationMonths: 0, currency: 'INR', priceMinor: 1000, promotionalPriceMinor: 1200 }] }), error => error.code === 'invalid-promotional-price');
});

test('admin can extend and cancel an active subscription with audit metadata', () => {
  let now = Date.UTC(2030, 0, 1);
  const row = { id: 'sub-existing', userId: 'u1', kind: 'manual', planId: 'monthly', planName: 'Monthly', status: 'active', startedAt: now, expiresAt: now + 5 * 86400000, createdAt: now };
  const db = { productPlans: undefined, productConfig: undefined, productSubscriptions: [row], productPayments: [] };
  const sys = new SubscriptionSystem({ db, users: () => [{ id: 'u1' }], saveDb: () => {}, now: () => now });
  const extended = sys.extend({ subscriptionId: row.id, days: 7, reason: 'Support request', adminId: 'admin1' });
  assert.equal(extended.expiresAt, now + 12 * 86400000);
  assert.equal(extended.adminExtension.adminId, 'admin1');
  const cancelled = sys.cancel({ subscriptionId: row.id, reason: 'Owner request', adminId: 'admin1' });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.adminCancellation.reason, 'Owner request');
  assert.throws(() => sys.extend({ subscriptionId: row.id, days: 7, adminId: 'admin1' }), error => error.code === 'missing-subscription');
});

test('admin subscription snapshot includes server-derived counts and verified payment revenue', () => {
  const now = Date.UTC(2030, 0, 1);
  const db = {
    productPlans: undefined, productConfig: undefined,
    productSubscriptions: [
      { id: 's1', userId: 'u1', kind: 'paid', planName: 'Monthly', status: 'active', expiresAt: now + 2 * 86400000, createdAt: now },
      { id: 's2', userId: 'u2', kind: 'trial', planName: 'Trial', status: 'expired', expiresAt: now - 1, createdAt: now - 8 * 86400000 },
    ],
    productPayments: [{ status: 'succeeded', amountMinor: 29900 }, { status: 'pending', amountMinor: 10000 }],
  };
  const sys = new SubscriptionSystem({ db, users: () => [], saveDb: () => {}, now: () => now });
  assert.deepEqual(sys.adminSnapshot().stats, {
    totalSubscribers: 1, activeSubscriptions: 1, expiredSubscriptions: 0,
    activeTrials: 0, expiredTrials: 1, upcomingExpirations: 1, revenueMinor: 29900,
  });
});

test('subscription trial requires verified email and phone, starts once, and scheduler emits expiry events once', async () => {
  let now = Date.UTC(2030, 0, 1);
  const db = { productPlans: undefined, productConfig: undefined, productSubscriptions: [], productPayments: [] };
  const user = { id: 'u1', name: 'Mira', contacts: { email: { address: 'mira@example.test', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 } } };
  const queued = [];
  const notifications = { enqueueEvent: async (_u, event, key) => { queued.push({ event, key }); } };
  const sys = new SubscriptionSystem({ db, users: () => [user], saveDb: () => {}, notifications, now: () => now });
  const row = sys.activateTrial('u1');
  assert.equal(row.expiresAt - now, 7 * 86400000);
  assert.throws(() => sys.activateTrial('u1'), error => error.code === 'trial-used');
  const scheduler = new NotificationScheduler({ users: () => [user], subscriptions: () => db.productSubscriptions, manager: { enqueueEvent: async (_u, event, key) => queued.push({ event, key }) }, save: () => {}, now: () => now });
  now = row.expiresAt - 3 * 86400000;
  await scheduler.tick();
  assert.ok(queued.some(item => item.event === 'trial.ending_3_days'));
  now = row.expiresAt;
  await scheduler.tick();
  assert.equal(db.productSubscriptions[0].status, 'expired');
  assert.equal(row.status, 'active'); // activateTrial returns a snapshot, not the mutable DB row.
  assert.ok(queued.some(item => item.event === 'trial.expired'));
});

test('SubscriptionSystem supports free self-serve plan activation, switching, and user cancellation', () => {
  let now = Date.UTC(2030, 0, 15);
  const db = { productPlans: undefined, productConfig: undefined, productSubscriptions: [], productPayments: [] };
  const user = { id: 'u1', name: 'Mira' };
  let saves = 0;
  const sys = new SubscriptionSystem({ db, users: () => [user], saveDb: () => { saves += 1; }, now: () => now });
  sys.setConfig({ plans: sys.plans().map(plan => ({ ...plan, priceMinor: 0, currency: 'INR' })) });

  assert.equal(sys.summary('u1').selfServeEnabled, true);
  assert.equal(sys.summary('u1').checkoutEnabled, false);
  assert.throws(() => sys.activateFreePlan('u1', 'nonexistent'), error => error.code === 'invalid-plan');

  const savesBeforeConfig = saves;
  sys.setConfig({ selfServeEnabled: false });
  assert.equal(sys.summary('u1').selfServeEnabled, false);
  assert.throws(() => sys.activateFreePlan('u1', 'monthly', now), error => error.code === 'free-self-serve-disabled');
  sys.setConfig({ selfServeEnabled: true });

  const monthly = sys.activateFreePlan('u1', 'monthly', now);
  assert.equal(monthly.kind, 'free');
  assert.equal(monthly.planId, 'monthly');
  assert.equal(monthly.planPrice, 'Free');
  assert.equal(monthly.source, 'self-serve-free');
  assert.equal(monthly.paymentId, null);
  assert.equal(monthly.status, 'active');
  assert.equal(monthly.expiresAt, Date.UTC(2030, 1, 15));
  assert.equal(saves, savesBeforeConfig + 3);

  now += 3 * 86400000;
  const yearly = sys.activateFreePlan('u1', 'yearly', now);
  assert.equal(yearly.planId, 'yearly');
  assert.equal(db.productSubscriptions[0].status, 'superseded');
  assert.equal(sys.current('u1').id, yearly.id);

  now += 86400000;
  const cancelled = sys.cancelByUser('u1', now);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelledBy, 'u1');
  assert.equal(sys.current('u1'), null);
  assert.throws(() => sys.cancelByUser('u1', now), error => error.code === 'missing-subscription');
});
