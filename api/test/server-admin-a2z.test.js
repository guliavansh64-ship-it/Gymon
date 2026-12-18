/* A-to-Z real HTTP end-to-end integration tests for the Wave 2A Admin Portal,
   RBAC, Analytics/CSV Export, User/Auth/Contacts governance, Catalogue CMS,
   Settings -> /api/config reflection, Security Center & session revocation,
   Sanitized Backups & Restore, Campaigns -> In-App Notifications, Payments
   Record/Refund/Export, and AI Coach provider/stats safeguards. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://localhost:8080';
const SUPER_PW = 'Correct-Horse-Battery-99!';
const STAFF_PW = 'Staff-Secure-Passphrase-42!';
const USER_PW = 'Member-Secure-Passphrase-77!';

function extractCookie(headers, name) {
  const prefix = `${name}=`;
  const hit = headers.getSetCookie().find(c => c.startsWith(prefix) && !c.startsWith(`${prefix};`));
  return hit ? hit.split(';')[0] : null;
}

async function startServer(t, { seedDb = null, seedCoach = null, env = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-admin-a2z-'));
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dataDir, 'secret'), secret, { mode: 0o600 });

  const db = seedDb || { users: [], creds: [], subs: [], invites: [] };
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(db));

  if (seedCoach) {
    fs.writeFileSync(path.join(dataDir, 'coach.json'), JSON.stringify(seedCoach));
  }

  const child = spawn(process.execPath, ['server.js'], {
    cwd: API,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: '0',
      DATA_DIR: dataDir,
      ORIGIN,
      RP_ID: 'localhost',
      PASSWORD_LOGIN: '1',
      TRUST_PROXY: '1',
      AUDIT_LOG: '1',
      ...env,
    },
  });

  const h = { api: '', log: '', dataDir, secret };
  child.stdout.on('data', d => { h.log += d; });
  child.stderr.on('data', d => { h.log += d; });
  t.after(() => {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const port = await boundPort(child, () => h.log);
  h.api = `http://127.0.0.1:${port}`;
  h.stackFrames = () => h.log.split('\n').filter(line => /^\s+at /.test(line)).length;

  h.req = async (method, route, { body, cookie, ip = '198.51.100.10', headers = {} } = {}) => {
    const reqHeaders = {
      'Sec-Fetch-Site': 'same-origin',
      'X-Forwarded-For': ip,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };
    const res = await fetch(`${h.api}${route}`, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return {
      status: res.status,
      headers: res.headers,
      body: parsed,
      text,
      adminCookie: extractCookie(res.headers, 'gymon_admin'),
      userCookie: extractCookie(res.headers, 'gymsid'),
    };
  };

  return h;
}

test('A2Z Admin Part 1: Super Admin setup/login, RBAC isolation, analytics/CSV export, user update, auth policy/sessions, and contact exceptions', async t => {
  const now = Date.now();
  const charlieId = 'u_charlie_1';
  const h = await startServer(t, {
    seedDb: {
      users: [
        {
          id: charlieId,
          name: 'Charlie',
          created: new Date(now - 2 * 86400000).toISOString(),
          lastPull: now - 3600000,
          contacts: {
            email: { address: 'charlie@example.test' },
            phone: { number: '+919876540000' },
          },
        },
      ],
      creds: [],
      subs: [],
      invites: [],
    },
  });

  // 1. Setup primary Super Admin and verify dedicated cookie login flow
  const setup = await h.req('POST', '/api/admin/auth/setup', {
    body: { username: 'superadmin', password: SUPER_PW },
    ip: '198.51.100.20',
  });
  assert.equal(setup.status, 200, setup.text);
  assert.equal(setup.body.admin.role, 'super_admin');
  assert.equal(setup.body.admin.owner, true);
  assert.ok(setup.adminCookie);

  assert.equal((await h.req('POST', '/api/admin/auth/logout', { body: {}, cookie: setup.adminCookie })).status, 200);
  const superLogin = await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'superadmin', password: SUPER_PW },
    ip: '198.51.100.21',
  });
  assert.equal(superLogin.status, 200);
  const superCookie = superLogin.adminCookie;
  assert.ok(superCookie);

  const me = await h.req('GET', '/api/admin/me', { cookie: superCookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.admin.role, 'super_admin');
  assert.ok(Array.isArray(me.body.admin.permissions));

  // 2. Create role-scoped admins (Finance Manager & Content Manager) and verify backend RBAC
  const rolesRes = await h.req('GET', '/api/admin/roles', { cookie: superCookie });
  assert.equal(rolesRes.status, 200);
  assert.ok(rolesRes.body.roles.some(r => r.id === 'finance_manager'));
  assert.ok(rolesRes.body.roles.some(r => r.id === 'content_manager'));

  const createFin = await h.req('POST', '/api/admin/admins', {
    cookie: superCookie,
    body: { username: 'fin_mgr', password: STAFF_PW, role: 'finance_manager' },
  });
  assert.equal(createFin.status, 201, createFin.text);
  assert.equal(createFin.body.admin.role, 'finance_manager');

  const createContent = await h.req('POST', '/api/admin/admins', {
    cookie: superCookie,
    body: { username: 'cnt_mgr', password: STAFF_PW, role: 'content_manager' },
  });
  assert.equal(createContent.status, 201, createContent.text);
  assert.equal(createContent.body.admin.role, 'content_manager');

  const adminsList = await h.req('GET', '/api/admin/admins', { cookie: superCookie });
  assert.equal(adminsList.status, 200);
  assert.equal(adminsList.body.admins.length, 3);

  const finLogin = await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'fin_mgr', password: STAFF_PW },
    ip: '198.51.100.22',
  });
  assert.equal(finLogin.status, 200);
  const finCookie = finLogin.adminCookie;

  const cntLogin = await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'cnt_mgr', password: STAFF_PW },
    ip: '198.51.100.23',
  });
  assert.equal(cntLogin.status, 200);
  const cntCookie = cntLogin.adminCookie;

  // Finance Manager allowed on payments/analytics/overview; denied on catalogue/backups/settings/roles
  assert.equal((await h.req('GET', '/api/admin/payments', { cookie: finCookie })).status, 200);
  assert.equal((await h.req('GET', '/api/admin/analytics?days=7', { cookie: finCookie })).status, 200);

  const finEx = await h.req('GET', '/api/admin/exercises', { cookie: finCookie });
  assert.equal(finEx.status, 403);
  assert.equal(finEx.body.code, 'forbidden');

  const finRestore = await h.req('POST', '/api/admin/backups/restore', {
    cookie: finCookie,
    body: { backupId: 'x.json', confirmPhrase: 'RESTORE BACKUP' },
  });
  assert.equal(finRestore.status, 403);
  assert.equal(finRestore.body.code, 'forbidden');

  // Content Manager allowed on catalogue & coach; denied on payments & backups
  assert.equal((await h.req('GET', '/api/admin/exercises?limit=5', { cookie: cntCookie })).status, 200);
  assert.equal((await h.req('GET', '/api/admin/coach', { cookie: cntCookie })).status, 200);
  assert.equal((await h.req('GET', '/api/admin/payments', { cookie: cntCookie })).status, 403);

  // 3. Register regular users and upload workout state for Alice
  const aliceReg = await h.req('POST', '/api/register/password', {
    body: { name: 'Alice', password: USER_PW },
    ip: '198.51.100.30',
  });
  assert.equal(aliceReg.status, 200);
  const aliceId = aliceReg.body.user.id;
  const aliceCookie = aliceReg.userCookie;

  const bobReg = await h.req('POST', '/api/register/password', {
    body: { name: 'Bob', password: USER_PW },
    ip: '198.51.100.31',
  });
  assert.equal(bobReg.status, 200);
  const bobCookie = bobReg.userCookie;

  // Regular user cannot reach admin endpoints
  assert.equal((await h.req('GET', '/api/admin/overview?days=30', { cookie: aliceCookie })).status, 403);

  const today = new Date().toISOString().slice(0, 10);
  const putData = await h.req('PUT', '/api/data', {
    cookie: aliceCookie,
    body: {
      state: {
        _ts: Date.now(),
        unit: 'kg',
        workouts: [{ id: 'w_a2z_1', d: today, name: 'Private Bench Day', entries: [] }],
        routines: [],
      },
    },
  });
  assert.equal(putData.status, 200, putData.text);

  // 4. Overview, Analytics, and Analytics CSV Export
  const overview = await h.req('GET', '/api/admin/overview?days=30', { cookie: superCookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.body.range.days, 30);
  assert.equal(overview.body.overview.totals.totalProfiles, 3);
  assert.ok(overview.body.overview.recentUsers.some(u => u.id === aliceId));
  assert.ok(Array.isArray(overview.body.overview.activity));

  const analytics = await h.req('GET', '/api/admin/analytics?days=7', { cookie: superCookie });
  assert.equal(analytics.status, 200);
  assert.equal(analytics.body.range.days, 7);
  assert.equal(analytics.body.training.loggedWorkouts, 1);
  assert.ok(analytics.body.analytics.retention);
  assert.ok(analytics.body.analytics.conversions);
  assert.ok(analytics.body.analytics.featureUsage);
  const analyticsRaw = JSON.stringify(analytics.body);
  assert.equal(analyticsRaw.includes('charlie@example.test'), false, 'analytics must stay PII-free');
  assert.equal(analyticsRaw.includes('Private Bench Day'), false, 'analytics must not leak workout titles');

  const csvExport = await h.req('GET', '/api/admin/analytics/export?days=7', { cookie: superCookie });
  assert.equal(csvExport.status, 200);
  assert.ok((csvExport.headers.get('content-type') || '').includes('text/csv'));
  assert.ok((csvExport.headers.get('content-disposition') || '').includes('gymon-analytics-'));
  assert.ok(csvExport.text.startsWith('section,metric,periodFrom,periodTo,value\n'));
  assert.ok(csvExport.text.includes('users,totalProfiles,'));
  assert.ok(csvExport.text.includes('training,loggedWorkouts,'));

  // 5. Admin user metadata update
  const updUser = await h.req('POST', '/api/admin/user/update', {
    cookie: superCookie,
    body: {
      id: aliceId,
      displayName: 'Alice Prime',
      tags: ['vip', 'morning', 'VIP'],
      adminMeta: { tier: 'gold', password: 'must-be-stripped', admin: true },
    },
  });
  assert.equal(updUser.status, 200);
  assert.equal(updUser.body.user.displayName, 'Alice Prime');
  assert.deepEqual(updUser.body.user.adminTags, ['vip', 'morning']);
  assert.deepEqual(updUser.body.user.adminMeta, { tier: 'gold' });

  const detail = await h.req('GET', `/api/admin/user?id=${aliceId}`, { cookie: superCookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.user.displayName, 'Alice Prime');
  assert.deepEqual(detail.body.user.adminTags, ['vip', 'morning']);

  // 6. Auth overview, Auth policy update, and session revocation
  const authOverview = await h.req('GET', '/api/admin/auth/overview', { cookie: superCookie });
  assert.equal(authOverview.status, 200);
  assert.equal(authOverview.body.policy.effective.registrationEnabled, true);
  assert.equal(authOverview.body.methods.password.usersWithPassword, 2);

  const policyOff = await h.req('PUT', '/api/admin/auth/policy', {
    cookie: superCookie,
    body: { minPasswordLength: 12, registrationEnabled: false },
  });
  assert.equal(policyOff.status, 200);
  assert.equal(policyOff.body.effective.minPasswordLength, 12);
  assert.equal(policyOff.body.effective.registrationEnabled, false);

  const blockedReg = await h.req('POST', '/api/register/password', {
    body: { name: 'BlockedUser', password: USER_PW },
    ip: '198.51.100.32',
  });
  assert.equal(blockedReg.status, 403);
  assert.equal(blockedReg.body.code, 'registration-disabled');

  const policyOn = await h.req('PUT', '/api/admin/auth/policy', {
    cookie: superCookie,
    body: { registrationEnabled: true, minPasswordLength: 10 },
  });
  assert.equal(policyOn.status, 200);
  assert.equal(policyOn.body.effective.registrationEnabled, true);

  assert.equal((await h.req('GET', '/api/me', { cookie: aliceCookie })).status, 200);
  const revAlice = await h.req('POST', '/api/admin/auth/revoke-sessions', {
    cookie: superCookie,
    body: { userId: aliceId },
  });
  assert.equal(revAlice.status, 200);
  assert.equal(revAlice.body.scope, 'user');
  assert.equal((await h.req('GET', '/api/me', { cookie: aliceCookie })).status, 401);
  assert.equal((await h.req('GET', '/api/me', { cookie: bobCookie })).status, 200);

  const revAll = await h.req('POST', '/api/admin/auth/revoke-sessions', {
    cookie: superCookie,
    body: { all: true },
  });
  assert.equal(revAll.status, 200);
  assert.equal(revAll.body.scope, 'all');
  assert.equal((await h.req('GET', '/api/me', { cookie: bobCookie })).status, 401);

  // 7. Contact verification center & audited verification exception
  const contacts = await h.req('GET', '/api/admin/contacts?filter=email-unverified&q=charlie', { cookie: superCookie });
  assert.equal(contacts.status, 200);
  assert.equal(contacts.body.users.length, 1);
  assert.equal(contacts.body.users[0].id, charlieId);
  assert.equal(contacts.body.users[0].email.verified, false);

  const badEx = await h.req('POST', '/api/admin/contacts/verify-exception', {
    cookie: superCookie,
    body: { userId: charlieId, channel: 'email', reason: '' },
  });
  assert.equal(badEx.status, 400);
  assert.equal(badEx.body.code, 'invalid-reason');

  const okEx = await h.req('POST', '/api/admin/contacts/verify-exception', {
    cookie: superCookie,
    body: { userId: charlieId, channel: 'email', reason: 'Verified government ID at front desk' },
  });
  assert.equal(okEx.status, 200);
  assert.equal(okEx.body.verified, true);
  assert.equal(okEx.body.source, 'admin-exception');
  assert.equal(okEx.body.verifiedBy, 'superadmin');
  assert.equal(okEx.body.exceptionReason, 'Verified government ID at front desk');

  assert.equal(h.stackFrames(), 0, `unexpected server stack trace:\n${h.log}`);
});

test('A2Z Admin Part 2: Catalogue CMS, Settings -> /api/config, Security & session revocation, and Backups & Restore', async t => {
  const now = Date.now();
  const coachErrAt = new Date(now - 60000).toISOString();
  const h = await startServer(t, {
    seedCoach: {
      enabled: true,
      provider: 'builtin',
      authMode: 'instance',
      auth: {},
      models: {},
      providerOptions: {},
      boundUid: {},
      caps: { perProfileDaily: 10, instanceDaily: 0 },
      daily: { date: new Date().toISOString().slice(0, 10), count: 2 },
      community: false,
      web: false,
      maxMessageLen: 1000,
      maxOutputTokens: 16000,
      log: [
        { at: new Date(now - 120000).toISOString(), kind: 'ask', trigger: 'manual', outcome: 'ready', errorClass: null, ms: 420 },
        { at: coachErrAt, kind: 'review', trigger: 'manual', outcome: 'failed', errorClass: 'auth', ms: 180 },
      ],
    },
  });

  // Setup Super Admin & create Finance + Content managers
  const setup = await h.req('POST', '/api/admin/auth/setup', {
    body: { username: 'superadmin', password: SUPER_PW },
    ip: '198.51.100.40',
  });
  assert.equal(setup.status, 200);
  const superCookie = setup.adminCookie;

  assert.equal((await h.req('POST', '/api/admin/admins', {
    cookie: superCookie,
    body: { username: 'cnt_mgr', password: STAFF_PW, role: 'content_manager' },
  })).status, 201);
  assert.equal((await h.req('POST', '/api/admin/admins', {
    cookie: superCookie,
    body: { username: 'fin_mgr', password: STAFF_PW, role: 'finance_manager' },
  })).status, 201);

  const cntCookie = (await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'cnt_mgr', password: STAFF_PW },
    ip: '198.51.100.41',
  })).adminCookie;
  const finCookie = (await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'fin_mgr', password: STAFF_PW },
    ip: '198.51.100.42',
  })).adminCookie;

  // Register a member user for campaigns & payments
  const memberReg = await h.req('POST', '/api/register/password', {
    body: { name: 'MemberOne', password: USER_PW },
    ip: '198.51.100.43',
  });
  assert.equal(memberReg.status, 200);
  const memberId = memberReg.body.user.id;
  const memberCookie = memberReg.userCookie;

  // 1. Catalogue CMS (exercised as Content Manager)
  const listEx = await h.req('GET', '/api/admin/exercises?limit=10', { cookie: cntCookie });
  assert.equal(listEx.status, 200);
  assert.ok(listEx.body.total >= 1);

  const createdEx = await h.req('POST', '/api/admin/exercises', {
    cookie: cntCookie,
    body: {
      name: 'Cable Chest Fly A2Z',
      bodyPart: 'chest',
      target: 'pectorals',
      secondaryMuscles: ['anterior delts'],
      equipment: 'cable',
      difficulty: 'intermediate',
      description: 'Controlled chest fly.',
    },
  });
  assert.equal(createdEx.status, 201, createdEx.text);
  const exId = createdEx.body.exercise.id;
  assert.ok(exId.startsWith('ADM_'));

  const updatedEx = await h.req('PUT', `/api/admin/exercises/${exId}`, {
    cookie: cntCookie,
    body: { difficulty: 'advanced', description: 'Updated A2Z cue.' },
  });
  assert.equal(updatedEx.status, 200);
  assert.equal(updatedEx.body.exercise.difficulty, 'advanced');

  const disabledEx = await h.req('POST', `/api/admin/exercises/${exId}/toggle`, {
    cookie: cntCookie,
    body: { enabled: false },
  });
  assert.equal(disabledEx.status, 200);
  assert.equal(disabledEx.body.exercise.enabled, false);

  const reenabledEx = await h.req('POST', `/api/admin/exercises/${exId}/toggle`, {
    cookie: cntCookie,
    body: { enabled: true },
  });
  assert.equal(reenabledEx.status, 200);
  assert.equal(reenabledEx.body.exercise.enabled, true);

  const savedWorkout = await h.req('POST', '/api/admin/workouts', {
    cookie: cntCookie,
    body: {
      title: 'Upper Hypertrophy A2Z',
      goal: 'hypertrophy',
      difficulty: 'intermediate',
      durationWeeks: 4,
      daysPerWeek: 4,
      exercises: [{ id: exId, sets: 4, reps: '10-12', restSec: 90 }],
    },
  });
  assert.equal(savedWorkout.status, 200);
  const workoutId = savedWorkout.body.workout.id;

  const workoutsList = await h.req('GET', '/api/admin/workouts?q=Hypertrophy', { cookie: cntCookie });
  assert.equal(workoutsList.status, 200);
  assert.ok(workoutsList.body.items.some(w => w.id === workoutId));

  const savedProgram = await h.req('POST', '/api/admin/programs', {
    cookie: cntCookie,
    body: {
      name: 'Foundation Builder A2Z',
      goal: 'hypertrophy',
      difficulty: 'intermediate',
      weeks: 6,
      workoutIds: [workoutId],
    },
  });
  assert.equal(savedProgram.status, 200);
  const programId = savedProgram.body.program.id;

  const programsList = await h.req('GET', '/api/admin/programs?q=Foundation', { cookie: cntCookie });
  assert.equal(programsList.status, 200);
  assert.ok(programsList.body.items.some(p => p.id === programId));

  const pubContent = await h.req('GET', '/api/catalogue/content');
  assert.equal(pubContent.status, 200);
  assert.ok(pubContent.body.customExercises.some(ex => ex.id === exId));
  assert.ok(pubContent.body.workouts.some(w => w.id === workoutId));
  assert.ok(pubContent.body.programs.some(p => p.id === programId));
  assert.equal('createdBy' in pubContent.body.workouts.find(w => w.id === workoutId), false);

  // 2. Site & Brand Settings -> /api/config reflection
  const getSettings = await h.req('GET', '/api/admin/settings', { cookie: superCookie });
  assert.equal(getSettings.status, 200);
  assert.equal(getSettings.body.settings.brand.appName, 'GymOn');

  const putSettings = await h.req('PUT', '/api/admin/settings', {
    cookie: superCookie,
    body: {
      brand: { appName: 'ApexGym', themeDefault: 'light' },
      localization: { defaultLang: 'fr' },
    },
  });
  assert.equal(putSettings.status, 200);
  assert.equal(putSettings.body.settings.brand.appName, 'ApexGym');

  const publicCfg = await h.req('GET', '/api/config');
  assert.equal(publicCfg.status, 200);
  assert.equal(publicCfg.body.default_lang, 'fr');
  assert.equal(publicCfg.body.site.brand.appName, 'ApexGym');
  assert.equal(publicCfg.body.site.brand.themeDefault, 'light');
  assert.equal(publicCfg.body.site.localization.defaultLang, 'fr');

  // 3. Security Center & Admin session revocation
  const secReport = await h.req('GET', '/api/admin/security', { cookie: superCookie });
  assert.equal(secReport.status, 200);
  assert.ok(secReport.body.adminLogins.total >= 3);
  assert.ok(secReport.body.activeAdminSessions.count >= 3);
  assert.equal(secReport.body.storageHealth.writable, true);

  const sessList = await h.req('GET', '/api/admin/security/sessions', { cookie: superCookie });
  assert.equal(sessList.status, 200);
  assert.ok(sessList.body.currentSid);
  const cntSession = sessList.body.sessions.find(s => s.username === 'cnt_mgr' && s.active);
  assert.ok(cntSession);

  const revokeCnt = await h.req('POST', '/api/admin/security/sessions/revoke', {
    cookie: superCookie,
    body: { sid: cntSession.sid },
  });
  assert.equal(revokeCnt.status, 200);
  assert.equal((await h.req('GET', '/api/admin/exercises?limit=1', { cookie: cntCookie })).status, 401);

  // 4. Sanitized Backups & Restore
  // Seed secrets in payment gateway and SMS provider before backup to verify zero secret leakage.
  const gwSecret = 'whsec_a2z_never_export_me_12345';
  const smsSecret = 'sms_api_secret_never_export_me_67890';
  assert.equal((await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: superCookie,
    body: {
      paymentGateway: { provider: 'stripe', publicKey: 'pk_test_a2z', mode: 'test', webhookSecret: gwSecret },
      plans: [
        { id: 'free-starter', name: 'Starter', description: '', durationDays: 30, durationMonths: 0, currency: null, priceMinor: null, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
        { id: 'pro-monthly', name: 'Pro Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'USD', priceMinor: 2999, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
      ],
    },
  })).status, 200);

  assert.equal((await h.req('PUT', '/api/admin/notifications/provider', {
    cookie: superCookie,
    body: { provider: 'sms', settings: { enabled: false, apiKey: smsSecret } },
  })).status, 200);

  const createdBackup = await h.req('POST', '/api/admin/backups/create', {
    cookie: superCookie,
    body: { note: 'A2Z snapshot', includeUserStates: true },
  });
  assert.equal(createdBackup.status, 201, createdBackup.text);
  const backupId = createdBackup.body.backup.id;

  const inspectBackup = await h.req('GET', `/api/admin/backups/${backupId}`, { cookie: superCookie });
  assert.equal(inspectBackup.status, 200);
  assert.equal(inspectBackup.body.checksumValid, true);
  assert.equal('secret' in inspectBackup.body.archive.files, false);
  assert.equal('admin.json' in inspectBackup.body.archive.files, false);
  assert.equal('payment-secrets.json' in inspectBackup.body.archive.files, false);
  assert.equal('notifications/config.json' in inspectBackup.body.archive.files, false);
  const backupJson = inspectBackup.text;
  const adminOnDisk = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'admin.json'), 'utf8'));
  assert.ok(Array.isArray(adminOnDisk.admins) && adminOnDisk.admins.length >= 1);
  for (const adm of adminOnDisk.admins) {
    if (adm.pw) assert.equal(backupJson.includes(adm.pw), false, 'backup must exclude admin password hashes');
  }
  assert.equal(backupJson.includes(h.secret), false, 'backup must exclude instance secret');
  assert.equal(backupJson.includes(gwSecret), false, 'backup must exclude payment webhook secret');
  assert.equal(backupJson.includes(smsSecret), false, 'backup must exclude SMS API key');

  const downloadBackup = await h.req('GET', `/api/admin/backups/${backupId}?download=1`, { cookie: superCookie });
  assert.equal(downloadBackup.status, 200);
  assert.ok((downloadBackup.headers.get('content-disposition') || '').includes(backupId));

  // Mutate live settings, verify restore rejects missing confirmation phrase, then restore cleanly
  assert.equal((await h.req('PUT', '/api/admin/settings', {
    cookie: superCookie,
    body: { brand: { appName: 'TemporaryMutatedName' } },
  })).status, 200);
  assert.equal((await h.req('GET', '/api/config')).body.site.brand.appName, 'TemporaryMutatedName');

  const badRestore = await h.req('POST', '/api/admin/backups/restore', {
    cookie: superCookie,
    body: { backupId, confirmPhrase: 'restore backup' },
  });
  assert.equal(badRestore.status, 400);
  assert.equal(badRestore.body.code, 'confirmation-required');

  const okRestore = await h.req('POST', '/api/admin/backups/restore', {
    cookie: superCookie,
    body: { backupId, confirmPhrase: 'RESTORE BACKUP' },
  });
  assert.equal(okRestore.status, 200, okRestore.text);
  assert.equal(okRestore.body.restored, true);
  assert.equal(okRestore.body.reloaded, true);
  assert.ok(okRestore.body.preRestoreBackupId);
  assert.equal((await h.req('GET', '/api/config')).body.site.brand.appName, 'ApexGym');

  assert.equal(h.stackFrames(), 0, `unexpected server stack trace:\n${h.log}`);
});

test('A2Z Admin Part 3: Campaigns -> In-App Notifications, Payments Record/Refund/Export, and AI Coach safeguards', async t => {
  const now = Date.now();
  const coachErrAt = new Date(now - 60000).toISOString();
  const h = await startServer(t, {
    seedCoach: {
      enabled: true,
      provider: 'builtin',
      authMode: 'instance',
      auth: {},
      models: {},
      providerOptions: {},
      boundUid: {},
      caps: { perProfileDaily: 10, instanceDaily: 0 },
      daily: { date: new Date().toISOString().slice(0, 10), count: 2 },
      community: false,
      web: false,
      maxMessageLen: 1000,
      maxOutputTokens: 16000,
      log: [
        { at: new Date(now - 120000).toISOString(), kind: 'ask', trigger: 'manual', outcome: 'ready', errorClass: null, ms: 420 },
        { at: coachErrAt, kind: 'review', trigger: 'manual', outcome: 'failed', errorClass: 'auth', ms: 180 },
      ],
    },
  });

  const setup = await h.req('POST', '/api/admin/auth/setup', {
    body: { username: 'superadmin', password: SUPER_PW },
    ip: '198.51.100.50',
  });
  assert.equal(setup.status, 200);
  const superCookie = setup.adminCookie;

  assert.equal((await h.req('POST', '/api/admin/admins', {
    cookie: superCookie,
    body: { username: 'fin_mgr', password: STAFF_PW, role: 'finance_manager' },
  })).status, 201);
  const finCookie = (await h.req('POST', '/api/admin/auth/login', {
    body: { username: 'fin_mgr', password: STAFF_PW },
    ip: '198.51.100.51',
  })).adminCookie;

  const memberReg = await h.req('POST', '/api/register/password', {
    body: { name: 'MemberOne', password: USER_PW },
    ip: '198.51.100.52',
  });
  assert.equal(memberReg.status, 200);
  const memberId = memberReg.body.user.id;
  const memberCookie = memberReg.userCookie;

  // Configure a priced plan for payment recording
  assert.equal((await h.req('PUT', '/api/admin/subscriptions/config', {
    cookie: superCookie,
    body: {
      plans: [
        { id: 'free-starter', name: 'Starter', description: '', durationDays: 30, durationMonths: 0, currency: null, priceMinor: null, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
        { id: 'pro-monthly', name: 'Pro Monthly', description: '', durationDays: 0, durationMonths: 1, currency: 'USD', priceMinor: 2999, promotionalPriceMinor: null, enabled: true, visible: true, trialAvailable: false, renewalPolicy: 'manual' },
      ],
    },
  })).status, 200);

  // 1. Campaigns -> In-App User Notifications
  const createCmp = await h.req('POST', '/api/admin/campaigns', {
    cookie: superCookie,
    body: {
      title: 'Spring PR Week',
      body: 'Log three PRs this week!',
      target: 'all',
      channels: ['in_app'],
      promotional: false,
    },
  });
  assert.equal(createCmp.status, 201, createCmp.text);
  const cmpId = createCmp.body.campaign.id;

  const listCmp = await h.req('GET', '/api/admin/campaigns', { cookie: superCookie });
  assert.equal(listCmp.status, 200);
  assert.ok(listCmp.body.campaigns.some(c => c.id === cmpId));

  const pubCmp = await h.req('POST', `/api/admin/campaigns/${cmpId}/publish`, {
    cookie: superCookie,
    body: {},
  });
  assert.equal(pubCmp.status, 200);
  assert.equal(pubCmp.body.campaign.status, 'published');
  assert.equal(pubCmp.body.targeted, 1);
  assert.equal(pubCmp.body.queued, 1);

  const userNotifs = await h.req('GET', '/api/account/notifications', { cookie: memberCookie });
  assert.equal(userNotifs.status, 200);
  assert.equal(userNotifs.body.unreadCount, 1);
  assert.equal(userNotifs.body.notifications[0].campaignId, cmpId);
  const notifId = userNotifs.body.notifications[0].id;

  const markRead = await h.req('POST', '/api/account/notifications/read', {
    cookie: memberCookie,
    body: { ids: [notifId] },
  });
  assert.equal(markRead.status, 200);
  assert.equal(markRead.body.updated, 1);
  assert.equal(markRead.body.unreadCount, 0);

  const unreadAfter = await h.req('GET', '/api/account/notifications?unread=1', { cookie: memberCookie });
  assert.equal(unreadAfter.status, 200);
  assert.equal(unreadAfter.body.notifications.length, 0);
  assert.equal(unreadAfter.body.unreadCount, 0);

  // 6. Payments record, refund, and CSV export (as Finance Manager)
  const recPay = await h.req('POST', '/api/admin/payments/record', {
    cookie: finCookie,
    body: {
      userId: memberId,
      planId: 'pro-monthly',
      amountMinor: 2999,
      currency: 'USD',
      method: 'upi',
      reference: 'UTR-A2Z-2026',
      reason: 'Cashier receipt',
    },
  });
  assert.equal(recPay.status, 200, recPay.text);
  const paymentId = recPay.body.payment.id;
  assert.equal(recPay.body.payment.status, 'paid');
  assert.equal(recPay.body.reconciliation.netRevenueMinor, 2999);

  const refundPay = await h.req('POST', '/api/admin/payments/refund', {
    cookie: finCookie,
    body: { paymentId, amountMinor: 999, reason: 'Promo discount adjustment' },
  });
  assert.equal(refundPay.status, 200, refundPay.text);
  assert.equal(refundPay.body.payment.refundStatus, 'partial');
  assert.equal(refundPay.body.payment.refundedMinor, 999);
  assert.equal(refundPay.body.reconciliation.netRevenueMinor, 2000);

  const payCsv = await h.req('GET', '/api/admin/payments/export', { cookie: finCookie });
  assert.equal(payCsv.status, 200);
  assert.ok((payCsv.headers.get('content-type') || '').includes('text/csv'));
  assert.ok(payCsv.text.includes(paymentId));
  assert.ok(payCsv.text.includes('UTR-A2Z-2026'));

  // Enriched overview data shows live user/plan names, revenue counts, and system inventory
  const ovAfterPay = await h.req('GET', '/api/admin/overview?days=7', { cookie: superCookie });
  assert.equal(ovAfterPay.status, 200);
  assert.equal(ovAfterPay.body.overview.payments.length, 1);
  assert.equal(ovAfterPay.body.overview.payments[0].id, paymentId);
  assert.equal(ovAfterPay.body.overview.payments[0].userName, 'MemberOne');
  assert.equal(ovAfterPay.body.overview.payments[0].planName, 'Pro Monthly');
  assert.equal(ovAfterPay.body.overview.revenue.paidCount, 1);
  assert.equal(typeof ovAfterPay.body.overview.revenue.weeklyRevenueMinor, 'number');
  assert.equal(typeof ovAfterPay.body.overview.revenue.monthlyRevenueMinor, 'number');
  assert.ok(ovAfterPay.body.overview.plans.total >= 2);
  assert.ok(ovAfterPay.body.overview.admins.total >= 2);
  assert.equal(typeof ovAfterPay.body.overview.catalogue.exercises, 'number');

  // 7. AI Coach: hidden OpenAI/Codex/ChatGPT providers, rejection on config/connect, and usageStats without raw apiKey
  for (const hidden of ['openai', 'codex', 'chatgpt']) {
    const cfgDenied = await h.req('POST', '/api/admin/coach/config', {
      cookie: superCookie,
      body: { provider: hidden },
    });
    assert.equal(cfgDenied.status, 400, `${hidden} config should be refused`);
    assert.equal(cfgDenied.body.code, 'provider-disabled');

    const connDenied = await h.req('POST', '/api/admin/coach/connect', {
      cookie: superCookie,
      body: { provider: hidden, type: 'apikey', token: 'sk-disabled-test' },
    });
    assert.equal(connDenied.status, 400, `${hidden} connect should be refused`);
    assert.equal(connDenied.body.code, 'provider-disabled');
  }

  const coachSecret = 'sk-ant-api03-a2z-secret-key-99999999';
  const connectAnt = await h.req('POST', '/api/admin/coach/connect', {
    cookie: superCookie,
    body: { provider: 'anthropic', type: 'apikey', token: coachSecret, account: 'ops@example.test' },
  });
  assert.equal(connectAnt.status, 200);

  const coachStatus = await h.req('GET', '/api/admin/coach', { cookie: superCookie });
  assert.equal(coachStatus.status, 200);
  const providerIds = coachStatus.body.providers.map(p => p.id);
  assert.equal(providerIds.includes('openai'), false);
  assert.equal(providerIds.includes('codex'), false);
  assert.equal(providerIds.includes('chatgpt'), false);
  assert.equal(coachStatus.body.providers.find(p => p.id === 'anthropic').connected, true);
  assert.equal(coachStatus.body.usageStats.totalJobs, 2);
  assert.equal(coachStatus.body.usageStats.succeeded, 1);
  assert.equal(coachStatus.body.usageStats.failed, 1);
  assert.equal(coachStatus.body.usageStats.jobsToday, 2);
  assert.equal(coachStatus.body.usageStats.recentErrors.length, 1);
  assert.equal(coachStatus.body.usageStats.recentErrors[0].errorClass, 'auth');
  assert.equal(coachStatus.text.includes(coachSecret), false, 'GET /api/admin/coach must never leak raw API key');

  assert.equal(h.stackFrames(), 0, `unexpected server stack trace:\n${h.log}`);
});
