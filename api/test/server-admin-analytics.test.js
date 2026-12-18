import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort, mintAdminCookie, writeTestAdmin } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const ADMIN_COOKIE = mintAdminCookie(SECRET);
const USER = 'u_analytics_1';
const userCookie = uid => {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  const token = payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `gymsid=${token}`;
};

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-admin-analytics-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  writeTestAdmin(dataDir, SECRET);
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: USER, name: 'Private Analytics User', created: new Date(now - 2 * 86400000).toISOString(), lastPull: now - 3600000,
        contacts: { email: { address: 'private@example.test', verifiedAt: now }, phone: { number: '+15555550123' } } },
      { id: 'u_analytics_disabled', name: 'Disabled User', disabled: true, created: new Date(now - 40 * 86400000).toISOString() },
    ],
    creds: [], subs: [], invites: [],
    productPlans: [], productConfig: { trialEnabled: true, trialDays: 7, paymentGateway: null },
    productSubscriptions: [
      { id: 'sub_trial', userId: USER, status: 'active', kind: 'trial', createdAt: now - 3600000, expiresAt: now + 3 * 86400000 },
      { id: 'sub_expired', userId: USER, status: 'expired', kind: 'manual', createdAt: now - 20 * 86400000, expiresAt: now - 86400000 },
    ],
    productPayments: [],
  }));
  fs.writeFileSync(path.join(dataDir, `state-${USER}.json`), JSON.stringify({
    _ts: now - 3600000,
    workouts: [
      { id: 'w1', d: today, name: 'Private saved workout', entries: [{ id: 'private-exercise', sets: [] }] },
      { id: 'w2', d: today },
    ],
  }));
  fs.mkdirSync(path.join(dataDir, 'notifications'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'notifications', 'deliveries.json'), JSON.stringify({
    v: 1, jobs: [], seen: [], rows: [
      { id: 'delivery_1', requestedAt: now - 1000, status: 'delivered', event: 'trial.activated', channel: 'sms', userId: USER },
      { id: 'delivery_2', requestedAt: now - 1000, status: 'failed', event: 'trial.activated', channel: 'sms', userId: USER },
    ],
  }));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' },
  });
  const h = { dataDir, log: '', now };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const port = await boundPort(child, () => h.log);
  h.api = `http://127.0.0.1:${port}`;
  h.get = async (route, cookie = ADMIN_COOKIE) => {
    const response = await fetch(h.api + route, { headers: cookie ? { Cookie: cookie } : {} });
    return { status: response.status, body: await response.json() };
  };
  return h;
}

test('standalone admin analytics is protected and reports aggregate server records only', async t => {
  const h = await startServer(t);
  assert.equal((await h.get('/api/admin/analytics', '')).status, 401);
  assert.equal((await h.get('/api/admin/analytics', userCookie(USER))).status, 403);

  const result = await h.get('/api/admin/analytics?days=7');
  assert.equal(result.status, 200, h.log);
  const report = result.body;
  assert.equal(report.range.days, 7);
  assert.equal(report.users.totalProfiles, 2);
  assert.equal(report.users.createdInRange, 1);
  assert.equal(report.users.syncedInRange, 1);
  assert.equal(report.contacts.emailVerified, 1);
  assert.equal(report.contacts.phoneVerified, 0);
  assert.equal(report.training.loggedWorkouts, 2);
  assert.equal(report.training.trainingProfiles, 1);
  assert.equal(report.subscriptions.active, 1);
  assert.equal(report.subscriptions.activeTrials, 1);
  assert.equal(report.subscriptions.expiredRecords, 1);
  assert.equal(report.notifications.delivered, 1);
  assert.equal(report.notifications.failed, 1);
  assert.equal(report.operations.storageWritable, true);
  assert.equal(report.payments.available, false);
  assert.equal(report.payments.verifiedRevenueMinor, null);
  assert.equal(report.operations.serverBackupManaged, false);
  const serialized = JSON.stringify(report);
  for (const privateValue of ['Private Analytics User', 'private@example.test', '+15555550123', 'Private saved workout', 'private-exercise', USER, 'u_analytics_disabled']) {
    assert.equal(serialized.includes(privateValue), false, `${privateValue} leaked from the aggregate API`);
  }

  assert.equal((await h.get('/api/admin/analytics?days=14')).status, 400);
  assert.equal(h.log.split('\n').filter(line => /^\s+at /.test(line)).length, 0, h.log);
});

test('overview exposes only the short lists, notes persist, and force sign-out ends old sessions', async t => {
  const h = await startServer(t);
  const overview = await h.get('/api/admin/overview?days=7');
  assert.equal(overview.status, 200, h.log);
  assert.equal(overview.body.range.days, 7);
  assert.equal(overview.body.overview.totals.trialUsers, 1);
  assert.equal(overview.body.overview.totals.activeSubscribers, 0);
  assert.equal(overview.body.overview.revenue.available, false);
  assert.ok(overview.body.overview.recentUsers.some(row => row.name === 'Private Analytics User'));
  assert.equal(overview.body.overview.expiring.length, 1);

  const post = (route, body) => fetch(h.api + route, {
    method: 'POST',
    headers: { Cookie: ADMIN_COOKIE, 'content-type': 'application/json', Origin: 'http://localhost:8080' },
    body: JSON.stringify(body),
  });

  let response = await post('/api/admin/user/note', { id: USER, note: 'Called about the trial.' });
  assert.equal(response.status, 200, h.log);
  const saved = await response.json();
  assert.equal(saved.notes.length, 1);
  const detail = await h.get('/api/admin/user?id=' + USER);
  assert.equal(detail.body.user.adminNotes[0].text, 'Called about the trial.');

  const before = await fetch(h.api + '/api/data', { headers: { Cookie: userCookie(USER) } });
  assert.equal(before.status, 200);
  response = await post('/api/admin/user/logout-all', { id: USER });
  assert.equal(response.status, 200, h.log);
  const after = await fetch(h.api + '/api/data', { headers: { Cookie: userCookie(USER) } });
  assert.equal(after.status, 401, 'the session minted before the admin action no longer works');
});
