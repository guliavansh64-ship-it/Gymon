import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ROLE_IDS,
  ROLES,
  PERMISSIONS,
  defaultPermissionsForRole,
  normalizeRolePermissions,
  hasPermission,
} from '../admin/rbac.js';
import { createAdminAuth } from '../admin-auth.js';
import { createAdminSettings, DEFAULT_SETTINGS } from '../admin/settings.js';
import { createErrorBuffer, redactSensitiveText, buildSecurityReport } from '../admin/security.js';

const SECRET = 'test-secret-key-0123456789abcdef';
const GOOD_PW = 'correct-horse-battery-staple-99';

function makeTempDir(t, prefix = 'gym-rbac-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cookieReq(setCookieHeader, extraHeaders = {}) {
  const cookiePair = String(setCookieHeader || '').split(';')[0];
  return { headers: { cookie: cookiePair, ...extraHeaders } };
}

test('RBAC catalog defines all 6 roles, 30 permissions, and safe permission checks', () => {
  assert.deepEqual(ROLE_IDS, [
    'super_admin',
    'admin',
    'subscription_manager',
    'support_manager',
    'content_manager',
    'finance_manager',
  ]);
  assert.equal(PERMISSIONS.length, 30);
  for (const p of PERMISSIONS) {
    assert.ok(p.id && p.group && p.label);
  }
  for (const id of ROLE_IDS) {
    assert.equal(ROLES[id].id, id);
    assert.ok(ROLES[id].label);
  }

  // Super admin has full control over every permission including backups & roles
  for (const p of PERMISSIONS) {
    assert.equal(hasPermission('super_admin', p.id), true);
    assert.equal(hasPermission(['*'], p.id), true);
  }
  assert.equal(hasPermission({ role: 'super_admin' }, 'backups.manage'), true);
  assert.equal(hasPermission({ role: 'super_admin' }, 'roles.manage'), true);

  // Admin has operational control except destructive DB restore and role governance
  assert.equal(hasPermission('admin', 'users.delete'), true);
  assert.equal(hasPermission('admin', 'settings.manage'), true);
  assert.equal(hasPermission('admin', 'backups.read'), true);
  assert.equal(hasPermission('admin', 'backups.manage'), false);
  assert.equal(hasPermission('admin', 'roles.manage'), false);

  // Specialist roles match exact default permission sets
  assert.deepEqual(defaultPermissionsForRole('subscription_manager'), [
    'overview.read', 'users.read', 'subscriptions.read', 'subscriptions.manage', 'payments.read', 'analytics.read',
  ]);
  assert.deepEqual(defaultPermissionsForRole('support_manager'), [
    'overview.read', 'users.read', 'users.write', 'users.suspend', 'contacts.read',
    'contacts.verify_exception', 'auth.read', 'sessions.revoke', 'notifications.read',
  ]);
  assert.deepEqual(defaultPermissionsForRole('content_manager'), [
    'overview.read', 'catalogue.read', 'catalogue.manage', 'coach.read', 'coach.manage',
  ]);
  assert.deepEqual(defaultPermissionsForRole('finance_manager'), [
    'overview.read', 'subscriptions.read', 'payments.read', 'payments.refund', 'analytics.read',
  ]);

  // Normalization strips unknown/wildcard permissions on non-super_admin and supports map or array
  assert.deepEqual(
    normalizeRolePermissions(['*', 'users.read', 'bogus.perm', 'overview.read'], 'support_manager'),
    ['overview.read', 'users.read']
  );
  assert.deepEqual(
    normalizeRolePermissions({ finance_manager: ['payments.refund', 'nope'] }, 'finance_manager'),
    ['payments.refund']
  );
  assert.deepEqual(normalizeRolePermissions([], 'content_manager'), []);
  assert.equal(
    normalizeRolePermissions(['overview.read'], 'super_admin').includes('backups.manage'),
    true
  );

  // Disabled admin objects never hold permissions
  assert.equal(hasPermission({ role: 'super_admin', disabled: true }, 'users.read'), false);
  assert.equal(hasPermission({ role: 'support_manager', permissions: ['users.read'], disabled: true }, 'users.read'), false);
});

