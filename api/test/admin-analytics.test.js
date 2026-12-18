import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAdminAnalytics, workoutDay } from '../admin/analytics.js';

const DAY = 86400000;
const now = Date.UTC(2026, 5, 15, 12);
const today = '2026-06-15';

test('admin analytics aggregates real saved records without exposing account or workout details', () => {
  const users = [
    { id: 'u1', name: 'Private Name', created: '2026-06-13T08:00:00.000Z', lastPull: now - 2 * DAY,
      contacts: { email: { address: 'private@example.test', verifiedAt: now }, phone: { number: '+15555550123' } } },
    { id: 'u2', name: 'Disabled Profile', disabled: true, created: '2026-05-01T08:00:00.000Z' },
  ];
  const state = new Map([
    ['u1', { _ts: now - DAY, workouts: [
      { id: 'w1', d: today, name: 'Private workout title', entries: [{ id: 'secret-exercise-id' }] },
      { id: 'w2', d: today },
      { id: 'w3', d: '2026-06-12' },
      { id: 'w4', d: 'not-a-date', start: now - 3 * DAY },
      { id: 'w5' },
      { id: 'old', d: '2026-05-01' },
    ] }],
    ['u2', { workouts: [{ id: 'w6', d: today }] }],
  ]);
  const report = buildAdminAnalytics({
    users,
    readState: id => state.get(id),
    lastSyncOf: (user, S) => Math.max(S?._ts || 0, user.lastPull || 0) || null,
    subscriptions: [
      { status: 'active', kind: 'trial', expiresAt: now + 3 * DAY, createdAt: now - DAY },
      { status: 'active', kind: 'manual', expiresAt: now + 30 * DAY, createdAt: now - 40 * DAY },
      { status: 'expired', kind: 'manual', expiresAt: now - DAY, createdAt: now - 60 * DAY },
    ],
    payments: [{ id: 'payment-not-verified', amount: 100000 }],
    notificationSummary: { delivered: 2, failed: 1, queued: 3, retainedRows: 3, historyLimit: 3000 },
    liveTrainingSessions: 1,
    storageWritable: true,
    auditLoggingEnabled: true,
    dataViewEnabled: false,
    now,
    days: 30,
  });

  assert.deepEqual(report.range, { days: 30, from: '2026-05-17', to: today, bucket: 'day' });
  assert.deepEqual(report.users, {
    totalProfiles: 2, enabledProfiles: 1, disabledProfiles: 1, createdInRange: 1, syncedInRange: 1,
    series: report.users.series,
  });
  assert.equal(report.users.series.length, 30);
  assert.equal(report.users.series.find(row => row.from === '2026-06-13').signups, 1);
  assert.deepEqual(report.contacts, { emailVerified: 1, phoneVerified: 0, bothContactsVerified: 0 });
  assert.equal(report.training.loggedWorkouts, 5);
  assert.equal(report.training.trainingProfiles, 2);
  assert.equal(report.training.undatedWorkoutRecords, 1);
  assert.equal(report.training.series.find(row => row.from === today).loggedWorkouts, 3);
  assert.equal(report.training.series.find(row => row.from === today).trainingProfiles, 2);
  assert.equal(report.subscriptions.active, 2);
  assert.equal(report.subscriptions.activeTrials, 1);
  assert.equal(report.subscriptions.activeManualGrants, 1);
  assert.equal(report.subscriptions.expiringWithin7Days, 1);
  assert.equal(report.subscriptions.expiredRecords, 1);
  assert.equal(report.payments.recordedPayments, 1);
  assert.equal(report.payments.verifiedRevenueMinor, null, 'unverified provider data is never presented as revenue');
  assert.equal(report.payments.available, false);
  assert.equal(report.notifications.failed, 1);
  assert.equal(report.operations.liveTrainingSessions, 1);
  assert.equal(report.operations.storageWritable, true);
  assert.equal(report.operations.serverBackupManaged, false);
  const serialized = JSON.stringify(report);
  for (const privateValue of ['Private Name', 'private@example.test', '+15555550123', 'Private workout title', 'secret-exercise-id', 'u1', 'u2']) {
    assert.equal(serialized.includes(privateValue), false, `${privateValue} must not leave the aggregate report`);
  }
});

test('analytics range is bounded, and 90 days are grouped into weekly buckets', () => {
  const report = buildAdminAnalytics({ now, days: 90 });
  assert.equal(report.range.bucket, 'week');
  assert.equal(report.range.from, '2026-03-18');
  assert.equal(report.users.series.length, 13);
  assert.equal(report.training.series.length, 13);
  assert.equal(report.users.series[0].from, '2026-03-18');
  assert.equal(report.users.series[0].to, '2026-03-24');

  const fallback = buildAdminAnalytics({ now, days: 14 });
  assert.equal(fallback.range.days, 30, 'unsupported ranges fall back to the safe default in the pure helper');
});

test('workout dates reject calendar overflow and fall back to a valid recorded start', () => {
  assert.equal(workoutDay({ d: '2026-02-31', start: now }), today);
  assert.equal(workoutDay({ d: '2026-06-14' }), '2026-06-14');
  assert.equal(workoutDay({ d: 'bad' }), null);
  assert.equal(workoutDay(null), null);
});

test('a custom from/to window is respected and subscription activations land in their bucket', () => {
  const report = buildAdminAnalytics({
    now,
    from: '2026-06-01',
    to: '2026-06-10',
    subscriptions: [
      { status: 'active', kind: 'trial', createdAt: Date.UTC(2026, 5, 5, 9), expiresAt: now + 3 * DAY },
      { status: 'active', kind: 'manual', createdAt: Date.UTC(2026, 4, 5, 9), expiresAt: now + 30 * DAY },
    ],
  });
  assert.equal(report.range.days, 10);
  assert.equal(report.range.from, '2026-06-01');
  assert.equal(report.range.to, '2026-06-10');
  assert.equal(report.range.bucket, 'day');
  assert.equal(report.users.series.length, 10);
  assert.equal(report.subscriptions.series.reduce((sum, row) => sum + row.activated, 0), 1, 'only the activation inside the window is counted');
});

test('a year-long window is grouped by month, not by 53 weekly bars', () => {
  const report = buildAdminAnalytics({ now, days: 365 });
  assert.equal(report.range.bucket, 'month');
  assert.equal(report.range.from, '2025-06-16');
  assert.equal(report.range.to, today);
  assert.equal(report.users.series.length, 13);
});
