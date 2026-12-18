/* Consolidated Wave 2A Admin Portal API routes:
   overview, analytics/export, user update, auth policy/sessions, contacts,
   catalogue CMS, site/brand settings, RBAC roles/admins, security center, and backups. */
import { PERMISSIONS } from './rbac.js';
import { buildSecurityReport } from './security.js';
import { buildAdminAnalytics, resolveAdminRange } from './analytics.js';

const FORBIDDEN_META_KEYS = new Set([
  'password', 'pw', 'pwreset', 'passkey', 'passkeys', 'cred', 'creds',
  'token', 'secret', 'sv', 'admin', 'owner', 'isstandaloneadmin', 'oidc', 'contacts',
]);

function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  s = s.replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function cleanText(raw, max = 200) {
  return String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function sanitizeTags(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const item of raw.slice(0, 10)) {
    if (typeof item !== 'string') continue;
    const clean = cleanText(item, 32);
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeAdminMeta(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 10) break;
    const key = cleanText(k, 32);
    if (!key || FORBIDDEN_META_KEYS.has(key.toLowerCase())) continue;
    if (typeof v === 'string') {
      out[key] = cleanText(v, 200);
      count += 1;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
      count += 1;
    } else if (typeof v === 'boolean' || v === null) {
      out[key] = v;
      count += 1;
    }
  }
  return out;
}

function parseAnalyticsQuery(url) {
  const query = url.searchParams;
  const rawDays = query.get('days');
  const fromParam = query.get('from');
  const toParam = query.get('to');
  const allowed = [1, 7, 30, 90, 180, 365];
  let days = rawDays === null ? 30 : Number(rawDays);
  if (fromParam || toParam) {
    const fromMs = Date.parse(String(fromParam) + 'T00:00:00.000Z');
    const toMs = Date.parse(String(toParam) + 'T00:00:00.000Z');
    const span = Number.isFinite(fromMs) && Number.isFinite(toMs) ? Math.round((toMs - fromMs) / 86400000) + 1 : 0;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs || toMs > Date.now() || span < 1 || span > 366) {
      return { ok: false, error: 'from and to must be calendar days, from before to, spanning at most a year', code: 'invalid-range' };
    }
    days = span;
  } else if (!Number.isInteger(days) || !allowed.includes(days)) {
    return { ok: false, error: 'days must be 1, 7, 30, 90, 180 or 365', code: 'invalid-range' };
  }
  return { ok: true, days, fromParam, toParam };
}

