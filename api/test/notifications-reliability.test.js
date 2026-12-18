// The parts of the notification core that only show up over time: a reminder that must still
// arrive after the process was down for a day, an event that must not be burnt while its channel
// is off, a per-channel template edit that must not reset its siblings, and the retry ceiling.
// Regression tests for #reliability-pass (2026-12-13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NotificationConfigStore } from '../notifications/config-store.js';
import { NotificationDeliveryLogger } from '../notifications/delivery-logger.js';
import { NotificationManager } from '../notifications/manager.js';
import { NotificationScheduler } from '../notifications/scheduler.js';

const DAY = 86400000;
const START = 1_800_000_000_000;

function fixture({ enabled = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-reliability-'));
  const config = new NotificationConfigStore({ dir, secret: 'reliability-test-secret-0123456789' });
  const clock = { now: START };
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json'), now: () => clock.now });
  const users = [{
    id: 'u1', name: 'Mira',
    contacts: { email: { address: 'mira@example.test', verifiedAt: 1 }, phone: { number: '+919876543210', verifiedAt: 1 } },
    notificationPreferences: { transactional: { sms: true, whatsapp: true, email: false }, marketing: false },
  }];
  const manager = new NotificationManager({ config, logger, users: () => users, now: () => clock.now, fetchImpl: async () => { throw new Error('unexpected fetch'); } });
  if (enabled) {
    config.saveProvider('sms', { apiKey: 'sms-key', enabled: true, testPhone: '+919876543210' });
    const events = structuredClone(config.state.events);
    for (const event of ['trial.activated', 'trial.ending_3_days', 'trial.ending_1_day', 'trial.expired', 'trial.after_expiry', 'admin.announcement']) events[event].sms = true;
    config.updateEvents(events);
  }
  return { dir, config, logger, manager, users, clock };
}

function schedulerFor(f, subscriptions, hooks = {}) {
  return new NotificationScheduler({
    users: () => f.users, subscriptions: () => subscriptions, manager: f.manager,
    save: () => {}, now: () => f.clock.now, intervalMs: 60000, ...hooks,
  });
}

const trialRow = (msLeft) => [{
  id: 'sub_1', userId: 'u1', kind: 'trial', planId: 'trial', planName: '7-day free trial',
  status: 'active', expiresAt: START + msLeft, paymentId: null,
}];

test('a reminder that was missed still goes out once the window is reached', async () => {
  const f = fixture();
  // One tick a day after the 3-day window opened: the old exact `remaining === 3` test sent nothing.
  const subs = trialRow(2 * DAY);
  const scheduler = schedulerFor(f, subs);
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 1);
  const [job] = f.logger.state.jobs;
  assert.equal(job.event, 'trial.ending_3_days');
  assert.equal(job.variables.remaining_days, '2');

  // The same window again (the tick runs every minute): the dedupe key keeps it to one delivery.
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 1);

  // A day later it is the 1-day notice's turn, and only once.
  f.clock.now += DAY;
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 2);
  assert.equal(f.logger.state.jobs[1].event, 'trial.ending_1_day');
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 2);
});

test('reaching expiry flips the record, reports it once, and queues the expiry notice', async () => {
  const f = fixture();
  const subs = trialRow(-1000);
  const reported = [];
  const scheduler = schedulerFor(f, subs, { onExpired: (sub, user) => reported.push([sub.id, user.id, sub.kind]) });
  await scheduler.tick();
  assert.equal(subs[0].status, 'expired');
  assert.deepEqual(reported, [['sub_1', 'u1', 'trial']]);
  assert.equal(f.logger.state.jobs.length, 1);
  assert.equal(f.logger.state.jobs[0].event, 'trial.expired');
  await scheduler.tick();
  assert.equal(reported.length, 1);
  assert.equal(f.logger.state.jobs.length, 1);
});