test('legacy single-admin v1 admin.json migrates transparently and accepts legacy 4-part cookies', t => {
  const dir = makeTempDir(t);
  const legacy = {
    id: 'adm_legacy1',
    username: 'rootadmin',
    key: 'rootadmin',
    pw: '$scrypt$v=1$ln=15,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    creds: [{ id: 'cred-1', publicKey: 'pk-secret-1', counter: 2, transports: ['internal'] }],
    sv: 3,
    created: '2026-01-01T00:00:00.000Z',
  };
  fs.writeFileSync(path.join(dir, 'admin.json'), JSON.stringify(legacy));

  const auth = createAdminAuth({ dataDir: dir, secret: SECRET });
  assert.equal(auth.isConfigured(), true);
  assert.equal(auth.getRecord().id, 'adm_legacy1');
  assert.equal(auth.getRecord().role, 'super_admin');
  assert.equal(auth.getRecord().owner, true);

  const pub = auth.publicAdmin();
  assert.equal(pub.role, 'super_admin');
  assert.equal(pub.owner, true);
  assert.equal(hasPermission(pub, 'backups.manage'), true);

  // Migrated v2 structure persisted on disk
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'admin.json'), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.primaryId, 'adm_legacy1');
  assert.equal(saved.admins.length, 1);

  // Legacy 4-part signed cookie still authenticates cleanly
  const payload = `adm:adm_legacy1:${Date.now() + 60000}:3`;
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  const session = auth.readSession({ headers: { cookie: `${auth.COOKIE}=${payload}.${sig}` } });
  assert.equal(session.id, 'adm_legacy1');
  assert.equal(session.username, 'rootadmin');
  assert.equal(session.role, 'super_admin');
  assert.equal(session.owner, true);
  assert.equal(session.sid, null);
  assert.equal(hasPermission(session, 'roles.manage'), true);

  // findCred keeps top-level credential fields while exposing { admin, cred }
  const hit = auth.findCred('cred-1');
  assert.equal(hit.id, 'cred-1');
  assert.equal(hit.publicKey, 'pk-secret-1');
  assert.equal(hit.cred.id, 'cred-1');
  assert.equal(hit.admin.id, 'adm_legacy1');
  assert.equal(hit.admin.pw, undefined);
});

