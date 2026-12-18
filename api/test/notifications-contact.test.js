import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NotificationConfigStore } from '../notifications/config-store.js';
import { NotificationDeliveryLogger } from '../notifications/delivery-logger.js';
import { ContactVerificationService } from '../notifications/contacts.js';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

function setup({ users = [], now = Date.now, subscriptions = null, fetchImpl = async () => reply(200, { status: 'SUCCESS', requestId: 'sms_otp_1', deliveryReceipt: 'PENDING' }) } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-contact-'));
  const secret = 'test-secret-abcdefghijklmnop-0123456789';
  const config = new NotificationConfigStore({ dir, secret });
  config.saveProvider('sms', { apiKey: 'private-key', enabled: true, simSlot: 0, priority: 'NORMAL' });
  const events = structuredClone(config.state.events);
  events['contact.phone_verification'].sms = true;
  config.updateEvents(events);
  const db = { users };
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json') });
  const service = new ContactVerificationService({ db, saveDb: () => {}, secret, config, deliveryLogger: logger, subscriptions, now, fetchImpl });
  return { dir, db, config, logger, service };
}

test('phone OTP is sent only through configured server-side SMS API; only a hash is stored', async () => {
  const user = { id: 'u1', name: 'Mira' };
  let sentBody;
  let otp;
  const f = setup({ users: [user], fetchImpl: async (_url, opts) => {
    sentBody = JSON.parse(opts.body);
    otp = /(\d{6})/.exec(sentBody.message)?.[1];
    return reply(200, { status: 'SUCCESS', requestId: 'sms_otp_1', deliveryReceipt: 'PENDING' });
  } });
  const result = await f.service.begin(user, 'phone', '+919876543210');
  assert.equal(result.sent, true);
  assert.equal(sentBody.phoneNumber, '+919876543210');
  assert.equal(sentBody.simSlot, 0);
  assert.ok(user.contacts.phone.challenge.hash);
  assert.equal(user.contacts.phone.number, undefined); // an unverified destination is not yet the saved contact
  assert.equal(f.service.view(user).contacts.phone.pendingNumber, '+919876543210');
  assert.equal(JSON.stringify(user.contacts).includes(otp), false);
  assert.equal(JSON.stringify(f.logger.state).includes(otp), false);
  assert.equal(f.service.verify(user, 'phone', otp).verified, true);
  assert.equal(user.contacts.phone.number, '+919876543210');
  assert.ok(user.contacts.phone.verifiedAt);
});

test('phone replacement keeps the old verified number until the replacement OTP succeeds', async () => {
  const oldNumber = '+919876543210';
  const replacement = '+919876543211';
  const user = { id: 'u1', name: 'Mira', contacts: { phone: { number: oldNumber, verifiedAt: 1000 } } };
  const other = { id: 'u2', name: 'Noor' };
  let now = 2_000_000;
  let otp;
  const f = setup({ users: [user, other], now: () => now, fetchImpl: async (_url, opts) => {
    const message = JSON.parse(opts.body).message;
    otp = /(\d{6})/.exec(message)?.[1];
    return reply(200, { status: 'SUCCESS', requestId: 'sms_replacement_1', deliveryReceipt: 'PENDING' });
  } });

  await f.service.begin(user, 'phone', replacement);
  assert.equal(user.contacts.phone.number, oldNumber);
  assert.equal(user.contacts.phone.verifiedAt, 1000);
  assert.equal(f.service.view(user).contacts.phone.number, oldNumber);
  assert.equal(f.service.view(user).contacts.phone.pendingNumber, replacement);
  assert.equal(f.service.view(user).contacts.phone.pending, true);

  await assert.rejects(f.service.begin(other, 'phone', oldNumber), error => error.code === 'contact-taken');
  await assert.rejects(f.service.begin(other, 'phone', replacement), error => error.code === 'contact-taken');

  now += 1000;
  assert.equal(f.service.verify(user, 'phone', otp).verified, true);
  assert.equal(user.contacts.phone.number, replacement);
  assert.equal(user.contacts.phone.verifiedAt, now);
  assert.equal(f.service.view(user).contacts.phone.pendingNumber, null);
  await f.service.begin(other, 'phone', oldNumber); // the released number can now be verified by its new owner
});

test('completing verified email and phone triggers the configured trial activation once', async () => {
  const user = { id: 'u1', name: 'Mira', contacts: { email: { address: 'mira@example.test', verifiedAt: 10 } } };
  const trials = [];
  let otp;
  const f = setup({ users: [user], subscriptions: { activateTrial: id => { trials.push(id); return { id: 'trial-1' }; } }, fetchImpl: async (_url, opts) => {
    otp = /(\d{6})/.exec(JSON.parse(opts.body).message)?.[1];
    return reply(200, { status: 'SUCCESS', requestId: 'sms_otp_1', deliveryReceipt: 'PENDING' });
  } });
  const start = await f.service.begin(user, 'phone', '+919876543210');
  assert.equal(start.sent, true);
  assert.deepEqual(trials, []);
  f.service.verify(user, 'phone', otp);
  assert.deepEqual(trials, ['u1']);
  assert.equal(user.contacts.email.verifiedAt, 10);
});

