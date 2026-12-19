import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort, writeTestAdmin } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const ORIGIN = 'http://localhost:8080';

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-subs-free-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  const adminCookie = writeTestAdmin(dataDir, SECRET);
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [], creds: [], subs: [], invites: [] }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN, RP_ID: 'localhost', TRUST_PROXY: '1' }
  });
  const h = { api: '', log: '', dataDir, adminCookie };
  child.stdout.on('data', d => { h.log += d; });
  child.stderr.on('data', d => { h.log += d; });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.api = `http://127.0.0.1:${await boundPort(child, () => h.log)}`;
  h.req = async (method, p, { body, cookie, ip = '198.51.100.10' } = {}) => {
    const r = await fetch(`${h.api}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', 'X-Forwarded-For': ip, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = r.headers.getSetCookie().find(c => c.startsWith('gymsid=') && !c.startsWith('gymsid=;'));
    return { status: r.status, body: await r.json(), cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  return h;
}

test('self-serve Gmail/phone contact saving, admin visibility, trial eligibility, and free plan lifecycle work end-to-end', async t => {
  const h = await startServer(t);

  // Password login is enabled by default without PASSWORD_LOGIN env var.
  const cfg = await h.req('GET', '/api/config');
  assert.equal(cfg.body.password_login, true);

  // Unauthenticated calls are refused.
  assert.equal((await h.req('PUT', '/api/account/contacts', { body: { email: 'a@gmail.com', phone: '9876543210' } })).status, 401);
  assert.equal((await h.req('POST', '/api/subscription/activate', { body: { planId: 'monthly' } })).status, 401);
  assert.equal((await h.req('POST', '/api/subscription/cancel')).status, 401);

  // Register two users via password auth.
  const reg1 = await h.req('POST', '/api/register/password', { body: { name: 'Maya', password: 'correct horse battery staple' } });
  assert.equal(reg1.status, 200);
  const c1 = reg1.cookie;
  assert.ok(c1);

  const reg2 = await h.req('POST', '/api/register/password', { body: { name: 'Leo', password: 'correct horse battery staple' }, ip: '198.51.100.11' });
  assert.equal(reg2.status, 200);
  const c2 = reg2.cookie;

  // publicUser / /api/me remains leak-free.
  const me1 = await h.req('GET', '/api/me', { cookie: c1 });
  assert.deepEqual(Object.keys(me1.body.user).sort(), ['admin', 'id', 'name']);

  // Initially contacts are missing.
  const contacts0 = await h.req('GET', '/api/account/contacts', { cookie: c1 });
  assert.equal(contacts0.status, 200);
  assert.equal(contacts0.body.missingContacts, true);
  assert.equal(contacts0.body.selfServeContactSave, true);

  // Email OTP endpoint keeps returning 503 documentation-unavailable.
  const emailStart = await h.req('POST', '/api/account/contacts/email/start', { cookie: c1, body: { email: 'maya@gmail.com' } });
  assert.equal(emailStart.status, 503);
  assert.equal(emailStart.body.code, 'documentation-unavailable');

  // Validation errors on PUT /api/account/contacts.
  assert.equal((await h.req('PUT', '/api/account/contacts', { cookie: c1, body: { email: 'bad', phone: '9876543210' } })).status, 400);
  assert.equal((await h.req('PUT', '/api/account/contacts', { cookie: c1, body: { email: 'maya@gmail.com', phone: '123' } })).status, 400);

  // Save contacts on Maya.
  const saved1 = await h.req('PUT', '/api/account/contacts', { cookie: c1, body: { email: ' Maya.Train@gmail.com ', phone: '+91 98765-43210' } });
  assert.equal(saved1.status, 200);
  assert.equal(saved1.body.ok, true);
  assert.equal(saved1.body.missingContacts, false);
  assert.equal(saved1.body.contacts.email.address, 'maya.train@gmail.com');
  assert.equal(saved1.body.contacts.email.source, 'self-attested');
  assert.equal(saved1.body.contacts.phone.number, '+919876543210');
  assert.equal(saved1.body.contacts.phone.source, 'self-attested');

  // Cross-account uniqueness enforced for Leo.
  const dupEmail = await h.req('PUT', '/api/account/contacts', { cookie: c2, body: { email: 'MAYA.TRAIN@gmail.com', phone: '5551234567' } });
  assert.equal(dupEmail.status, 409);
  assert.equal(dupEmail.body.code, 'contact-taken');
  const dupPhone = await h.req('PUT', '/api/account/contacts', { cookie: c2, body: { email: 'leo@gmail.com', phone: '919876543210' } });
  assert.equal(dupPhone.status, 409);
  assert.equal(dupPhone.body.code, 'contact-taken');

  // Admin /api/admin/user shows stored contacts.
  const adminDetail = await h.req('GET', `/api/admin/user?id=${me1.body.user.id}`, { cookie: h.adminCookie });
  assert.equal(adminDetail.status, 200);
  assert.deepEqual(adminDetail.body.user.contacts, { email: 'maya.train@gmail.com', emailVerified: true, phone: '+919876543210', phoneVerified: true });

  // Saving contacts makes free trial eligible and self-serve plans available.
  const sub0 = await h.req('GET', '/api/subscription', { cookie: c1 });
  assert.equal(sub0.status, 200);
  assert.equal(sub0.body.selfServeEnabled, true);
  assert.equal(sub0.body.trialEligible, true);

  const disableFreeSwitch = await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: h.adminCookie,
    body: { selfServeEnabled: false },
  });
  assert.equal(disableFreeSwitch.status, 200);
  assert.equal(disableFreeSwitch.body.config.selfServeEnabled, false);
  const deniedFreeActivation = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'monthly' } });
  assert.equal(deniedFreeActivation.status, 403);
  assert.equal(deniedFreeActivation.body.code, 'free-self-serve-disabled');
  const enableFreeSwitch = await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: h.adminCookie,
    body: { selfServeEnabled: true },
  });
  assert.equal(enableFreeSwitch.status, 200);
  // The plans ship with GymOn's own prices (₹99 a week, ₹299 a month, years above them), so a
  // monthly plan is a paid one: without a payment gateway it cannot be activated at all.
  const paidWithoutCheckout = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'monthly' } });
  assert.equal(paidWithoutCheckout.status, 503);
  assert.equal(paidWithoutCheckout.body.code, 'payment-gateway-unconfigured');
  const currentAdminPlans = await h.req('GET', '/api/admin/subscriptions', { cookie: h.adminCookie });
  assert.deepEqual(currentAdminPlans.body.plans.map(p => [p.id, p.priceMinor, p.currency]), [
    ['weekly', 9900, 'INR'], ['monthly', 29900, 'INR'], ['six-months', 149900, 'INR'], ['yearly', 249900, 'INR'],
  ]);
  // A price an operator never set still cannot fall through to a free activation: 409, not 0.
  const cleared = await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: h.adminCookie,
    body: { plans: currentAdminPlans.body.plans.map(plan => ({ ...plan, priceMinor: null, currency: null })) },
  });
  assert.equal(cleared.status, 200);
  const unpricedActivation = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'monthly' } });
  assert.equal(unpricedActivation.status, 409);
  assert.equal(unpricedActivation.body.code, 'plan-not-priced');
  const configureExplicitFreePlans = await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: h.adminCookie,
    body: { plans: currentAdminPlans.body.plans.map(plan => ({ ...plan, priceMinor: 0, currency: 'INR' })) },
  });
  assert.equal(configureExplicitFreePlans.status, 200);

  // Activate free trial.
  const trial = await h.req('POST', '/api/subscription/trial', { cookie: c1, body: {} });
  assert.equal(trial.status, 200);
  assert.equal(trial.body.current.kind, 'trial');
  assert.equal(trial.body.current.status, 'active');

  // Activate a free self-serve plan (supersedes trial).
  const invalidPlan = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'unknown' } });
  assert.equal(invalidPlan.status, 400);
  assert.equal(invalidPlan.body.code, 'invalid-plan');

  const actMonthly = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'monthly' } });
  assert.equal(actMonthly.status, 200);
  assert.equal(actMonthly.body.subscription.kind, 'free');
  assert.equal(actMonthly.body.subscription.planId, 'monthly');
  assert.equal(actMonthly.body.subscription.planPrice, 'Free');
  assert.equal(actMonthly.body.subscription.source, 'self-serve-free');
  assert.equal(actMonthly.body.subscription.paymentId, null);
  assert.equal(actMonthly.body.current.id, actMonthly.body.subscription.id);
  assert.ok(actMonthly.body.history.some(row => row.kind === 'trial' && row.status === 'superseded'));

  // Switch to yearly plan.
  const actYearly = await h.req('POST', '/api/subscription/activate', { cookie: c1, body: { planId: 'yearly' } });
  assert.equal(actYearly.status, 200);
  assert.equal(actYearly.body.current.planId, 'yearly');
  assert.ok(actYearly.body.history.some(row => row.planId === 'monthly' && row.status === 'superseded'));

  // Cancel active plan.
  const cancelled = await h.req('POST', '/api/subscription/cancel', { cookie: c1, body: {} });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.ok, true);
  assert.equal(cancelled.body.current, null);
  assert.equal(cancelled.body.subscription.status, 'cancelled');
  assert.equal(cancelled.body.subscription.cancelledBy, me1.body.user.id);

  // Cancelling again when none is active returns 404.
  const cancelAgain = await h.req('POST', '/api/subscription/cancel', { cookie: c1, body: {} });
  assert.equal(cancelAgain.status, 404);
  assert.equal(cancelAgain.body.code, 'missing-subscription');
});