export function adminRoutes(deps) {
  const {
    json, readBody, requireAdmin, audit, text,
    db, saveDb, isAdmin, hasPassword, holdsName, nameTaken, sessionVersion,
    pairings, dropDeviceLinks, revokeTokens, presence,
    getOidcApi, livePresence, readStateCached, lastSyncOf, dataWritable,
    auditLines, auditKeep, AUDIT_ON, DATA_DIR,
    ADMIN_DATA_VIEW, PASSWORD_LOGIN, ALLOW_GUEST, INVITE_ONLY, OIDC, SESSION_DAYS,
    adminAuth, getSettings, adminCatalogue, adminBackups,
    subscriptionSystem, notificationSystem, contactVerification, coachConfig, libStore,
    budgets, effectivePolicy, onReload,
  } = deps;

  const adminGuard = (permission, fn) => async (req, res) => {
    const admin = requireAdmin(req, res, permission);
    if (!admin) return;
    try {
      await fn(req, res, admin);
    } catch (error) {
      if (error?.status) {
        return json(res, error.status, {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
        });
      }
      throw error;
    }
  };

  const buildReport = ({ now, days, fromParam, toParam }) => {
    const range = resolveAdminRange({ now, days, from: fromParam, to: toParam });
    const liveTrainingSessions = db.users.reduce((n, user) => n + (livePresence(user.id) ? 1 : 0), 0);
    const coach = coachConfig.load();
    const report = buildAdminAnalytics({
      users: db.users,
      readState: readStateCached,
      lastSyncOf,
      subscriptions: db.productSubscriptions,
      payments: db.productPayments,
      plans: db.productPlans,
      config: db.productConfig,
      paymentGateway: subscriptionSystem.config().paymentGateway,
      notificationSummary: notificationSystem.logger.summary({ from: range.fromMs, to: now }),
      notifications: notificationSystem.logger.list({ from: range.fromMs, to: now, limit: 500 }),
      coachJobs: Array.isArray(coach?.log) ? coach.log : [],
      sharedItems: libStore ? libStore.all() : [],
      auditEvents: auditKeep(auditLines()),
      liveTrainingSessions,
      storageWritable: dataWritable(),
      auditLoggingEnabled: AUDIT_ON,
      dataViewEnabled: ADMIN_DATA_VIEW,
      now,
      days,
      from: fromParam,
      to: toParam,
    });
    return { range, liveTrainingSessions, report };
  };

  const buildEffectiveSummary = () => {
    const settings = getSettings().getAll();
    const subCfg = subscriptionSystem.config();
    return {
      trialEnabled: subCfg.trialEnabled,
      trialDays: subCfg.trialDays,
      passwordLogin: effectivePolicy.passwordLogin(),
      allowGuest: effectivePolicy.allowGuest(),
      inviteOnly: effectivePolicy.inviteOnly(),
      registrationEnabled: effectivePolicy.registrationEnabled(),
      mobilePairingEnabled: effectivePolicy.mobilePairingEnabled(),
      googleSignInEnabled: !!settings.auth.googleSignInEnabled,
      minPasswordLength: effectivePolicy.minPasswordLength(),
      sessionDays: effectivePolicy.sessionDays(),
      maxPasskeys: effectivePolicy.maxPasskeys(),
      defaultLang: effectivePolicy.defaultLang() || 'en',
      envLocked: {
        passwordLogin: !PASSWORD_LOGIN,
        allowGuest: !ALLOW_GUEST,
      },
    };
  };

  return {
    /* ---------- Overview & Analytics ---------- */
    'GET /api/admin/overview': adminGuard('overview.read', async (req, res, admin) => {
      const parsed = parseAnalyticsQuery(new URL(req.url, 'http://x'));
      if (!parsed.ok) return json(res, 400, { error: parsed.error, code: parsed.code });
      const wait = budgets.take('admin.analytics', admin.id);
      if (wait) return json(res, 429, { error: 'slow down a little', code: 'rate-limited', retryAfter: wait }, { 'Retry-After': String(wait) });
      const now = Date.now();
      const { liveTrainingSessions, report } = buildReport({ now, days: parsed.days, fromParam: parsed.fromParam, toParam: parsed.toParam });
      const snapshot = subscriptionSystem.adminSnapshot();
      const byId = new Map(db.users.map(u => [u.id, u]));
      const createdOf = u => { const t = Date.parse(u?.created || ''); return Number.isFinite(t) ? t : 0; };
      const recentUsers = db.users.slice()
        .sort((a, b) => createdOf(b) - createdOf(a))
        .slice(0, 6)
        .map(u => ({
          id: u.id, name: u.name, created: u.created || null, disabled: !!u.disabled,
          emailVerified: !!u.contacts?.email?.verifiedAt, phoneVerified: !!u.contacts?.phone?.verifiedAt,
          subscription: subscriptionSystem.current(u.id)?.kind || null,
          lastLoginAt: u.lastLoginAt || null,
          lastLoginMethod: u.lastLoginMethod || null,
        }));
      const expiring = db.productSubscriptions
        .filter(row => row.status === 'active' && Number(row.expiresAt) > now && Number(row.expiresAt) <= now + 30 * 86400000)
        .sort((a, b) => Number(a.expiresAt) - Number(b.expiresAt))
        .slice(0, 8)
        .map(row => ({
          id: row.id, userId: row.userId, userName: byId.get(row.userId)?.name || '(deleted user)',
          planName: row.planName || row.planId || 'access', kind: row.kind || 'plan', expiresAt: Number(row.expiresAt),
        }));
      const activity = auditKeep(auditLines()).slice(-10).reverse();
      const plansById = new Map((db.productPlans || []).map(p => [p.id, p]));
      const recentPayments = snapshot.payments.slice(0, 5).map(row => ({
        ...row,
        userName: row.userName || byId.get(row.userId)?.name || '(deleted user)',
        planName: row.planName || plansById.get(row.planId)?.name || row.planId || row.kind || row.id,
      }));
      const revenue = {
        available: report.payments.available,
        recordedMinor: snapshot.stats.revenueMinor,
        totalRevenueMinor: report.payments.totalRevenueMinor,
        weeklyRevenueMinor: report.payments.weeklyRevenueMinor,
        monthlyRevenueMinor: report.payments.monthlyRevenueMinor,
        refundedMinor: report.payments.refundedMinor,
        netRevenueMinor: report.payments.netRevenueMinor,
        paidCount: report.payments.paidCount,
        pendingCount: report.payments.pendingCount,
        failedCount: report.payments.failedCount,
        refundedCount: report.payments.refundedCount,
        currency: report.payments.currency,
        reason: snapshot.paymentGateway.reason,
      };
      const coach = coachConfig.load();
      const adminsList = adminAuth.listAdmins();
      const sessionsList = adminAuth.listSessions({ includeRevoked: false });
      const catalogueMeta = adminCatalogue.listExercises({ page: 1, limit: 1 });
      const workoutsList = adminCatalogue.listWorkouts({});
      const programsList = adminCatalogue.listPrograms({});
      const plansList = subscriptionSystem.plans();
      json(res, 200, {
        ...report,
        overview: {
          recentUsers,
          expiring,
          activity,
          payments: recentPayments,
          revenue,
          notifications: notificationSystem.logger.summary(),
          paymentGateway: snapshot.paymentGateway,
          coachConfig: {
            enabled: coachConfig.isEnabled(),
            connected: coachConfig.isConnected(),
            provider: coach.provider,
            model: coachConfig.modelFor(coach),
          },
          plans: {
            total: plansList.length,
            enabled: plansList.filter(p => p.enabled !== false).length,
          },
          catalogue: {
            exercises: catalogueMeta.total || 0,
            workouts: workoutsList.items?.length || 0,
            programs: programsList.items?.length || 0,
          },
          admins: {
            total: adminsList.length,
            activeSessions: sessionsList.length,
          },
          backups: adminBackups.listBackups(),
          adminDataViewEnabled: ADMIN_DATA_VIEW,
          totals: {
            totalProfiles: report.users.totalProfiles,
            enabledProfiles: report.users.enabledProfiles,
            disabledProfiles: report.users.disabledProfiles,
            activeProfiles: report.users.syncedInRange,
            inactiveProfiles: Math.max(0, report.users.enabledProfiles - report.users.syncedInRange),
            newProfiles: report.users.createdInRange,
            trainingNow: liveTrainingSessions,
            activeSubscribers: snapshot.stats.activeSubscriptions,
            trialUsers: snapshot.stats.activeTrials,
            expiredSubscriptions: snapshot.stats.expiredSubscriptions,
            expiringWithin7Days: snapshot.stats.upcomingExpirations,
            recordedPayments: report.payments.recordedPayments,
          },
        },
      });
    }),

    'GET /api/admin/analytics': adminGuard('analytics.read', async (req, res, admin) => {
      const parsed = parseAnalyticsQuery(new URL(req.url, 'http://x'));
      if (!parsed.ok) return json(res, 400, { error: parsed.error, code: parsed.code });
      const wait = budgets.take('admin.analytics', admin.id);
      if (wait) return json(res, 429, { error: 'slow down a little', code: 'rate-limited', retryAfter: wait }, { 'Retry-After': String(wait) });
      const now = Date.now();
      const { range, report } = buildReport({ now, days: parsed.days, fromParam: parsed.fromParam, toParam: parsed.toParam });
      audit(req, 'admin.analytics.view', { user: admin, msg: `range:${range.from}..${range.to}` });
      json(res, 200, report);
    }),

    'GET /api/admin/analytics/export': adminGuard('analytics.read', async (req, res, admin) => {
      const parsed = parseAnalyticsQuery(new URL(req.url, 'http://x'));
      if (!parsed.ok) return json(res, 400, { error: parsed.error, code: parsed.code });
      const wait = budgets.take('admin.analytics', admin.id);
      if (wait) return json(res, 429, { error: 'slow down a little', code: 'rate-limited', retryAfter: wait }, { 'Retry-After': String(wait) });
      const now = Date.now();
      const { range, report } = buildReport({ now, days: parsed.days, fromParam: parsed.fromParam, toParam: parsed.toParam });

      const rows = [['section', 'metric', 'periodFrom', 'periodTo', 'value']];
      const pushRow = (section, metric, val, from = range.from, to = range.to) => {
        rows.push([section, metric, from, to, val].map(csvCell));
      };
      for (const [k, v] of Object.entries(report.users)) {
        if (k !== 'series') pushRow('users', k, v);
      }
      for (const [k, v] of Object.entries(report.contacts)) pushRow('contacts', k, v);
      for (const [k, v] of Object.entries(report.training)) {
        if (k !== 'series' && k !== 'definition') pushRow('training', k, v);
      }
      for (const [k, v] of Object.entries(report.subscriptions)) {
        if (k !== 'series') pushRow('subscriptions', k, v);
      }
      for (const [k, v] of Object.entries(report.payments)) {
        if (k !== 'revenueSeries' && k !== 'reason') pushRow('payments', k, v ?? '');
      }
      for (const k of ['totalAttempted', 'delivered', 'accepted', 'pending', 'failed', 'unknown', 'queued', 'deliveryRatePct', 'failureRatePct']) {
        pushRow('notifications', k, report.notifications[k] ?? 0);
      }
      for (const [k, v] of Object.entries(report.analytics.retention)) pushRow('retention', k, v);
      for (const [k, v] of Object.entries(report.analytics.conversions)) pushRow('conversions', k, v);
      for (const [k, v] of Object.entries(report.analytics.featureUsage)) pushRow('featureUsage', k, v);
      for (const b of report.users.series) pushRow('series.users', 'signups', b.signups, b.from, b.to);
      for (const b of report.training.series) {
        pushRow('series.training', 'loggedWorkouts', b.loggedWorkouts, b.from, b.to);
        pushRow('series.training', 'trainingProfiles', b.trainingProfiles, b.from, b.to);
      }
      for (const b of report.subscriptions.series) pushRow('series.subscriptions', 'activated', b.activated, b.from, b.to);
      for (const b of report.payments.revenueSeries) {
        pushRow('series.revenue', 'revenueMinor', b.revenueMinor, b.from, b.to);
        pushRow('series.revenue', 'netRevenueMinor', b.netRevenueMinor, b.from, b.to);
      }

      const csv = rows.map(r => r.join(',')).join('\n') + '\n';
      audit(req, 'admin.analytics.export', { user: admin, msg: `range:${range.from}..${range.to}` });
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="gymon-analytics-${range.from}-to-${range.to}.csv"`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
    }),

    /* ---------- User Update ---------- */
    'POST /api/admin/user/update': adminGuard('users.write', async (req, res, admin) => {
      const body = await readBody(req);
      const u = db.users.find(x => x.id === text(body.id));
      if (!u) return json(res, 404, { error: 'no such user', code: 'missing-user' });
      if (isAdmin(u)) return json(res, 400, { error: 'cannot modify admin account here', code: 'invalid-target' });

      let changed = false;
      if (body.name !== undefined) {
        const nextName = cleanText(body.name, 40);
        if (!nextName) return json(res, 400, { error: 'name cannot be empty', code: 'invalid-name' });
        if (holdsName(u) && nameTaken(nextName, u.id)) {
          return json(res, 409, { error: 'another profile already signs in with this name', code: 'name-taken' });
        }
        u.name = nextName;
        changed = true;
      }
      if (body.displayName !== undefined) {
        if (body.displayName === null || body.displayName === '') {
          delete u.displayName;
        } else {
          const cleanDisplay = cleanText(body.displayName, 60);
          if (!cleanDisplay) return json(res, 400, { error: 'displayName is invalid', code: 'invalid-display-name' });
          u.displayName = cleanDisplay;
        }
        changed = true;
      }
      if (body.tags !== undefined) {
        const tags = body.tags === null ? [] : sanitizeTags(body.tags);
        if (tags === null) return json(res, 400, { error: 'tags must be an array of strings', code: 'invalid-tags' });
        u.adminTags = tags;
        changed = true;
      }
      const rawMeta = body.adminMeta !== undefined ? body.adminMeta : body.metadata;
      if (rawMeta !== undefined) {
        const cleanedMeta = sanitizeAdminMeta(rawMeta);
        if (cleanedMeta === undefined) return json(res, 400, { error: 'adminMeta must be a plain object or null', code: 'invalid-metadata' });
        if (cleanedMeta === null) delete u.adminMeta;
        else u.adminMeta = cleanedMeta;
        changed = true;
      }
      if (!changed) {
        return json(res, 400, { error: 'no permitted fields to update', code: 'invalid-update' });
      }
      u.updatedAt = new Date().toISOString();
      saveDb();
      audit(req, 'admin.user.update', { user: admin, target: u });
      json(res, 200, {
        ok: true,
        user: {
          id: u.id,
          name: u.name,
          displayName: u.displayName || null,
          adminTags: Array.isArray(u.adminTags) ? u.adminTags : [],
          adminMeta: u.adminMeta || null,
          updatedAt: u.updatedAt,
        },
      });
    }),

    /* ---------- Auth Policy & Sessions ---------- */
    'GET /api/admin/auth/overview': adminGuard('auth.read', async (_req, res) => {
      const settings = getSettings().getAll();
      const oidcApi = getOidcApi();
      const now = Date.now();
      const recentAuthEvents = auditKeep(auditLines())
        .filter(r => String(r.ev || '').startsWith('auth.'))
        .slice(-30)
        .reverse();
      json(res, 200, {
        policy: {
          effective: buildEffectiveSummary(),
          env: {
            passwordLogin: PASSWORD_LOGIN,
            allowGuest: ALLOW_GUEST,
            inviteOnly: INVITE_ONLY,
            oidcEnabled: !!OIDC.enabled,
            oidcOnly: !!OIDC.only,
            sessionDays: SESSION_DAYS,
          },
          settings: settings.auth,
          system: settings.system,
        },
        methods: {
          passkeys: {
            total: db.creds.length,
            usersWithPasskey: new Set(db.creds.map(c => c.userId)).size,
          },
          password: {
            enabled: effectivePolicy.passwordLogin(),
            usersWithPassword: db.users.filter(u => hasPassword(u)).length,
            pendingResets: db.users.filter(u => u.pwReset && u.pwReset.exp > now).length,
          },
          oidc: oidcApi ? oidcApi.status() : { enabled: false },
          invites: {
            total: db.invites.length,
            unused: db.invites.filter(i => !i.usedBy && !i.revoked).length,
            used: db.invites.filter(i => !!i.usedBy).length,
          },
          tokens: {
            active: (db.apiTokens || []).filter(t => !t.revokedAt && !(t.exp && t.exp <= now)).length,
          },
        },
        adminMethods: adminAuth.methods(),
        recentAuthEvents,
      });
    }),

    'PUT /api/admin/auth/policy': adminGuard('auth.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const patch = {};
      if (body.auth !== undefined || body.system !== undefined) {
        if (body.auth !== undefined) patch.auth = body.auth;
        if (body.system !== undefined) patch.system = body.system;
      } else {
        const authKeys = ['passwordLoginEnabled', 'guestAccessEnabled', 'inviteOnly', 'mobilePairingEnabled', 'googleSignInEnabled', 'minPasswordLength', 'sessionDays', 'maxPasskeys'];
        const authPatch = {};
        for (const k of authKeys) {
          if (body[k] !== undefined) authPatch[k] = body[k];
        }
        if (Object.keys(authPatch).length) patch.auth = authPatch;
        if (body.registrationEnabled !== undefined) patch.system = { registrationEnabled: body.registrationEnabled };
      }
      if (!Object.keys(patch).length) {
        return json(res, 400, { error: 'auth policy settings required', code: 'invalid-patch' });
      }
      const r = getSettings().update(patch);
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.auth.policy', { user: admin });
      json(res, 200, {
        ok: true,
        auth: r.settings.auth,
        system: r.settings.system,
        effective: buildEffectiveSummary(),
      });
    }),

    'POST /api/admin/auth/revoke-sessions': async (req, res) => {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const uid = cleanText(body.userId || body.id, 80);
      const revokeAll = body.all === true || body.scope === 'all';
      if (!uid && !revokeAll) {
        const admin = requireAdmin(req, res, 'sessions.revoke');
        if (!admin) return;
        return json(res, 400, { error: 'provide userId or all: true', code: 'invalid-request' });
      }
      if (revokeAll) {
        const admin = requireAdmin(req, res, 'auth.manage');
        if (!admin) return;
        const oidcApi = getOidcApi();
        for (const u of db.users) {
          u.sv = sessionVersion(u) + 1;
          oidcApi?.forget(u.id);
          revokeTokens(db, u.id);
        }
        pairings.clear();
        db.deviceLinks = [];
        presence.clear();
        saveDb();
        audit(req, 'admin.sessions.revoke.all', { user: admin, msg: `${db.users.length} users` });
        return json(res, 200, { ok: true, scope: 'all', revokedUsers: db.users.length });
      }
      const admin = requireAdmin(req, res, 'sessions.revoke');
      if (!admin) return;
      const u = db.users.find(x => x.id === uid);
      if (!u) return json(res, 404, { error: 'no such user', code: 'missing-user' });
      u.sv = sessionVersion(u) + 1;
      for (const [k, v] of pairings) if (v.uid === u.id) pairings.delete(k);
      dropDeviceLinks(db, u.id);
      getOidcApi()?.forget(u.id);
      revokeTokens(db, u.id);
      presence.delete(u.id);
      saveDb();
      audit(req, 'admin.sessions.revoke', { user: admin, target: u });
      json(res, 200, { ok: true, scope: 'user', userId: u.id });
    },

    /* ---------- Contact Verification Center ---------- */
    'GET /api/admin/contacts': adminGuard('contacts.read', async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      json(res, 200, contactVerification.adminContactSummary(db.users, {
        filter: q.get('filter') || '',
        q: q.get('q') || '',
      }));
    }),

    'POST /api/admin/contacts/verify-exception': adminGuard('contacts.verify_exception', async (req, res, admin) => {
      const body = await readBody(req);
      const u = db.users.find(x => x.id === text(body.userId || body.id)) || null;
      const result = contactVerification.adminVerifyException(u, {
        channel: text(body.channel),
        reason: text(body.reason),
        adminUsername: admin.username || admin.id,
      });
      audit(req, 'admin.contact.verify-exception', {
        user: admin,
        target: u,
        msg: `${result.channel}:${cleanText(body.reason, 80)}`,
      });
      json(res, 200, result);
    }),

    /* ---------- Exercise Catalogue & Workouts CMS ---------- */
    'GET /api/admin/exercises': adminGuard('catalogue.read', async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const list = adminCatalogue.listExercises({
        q: q.get('q') || '',
        muscle: q.get('muscle') || '',
        bodyPart: q.get('bodyPart') || '',
        target: q.get('target') || '',
        equipment: q.get('equipment') || '',
        difficulty: q.get('difficulty') || '',
        category: q.get('category') || '',
        enabled: q.has('enabled') ? q.get('enabled') : undefined,
        page: q.get('page') || 1,
        limit: q.get('limit') || 50,
        includeVariants: q.get('includeVariants') === '1' || q.get('includeVariants') === 'true',
      });
      json(res, 200, { ...list, filters: adminCatalogue.listFilters() });
    }),

    'POST /api/admin/exercises': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const exercise = adminCatalogue.createExercise(body, admin);
      audit(req, 'admin.catalogue.exercise.create', { user: admin, msg: exercise.id });
      json(res, 201, { exercise });
    }),

    'PUT /api/admin/exercises/{id}': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const exercise = adminCatalogue.updateExercise(req.exerciseId, body, admin);
      audit(req, 'admin.catalogue.exercise.update', { user: admin, msg: exercise.id });
      json(res, 200, { exercise });
    }),

    'POST /api/admin/exercises/{id}/toggle': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      let enabled = body.enabled;
      if (enabled === undefined) {
        const cur = adminCatalogue.getExercise(req.exerciseId);
        if (!cur) return json(res, 404, { error: `exercise ${req.exerciseId} not found`, code: 'exercise-not-found' });
        enabled = !cur.enabled;
      }
      const exercise = adminCatalogue.toggleExercise(req.exerciseId, enabled, admin);
      audit(req, 'admin.catalogue.exercise.toggle', { user: admin, msg: `${exercise.id}:${exercise.enabled}` });
      json(res, 200, { exercise });
    }),

    'GET /api/admin/catalogue/categories': adminGuard('catalogue.read', async (_req, res) => {
      json(res, 200, { ...adminCatalogue.listCategories(), filters: adminCatalogue.listFilters() });
    }),

    'POST /api/admin/catalogue/categories': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const category = adminCatalogue.saveCategory(body, admin);
      audit(req, 'admin.catalogue.category.save', { user: admin, msg: category.id });
      json(res, 200, { category });
    }),

    'GET /api/admin/workouts': adminGuard('catalogue.read', async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const list = adminCatalogue.listWorkouts({
        q: q.get('q') || '',
        goal: q.get('goal') || '',
        difficulty: q.get('difficulty') || '',
        enabled: q.has('enabled') ? q.get('enabled') : undefined,
      });
      json(res, 200, { ...list, ...adminCatalogue.listGoals() });
    }),

    'POST /api/admin/workouts': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const workout = adminCatalogue.saveWorkout(body, admin);
      audit(req, 'admin.catalogue.workout.save', { user: admin, msg: workout.id });
      json(res, 200, { workout });
    }),

    'DELETE /api/admin/workouts/{id}': adminGuard('catalogue.manage', async (req, res, admin) => {
      const result = adminCatalogue.deleteWorkout(req.workoutId);
      audit(req, 'admin.catalogue.workout.delete', { user: admin, msg: req.workoutId });
      json(res, 200, result);
    }),

    'GET /api/admin/programs': adminGuard('catalogue.read', async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const list = adminCatalogue.listPrograms({
        q: q.get('q') || '',
        goal: q.get('goal') || '',
        difficulty: q.get('difficulty') || '',
        enabled: q.has('enabled') ? q.get('enabled') : undefined,
      });
      json(res, 200, { ...list, ...adminCatalogue.listGoals() });
    }),

    'POST /api/admin/programs': adminGuard('catalogue.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const program = adminCatalogue.saveProgram(body, admin);
      audit(req, 'admin.catalogue.program.save', { user: admin, msg: program.id });
      json(res, 200, { program });
    }),

    'DELETE /api/admin/programs/{id}': adminGuard('catalogue.manage', async (req, res, admin) => {
      const result = adminCatalogue.deleteProgram(req.programId);
      audit(req, 'admin.catalogue.program.delete', { user: admin, msg: req.programId });
      json(res, 200, result);
    }),

    'GET /api/catalogue/content': async (_req, res) => {
      json(res, 200, adminCatalogue.publicContent());
    },

    /* ---------- App & Brand Settings ---------- */
    'GET /api/admin/settings': adminGuard('settings.read', async (_req, res) => {
      json(res, 200, {
        settings: getSettings().getAll(),
        effective: buildEffectiveSummary(),
      });
    }),

    'PUT /api/admin/settings': adminGuard('settings.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const r = getSettings().update(body);
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.settings.update', { user: admin });
      json(res, 200, {
        ok: true,
        settings: r.settings,
        effective: buildEffectiveSummary(),
      });
    }),

    /* ---------- Roles & Multi-Admin Governance ---------- */
    'GET /api/admin/roles': adminGuard('roles.read', async (_req, res) => {
      json(res, 200, { roles: adminAuth.listRoles(), permissions: PERMISSIONS });
    }),

    'PUT /api/admin/roles/{id}': adminGuard('roles.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const r = adminAuth.setRolePermissions(req.roleId, body.permissions);
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.role.update', { user: admin, msg: req.roleId });
      json(res, 200, r);
    }),

    'GET /api/admin/admins': adminGuard('roles.read', async (_req, res) => {
      json(res, 200, { admins: adminAuth.listAdmins(), roles: adminAuth.listRoles() });
    }),

    'POST /api/admin/admins': adminGuard('roles.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const r = await adminAuth.createAdmin({
        username: body.username,
        password: body.password,
        role: body.role || 'admin',
      });
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.admin.create', { user: admin, target: r.admin, msg: r.admin.role });
      json(res, 201, r);
    }),

    'PUT /api/admin/admins/{id}': adminGuard('roles.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const r = adminAuth.updateAdmin({
        id: req.adminId,
        role: body.role,
        disabled: body.disabled,
        actorId: admin.id,
      });
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.admin.update', {
        user: admin,
        target: r.admin,
        msg: `role:${r.admin.role};disabled:${r.admin.disabled}`,
      });
      json(res, 200, r);
    }),

    'DELETE /api/admin/admins/{id}': adminGuard('roles.manage', async (req, res, admin) => {
      const r = adminAuth.deleteAdmin(req.adminId, { actorId: admin.id });
      if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
      audit(req, 'admin.admin.delete', { user: admin, msg: `${r.deleted.username} (${r.deleted.id})` });
      json(res, 200, r);
    }),

    /* ---------- Security Center ---------- */
    'GET /api/admin/security': adminGuard('security.read', async (_req, res) => {
      json(res, 200, buildSecurityReport({
        adminAuth,
        readAudit: () => auditKeep(auditLines()),
        db,
        dataDir: DATA_DIR,
        coachConfig,
        settings: getSettings(),
        auditLoggingEnabled: AUDIT_ON,
      }));
    }),

    'GET /api/admin/security/sessions': adminGuard('security.read', async (req, res, admin) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const includeRevoked = q.get('includeRevoked') === '1' || q.get('includeRevoked') === 'true';
      const adminId = cleanText(q.get('adminId') || '', 80) || undefined;
      json(res, 200, {
        sessions: adminAuth.listSessions({ includeRevoked, adminId }),
        currentSid: admin.sid || null,
      });
    }),

    'POST /api/admin/security/sessions/revoke': adminGuard('security.manage', async (req, res, admin) => {
      const body = await readBody(req);
      if (body.sid) {
        const r = adminAuth.revokeSession(text(body.sid));
        if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
        audit(req, 'admin.session.revoke', { user: admin, msg: r.session.sid });
        return json(res, 200, r);
      }
      if (body.adminId) {
        const r = adminAuth.revokeAdminSessions(text(body.adminId));
        if (!r.ok) return json(res, r.status, { error: r.error, code: r.code });
        audit(req, 'admin.sessions.revoke', { user: admin, msg: `${r.adminId}:${r.revokedCount}` });
        return json(res, 200, r);
      }
      json(res, 400, { error: 'sid or adminId is required', code: 'missing-session-target' });
    }),

    /* ---------- Backups & Database Health ---------- */
    'GET /api/admin/backups': adminGuard('backups.read', async (_req, res) => {
      json(res, 200, {
        ...adminBackups.listBackups(),
        health: adminBackups.inspectDataHealth(),
      });
    }),

    'POST /api/admin/backups/create': adminGuard('backups.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const backup = adminBackups.createBackup({
        createdBy: admin.username || admin.id,
        kind: 'manual',
        note: typeof body.note === 'string' ? body.note : '',
        includeUserStates: body.includeUserStates === true,
      });
      audit(req, 'admin.backup.create', { user: admin, msg: backup.id });
      json(res, 201, { backup });
    }),

    'GET /api/admin/backups/{id}': adminGuard('backups.read', async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const file = adminBackups.getBackupFile(req.backupId);
      if (q.get('download') === '1') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(file.content);
      }
      json(res, 200, {
        id: file.id,
        filename: file.filename,
        sizeBytes: file.sizeBytes,
        checksumValid: file.checksumValid,
        archive: file.archive,
      });
    }),

    'DELETE /api/admin/backups/{id}': adminGuard('backups.manage', async (req, res, admin) => {
      const result = adminBackups.deleteBackup(req.backupId);
      audit(req, 'admin.backup.delete', { user: admin, msg: req.backupId });
      json(res, 200, result);
    }),

    'POST /api/admin/backups/restore': adminGuard('backups.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const result = await adminBackups.restoreBackup({
        backupId: typeof body.backupId === 'string' && body.backupId ? body.backupId : null,
        payload: body.payload !== undefined ? body.payload : null,
        confirmPhrase: body.confirmPhrase,
        adminUsername: admin.username || admin.id,
        onReload,
      });
      audit(req, 'admin.backup.restore', { user: admin, msg: `${result.restoredFrom} -> ${result.preRestoreBackupId}` });
      json(res, 200, result);
    }),
  };
}