test('multi-admin creation, login across roles, session tracking, revocation, and safeguards', async t => {
  const dir = makeTempDir(t);
  const auth = createAdminAuth({ dataDir: dir, secret: SECRET });

  // Setup primary super_admin
  const setupRes = await auth.setup({
    username: 'ChiefAdmin',
    password: GOOD_PW,
    ip: '198.51.100.1',
    ua: 'SetupAgent/1.0',
  });
  assert.equal(setupRes.ok, true);
  assert.equal(setupRes.admin.role, 'super_admin');
  assert.ok(setupRes.admin.sid);
  const superId = setupRes.admin.id;

  // Create admins for remaining roles
  const created = {};
  for (const role of ['admin', 'subscription_manager', 'support_manager', 'content_manager', 'finance_manager']) {
    const res = await auth.createAdmin({
      username: `user_${role}`,
      password: GOOD_PW + '-' + role,
      role,
    });
    assert.equal(res.ok, true, `create ${role}`);
    assert.equal(res.admin.role, role);
    assert.equal(res.admin.owner, false);
    created[role] = res.admin;
  }

  // Reject duplicate username (case-insensitive) and invalid role
  assert.equal((await auth.createAdmin({ username: 'chiefadmin', password: GOOD_PW, role: 'admin' })).code, 'username-exists');
  assert.equal((await auth.createAdmin({ username: 'badrole', password: GOOD_PW, role: 'wizard' })).code, 'invalid-role');

  // listAdmins never exposes pw hashes or public keys
  const admins = auth.listAdmins();
  assert.equal(admins.length, 6);
  const serializedAdmins = JSON.stringify(admins);
  assert.equal(serializedAdmins.includes('$scrypt$'), false);

  // Login as support_manager with ip & ua metadata
  const supLogin1 = await auth.login({
    username: 'user_support_manager',
    password: GOOD_PW + '-support_manager',
    ip: '203.0.113.10',
    ua: 'Mozilla/5.0 TestBrowser',
  });
  assert.equal(supLogin1.ok, true);
  assert.equal(supLogin1.admin.role, 'support_manager');
  assert.equal(supLogin1.admin.lastLoginIp, '203.0.113.10');
  assert.ok(supLogin1.admin.lastLoginAt);
  assert.ok(supLogin1.admin.sid);

  const supLogin2 = await auth.login({
    username: 'user_support_manager',
    password: GOOD_PW + '-support_manager',
    ip: '203.0.113.11',
    ua: 'MobileApp/2.0',
  });
  assert.equal(supLogin2.ok, true);
  assert.notEqual(supLogin2.admin.sid, supLogin1.admin.sid);

  // Verify 5-part cookie structure & readSession metadata tracking
  const tokenVal = supLogin1.cookie.split(';')[0].split('=')[1];
  const payload = tokenVal.slice(0, tokenVal.lastIndexOf('.'));
  assert.equal(payload.split(':').length, 5);
  const sess1 = auth.readSession(cookieReq(supLogin1.cookie), { ip: '203.0.113.12', ua: 'UpdatedAgent/1.1' });
  assert.equal(sess1.id, created.support_manager.id);
  assert.equal(sess1.role, 'support_manager');
  assert.equal(sess1.sid, supLogin1.admin.sid);
  assert.equal(hasPermission(sess1, 'users.suspend'), true);
  assert.equal(hasPermission(sess1, 'payments.refund'), false);

  const activeSessions = auth.listSessions();
  assert.equal(activeSessions.length, 3);
  const tracked1 = activeSessions.find(s => s.sid === supLogin1.admin.sid);
  assert.equal(tracked1.ip, '203.0.113.12');
  assert.equal(tracked1.userAgent, 'UpdatedAgent/1.1');

  // Revoking one session leaves the other session of the same admin working
  const revOne = auth.revokeSession(supLogin1.admin.sid);
  assert.equal(revOne.ok, true);
  assert.equal(auth.readSession(cookieReq(supLogin1.cookie)), null);
  assert.ok(auth.readSession(cookieReq(supLogin2.cookie)));
  assert.equal(auth.listSessions().length, 2);

  // Role permission updates persist and reflect immediately in readSession
  assert.equal(auth.setRolePermissions('super_admin', ['overview.read']).ok, false);
  const updRole = auth.setRolePermissions('support_manager', ['overview.read', 'users.read']);
  assert.equal(updRole.ok, true);
  const reloadedAuth = createAdminAuth({ dataDir: dir, secret: SECRET });
  const reloadedSess2 = reloadedAuth.readSession(cookieReq(supLogin2.cookie));
  assert.equal(hasPermission(reloadedSess2, 'users.read'), true);
  assert.equal(hasPermission(reloadedSess2, 'users.suspend'), false);

  // Reset support_manager role back to default
  assert.equal(reloadedAuth.setRolePermissions('support_manager', null).ok, true);
  assert.equal(hasPermission(reloadedAuth.readSession(cookieReq(supLogin2.cookie)), 'users.suspend'), true);

  // Per-admin passkey add/find/login/remove works on non-primary admin without exposing publicKey
  const addPk = reloadedAuth.addCred({
    id: 'sup-pk-1',
    publicKey: 'sup-public-key-secret',
    counter: 0,
    transports: ['usb'],
    name: 'Support Yubikey',
  }, created.support_manager.id);
  assert.equal(addPk.ok, true);
  const foundPk = reloadedAuth.findCred('sup-pk-1');
  assert.equal(foundPk.admin.id, created.support_manager.id);
  assert.equal(reloadedAuth.credDescriptors().some(d => d.id === 'sup-pk-1'), true);

  const pkLogin = reloadedAuth.loginWithPasskey('sup-pk-1', 5, { ip: '198.51.100.77', ua: 'PasskeyBrowser' });
  assert.equal(pkLogin.ok, true);
  assert.equal(pkLogin.admin.id, created.support_manager.id);

  // revokeAdminSessions invalidates all active sessions for that admin
  const revAll = reloadedAuth.revokeAdminSessions(created.support_manager.id);
  assert.equal(revAll.ok, true);
  assert.equal(revAll.revokedCount, 2);
  assert.equal(reloadedAuth.readSession(cookieReq(supLogin2.cookie)), null);
  assert.equal(reloadedAuth.readSession(cookieReq(pkLogin.cookie)), null);

  // Cannot demote, disable, or delete the last active super_admin
  assert.equal(reloadedAuth.updateAdmin({ id: superId, role: 'admin' }).code, 'last-super-admin');
  assert.equal(reloadedAuth.updateAdmin({ id: superId, disabled: true }).code, 'last-super-admin');
  assert.equal(reloadedAuth.deleteAdmin(superId).code, 'last-super-admin');
  assert.equal(reloadedAuth.deleteAdmin(created.admin.id, { actorId: created.admin.id }).code, 'cannot-delete-self');

  // Disabling an admin blocks login and active sessions
  const finLogin = await reloadedAuth.login({ username: 'user_finance_manager', password: GOOD_PW + '-finance_manager' });
  assert.equal(finLogin.ok, true);
  assert.equal(reloadedAuth.updateAdmin({ id: created.finance_manager.id, disabled: true }).ok, true);
  assert.equal(reloadedAuth.readSession(cookieReq(finLogin.cookie)), null);
  assert.equal(
    (await reloadedAuth.login({ username: 'user_finance_manager', password: GOOD_PW + '-finance_manager' })).status,
    403
  );

  // Deleting an admin removes them cleanly while keeping other admins intact
  assert.equal(reloadedAuth.deleteAdmin(created.content_manager.id, { actorId: superId }).ok, true);
  assert.equal(reloadedAuth.listAdmins().some(a => a.id === created.content_manager.id), false);
});