test('SMS verification is unavailable when its template omits the verification-code variable', async () => {
  const user = { id: 'u1', name: 'Mira' };
  const f = setup({ users: [user] });
  const templates = structuredClone(f.config.state.templates);
  templates['contact.phone_verification'].sms.content = 'GymOn security notice.';
  f.config.updateTemplates(templates);
  assert.equal(f.service.view(user).deliveryAvailability.sms, false);
  await assert.rejects(f.service.begin(user, 'phone', '+919876543210'), error => error.code === 'verification-template-invalid');
});

test('email verification remains disabled instead of using undocumented SMTP or guessed API', async () => {
  const f = setup();
  await assert.rejects(f.service.begin({ id: 'u1', name: 'Mira' }, 'email', 'mira@example.test'), error => error.code === 'documentation-unavailable');
});

test('verified phone contact values are unique across accounts', async () => {
  const f = setup({ users: [
    { id: 'u1', contacts: { phone: { number: '+919876543210', verifiedAt: 1 } } },
  ] });
  await assert.rejects(f.service.begin({ id: 'u3', name: 'Test' }, 'phone', '+919876543210'), error => error.code === 'contact-taken');
});

test('saveContacts validates, normalizes, sets self-attested contacts, and enforces cross-account uniqueness', async () => {
  let now = 5_000_000;
  let saves = 0;
  const u1 = { id: 'u1', name: 'Mira' };
  const u2 = { id: 'u2', name: 'Noor', email: 'noor.signin@gmail.com' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-contact-save-'));
  const secret = 'test-secret-abcdefghijklmnop-0123456789';
  const config = new NotificationConfigStore({ dir, secret });
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json') });
  const db = { users: [u1, u2] };
  const service = new ContactVerificationService({ db, saveDb: () => { saves += 1; }, secret, config, deliveryLogger: logger, now: () => now });

  const initial = service.view(u1);
  assert.equal(initial.missingContacts, true);
  assert.equal(initial.selfServeContactSave, true);

  assert.throws(() => service.saveContacts(u1, {}), error => error.code === 'missing-contacts');
  assert.throws(() => service.saveContacts(u1, { email: 'bad-email', phone: '9876543210' }), error => error.code === 'invalid-email');
  assert.throws(() => service.saveContacts(u1, { email: 'mira@gmail.com', phone: '12345' }), error => error.code === 'invalid-phone');
  assert.throws(() => service.saveContacts(u1, { email: 'noor.signin@gmail.com', phone: '9876543210' }), error => error.code === 'contact-taken');
  assert.equal(saves, 0);

  const saved = service.saveContacts(u1, { email: '  Mira.Fit@Gmail.com ', phone: '(987) 654-3210' });
  assert.equal(saves, 1);
  assert.equal(saved.missingContacts, false);
  assert.equal(saved.contacts.email.address, 'mira.fit@gmail.com');
  assert.equal(saved.contacts.email.source, 'self-attested');
  assert.equal(saved.contacts.email.verifiedAt, now);
  assert.equal(saved.contacts.email.savedAt, now);
  assert.equal(saved.contacts.phone.number, '9876543210');
  assert.equal(saved.contacts.phone.source, 'self-attested');
  assert.equal(saved.contacts.phone.verifiedAt, now);

  // Another user cannot take the same email or phone (whether local digits or E.164-like with +).
  assert.throws(() => service.saveContacts(u2, { email: 'MIRA.FIT@gmail.com' }), error => error.code === 'contact-taken');
  assert.throws(() => service.saveContacts(u2, { phone: '987-654-3210' }), error => error.code === 'contact-taken');
  assert.throws(() => service.saveContacts(u2, { phone: '+9876543210' }), error => error.code === 'contact-taken');

  // Re-saving same user's contacts preserves original verifiedAt while updating savedAt.
  now += 5000;
  const resaved = service.saveContacts(u1, { email: 'mira.fit@gmail.com', phone: '+91 98765-43210' });
  assert.equal(resaved.contacts.email.verifiedAt, 5_000_000);
  assert.equal(resaved.contacts.email.savedAt, 5_005_000);
  assert.equal(resaved.contacts.phone.number, '+919876543210');
  assert.equal(resaved.contacts.phone.verifiedAt, 5_005_000);
  assert.throws(() => service.saveContacts(u2, { phone: '919876543210' }), error => error.code === 'contact-taken');
});