test('post-expiry follow-up uses the configurable delay and queues only once', async () => {
  const f = fixture();
  const sub = { id: 'sub_old', userId: 'u1', kind: 'trial', planName: 'Trial', status: 'expired', expiresAt: START - DAY, expiredAt: START - DAY };
  const scheduler = schedulerFor(f, [sub]);
  f.clock.now = START + DAY;
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 0);
  f.config.updateReminders({ afterExpiryDays: 2 });
  f.clock.now += DAY;
  await scheduler.tick();
  assert.equal(f.logger.state.jobs[0].event, 'trial.after_expiry');
  await scheduler.tick();
  assert.equal(f.logger.state.jobs.length, 1);
});

test('announcement can be scheduled durably and promotional messages require marketing consent', async () => {
  const f = fixture();
  f.config.saveProvider('sms', { apiKey: 'sms-key', enabled: true, testPhone: '+919876543210' });
  f.clock.now += 10_000;
  const when = f.clock.now + 60_000;
  const promo = await f.manager.enqueueEvent(f.users[0], 'admin.announcement', 'campaign-1', {
    announcement_content: 'GymOn offer', promotional: true,
  }, { channels: ['sms'], scheduledAt: when });
  assert.equal(promo.queued, 0);
  f.users[0].notificationPreferences.marketing = true;
  const queued = await f.manager.enqueueEvent(f.users[0], 'admin.announcement', 'campaign-2', {
    announcement_content: 'GymOn offer', promotional: true,
  }, { channels: ['sms'], scheduledAt: when });
  assert.equal(queued.queued, 1);
  assert.equal(f.logger.state.jobs[0].nextAt, when);
  assert.equal(f.logger.state.jobs[0].variables.announcement_content, 'GymOn offer');
});

test('an event blocked by a disabled channel is not burnt and sends once the channel is on', async () => {
  const f = fixture({ enabled: false });
  const user = f.users[0];
  const key = 'subscription:sub_1:activated:u1';

  const first = await f.manager.enqueueEvent(user, 'trial.activated', 'subscription:sub_1:activated');
  assert.equal(first.queued, 0);
  assert.equal(f.logger.hasEvent(key), false, 'a skipped event must not be remembered');

  f.config.saveProvider('sms', { apiKey: 'sms-key', enabled: true, testPhone: '+919876543210' });
  const events = structuredClone(f.config.state.events);
  events['trial.activated'].sms = true;
  f.config.updateEvents(events);

  const second = await f.manager.enqueueEvent(user, 'trial.activated', 'subscription:sub_1:activated');
  assert.equal(second.queued, 1);
  assert.equal(f.logger.hasEvent(key), true);
  assert.equal(f.logger.state.jobs.length, 1);
});

test('editing one channel of a template keeps the event’s other channels', () => {
  const f = fixture();
  const before = f.config.state.templates['trial.activated'];
  const emailBefore = before.email.content;
  f.config.updateTemplates({ 'trial.activated': { sms: { content: 'Hi {{user_name}}, your trial is on.' } } });
  const after = f.config.state.templates['trial.activated'];
  assert.equal(after.sms.content, 'Hi {{user_name}}, your trial is on.');
  assert.equal(after.sms.enabled, true);
  assert.equal(after.email.content, emailBefore, 'the email row must survive an sms-only save');
});

test('retries stop at two attempts and the wait is clamped to the allowed range', () => {
  const f = fixture();
  f.logger.enqueue({ dedupeKey: 'retry-1', event: 'trial.activated', channel: 'sms', userId: 'u1' });
  const job = f.logger.state.jobs[0];

  f.logger.finishJob(job, { retryAfterMs: 5 });
  assert.equal(job.status, 'queued');
  assert.equal(job.attempts, 1);
  assert.equal(job.nextAt, START + 1000, 'below the floor is clamped up');

  f.logger.finishJob(job, { retryAfterMs: 99_999_999 });
  assert.equal(job.attempts, 2);
  assert.equal(job.nextAt, START + 3600000, 'above the ceiling is clamped down');

  f.logger.finishJob(job, { retryAfterMs: 5000 });
  assert.equal(f.logger.state.jobs.length, 0, 'a third attempt is not allowed');
});
