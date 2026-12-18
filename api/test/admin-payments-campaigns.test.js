import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SubscriptionSystem, DEFAULT_PLANS } from '../subscriptions/core.js';
import { ContactVerificationService } from '../notifications/contacts.js';
import { NotificationConfigStore } from '../notifications/config-store.js';
import { NotificationDeliveryLogger } from '../notifications/delivery-logger.js';
import { NotificationManager } from '../notifications/manager.js';
import { createNotificationSystem, EVENTS, CHANNELS } from '../notifications/index.js';
import { SmtpEmailService } from '../notifications/providers.js';

const DAY_MS = 86400000;
const SECRET = 'wave1b-super-secret-test-key-0123456789abcdef';

function makeTempDir(prefix = 'gymon-wave1b-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeSmtpServer({ rejectAuth = false } = {}) {
  const received = [];
  const server = net.createServer(socket => {
    let stage = 'cmd';
    let buffer = '';
    let dataBuffer = '';
    let envelope = { from: null, to: [] };

    const send = line => socket.write(line + '\r\n');
    send('220 gymon.local ESMTP Mock');

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (stage === 'data') {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) break;
          dataBuffer += buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          received.push({ ...envelope, raw: dataBuffer });
          envelope = { from: null, to: [] };
          dataBuffer = '';
          stage = 'cmd';
          send('250 2.0.0 Ok: queued as mock_msg_1');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
          send('250-gymon.local');
          send('250 AUTH PLAIN LOGIN');
        } else if (upper.startsWith('AUTH PLAIN ')) {
          if (rejectAuth) send('535 5.7.8 Authentication credentials invalid');
          else send('235 2.7.0 Authentication successful');
        } else if (upper === 'NOOP') {
          send('250 2.0.0 Ok');
        } else if (upper.startsWith('MAIL FROM:')) {
          envelope.from = line.slice(10).trim();
          send('250 2.1.0 Ok');
        } else if (upper.startsWith('RCPT TO:')) {
          envelope.to.push(line.slice(8).trim());
          send('250 2.1.5 Ok');
        } else if (upper === 'DATA') {
          stage = 'data';
          send('354 End data with <CR><LF>.<CR><LF>');
        } else if (upper === 'QUIT') {
          send('221 2.0.0 Bye');
          socket.end();
        } else {
          send('500 unrecognized command');
        }
      }
    });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        received,
        close: () => new Promise(done => server.close(done)),
      });
    });
  });
}

test('SubscriptionSystem reconciles expired trials/plans, handles auto-free renewal, and enforces deletePlan invariants', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let now = Date.UTC(2030, 0, 1);
  let saves = 0;
  const users = [
    { id: 'u1', name: 'Mira', contacts: { email: { address: 'mira@example.test', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 } } },
    { id: 'u2', name: 'Noor', contacts: { email: { address: 'noor@example.test', verifiedAt: 1 }, phone: { number: '+919876543211', verifiedAt: 1 } } },
    { id: 'u3', name: 'Disabled User', disabled: true },
  ];
  const emitted = [];
  const seen = new Set();
  const notifications = {
    enqueueEvent: async (user, event, key, data) => {
      const fullKey = `${key}:${user.id}`;
      if (seen.has(fullKey)) return { duplicate: true, queued: 0 };
      seen.add(fullKey);
      emitted.push({ userId: user.id, event, key, data });
      return { queued: 1, duplicate: false };
    },
  };

  const db = {
    productPlans: [
      ...structuredClone(DEFAULT_PLANS),
      { id: 'free-auto', name: 'Auto Free', description: '', durationDays: 10, durationMonths: 0, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'auto-free' },
      { id: 'custom-temp', name: 'Temp', description: '', durationDays: 5, durationMonths: 0, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
    ],
    productConfig: { trialEnabled: true, trialDays: 7 },
    productSubscriptions: [],
    productPayments: [],
  };
  const sys = new SubscriptionSystem({ db, saveDb: () => { saves += 1; }, users: () => users, notifications, now: () => now, dataDir: dir, secret: SECRET });

  // Invalid renewalPolicy is rejected.
  assert.throws(() => sys.setConfig({ renewalPolicy: 'forever' }), error => error.code === 'invalid-renewal-policy');
  assert.throws(() => sys.setConfig({ plans: [{ ...DEFAULT_PLANS[0], renewalPolicy: 'bad' }] }), error => error.code === 'invalid-renewal-policy');

  // Start trial for u1, auto-free plan for u2, and custom-temp for u3.
  const trial = sys.activateTrial('u1');
  const autoFree = sys.activateFreePlan('u2', 'free-auto', now);
  const customSub = sys.activateFreePlan('u3', 'custom-temp', now);

  // deletePlan refuses deleting while an active subscription references the plan.
  assert.throws(() => sys.deletePlan('custom-temp'), error => error.code === 'plan-has-active-subscriptions');

  // Advance past trial (7d) and custom-temp (5d) but before free-auto (10d).
  now += 8 * DAY_MS;
  const rec1 = sys.reconcileExpired(now);
  assert.equal(rec1.expiredCount, 2);
  assert.equal(rec1.renewedCount, 0);
  assert.equal(db.productSubscriptions.find(s => s.id === trial.id).status, 'expired');
  assert.equal(db.productSubscriptions.find(s => s.id === customSub.id).status, 'expired');
  assert.ok(emitted.some(e => e.userId === 'u1' && e.event === 'subscription.trial.expired'));

  // Calling summary/adminSnapshot/reconcileExpired again is idempotent (no duplicate notifications or redundant saves).
  const savesBefore = saves;
  const recAgain = sys.reconcileExpired(now);
  assert.equal(recAgain.expiredCount, 0);
  assert.equal(saves, savesBefore);
  assert.equal(emitted.filter(e => e.userId === 'u1' && e.event === 'subscription.trial.expired').length, 1);

  // Now custom-temp has no active subscriptions so deletePlan succeeds.
  const del = sys.deletePlan('custom-temp');
  assert.equal(del.deleted, true);
  assert.equal(sys.plans().some(p => p.id === 'custom-temp'), false);

  // Advance past free-auto (10d): u2 renews automatically via summary() calling reconcileExpired().
  now += 3 * DAY_MS;
  const sumU2 = sys.summary('u2');
  assert.ok(sumU2.current);
  assert.equal(sumU2.current.planId, 'free-auto');
  assert.equal(sumU2.current.source, 'auto-free-renewal');
  assert.equal(sumU2.current.renewedFrom, autoFree.id);
  assert.equal(sumU2.current.expiresAt, now + 10 * DAY_MS);
  assert.equal(db.productSubscriptions.find(s => s.id === autoFree.id).status, 'expired');
  assert.ok(emitted.some(e => e.userId === 'u2' && e.event === 'subscription.renewed'));
});

