import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdminCatalogue, MEDIA_ATTRIBUTION } from '../admin/catalogue.js';
import {
  inspectDataHealth,
  listBackups,
  createBackup,
  getBackupFile,
  deleteBackup,
  restoreBackup,
  canonicalJson,
  computeFilesChecksum,
} from '../admin/backups.js';
import { buildAdminAnalytics } from '../admin/analytics.js';

const REPO_CATALOGUE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../catalogue');
const DAY = 86400000;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFixtureCatalogue(root) {
  const exDir = path.join(root, 'exercises');
  fs.mkdirSync(exDir, { recursive: true });
  fs.writeFileSync(path.join(exDir, '0001.json'), JSON.stringify({
    id: '0001',
    name: '3/4 sit-up',
    bodyPart: 'waist',
    equipment: 'body weight',
    target: 'abs',
    secondaryMuscles: ['hip flexors', 'lower back'],
    category: 'calisthenics',
    description: 'Short sit-up targeting abs.',
    instructions: ['Lie flat on your back.', 'Curl torso up to 45 degrees.'],
  }));
  fs.writeFileSync(path.join(exDir, '0025.json'), JSON.stringify({
    id: '0025',
    name: 'barbell bench press',
    bodyPart: 'chest',
    equipment: 'barbell',
    target: 'pectorals',
    secondaryMuscles: ['triceps', 'shoulders'],
    category: 'strength',
    difficulty: 'intermediate',
    description: 'Flat bench press.',
    instructions: ['Lie on a flat bench.', 'Press the barbell up.'],
    femaleVariant: '0999',
  }));
  fs.writeFileSync(path.join(exDir, '0999.json'), JSON.stringify({
    id: '0999',
    variantOf: '0025',
  }));
  return root;
}