test('admin session registry bounds stored sessions to 200 entries', async t => {
  const dir = makeTempDir(t);
  const auth = createAdminAuth({ dataDir: dir, secret: SECRET });
  const setupRes = await auth.setup({ username: 'Root', password: GOOD_PW });
  assert.equal(setupRes.ok, true);

  for (let i = 0; i < 205; i++) {
    auth.makeCookie(auth.getRecord(), { ip: `192.0.2.${i % 250}`, ua: `Agent/${i}` });
  }
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'admin.json'), 'utf8'));
  assert.equal(persisted.sessions.length, 200);
  assert.equal(auth.listSessions().length, 200);
});

test('admin settings store validates strictly, persists atomically, and keeps publicSiteConfig empty by default', t => {
  const dir = makeTempDir(t);
  const settings = createAdminSettings({ dataDir: dir });

  assert.deepEqual(settings.getAll(), DEFAULT_SETTINGS);
  assert.deepEqual(settings.publicSiteConfig(), {});
  assert.deepEqual(settings.publicSiteConfig({ passwordLoginEnabled: true, defaultLang: 'en' }), {});

  // Invalid inputs are rejected without mutating stored state
  const invalidCases = [
    { auth: { minPasswordLength: 6 } },
    { auth: { minPasswordLength: 200 } },
    { auth: { sessionDays: 0 } },
    { auth: { sessionDays: 999 } },
    { auth: { maxPasskeys: 0 } },
    { auth: { maxPasskeys: 64 } },
    { auth: { passwordLoginEnabled: 'yes' } },
    { brand: { appName: '' } },
    { brand: { appName: 'x'.repeat(61) } },
    { brand: { websiteUrl: 'javascript:alert(1)' } },
    { brand: { websiteUrl: 'ftp://example.com' } },
    { brand: { supportEmail: 'not-an-email' } },
    { brand: { supportPhone: 'abc' } },
    { brand: { socialLinks: [{ label: 'X', url: 'javascript:evil()' }] } },
    { brand: { socialLinks: Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, url: 'https://example.org' })) } },
    { localization: { defaultLang: 'invalid_lang!' } },
    { system: { maintenanceMode: 'true' } },
    { unknownSection: {} },
  ];
  for (const badPatch of invalidCases) {
    const res = settings.update(badPatch);
    assert.equal(res.ok, false, `expected reject for ${JSON.stringify(badPatch)}`);
    assert.equal(res.status, 400);
  }
  assert.deepEqual(settings.getAll(), DEFAULT_SETTINGS);

  // Valid update persists and surfaces only customized values in publicSiteConfig
  const okRes = settings.update({
    auth: { passwordLoginEnabled: false, googleSignInEnabled: true, minPasswordLength: 12 },
    brand: {
      appName: 'Iron Club',
      websiteUrl: 'https://ironclub.example.org',
      supportEmail: 'Support@IronClub.Example.org',
      supportPhone: '+1 555-0199',
      socialLinks: [{ label: 'Docs', url: 'https://docs.ironclub.example.org' }],
    },
    localization: { defaultLang: 'es', availableLangs: ['en', 'ES', 'en'] },
    system: { maintenanceMode: true, maintenanceMessage: 'Scheduled upgrade' },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.settings.brand.supportEmail, 'support@ironclub.example.org');
  assert.deepEqual(okRes.settings.localization.availableLangs, ['en', 'es']);

  const reloaded = createAdminSettings({ dataDir: dir });
  assert.equal(reloaded.getAll().brand.appName, 'Iron Club');
  const pub = reloaded.publicSiteConfig({ passwordLoginEnabled: true, defaultLang: 'en' });
  assert.equal(pub.auth.passwordLoginEnabled, false);
  assert.equal(pub.auth.googleSignInEnabled, true);
  assert.equal(pub.auth.minPasswordLength, 12);
  assert.equal(pub.brand.appName, 'Iron Club');
  assert.equal(pub.localization.defaultLang, 'es');
  assert.equal(pub.system.maintenanceMode, true);
});