test('Payment gateway secrets stay encrypted outside db.productConfig, checkout fails closed when unconfigured, and HMAC webhooks activate idempotently', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let now = Date.UTC(2030, 1, 1);
  const user = { id: 'u1', name: 'Mira', contacts: { email: { address: 'mira@example.test', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 } } };
  const emitted = [];
  const notifications = {
    enqueueEvent: async (u, event, key, data) => {
      emitted.push({ userId: u.id, event, key, data });
      return { queued: 1 };
    },
  };
  const db = {
    productPlans: [
      { id: 'pro-monthly', name: 'Pro Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 49900, promotionalPriceMinor: 39900, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
      { id: 'free-plan', name: 'Free', description: '', durationDays: 30, durationMonths: 0, currency: null, priceMinor: null, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
    ],
    productConfig: { trialEnabled: true, trialDays: 7 },
    productSubscriptions: [],
    productPayments: [],
  };

  const sys = new SubscriptionSystem({ db, saveDb: () => {}, users: () => [user], notifications, now: () => now, dataDir: dir, secret: SECRET });

  // Checkout disabled by default -> 503 payment-gateway-unconfigured.
  assert.equal(sys.summary('u1').checkoutEnabled, false);
  assert.throws(() => sys.beginCheckout('u1', 'pro-monthly'), error => error.status === 503 && error.code === 'payment-gateway-unconfigured');

  // Empty reconciliation reports zero totals — never invented metrics.
  const emptyRec = sys.paymentReconciliation();
  assert.deepEqual(emptyRec, {
    totalRevenueMinor: 0,
    monthlyRevenueMinor: 0,
    weeklyRevenueMinor: 0,
    refundedMinor: 0,
    netRevenueMinor: 0,
    paidCount: 0,
    pendingCount: 0,
    failedCount: 0,
    refundedCount: 0,
    byCurrency: {},
  });

  // Configure Stripe gateway + webhook secret; secret must never appear in db.productConfig or snapshot.
  const stripeSecret = 'whsec_test_stripe_secret_987654';
  sys.setConfig({
    paymentGateway: { provider: 'stripe', publicKey: 'pk_test_gymon_123', mode: 'test', webhookSecret: stripeSecret },
  });
  assert.equal(JSON.stringify(db.productConfig).includes(stripeSecret), false);
  assert.equal(JSON.stringify(sys.adminSnapshot()).includes(stripeSecret), false);
  assert.equal(sys.config().paymentGateway.hasWebhookSecret, true);
  assert.equal(sys.summary('u1').checkoutEnabled, true);

  const secretsFileRaw = fs.readFileSync(path.join(dir, 'payment-secrets.json'), 'utf8');
  assert.equal(secretsFileRaw.includes(stripeSecret), false);

  // Reloading a new SubscriptionSystem instance recovers the encrypted secret cleanly.
  const reloaded = new SubscriptionSystem({ db, saveDb: () => {}, users: () => [user], notifications, now: () => now, dataDir: dir, secret: SECRET });
  assert.equal(reloaded.config().paymentGateway.hasWebhookSecret, true);

  // Separate secret-file fallback when dataDir is given without an explicit secret string.
  const fallbackDir = makeTempDir('gymon-pay-key-');
  t.after(() => fs.rmSync(fallbackDir, { recursive: true, force: true }));
  const fallbackDb = { productPlans: structuredClone(db.productPlans), productConfig: { trialEnabled: true, trialDays: 7 }, productSubscriptions: [], productPayments: [] };
  const fallbackSys = new SubscriptionSystem({ db: fallbackDb, saveDb: () => {}, users: () => [user], now: () => now, dataDir: fallbackDir });
  fallbackSys.setConfig({ paymentGateway: { provider: 'stripe', publicKey: 'pk_test_fb', mode: 'test', webhookSecret: 'whsec_fallback_999' } });
  assert.ok(fs.existsSync(path.join(fallbackDir, 'payment-secrets.key')));
  assert.equal(fs.readFileSync(path.join(fallbackDir, 'payment-secrets.json'), 'utf8').includes('whsec_fallback_999'), false);
  const fallbackReloaded = new SubscriptionSystem({ db: fallbackDb, saveDb: () => {}, users: () => [user], now: () => now, dataDir: fallbackDir });
  assert.equal(fallbackReloaded.config().paymentGateway.hasWebhookSecret, true);

  // Creating checkout for unpriced free plan fails; priced plan uses server promotionalPriceMinor (39900).
  assert.throws(() => reloaded.beginCheckout('u1', 'free-plan'), error => error.code === 'plan-not-priced');
  const pending = reloaded.beginCheckout('u1', 'pro-monthly');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.amountMinor, 39900);
  assert.equal(pending.currency, 'INR');
  assert.equal(pending.gateway, 'stripe');
  assert.equal(pending.gatewayRef, null);
  assert.equal(pending.refundStatus, 'none');
  assert.equal(pending.refundedMinor, 0);

  // Bad signature or missing signature never marks payment paid.
  const payloadObj = {
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_1', payment_intent: 'pi_test_1', amount_total: 39900, currency: 'inr', metadata: { paymentId: pending.id } } },
  };
  const rawBody = JSON.stringify(payloadObj);
  assert.throws(() => reloaded.verifyWebhook({ provider: 'stripe', rawBody, signature: 't=1700000000,v1=' + '0'.repeat(64) }), error => error.code === 'invalid-webhook-signature');
  assert.throws(() => reloaded.verifyWebhook({ provider: 'stripe', rawBody, signature: '' }), error => error.code === 'invalid-webhook-signature');
  assert.equal(db.productPayments[0].status, 'pending');
  assert.equal(reloaded.current('u1'), null);

  // Tampered amount mismatch is also rejected even if signed.
  const badAmtBody = JSON.stringify({ type: 'payment.succeeded', paymentId: pending.id, amountMinor: 100 });
  const ts = Math.floor(now / 1000);
  const badAmtSig = `t=${ts},v1=${crypto.createHmac('sha256', stripeSecret).update(`${ts}.${badAmtBody}`).digest('hex')}`;
  assert.throws(() => reloaded.verifyWebhook({ provider: 'stripe', rawBody: badAmtBody, signature: badAmtSig }), error => error.code === 'payment-mismatch');
  assert.equal(db.productPayments[0].status, 'pending');

  // Valid Stripe signature confirms payment and activates subscription with server-computed duration.
  const validStripeSig = `t=${ts},v1=${crypto.createHmac('sha256', stripeSecret).update(`${ts}.${rawBody}`).digest('hex')}`;
  const confirmed = reloaded.verifyWebhook({ provider: 'stripe', rawBody, signature: validStripeSig });
  assert.equal(confirmed.handled, true);
  assert.equal(confirmed.duplicate, false);
  assert.equal(confirmed.payment.status, 'paid');
  assert.equal(confirmed.payment.gatewayRef, 'pi_test_1');
  assert.equal(confirmed.subscription.kind, 'paid');
  assert.equal(confirmed.subscription.planId, 'pro-monthly');
  assert.equal(confirmed.subscription.paymentId, pending.id);
  assert.equal(confirmed.subscription.expiresAt, Date.UTC(2030, 2, 1));
  assert.equal(emitted.filter(e => e.event === 'payment.confirmed').length, 1);

  // Replay is idempotent: no duplicate subscription or duplicate payment.confirmed event.
  const replay = reloaded.verifyWebhook({ provider: 'stripe', rawBody, signature: validStripeSig });
  assert.equal(replay.duplicate, true);
  assert.equal(db.productSubscriptions.length, 1);
  assert.equal(emitted.filter(e => e.event === 'payment.confirmed').length, 1);

  // Razorpay hex HMAC webhook failure transition.
  const rzpSecret = 'rzp_webhook_secret_12345';
  reloaded.setConfig({ paymentGateway: { provider: 'razorpay', publicKey: 'rzp_test_1', mode: 'test', webhookSecret: rzpSecret } });
  const pending2 = reloaded.beginCheckout('u1', 'pro-monthly');
  const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_rzp_1', notes: { paymentId: pending2.id } } } }, reason: 'Card declined' });
  const rzpSig = crypto.createHmac('sha256', rzpSecret).update(failBody).digest('hex');
  const failedRes = reloaded.verifyWebhook({ provider: 'razorpay', rawBody: failBody, signature: rzpSig });
  assert.equal(failedRes.payment.status, 'failed');
  assert.equal(failedRes.subscription, null);
});