test('admin catalogue lazily indexes real bundled exercises with Gym visual attribution and variantOf handling', () => {
  const dataDir = makeTempDir('gym-cat-real-');
  try {
    const catalogue = createAdminCatalogue({ dataDir, catalogueDir: REPO_CATALOGUE });
    const page1 = catalogue.listExercises({ q: '3/4 sit-up', page: 1, limit: 10 });
    assert.ok(page1.total >= 1);
    const sitUp = page1.items.find(ex => ex.id === '0001');
    assert.ok(sitUp);
    assert.equal(sitUp.name, '3/4 sit-up');
    assert.equal(sitUp.difficulty, 'intermediate');
    assert.equal(sitUp.mediaPath, '/exercise-media/still/0001.webp');
    assert.equal(sitUp.clipPath, '/exercise-media/clip/0001.mp4');
    assert.equal(sitUp.bundled, true);
    assert.equal(sitUp.mediaAttribution.provider, MEDIA_ATTRIBUTION.provider);

    // variantOf alias resolves cleanly via getExercise without polluting primary list
    const variant = catalogue.getExercise('0008');
    assert.ok(variant);
    assert.equal(variant.variantOf, '3590');
    assert.equal(variant.name, 'alternate lying floor leg raise');
    assert.equal(variant.mediaPath, '/exercise-media/still/0008.webp');

    const defaultAll = catalogue.listExercises({ page: 1, limit: 5 });
    assert.equal(defaultAll.items.every(ex => !ex.variantOf && ex.name.length > 0), true);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('admin catalogue supports filtering, custom ADM_ exercises, non-destructive overrides, translations, categories, workouts, and programs', () => {
  const tmp = makeTempDir('gym-cat-cms-');
  const dataDir = path.join(tmp, 'data');
  const catDir = makeFixtureCatalogue(path.join(tmp, 'catalogue'));
  let tick = 1700000000000;
  const now = () => { tick += 1000; return tick; };

  try {
    const cms = createAdminCatalogue({ dataDir, catalogueDir: catDir, now });

    // Never reads/writes private state-*.json
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'state-u1.json'), JSON.stringify({ workouts: [{ id: 'private-w', name: 'Private' }] }));

    // Initial bundled filters and categories
    const filters = cms.listFilters();
    assert.deepEqual(filters.bodyParts, ['chest', 'waist']);
    assert.deepEqual(filters.equipment, ['barbell', 'body weight']);
    assert.ok(filters.muscles.includes('triceps'));

    const cats = cms.listCategories();
    assert.equal(cats.total, 2);
    assert.equal(cats.items.find(c => c.id === 'strength').exerciseCount, 1);

    // Filter by secondary muscle and equipment
    const byTriceps = cms.listExercises({ muscle: 'triceps' });
    assert.equal(byTriceps.total, 1);
    assert.equal(byTriceps.items[0].id, '0025');

    // Create custom exercise cleanly separated with ADM_ id
    assert.throws(() => cms.createExercise({ name: '' }, 'admin1'), { status: 400 });
    assert.throws(() => cms.createExercise({ name: 'Bad Media', bodyPart: 'chest', target: 'pectorals', mediaStillUrl: 'javascript:alert(1)' }, 'admin1'), { status: 400 });

    const custom = cms.createExercise({
      name: 'landmine chest press',
      bodyPart: 'chest',
      target: 'pectorals',
      secondaryMuscles: ['front delts', 'triceps'],
      equipment: 'landmine',
      category: 'strength',
      difficulty: 'advanced',
      description: 'Single-arm or kneeling press using a landmine sleeve.',
      instructions: ['Anchor barbell in landmine.', 'Press smoothly upward and forward.'],
      translations: { es: { name: 'press landmine de pecho', description: 'Press unilateral.' } },
    }, { username: 'cms_admin' });
    assert.match(custom.id, /^ADM_[A-F0-9]+$/);
    assert.equal(custom.bundled, false);
    assert.equal(custom.difficulty, 'advanced');

    // Update bundled exercise override without touching bundled JSON file
    const beforeBundledRaw = fs.readFileSync(path.join(catDir, 'exercises', '0001.json'), 'utf8');
    const updated0001 = cms.updateExercise('0001', {
      difficulty: 'beginner',
      translations: { pt: { name: 'abdominal 3/4', description: 'Abdominal curto.' } },
      mediaStillUrl: '/custom/0001.webp',
    }, 'cms_admin');
    assert.equal(updated0001.difficulty, 'beginner');
    assert.equal(updated0001.translations.pt.name, 'abdominal 3/4');
    assert.equal(updated0001.mediaStillUrl, '/custom/0001.webp');
    assert.equal(fs.readFileSync(path.join(catDir, 'exercises', '0001.json'), 'utf8'), beforeBundledRaw);

    // Toggle disabled & filter by enabled
    assert.throws(() => cms.toggleExercise('0001', 'nope', 'cms_admin'), { status: 400 });
    cms.toggleExercise('0001', false, 'cms_admin');
    assert.equal(cms.listExercises({ enabled: true }).items.some(e => e.id === '0001'), false);
    assert.equal(cms.listExercises({ enabled: false }).total, 1);

    // Save category override
    const savedCat = cms.saveCategory({ id: 'strength', name: 'Strength Training', description: 'Barbell & resistance', enabled: true }, 'cms_admin');
    assert.equal(savedCat.name, 'Strength Training');

    // Workout & Program CRUD + cascade cleanup on deleteWorkout
    const w1 = cms.saveWorkout({
      title: 'Upper Body Foundation',
      goal: 'strength',
      difficulty: 'beginner',
      durationWeeks: 6,
      daysPerWeek: 3,
      targetMuscles: ['chest', 'triceps'],
      exercises: [{ id: '0025', sets: 4, reps: '6-8', restSec: 120, notes: 'Controlled eccentric' }],
      schedule: [{ day: 1, title: 'Push A', exercises: [{ id: custom.id, sets: 3, reps: '10', restSec: 90 }] }],
    }, 'cms_admin');
    assert.match(w1.id, /^wrk_/);

    const w2 = cms.saveWorkout({
      id: 'core-blitz',
      title: 'Core Blitz',
      goal: 'fat-loss',
      difficulty: 'intermediate',
      durationWeeks: 4,
      daysPerWeek: 2,
      exercises: [{ id: '0001', sets: 3, reps: '15', restSec: 45 }],
      enabled: false,
    }, 'cms_admin');
    assert.equal(cms.listWorkouts({ goal: 'strength' }).total, 1);

    const prog = cms.saveProgram({
      name: '8-Week Strength Builder',
      goal: 'strength',
      difficulty: 'beginner',
      weeks: 8,
      description: 'Progressive strength program.',
      workoutIds: [w1.id, w2.id],
    }, 'cms_admin');
    assert.match(prog.id, /^prg_/);
    assert.equal(cms.listPrograms({ difficulty: 'beginner' }).total, 1);

    // Public content excludes disabled items and admin usernames
    const pub = cms.publicContent();
    assert.equal(pub.disabledExerciseIds.includes('0001'), true);
    assert.equal(pub.workouts.length, 1);
    assert.equal(pub.programs.length, 1);
    assert.equal(JSON.stringify(pub).includes('cms_admin'), false);
    assert.equal(JSON.stringify(pub).includes('private-w'), false);

    // Deleting w2 updates program's workoutIds cleanly
    cms.deleteWorkout(w2.id);
    assert.deepEqual(cms.getProgram(prog.id).workoutIds, [w1.id]);

    // Reload from disk preserves persisted state across new instance
    const cmsReloaded = createAdminCatalogue({ dataDir, catalogueDir: catDir, now });
    assert.equal(cmsReloaded.getExercise(custom.id).name, 'landmine chest press');
    assert.equal(cmsReloaded.getWorkout(w1.id).title, 'Upper Body Foundation');
    cmsReloaded.deleteProgram(prog.id);
    assert.equal(cmsReloaded.getProgram(prog.id), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('backups health, sanitized backup creation, traversal protection, and safe restore with pre-restore snapshot', async () => {
  const dataDir = makeTempDir('gym-backups-');
  let tick = 1700001000000;
  const now = () => { tick += 1000; return tick; };

  try {
    // Populate realistic DATA_DIR files including sensitive secret/tokens
    const SECRET_VALUE = 'top-secret-hmac-signing-key-material-do-not-export';
    fs.writeFileSync(path.join(dataDir, 'secret'), SECRET_VALUE, { mode: 0o600 });
    fs.writeFileSync(path.join(dataDir, 'admin.json'), JSON.stringify({ id: 'adm_1', username: 'owner', pw: '$scrypt$admin-hash' }));
    fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
      users: [{ id: 'u1', name: 'Alice', oauth: { accessToken: 'leak-access-token', refreshToken: 'leak-refresh-token' } }],
      creds: [{ id: 'cred1' }],
      subs: [],
      invites: [],
      deviceLinks: [{ tokenHash: 'secret-device-link' }],
      productPlans: [{ id: 'monthly', name: 'Monthly' }],
      productSubscriptions: [{ id: 'sub1', userId: 'u1', status: 'active', expiresAt: tick + 10 * DAY }],
      productPayments: [{ id: 'pay1', status: 'paid', amountMinor: 1999, currency: 'USD' }],
    }));
    fs.writeFileSync(path.join(dataDir, 'coach.json'), JSON.stringify({
      enabled: true,
      provider: 'claude',
      apiKey: 'sk-ant-should-be-stripped',
      credential: { oauthToken: 'should-be-stripped' },
    }));
    fs.writeFileSync(path.join(dataDir, 'catalogue-admin.json'), JSON.stringify({
      schemaVersion: 1,
      exerciseOverrides: { '0001': { enabled: false } },
      customExercises: [],
      workouts: [{ id: 'w_1', title: 'Saved Template' }],
      programs: [],
    }));
    fs.writeFileSync(path.join(dataDir, 'state-u1.json'), JSON.stringify({ _ts: tick, workouts: [{ id: 'w1', d: '2026-12-10' }] }));
    fs.writeFileSync(path.join(dataDir, 'audit.log'), JSON.stringify({ at: tick, event: 'admin.login' }) + '\n');

    // Add a deletion-guard recovery snapshot to verify listBackups includes both dirs
    const delDir = path.join(dataDir, 'admin-deletion-backups', 'delete-1700000000-abc');
    fs.mkdirSync(path.join(delDir, 'snapshot'), { recursive: true });
    fs.writeFileSync(path.join(delDir, 'manifest.json'), JSON.stringify({
      version: 1, id: 'delete-1700000000-abc', purpose: 'admin-user-deletion',
      createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'adm_1', targetId: 'u_deleted', targetName: 'Deleted User',
    }));
    fs.writeFileSync(path.join(delDir, 'snapshot', 'db.json'), JSON.stringify({ users: [] }));

    // 1. Inspect health
    const health = inspectDataHealth({ dataDir, now });
    assert.equal(health.overallStatus, 'healthy');
    assert.equal(health.migration.schemaVersion, 1);
    assert.equal(health.migration.storeFormat, 'atomic-json');
    assert.equal(health.checks.find(c => c.name === 'db.json').status, 'ok');
    assert.equal(health.checks.find(c => c.name === 'secret').status, 'ok');
    assert.equal(health.checks.find(c => c.name === 'audit.log').recordCount, 1);
    assert.equal(health.checks.find(c => c.name === 'admin-settings.json').status, 'missing');
    assert.equal(health.userStates.count, 1);
    assert.equal(JSON.stringify(health).includes(SECRET_VALUE), false);

    // 2. Create sanitized backup (without user states first)
    const created = createBackup({ dataDir, createdBy: 'owner', kind: 'manual', note: 'Before migration', now });
    assert.match(created.id, /^backup-.*\.json$/);
    assert.equal(created.manifest.checksumAlgorithm, 'sha256');
    assert.match(created.manifest.checksum, /^[0-9a-f]{64}$/);
    assert.ok(created.manifest.redactedSecretsCount >= 3);

    const fetched = getBackupFile(created.id, { dataDir });
    assert.equal(fetched.checksumValid, true);
    assert.equal(fetched.content.includes(SECRET_VALUE), false, 'DATA_DIR/secret must never be exported');
    assert.equal(fetched.content.includes('sk-ant-should-be-stripped'), false, 'API key must be stripped');
    assert.equal(fetched.content.includes('leak-access-token'), false, 'OAuth accessToken must be stripped');
    assert.equal(fetched.content.includes('leak-refresh-token'), false, 'OAuth refreshToken must be stripped');
    assert.equal(fetched.content.includes('secret-device-link'), false, 'deviceLinks must be stripped');
    assert.equal(fetched.content.includes('$scrypt$admin-hash'), false, 'admin.json must not be exported');
    assert.equal('state-u1.json' in fetched.archive.files, false);

    // Deterministic checksum independent of JSON formatting
    assert.equal(computeFilesChecksum(fetched.archive.files), created.manifest.checksum);
    assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');

    // Backup with includeUserStates: true includes state-u1.json
    const withStates = createBackup({ dataDir, createdBy: 'owner', includeUserStates: true, now });
    const fetchedWithStates = getBackupFile(withStates.id, { dataDir });
    assert.equal('state-u1.json' in fetchedWithStates.archive.files, true);

    // 3. listBackups returns both admin-backups and admin-deletion-backups
    const listed = listBackups({ dataDir });
    assert.equal(listed.totalBackups, 2);
    assert.equal(listed.totalDeletionBackups, 1);
    assert.equal(listed.deletionBackups[0].id, 'delete-1700000000-abc');

    // 4. Path traversal protection
    for (const badId of ['../secret', '../db.json', '..json', 'a..b.json', 'sub/backup.json', 'sub\\backup.json', 'not-json.txt', '']) {
      assert.throws(() => getBackupFile(badId, { dataDir }), { status: 400 });
      assert.throws(() => deleteBackup(badId, { dataDir }), { status: 400 });
    }

    // 5. Restore protection: wrong confirmation phrase & tampered checksum do not mutate live files
    await assert.rejects(
      () => restoreBackup({ backupId: created.id, confirmPhrase: 'restore backup', adminUsername: 'owner', dataDir, now }),
      { status: 400, code: 'confirmation-required' }
    );

    const tampered = structuredClone(fetched.archive);
    tampered.files['db.json'].users.push({ id: 'injected' });
    await assert.rejects(
      () => restoreBackup({ payload: tampered, confirmPhrase: 'RESTORE BACKUP', adminUsername: 'owner', dataDir, now }),
      { status: 400, code: 'checksum-mismatch' }
    );

    // Disallowed file like 'secret' in signed payload is also rejected
    const badFilePayload = structuredClone(fetched.archive);
    badFilePayload.files.secret = { raw: 'evil' };
    badFilePayload.manifest.checksum = computeFilesChecksum(badFilePayload.files);
    await assert.rejects(
      () => restoreBackup({ payload: badFilePayload, confirmPhrase: 'RESTORE BACKUP', adminUsername: 'owner', dataDir, now }),
      { status: 400, code: 'disallowed-backup-file' }
    );

    // 6. Mutate live files (and corrupt db.json to prove pre-restore tolerance & recovery!), then restore
    fs.writeFileSync(path.join(dataDir, 'db.json'), '{CORRUPT JSON');
    fs.writeFileSync(path.join(dataDir, 'catalogue-admin.json'), JSON.stringify({ schemaVersion: 1, workouts: [{ id: 'w_new', title: 'After Backup' }] }));

    const healthCorrupt = inspectDataHealth({ dataDir, now });
    assert.equal(healthCorrupt.overallStatus, 'corrupt');
    assert.equal(healthCorrupt.checks.find(c => c.name === 'db.json').status, 'corrupt');

    let reloadCalledWith = null;
    const restored = await restoreBackup({
      backupId: created.id,
      confirmPhrase: 'RESTORE BACKUP',
      adminUsername: 'owner',
      dataDir,
      onReload: info => { reloadCalledWith = info; return { ok: true }; },
      now,
    });

    assert.equal(restored.restored, true);
    assert.match(restored.preRestoreBackupId, /^pre-restore-\d+(?:-[0-9a-f]+)?\.json$/);
    assert.equal(restored.reloaded, true);
    assert.ok(reloadCalledWith);
    assert.ok(restored.restoredFiles.includes('db.json'));

    const restoredDb = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
    assert.equal(restoredDb.users[0].id, 'u1');
    assert.equal(fs.readFileSync(path.join(dataDir, 'db.json.bak'), 'utf8'), fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
    const restoredCat = JSON.parse(fs.readFileSync(path.join(dataDir, 'catalogue-admin.json'), 'utf8'));
    assert.equal(restoredCat.workouts[0].id, 'w_1');

    // secret and admin.json must remain untouched
    assert.equal(fs.readFileSync(path.join(dataDir, 'secret'), 'utf8'), SECRET_VALUE);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'admin.json'), 'utf8')).id, 'adm_1');

    // deleteBackup works cleanly
    const del = deleteBackup(withStates.id, { dataDir });
    assert.equal(del.deleted, true);
    assert.throws(() => getBackupFile(withStates.id, { dataDir }), { status: 404 });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('extended admin analytics computes revenue, retention, conversions, plan popularity, notification breakdowns, and feature usage without PII', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const users = [
    {
      id: 'u_ret',
      name: 'Returning User',
      created: new Date(now - 20 * DAY).toISOString(),
      lastPull: now - 1 * DAY,
      contacts: { email: { address: 'ret@example.test', verifiedAt: now - 19 * DAY }, phone: { number: '+15550001', verifiedAt: now - 19 * DAY } },
    },
    {
      id: 'u_trial',
      name: 'Trial User',
      created: new Date(now - 2 * DAY).toISOString(),
      lastPull: now - 2 * DAY,
      contacts: { email: { address: 'trial@example.test', verifiedAt: now - 2 * DAY } },
    },
    {
      id: 'u_new',
      name: 'New Unverified',
      created: new Date(now - 1 * DAY).toISOString(),
      lastPull: now - 1 * DAY,
    },
  ];
  const states = new Map([
    ['u_ret', {
      _ts: now - DAY,
      workouts: [
        { id: 'w1', d: '2026-12-10', name: 'Push Day' },
        { id: 'w2', d: '2026-12-13', name: 'Pull Day' },
      ],
      routines: [{ id: 'r1', name: 'PPL' }],
    }],
    ['u_trial', {
      _ts: now - 2 * DAY,
      workouts: [{ id: 'w3', d: '2026-12-12', name: 'Legs' }],
      routines: [{ id: 'r2', name: 'Legs' }, { id: 'r3', name: 'Cardio' }],
    }],
    ['u_new', { _ts: now - DAY, workouts: [] }],
  ]);

  const report = buildAdminAnalytics({
    users,
    readState: id => states.get(id),
    lastSyncOf: (u, s) => Math.max(s?._ts || 0, u.lastPull || 0) || null,
    plans: [
      { id: 'monthly', name: 'Monthly' },
      { id: 'yearly', name: 'Yearly' },
    ],
    subscriptions: [
      { id: 's1', userId: 'u_ret', kind: 'trial', planId: 'trial', planName: '7-day free trial', status: 'expired', createdAt: now - 20 * DAY, expiresAt: now - 13 * DAY },
      { id: 's2', userId: 'u_ret', kind: 'paid', planId: 'monthly', planName: 'Monthly', status: 'expired', createdAt: now - 12 * DAY, expiresAt: now - 5 * DAY, paymentId: 'p1' },
      { id: 's3', userId: 'u_ret', kind: 'paid', planId: 'yearly', planName: 'Yearly', status: 'active', createdAt: now - 4 * DAY, expiresAt: now + 360 * DAY, paymentId: 'p2' },
      { id: 's4', userId: 'u_trial', kind: 'trial', planId: 'trial', planName: '7-day free trial', status: 'active', createdAt: now - 2 * DAY, expiresAt: now + 5 * DAY },
    ],
    payments: [
      { id: 'p1', userId: 'u_ret', status: 'paid', amountMinor: 1500, currency: 'USD', createdAt: now - 12 * DAY },
      { id: 'p2', userId: 'u_ret', status: 'paid', amountMinor: 10000, currency: 'USD', createdAt: now - 4 * DAY },
      { id: 'p3', userId: 'u_ret', status: 'refunded', amountMinor: 1500, currency: 'USD', createdAt: now - 10 * DAY },
      { id: 'p4', userId: 'u_trial', status: 'failed', amountMinor: 1500, currency: 'USD', createdAt: now - 1 * DAY },
      { id: 'p5', userId: 'u_new', status: 'pending', amountMinor: 1500, currency: 'USD', createdAt: now - 1 * DAY },
    ],
    config: { paymentGateway: 'stripe' },
    notifications: [
      { channel: 'sms', status: 'delivered', event: 'trial.activated', requestedAt: now - 2 * DAY, recipient: '+15550001' },
      { channel: 'sms', status: 'failed', event: 'expiry.reminder', error: 'Invalid phone +15550001 for ret@example.test', requestedAt: now - DAY, recipient: '+15550001' },
      { channel: 'whatsapp', status: 'delivered', event: 'trial.activated', requestedAt: now - DAY },
    ],
    coachJobs: [
      { at: now - 2 * DAY, status: 'done', userId: 'u_ret' },
      { at: now - 45 * DAY, status: 'done', userId: 'u_ret' },
    ],
    sharedItems: [
      { id: 'sh1', status: 'active', createdAt: now - 3 * DAY, title: 'Secret Shared Title' },
      { id: 'sh2', status: 'removed', createdAt: now - 3 * DAY },
    ],
    auditEvents: [
      { at: now - DAY, event: 'admin.login' },
      { at: now - 2 * DAY, event: 'user.sync' },
    ],
    now,
    days: 30,
  });

  // Revenue & Payments breakdown
  assert.equal(report.payments.available, true);
  assert.equal(report.payments.currency, 'USD');
  assert.equal(report.payments.totalRevenueMinor, 13000);
  assert.equal(report.payments.weeklyRevenueMinor, 10000);
  assert.equal(report.payments.monthlyRevenueMinor, 13000);
  assert.equal(report.payments.refundedMinor, 1500);
  assert.equal(report.payments.netRevenueMinor, 11500);
  assert.equal(report.payments.paidCount, 2);
  assert.equal(report.payments.refundedCount, 1);
  assert.equal(report.payments.failedCount, 1);
  assert.equal(report.payments.pendingCount, 1);
  assert.equal(report.payments.failureRate, 20);
  assert.equal(report.payments.refundRate, 33.3);
  assert.equal(report.revenue.netRevenueMinor, 11500);
  assert.equal(report.payments.revenueSeries.length, 30);

  // Retention
  assert.equal(report.analytics.retention.syncedInRange, 3);
  assert.equal(report.analytics.retention.returningUsers, 1);
  assert.equal(report.analytics.retention.multiDayTrainingUsers, 1);
  assert.equal(report.analytics.retention.returningPercent, 33.3);

  // Conversions
  assert.equal(report.analytics.conversions.signupToVerifiedContactPct, 66.7);
  assert.equal(report.analytics.conversions.signupToTrialPct, 66.7);
  assert.equal(report.analytics.conversions.trialToActivePlanPct, 50);
  assert.equal(report.analytics.conversions.trialToPaidPlanPct, 50);
  assert.equal(report.analytics.conversions.renewalRatePct, 100);
  assert.equal(report.analytics.conversions.expiryRatePct, 50);

  // Plan popularity
  const yearly = report.analytics.planPopularity.find(p => p.planId === 'yearly');
  assert.deepEqual(yearly, { planId: 'yearly', planName: 'Yearly', activeCount: 1, totalCount: 1 });

  // Notification breakdowns with PII scrubbed
  assert.equal(report.analytics.notifications.byChannel.sms.total, 2);
  assert.equal(report.analytics.notifications.byChannel.sms.failed, 1);
  assert.equal(report.analytics.notifications.byChannel.whatsapp.delivered, 1);
  assert.equal(report.analytics.notifications.failedBreakdown.length, 1);
  assert.equal(report.analytics.notifications.failedBreakdown[0].reason.includes('[phone]'), true);
  assert.equal(report.analytics.notifications.failedBreakdown[0].reason.includes('[email]'), true);

  // Feature usage
  assert.equal(report.analytics.featureUsage.workoutLogs, 3);
  assert.equal(report.analytics.featureUsage.routines, 3);
  assert.equal(report.analytics.featureUsage.coachJobs, 1);
  assert.equal(report.analytics.featureUsage.sharedItems, 1);
  assert.equal(report.analytics.featureUsage.auditEventsInRange, 2);

  // Zero PII leakage
  const serialized = JSON.stringify(report);
  for (const secret of ['Returning User', 'Trial User', 'New Unverified', 'ret@example.test', 'trial@example.test', '+15550001', 'Push Day', 'Pull Day', 'Secret Shared Title', 'u_ret', 'u_trial', 'u_new']) {
    assert.equal(serialized.includes(secret), false, `${secret} leaked into analytics report`);
  }
});