test('security error buffer bounds at 100 entries and redacts credentials while preserving clean report invariants', async t => {
  const dir = makeTempDir(t);
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);

  // Redaction verifies authorization, cookie, token, password are redacted without mangling plain prose
  assert.equal(redactSensitiveText('password reset expired'), 'password reset expired');
  assert.equal(redactSensitiveText('token expired'), 'token expired');
  const redacted1 = redactSensitiveText(
    'Failed Authorization: Bearer eyJhbGci.secret.sig Cookie: gymon_admin=adm_1.sig; gymsid=u1.sig'
  );
  assert.equal(redacted1.includes('eyJhbGci'), false);
  assert.equal(redacted1.includes('adm_1.sig'), false);
  assert.equal(redacted1.includes('u1.sig'), false);
  const redacted2 = redactSensitiveText('{"password":"MySecret123!","token":"tok_abc123"}');
  assert.equal(redacted2.includes('MySecret123!'), false);
  assert.equal(redacted2.includes('tok_abc123'), false);

  const errBuf = createErrorBuffer({ max: 100 });
  for (let i = 0; i < 110; i++) {
    errBuf.recordError({
      route: `/api/test/${i}?token=secret${i}&password=pw${i}`,
      method: 'POST',
      status: i >= 104 ? 500 : 400,
      code: 'err_' + i,
      message: `Error ${i} authorization=Bearer_tok_${i}`,
      ts: now - 1000,
    });
  }
  assert.equal(errBuf.size, 100);
  const listed = errBuf.list();
  assert.equal(listed.length, 100);
  assert.equal(listed.some(e => JSON.stringify(e).includes('secret105') || JSON.stringify(e).includes('pw105')), false);
  assert.equal(listed[0].route.startsWith('/api/test/109'), true);

  // Clean unconfigured instance produces zero fabricated alerts or failures
  const cleanDir = makeTempDir(t, 'gym-sec-clean-');
  const cleanReport = buildSecurityReport({ dataDir: cleanDir, now });
  assert.equal(cleanReport.adminLogins.total, 0);
  assert.equal(cleanReport.failedAttempts.total, 0);
  assert.equal(cleanReport.activeAdminSessions.count, 0);
  assert.equal(cleanReport.roleChanges.total, 0);
  assert.deepEqual(cleanReport.suspiciousAlerts, []);
  assert.equal(cleanReport.apiErrors.total, 0);
  assert.equal(cleanReport.backupStatus.serverBackupManaged, false);
  assert.equal(cleanReport.backupStatus.deletionSnapshots, 0);

  // Real audit log + adminAuth + fs snapshots produce accurate report
  const auth = createAdminAuth({ dataDir: dir, secret: SECRET });
  await auth.setup({ username: 'SecAdmin', password: GOOD_PW, ip: '198.51.100.5' });
  fs.writeFileSync(path.join(dir, 'secret'), SECRET, { mode: 0o600 });
  fs.mkdirSync(path.join(dir, 'admin-deletion-backups', 'delete-1-abc'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'admin-deletion-backups', '.pending-tmp'), { recursive: true });

  const auditRows = [
    { id: 1, ts: now - 30000, ev: 'admin.auth.ok', ok: true, uid: auth.getRecord().id, name: 'SecAdmin', ip: '198.51.100.5' },
    { id: 2, ts: now - 25000, ev: 'admin.auth.fail', ok: false, name: 'bad', ip: '203.0.113.5' },
    { id: 3, ts: now - 24000, ev: 'admin.auth.fail', ok: false, name: 'bad', ip: '203.0.113.5' },
    { id: 4, ts: now - 23000, ev: 'admin.auth.fail', ok: false, name: 'bad', ip: '203.0.113.5' },
    { id: 5, ts: now - 22000, ev: 'admin.auth.fail', ok: false, name: 'bad', ip: '203.0.113.5' },
    { id: 6, ts: now - 21000, ev: 'admin.auth.fail', ok: false, name: 'bad', ip: '203.0.113.5' },
    { id: 7, ts: now - 10000, ev: 'admin.role.update', ok: true, uid: auth.getRecord().id, msg: 'support_manager' },
    { id: 8, ts: now - 5000, ev: 'auth.password.locked', ok: false, uid: 'u1' },
  ];

  const report = buildSecurityReport({
    adminAuth: auth,
    readAudit: () => auditRows,
    errorBuffer: errBuf,
    db: { users: [{ id: 'u1' }, { id: 'u2', disabled: true }] },
    dataDir: dir,
    coachConfig: { isEnabled: () => true, isConnected: () => false },
    now,
  });

  assert.equal(report.adminLogins.total, 1);
  assert.equal(report.failedAttempts.total, 6);
  assert.equal(report.failedAttempts.adminFailures, 5);
  assert.equal(report.failedAttempts.throttled, 1);
  assert.equal(report.activeAdminSessions.count, 1);
  assert.equal(report.roleChanges.total, 1);
  assert.equal(report.apiErrors.total, 100);
  assert.equal(report.apiErrors.count5xx, 6);
  assert.equal(report.apiErrors.count4xx, 94);
  assert.equal(report.storageHealth.writable, true);
  assert.equal(report.storageHealth.secretExists, true);
  assert.equal(report.storageHealth.usersCount, 2);
  assert.equal(report.storageHealth.disabledUsersCount, 1);
  assert.equal(report.backupStatus.deletionSnapshots, 1);
  assert.ok(report.backupStatus.latestSnapshotAt);
  assert.equal(report.securityConfig.adminConfigured, true);
  assert.equal(report.securityConfig.coachEnabled, true);
  assert.equal(report.securityConfig.coachConnected, false);
  assert.ok(report.suspiciousAlerts.some(a => a.code === 'admin_auth_fail_spike'));
  assert.ok(report.suspiciousAlerts.some(a => a.code === 'auth_lockouts'));
  assert.ok(report.suspiciousAlerts.some(a => a.code === 'api_5xx_burst'));

  // Reading audit.log directly from dataDir when readAudit is omitted
  fs.writeFileSync(path.join(dir, 'audit.log'), JSON.stringify(auditRows[0]) + '\n');
  const diskReport = buildSecurityReport({ adminAuth: auth, dataDir: dir, now });
  assert.equal(diskReport.adminLogins.total, 1);
  assert.equal(diskReport.storageHealth.auditLogExists, true);
});