test('Manual payments, partial & full refunds, filtering, and multi-currency reconciliation totals', () => {
  let now = Date.UTC(2030, 3, 10);
  const users = [
    { id: 'u1', name: 'Mira Kapoor' },
    { id: 'u2', name: 'Leo Verma' },
  ];
  const db = {
    productPlans: [
      { id: 'monthly', name: 'Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 10000, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
      { id: 'usd-pro', name: 'USD Pro', description: '', durationDays: 30, durationMonths: 0, currency: 'USD', priceMinor: 2500, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
    ],
    productConfig: { trialEnabled: true, trialDays: 7 },
    productSubscriptions: [],
    productPayments: [],
  };
  const sys = new SubscriptionSystem({ db, saveDb: () => {}, users: () => users, now: () => now });

  const m1 = sys.recordManualPayment({ userId: 'u1', planId: 'monthly', amountMinor: 10000, currency: 'INR', method: 'upi', reference: 'UTR-991', adminId: 'admin_1', reason: 'Front desk UPI' });
  assert.equal(m1.payment.status, 'paid');
  assert.equal(m1.payment.method, 'upi');
  assert.equal(m1.subscription.status, 'active');

  now += 2 * DAY_MS;
  const m2 = sys.recordManualPayment({ userId: 'u2', planId: 'usd-pro', amountMinor: 2500, currency: 'USD', method: 'cash', reference: 'REC-22', adminId: 'admin_1', reason: 'Cash receipt' });
  assert.equal(m2.payment.currency, 'USD');

  // Partial refund keeps subscription active and records partial state.
  const partial = sys.refundPayment({ paymentId: m1.payment.id, amountMinor: 3000, reason: 'Promo adjustment', adminId: 'admin_1' });
  assert.equal(partial.refundStatus, 'partial');
  assert.equal(partial.refundedMinor, 3000);
  assert.equal(partial.status, 'paid');
  assert.equal(partial.refundedBy, 'admin_1');
  assert.equal(partial.refundReason, 'Promo adjustment');
  assert.ok(partial.refundedAt);
  assert.equal(sys.current('u1').status, 'active');

  // Exceeding remaining refundable balance fails.
  assert.throws(() => sys.refundPayment({ paymentId: m1.payment.id, amountMinor: 7500, reason: 'Too much', adminId: 'admin_1' }), error => error.code === 'invalid-refund-amount');

  // Full remaining refund cancels linked subscription and sets status=refunded.
  const full = sys.refundPayment({ paymentId: m1.payment.id, reason: 'Full cancellation', adminId: 'admin_1' });
  assert.equal(full.refundStatus, 'full');
  assert.equal(full.refundedMinor, 10000);
  assert.equal(full.status, 'refunded');
  assert.equal(sys.current('u1'), null);
  assert.throws(() => sys.refundPayment({ paymentId: m1.payment.id, reason: 'Again', adminId: 'admin_1' }), error => error.code === 'already-refunded');

  // Filtering via listPayments.
  assert.equal(sys.listPayments({ method: 'cash' }).length, 1);
  assert.equal(sys.listPayments({ q: 'Mira' }).length, 1);
  assert.equal(sys.listPayments({ status: 'refunded' }).length, 1);

  // Reconciliation totals by currency.
  const rec = sys.paymentReconciliation();
  assert.equal(rec.totalRevenueMinor, 12500);
  assert.equal(rec.refundedMinor, 10000);
  assert.equal(rec.netRevenueMinor, 2500);
  assert.equal(rec.paidCount, 1);
  assert.equal(rec.refundedCount, 1);
  assert.equal(rec.byCurrency.INR.netRevenueMinor, 0);
  assert.equal(rec.byCurrency.INR.refundedMinor, 10000);
  assert.equal(rec.byCurrency.USD.netRevenueMinor, 2500);
});

test('ContactVerificationService adminContactSummary and audited adminVerifyException enforce invariants', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 1_700_000_000_000;
  let saves = 0;

  const u1 = { id: 'u1', name: 'Mira', contacts: { email: { address: 'mira@example.test' }, phone: { number: '+919876543210', verifiedAt: 100, source: 'self-attested' } } };
  const u2 = { id: 'u2', name: 'Noor', contacts: { email: { address: 'noor@example.test', verifiedAt: 200, source: 'self-attested' } } };
  const u3 = { id: 'u3', name: 'Kai' };
  const db = { users: [u1, u2, u3] };

  const config = new NotificationConfigStore({ dir, secret: SECRET });
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json'), now: () => now });
  const service = new ContactVerificationService({ db, saveDb: () => { saves += 1; }, secret: SECRET, config, deliveryLogger: logger, now: () => now });

  const summary = service.adminContactSummary(db.users);
  assert.deepEqual(summary.counts, {
    total: 3,
    emailVerified: 1,
    emailUnverified: 1,
    emailMissing: 1,
    phoneVerified: 1,
    phoneUnverified: 0,
    phoneMissing: 2,
  });
  assert.equal(service.adminContactSummary(db.users, { filter: 'email-unverified' }).users.length, 1);
  assert.equal(service.adminContactSummary(db.users, { q: 'noor' }).users[0].id, 'u2');

  // Missing reason / short reason / missing contact / invalid channel must fail.
  assert.throws(() => service.adminVerifyException(u1, { channel: 'whatsapp', reason: 'valid reason', adminUsername: 'owner' }), error => error.code === 'invalid-channel');
  assert.throws(() => service.adminVerifyException(u1, { channel: 'email', reason: 'ok', adminUsername: 'owner' }), error => error.code === 'invalid-reason');
  assert.throws(() => service.adminVerifyException(u2, { channel: 'phone', reason: 'Verified in person', adminUsername: 'owner' }), error => error.code === 'missing-contact');
  assert.throws(() => service.adminVerifyException(u1, { channel: 'email', reason: 'Verified in person', adminUsername: '' }), error => error.code === 'invalid-admin');

  // Valid audited exception succeeds and writes audit metadata.
  const res = service.adminVerifyException(u1, { channel: 'email', reason: 'Verified ID at front desk', adminUsername: 'gym_owner' });
  assert.equal(res.verified, true);
  assert.equal(res.source, 'admin-exception');
  assert.equal(res.verifiedBy, 'gym_owner');
  assert.equal(res.exceptionReason, 'Verified ID at front desk');
  assert.equal(u1.contacts.email.verifiedAt, now);
  assert.equal(u1.contacts.email.source, 'admin-exception');
  assert.equal(saves, 1);
});

test('Free SMTP transport, in-app store, delivery retry, and targeted campaigns lifecycle work end-to-end', async t => {
  const dir = makeTempDir();
  const smtp = await makeFakeSmtpServer();
  t.after(async () => {
    await smtp.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let now = Date.UTC(2030, 4, 1);
  const users = [
    {
      id: 'u_sub', name: 'Active Sub',
      contacts: { email: { address: 'sub@example.test', verifiedAt: 1 }, phone: { number: '+919876543201', verifiedAt: 1 } },
      notificationPreferences: { transactional: { sms: true, whatsapp: false, email: true, in_app: true }, marketing: true },
    },
    {
      id: 'u_trial', name: 'Trial User',
      contacts: { email: { address: 'trial@example.test', verifiedAt: 1 }, phone: { number: '+919876543202', verifiedAt: 1 } },
      notificationPreferences: { transactional: { sms: false, whatsapp: false, email: true, in_app: true }, marketing: false },
    },
    {
      id: 'u_exp', name: 'Expired User',
      contacts: { email: { address: 'exp@example.test', verifiedAt: 1 }, phone: { number: '+919876543203', verifiedAt: 1 } },
      notificationPreferences: { transactional: { sms: false, whatsapp: false, email: true, in_app: true }, marketing: true },
    },
  ];
  const subscriptions = [
    { id: 's1', userId: 'u_sub', kind: 'paid', status: 'active', expiresAt: now + 15 * DAY_MS },
    { id: 's2', userId: 'u_trial', kind: 'trial', status: 'active', expiresAt: now + 4 * DAY_MS },
    { id: 's3', userId: 'u_exp', kind: 'paid', status: 'expired', expiresAt: now - 2 * DAY_MS },
  ];

  // Verify new events and channels are registered.
  for (const ev of ['subscription.trial.activated', 'subscription.trial.reminder', 'subscription.trial.expired', 'payment.confirmed', 'subscription.renewed', 'account.alert', 'user.registered', 'subscription.activated', 'subscription.expiring', 'subscription.expired', 'admin.announcement']) {
    assert.ok(EVENTS.includes(ev), `missing event ${ev}`);
  }
  for (const ch of ['sms', 'whatsapp', 'email', 'in_app', 'push']) {
    assert.ok(CHANNELS.includes(ch), `missing channel ${ch}`);
  }

  let fetchCalls = 0;
  const sys = createNotificationSystem({
    dataDir: dir,
    secret: SECRET,
    users: () => users,
    subscriptions: () => subscriptions,
    saveDb: () => {},
    now: () => now,
    fetchImpl: async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return { ok: false, status: 500, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'temporary' }) };
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ status: 'SUCCESS', requestId: 'sms_retry_ok', deliveryReceipt: 'DELIVERED' }) };
    },
  });

  // In-app is enabled by default with zero external credentials.
  assert.equal(sys.config.getProvider('in_app').enabled, true);
  assert.equal((await sys.manager.testConnection('in_app')).ok, true);

  // IndiaMail remains unavailable while free SMTP is configured and encrypted at rest.
  assert.throws(() => sys.config.saveProvider('email', { apiKey: 'x', enabled: true }), error => error.code === 'documentation-unavailable');
  const smtpSaved = sys.config.saveProvider('smtp', {
    enabled: true,
    host: '127.0.0.1',
    port: smtp.port,
    secure: false,
    username: 'gymon@example.test',
    password: 'smtp-secret-password-42',
    senderName: 'GymOn Desk',
    senderEmail: 'gymon@example.test',
    testRecipient: 'sub@example.test',
  });
  assert.equal(smtpSaved.enabled, true);
  assert.equal(smtpSaved.hasPassword, true);
  assert.equal(smtpSaved.maskedPassword, '••••••••');
  assert.equal(sys.config.getSecret('smtp'), 'smtp-secret-password-42');
  const configRaw = fs.readFileSync(path.join(dir, 'notifications', 'config.json'), 'utf8');
  assert.equal(configRaw.includes('smtp-secret-password-42'), false);

  // Real SMTP testConnection & testSend over local TCP socket.
  const conn = await sys.manager.testConnection('smtp');
  assert.equal(conn.ok, true);
  const testEmail = await sys.manager.testSend('smtp', { recipient: 'sub@example.test', content: 'SMTP hello {{user_name}}' });
  assert.equal(testEmail.ok, true);
  assert.equal(smtp.received.length, 1);
  assert.ok(smtp.received[0].raw.includes('SMTP hello GymOn Admin'));

  // Enable email & sms for payment.confirmed and test retryDelivery on a failed SMS delivery.
  sys.config.saveProvider('sms', { apiKey: 'sms-key', enabled: true });
  const events = structuredClone(sys.config.state.events);
  events['payment.confirmed'].sms = true;
  events['payment.confirmed'].email = true;
  events['payment.confirmed'].in_app = true;
  sys.config.updateEvents(events);

  await sys.manager.enqueueEvent(users[0], 'payment.confirmed', 'pay:1', {
    plan_name: 'Pro', expiry_date: '2030-06-01', transaction_id: 'pay_1',
  });
  await sys.manager.processQueue();

  // SMS failed (500); email via SMTP & in_app succeeded.
  const failedSms = sys.logger.list({ channel: 'sms', status: 'failed' });
  assert.equal(failedSms.length, 1);
  assert.equal(smtp.received.length, 2);
  assert.equal(sys.inApp.listForUser('u_sub').length, 1);
  assert.equal(sys.logger.list({ channel: 'in_app', status: 'delivered' }).length, 1);

  // Retry failed SMS delivery -> succeeds on second attempt; non-failed or contact OTP rows cannot be retried.
  const retried = await sys.manager.retryDelivery(failedSms[0].id);
  assert.equal(retried.ok, true);
  assert.equal(retried.delivery.status, 'delivered');
  assert.equal(retried.delivery.retryCount, 1);
  await assert.rejects(() => sys.manager.retryDelivery(failedSms[0].id), error => error.code === 'delivery-not-retryable');
  const otpJob = sys.logger.enqueue({ dedupeKey: 'otp:test', event: 'contact.phone_verification', channel: 'sms', userId: 'u_sub' });
  const otpRow = sys.logger.begin(sys.logger.state.jobs.find(j => j.id === otpJob.id), { userId: 'u_sub', recipient: '+919876543201', provider: 'sms' });
  sys.logger.updateDelivery(otpRow.id, { status: 'failed', error: 'fail' });
  sys.logger.discardJob(sys.logger.state.jobs.find(j => j.id === otpJob.id));
  await assert.rejects(() => sys.manager.retryDelivery(otpRow.id), error => error.code === 'delivery-not-retryable');

  // SMTP auth rejection maps safely without leaking password.
  const badSmtpServer = await makeFakeSmtpServer({ rejectAuth: true });
  t.after(async () => { await badSmtpServer.close(); });
  const badSmtp = new SmtpEmailService({ host: '127.0.0.1', port: badSmtpServer.port, username: 'u', password: 'TOP-SECRET-SMTP-PASSWORD', senderEmail: 'u@example.test' });
  await assert.rejects(() => badSmtp.testConnection(), error => error.code === 'invalid-smtp-credentials' && !error.message.includes('TOP-SECRET-SMTP-PASSWORD'));

  // Targeted campaigns: check all 5 target groups + scheduling + expiry.
  const cAll = sys.campaigns.create({ title: 'All Notice', body: 'Hello everyone', target: 'all', channels: ['in_app'] });
  const cActive = sys.campaigns.create({ title: 'Subscribers Only', body: 'VIP perk', target: 'active_subscribers', channels: ['in_app'] });
  const cTrial = sys.campaigns.create({ title: 'Trial Offer', body: 'Upgrade today', target: 'trial_users', channels: ['in_app'], promotional: true });
  const cExpired = sys.campaigns.create({ title: 'Winback', body: 'Come back', target: 'expired_subscribers', channels: ['in_app'], promotional: true });
  const cSelected = sys.campaigns.create({ title: 'Direct Note', body: 'Just for you', target: 'selected', userIds: ['u_trial'], channels: ['in_app'] });

  assert.deepEqual(sys.campaigns.resolveTargets(cAll).map(u => u.id), ['u_sub', 'u_trial', 'u_exp']);
  assert.deepEqual(sys.campaigns.resolveTargets(cActive).map(u => u.id), ['u_sub']);
  assert.deepEqual(sys.campaigns.resolveTargets(cTrial).map(u => u.id), ['u_trial']);
  assert.deepEqual(sys.campaigns.resolveTargets(cExpired).map(u => u.id), ['u_exp']);
  assert.deepEqual(sys.campaigns.resolveTargets(cSelected).map(u => u.id), ['u_trial']);

  const pubActive = await sys.campaigns.publishCampaign(cActive.id);
  assert.equal(pubActive.targeted, 1);
  assert.equal(pubActive.queued, 1);
  assert.equal(pubActive.campaign.status, 'published');

  // Promotional campaign to u_trial respects marketing: false -> skipped!
  const pubTrial = await sys.campaigns.publishCampaign(cTrial.id);
  assert.equal(pubTrial.targeted, 1);
  assert.equal(pubTrial.queued, 0);
  assert.equal(pubTrial.skipped, 1);

  // Scheduled campaign publishes via scheduler.tick() and expires after expiresAt.
  const cSched = sys.campaigns.create({
    title: 'Scheduled Alert',
    body: 'Maintenance tonight',
    target: 'selected',
    userIds: ['u_exp'],
    channels: ['in_app'],
    scheduledAt: now + 60000,
    expiresAt: now + 120000,
  });
  assert.equal(cSched.status, 'scheduled');

  now += 65000;
  await sys.scheduler.tick();
  assert.equal(sys.campaigns.get(cSched.id).status, 'published');
  assert.ok(sys.inApp.listForUser('u_exp').some(n => n.campaignId === cSched.id));

  // Mark read works per user; expired campaign hides in-app notice and flips campaign status to expired.
  const unreadBefore = sys.inApp.unreadCount('u_exp');
  assert.ok(unreadBefore >= 1);
  const expItems = sys.inApp.listForUser('u_exp');
  assert.equal(sys.inApp.markRead('u_exp', [expItems[0].id]).updated, 1);
  assert.equal(sys.inApp.unreadCount('u_exp'), unreadBefore - 1);

  now += 65000;
  await sys.scheduler.tick();
  assert.equal(sys.campaigns.get(cSched.id).status, 'expired');
  assert.equal(sys.inApp.listForUser('u_exp').some(n => n.campaignId === cSched.id), false);

  // Campaign CRUD: update while draft, lock after publish, delete draft cleanly.
  const cDraft = sys.campaigns.create({ title: 'Draft 1', body: 'Initial body', target: 'all', channels: ['in_app'] });
  const cUpdated = sys.campaigns.update(cDraft.id, { title: 'Draft 1 Edited', body: 'Updated body' });
  assert.equal(cUpdated.title, 'Draft 1 Edited');
  assert.equal(sys.campaigns.delete(cDraft.id).deleted, true);
  assert.equal(sys.campaigns.get(cDraft.id), null);
  assert.throws(() => sys.campaigns.update(cActive.id, { title: 'Should fail' }), error => error.code === 'campaign-locked');

  // campaigns.json and in-app-notifications.json exist on disk.
  assert.ok(fs.existsSync(path.join(dir, 'campaigns.json')));
  assert.ok(fs.existsSync(path.join(dir, 'in-app-notifications.json')));
});

test('ZETpay gateway creates UPI orders, verifies order-status safely, blocks free-activation bypass, and never leaks apiKey', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.UTC(2030, 5, 1);
  const user = { id: 'u1', name: 'Asha Rao', contacts: { email: { address: 'asha@gmail.com', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 } } };
  const db = {
    productPlans: [
      { id: 'monthly', name: 'Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'INR', priceMinor: 49900, promotionalPriceMinor: 39900, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
      { id: 'free-basic', name: 'Basic', description: '', durationDays: 7, durationMonths: 0, currency: 'INR', priceMinor: 0, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
    ],
    productConfig: { trialEnabled: true, trialDays: 7 },
    productSubscriptions: [],
    productPayments: [],
  };

  const calls = [];
  let remoteStatus = 'pending';
  let remoteAmount = 399;
  let remoteCurrency = 'INR';
  const fetchMock = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/api/developer/create-order')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          data: { order_id: 'ZP_ORD_101', payment_url: 'https://pay.zapupi.com/test-order/ZP_ORD_101', amount: 399 },
        }),
      };
    }
    if (String(url).includes('/api/developer/order-status/')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          data: { order_id: 'ZP_ORD_101', status: remoteStatus, amount: remoteAmount, currency: remoteCurrency, transaction_id: 'UTR_998877' },
        }),
      };
    }
    return { ok: false, status: 404, text: async () => JSON.stringify({ success: false, message: 'Not found' }) };
  };

  const sys = new SubscriptionSystem({ db, saveDb: () => {}, users: () => [user], now: () => now, dataDir: dir, secret: SECRET, fetchImpl: fetchMock });

  const zetKey = 'zetpay_test_secret_key_for_unit_test';
  sys.setConfig({
    paymentGateway: { provider: 'zetpay', baseUrl: 'https://zetpay-beta.vercel.app/api/', mode: 'live', enabled: true, apiKey: zetKey },
  });

  // Base URL normalizes trailing /api/, apiKey never appears in db.productConfig/snapshots/payment-secrets plaintext.
  assert.equal(sys.config().paymentGateway.baseUrl, 'https://zetpay-beta.vercel.app');
  assert.equal(sys.config().paymentGateway.hasApiKey, true);
  assert.equal(sys.summary('u1').checkoutEnabled, true);
  assert.equal(JSON.stringify(db.productConfig).includes(zetKey), false);
  assert.equal(JSON.stringify(sys.adminSnapshot()).includes(zetKey), false);
  assert.equal(fs.readFileSync(path.join(dir, 'payment-secrets.json'), 'utf8').includes(zetKey), false);

  // Paid plan cannot bypass checkout via free self-serve activation, while genuinely free plans still work.
  assert.throws(() => sys.activateFreePlan('u1', 'monthly', now), error => error.status === 402 && error.code === 'paid-plan-requires-checkout');
  assert.equal(sys.activateFreePlan('u1', 'free-basic', now).kind, 'free');
  const freeSubscriptionCount = db.productSubscriptions.length;

  // Mocked ZETpay order creation uses rupees and the documented API host; no provider request is made.
  const started = await sys.startCheckout('u1', 'monthly', { origin: 'http://localhost:5173', useEmbedded: true });
  assert.equal(started.paymentUrl, 'https://pay.zapupi.com/test-order/ZP_ORD_101');
  assert.equal(started.orderId, 'ZP_ORD_101');
  assert.equal(started.payment.method, 'upi');
  assert.equal(started.payment.gateway, 'zetpay');
  assert.equal(calls[0].url, 'https://zetpay-beta.vercel.app/api/developer/create-order');
  assert.equal(calls[0].headers['X-ZetAPI-Key'], zetKey);
  assert.equal(calls[0].body.amount, 399);
  assert.equal(calls[0].body.title, 'GymOn Monthly subscription');
  assert.equal(calls[0].body.useEmbedded, true);
  assert.equal(calls[0].body.order_id, undefined);
  assert.equal(calls[0].body.customer_mobile, '9876543210');
  assert.equal(calls[0].body.redirect_url, 'http://localhost:5173/#/checkout/monthly');

  // Reloading SubscriptionSystem recovers encrypted ZetAPI key.
  const reloaded = new SubscriptionSystem({ db, saveDb: () => {}, users: () => [user], now: () => now, dataDir: dir, secret: SECRET, fetchImpl: fetchMock });

  // While ZETpay reports pending, subscription remains unactivated.
  const pendingCheck = await reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id });
  assert.equal(pendingCheck.paid, false);
  assert.equal(pendingCheck.status, 'pending');

  // Only the exact documented provider success state may activate a subscription.
  remoteStatus = 'succeeded';
  const undocumentedStatus = await reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id });
  assert.equal(undocumentedStatus.paid, false);
  assert.equal(db.productSubscriptions.length, freeSubscriptionCount);

  // Tampered remote amount mismatches and refuses activation.
  remoteStatus = 'success';
  remoteAmount = '';
  await assert.rejects(() => reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id }), error => error.code === 'payment-mismatch');
  remoteAmount = 399;
  remoteCurrency = '';
  // ZetAPI's documented response omits currency; the pending GymOn transaction is INR.
  remoteStatus = 'pending';
  const amountOnlyPending = await reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id });
  assert.equal(amountOnlyPending.paid, false);
  remoteStatus = 'success';
  remoteCurrency = 'INR';
  remoteAmount = 398.99; // A one-paise difference must not be accepted.
  await assert.rejects(() => reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id }), error => error.code === 'payment-mismatch');
  remoteAmount = 399.001; // More than two decimal places is invalid, not rounded.
  await assert.rejects(() => reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id }), error => error.code === 'payment-mismatch');
  remoteAmount = 399;
  remoteCurrency = 'USD';
  await assert.rejects(() => reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id }), error => error.code === 'payment-mismatch');
  remoteCurrency = 'INR';
  remoteAmount = 1;
  await assert.rejects(() => reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id }), error => error.code === 'payment-mismatch');

  // Matching amount & success activates paid monthly subscription and supersedes free-basic.
  remoteAmount = 399;
  remoteCurrency = ''; // ZetAPI's documented order-status response omits currency; the stored INR order is authoritative.
  const paidCheck = await reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id });
  assert.equal(paidCheck.paid, true);
  assert.equal(paidCheck.duplicate, false);
  assert.equal(paidCheck.payment.status, 'paid');
  assert.equal(paidCheck.payment.gatewayRef, 'UTR_998877');
  assert.equal(paidCheck.subscription.kind, 'paid');
  assert.equal(paidCheck.subscription.planId, 'monthly');
  assert.equal(reloaded.current('u1').id, paidCheck.subscription.id);

  // Repeat verification is idempotent without hitting remote or creating duplicates.
  const callCountBeforeReplay = calls.length;
  const replay = await reloaded.verifyCheckout({ userId: 'u1', paymentId: started.payment.id });
  assert.equal(replay.paid, true);
  assert.equal(replay.duplicate, true);
  assert.equal(calls.length, callCountBeforeReplay);
});