test('multi-super-admin promotion, per-admin password rotation, and env bootstrap work cleanly', async t => {
  const dir = makeTempDir(t, 'gym-env-');
  const auth = createAdminAuth({
    dataDir: dir,
    secret: SECRET,
    env: { ADMIN_USERNAME: 'BootRoot', ADMIN_PASSWORD: GOOD_PW },
  });
  assert.equal(auth.isConfigured(), true);
  const root = auth.getRecord();
  assert.equal(root.role, 'super_admin');
  assert.equal(root.owner, true);

  const rootLogin = await auth.login({ username: 'BootRoot', password: GOOD_PW });
  assert.equal(rootLogin.ok, true);

  // Create second admin, promote to super_admin, then primary can be demoted while second remains protected
  const second = await auth.createAdmin({ username: 'SecondRoot', password: GOOD_PW + '-2', role: 'admin' });
  assert.equal(second.ok, true);
  assert.equal(auth.updateAdmin({ id: second.admin.id, role: 'super_admin' }).ok, true);
  assert.equal(auth.updateAdmin({ id: root.id, role: 'admin' }).ok, true);
  assert.equal(auth.updateAdmin({ id: second.admin.id, role: 'admin' }).code, 'last-super-admin');

  // Password rotation on secondary admin invalidates only secondary's old sessions
  const secLogin1 = await auth.login({ username: 'SecondRoot', password: GOOD_PW + '-2' });
  const secLogin2 = await auth.login({ username: 'SecondRoot', password: GOOD_PW + '-2' });
  assert.equal(secLogin1.ok, true);
  assert.equal(secLogin2.ok, true);

  const rotated = await auth.changePassword({
    adminId: second.admin.id,
    currentPassword: GOOD_PW + '-2',
    newPassword: GOOD_PW + '-rotated',
  });
  assert.equal(rotated.ok, true);
  assert.equal(auth.readSession(cookieReq(secLogin1.cookie)), null);
  assert.equal(auth.readSession(cookieReq(secLogin2.cookie)), null);
  assert.ok(auth.readSession(cookieReq(rotated.cookie)));
  assert.ok(auth.readSession(cookieReq(rootLogin.cookie)));
});
