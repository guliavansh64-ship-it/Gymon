/* Security Center report aggregation and bounded API error ring buffer.
   All metrics and alerts are strictly derived from real audit, session, fs, and error records. */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_ERRORS = 100;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function redactSensitiveText(raw, maxLen = 300) {
  if (raw == null) return '';
  let s = String(raw).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return '';
  // JSON properties holding sensitive values
  s = s.replace(
    /("(?:[^"\\]*?(?:authorization|cookie|set-cookie|token|password|passwd|secret|api_?key|gymsid|gymon_admin)[^"\\]*)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
    '$1"[REDACTED]"'
  );
  // HTTP Cookie / Set-Cookie / Authorization headers
  s = s.replace(
    /\b(authorization|set-cookie|cookie)\s*:\s*[^\n\r]+/gi,
    (_, hdr) => `${hdr}: [REDACTED]`
  );
  // Bearer / Basic auth credentials
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [REDACTED]');
  // Known session cookie assignments
  s = s.replace(/\b(?:__Host-)?(?:gymsid|gymon_admin)=[^\s;&]+/gi, '[REDACTED]');
  // Key=value or Key: value pairs (query params, form data, log fields)
  s = s.replace(
    /\b([a-z0-9_.-]*(?:authorization|cookie|token|password|passwd|secret|api_?key)[a-z0-9_.-]*)\s*([=:])\s*(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
    (_, key, sep) => `${key}${sep}[REDACTED]`
  );
  // Quoted secret literals following sensitive keywords
  s = s.replace(
    /\b(authorization|cookie|token|password|passwd|secret)\s+(?:'[^']*'|"[^"]*")/gi,
    (_, key) => `${key} [REDACTED]`
  );
  return s.slice(0, maxLen);
}

export function createErrorBuffer({ max = DEFAULT_MAX_ERRORS } = {}) {
  const limit = Math.max(1, Math.min(1000, Number(max) || DEFAULT_MAX_ERRORS));
  const entries = [];
  let seq = 0;

  function recordError({ route = '', method = 'GET', status = 500, code = null, message = '', ts = Date.now() } = {}) {
    const item = {
      id: ++seq,
      ts: Number.isFinite(Number(ts)) ? Number(ts) : Date.now(),
      route: redactSensitiveText(route, 160),
      method: String(method || 'GET').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 12) || 'GET',
      status: Number.isInteger(Number(status)) ? Number(status) : 500,
      code: code ? redactSensitiveText(code, 64) : null,
      message: redactSensitiveText(message, 300),
    };
    if (entries.length >= limit) entries.shift();
    entries.push(item);
    return item;
  }

  return {
    recordError,
    list: () => [...entries].reverse(),
    clear: () => { entries.length = 0; },
    get size() { return entries.length; },
  };
}

const defaultErrorBuffer = createErrorBuffer({ max: DEFAULT_MAX_ERRORS });
export const recordError = entry => defaultErrorBuffer.recordError(entry);

function readAuditFromDisk(dataDir) {
  if (!dataDir) return [];
  let text;
  try { text = fs.readFileSync(path.join(dataDir, 'audit.log'), 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r && r.id && r.ev) rows.push(r);
    } catch { /* ignore torn line */ }
  }
  return rows;
}

function summarizeAuditRow(r) {
  return {
    id: r.id,
    ts: Number(r.ts) || 0,
    ev: String(r.ev || ''),
    ok: r.ok !== false,
    uid: r.uid || null,
    name: r.name || null,
    tgt: r.tgt || null,
    tname: r.tname || null,
    msg: r.msg ? redactSensitiveText(r.msg, 120) : null,
    ip: r.ip || null,
  };
}

function statInfo(filePath) {
  try {
    const st = fs.statSync(filePath);
    return { exists: st.isFile(), bytes: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777 };
  } catch {
    return { exists: false, bytes: 0, mtimeMs: null, mode: null };
  }
}

function inspectStorage(dataDir, db) {
  const checkedAt = new Date().toISOString();
  const usersCount = Array.isArray(db?.users) ? db.users.length : null;
  const disabledUsersCount = Array.isArray(db?.users) ? db.users.filter(u => u?.disabled).length : null;
  if (!dataDir) {
    return {
      dataDirExists: false,
      writable: false,
      dbExists: false,
      dbBytes: 0,
      adminExists: false,
      settingsExists: false,
      auditLogExists: false,
      auditLogBytes: 0,
      secretExists: false,
      secretModeOk: false,
      notificationsExists: false,
      notificationsConfigExists: false,
      notificationsDeliveriesExists: false,
      notificationsBytes: 0,
      campaignsExists: false,
      inAppNotificationsExists: false,
      usersCount,
      disabledUsersCount,
      checkedAt,
    };
  }
  let dataDirExists = false;
  let writable = false;
  try {
    dataDirExists = fs.statSync(dataDir).isDirectory();
    if (dataDirExists) {
      fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
      writable = true;
    }
  } catch { writable = false; }

  const dbStat = statInfo(path.join(dataDir, 'db.json'));
  const adminStat = statInfo(path.join(dataDir, 'admin.json'));
  const settingsStat = statInfo(path.join(dataDir, 'admin-settings.json'));
  const auditStat = statInfo(path.join(dataDir, 'audit.log'));
  const secretStat = statInfo(path.join(dataDir, 'secret'));
  const notifConfigStat = statInfo(path.join(dataDir, 'notifications', 'config.json'));
  const notifDeliveriesStat = statInfo(path.join(dataDir, 'notifications', 'deliveries.json'));
  const legacyNotifStat = statInfo(path.join(dataDir, 'notifications.json'));
  const campaignsStat = statInfo(path.join(dataDir, 'campaigns.json'));
  const inAppStat = statInfo(path.join(dataDir, 'in-app-notifications.json'));

  return {
    dataDirExists,
    writable,
    dbExists: dbStat.exists,
    dbBytes: dbStat.bytes,
    adminExists: adminStat.exists,
    settingsExists: settingsStat.exists,
    auditLogExists: auditStat.exists,
    auditLogBytes: auditStat.bytes,
    secretExists: secretStat.exists,
    secretModeOk: secretStat.exists ? (secretStat.mode & 0o077) === 0 : false,
    notificationsExists: notifConfigStat.exists || notifDeliveriesStat.exists || legacyNotifStat.exists,
    notificationsConfigExists: notifConfigStat.exists,
    notificationsDeliveriesExists: notifDeliveriesStat.exists,
    notificationsBytes: notifConfigStat.bytes + notifDeliveriesStat.bytes + legacyNotifStat.bytes + campaignsStat.bytes + inAppStat.bytes,
    campaignsExists: campaignsStat.exists,
    inAppNotificationsExists: inAppStat.exists,
    usersCount,
    disabledUsersCount,
    checkedAt,
  };
}

function inspectBackupDir(dirPath, { filesOnly = false, dirsOnly = false, ext = '' } = {}) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    let latestMs = 0;
    for (const entry of entries) {
      if (entry.name.startsWith('.pending-') || entry.name.startsWith('.')) continue;
      if (filesOnly && !entry.isFile()) continue;
      if (dirsOnly && !entry.isDirectory()) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (ext && !entry.name.endsWith(ext)) continue;
      count++;
      try {
        const st = fs.statSync(path.join(dirPath, entry.name));
        if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
      } catch { /* unreadable entry */ }
    }
    return { count, latestMs };
  } catch {
    return { count: 0, latestMs: 0 };
  }
}

function inspectBackups(dataDir) {
  if (!dataDir) {
    return {
      serverBackupManaged: false,
      deletionSnapshots: 0,
      backupsCount: 0,
      latestSnapshotAt: null,
    };
  }
  const deletion = inspectBackupDir(path.join(dataDir, 'admin-deletion-backups'), { dirsOnly: true });
  const general = inspectBackupDir(path.join(dataDir, 'admin-backups'), { filesOnly: true, ext: '.json' });
  const latestMs = Math.max(deletion.latestMs, general.latestMs);
  return {
    serverBackupManaged: false,
    deletionSnapshots: deletion.count,
    backupsCount: general.count,
    latestSnapshotAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
  };
}

function isFailureEvent(r) {
  return r.ok === false || /\.(fail|denied|locked|throttled|refused)$/.test(String(r.ev || ''));
}

function isRoleOrSecurityChange(r) {
  const ev = String(r.ev || '');
  return ev === 'admin.user.role'
    || ev.startsWith('admin.role')
    || ev.startsWith('admin.admin.')
    || ev === 'admin.sessions.revoke'
    || ev === 'admin.session.revoke'
    || ev === 'admin.auth.password'
    || ev === 'admin.auth.passkey.add'
    || ev === 'admin.auth.passkey.remove'
    || ev === 'admin.settings.update'
    || ev === 'admin.audit.clear';
}

export function buildSecurityReport({
  adminAuth,
  readAudit,
  errorBuffer,
  db,
  dataDir,
  coachConfig,
  settings,
  auditLoggingEnabled,
  now = Date.now(),
} = {}) {
  const rawAudit = typeof readAudit === 'function'
    ? readAudit()
    : (Array.isArray(readAudit) ? readAudit : readAuditFromDisk(dataDir));
  const auditRows = Array.isArray(rawAudit) ? rawAudit.filter(r => r && r.ev) : [];

  const loginRows = auditRows
    .filter(r => (r.ev === 'admin.auth.ok' || r.ev === 'admin.auth.setup') && r.ok !== false)
    .map(summarizeAuditRow);
  const adminLogins = {
    total: loginRows.length,
    last24h: loginRows.filter(r => r.ts >= now - DAY_MS).length,
    recent: loginRows.slice(-50).reverse(),
  };

  const failRows = auditRows.filter(isFailureEvent).map(summarizeAuditRow);
  const failedAttempts = {
    total: failRows.length,
    last24h: failRows.filter(r => r.ts >= now - DAY_MS).length,
    last1h: failRows.filter(r => r.ts >= now - HOUR_MS).length,
    adminFailures: failRows.filter(r => r.ev.startsWith('admin.')).length,
    authFailures: failRows.filter(r => r.ev.startsWith('auth.')).length,
    throttled: failRows.filter(r => r.ev === 'auth.throttled' || r.ev === 'auth.password.locked' || r.ev === 'media.throttled').length,
    recent: failRows.slice(-50).reverse(),
  };

  const sessionList = adminAuth?.listSessions?.();
  const sessions = Array.isArray(sessionList) ? sessionList : (Array.isArray(sessionList?.sessions) ? sessionList.sessions : []);
  const activeAdminSessions = {
    count: sessions.length,
    sessions,
  };

  const changeRows = auditRows.filter(isRoleOrSecurityChange).map(summarizeAuditRow);
  const roleChanges = {
    total: changeRows.length,
    recent: changeRows.slice(-50).reverse(),
  };

  const rawErrors = typeof errorBuffer?.list === 'function'
    ? errorBuffer.list()
    : (Array.isArray(errorBuffer) ? [...errorBuffer].reverse() : defaultErrorBuffer.list());
  const errors = rawErrors.map(e => ({
    id: e.id ?? null,
    ts: Number(e.ts) || 0,
    route: redactSensitiveText(e.route, 160),
    method: String(e.method || 'GET').toUpperCase().slice(0, 12),
    status: Number(e.status) || 500,
    code: e.code ? redactSensitiveText(e.code, 64) : null,
    message: redactSensitiveText(e.message, 300),
  }));
  const apiErrors = {
    total: errors.length,
    count5xx: errors.filter(e => e.status >= 500).length,
    count4xx: errors.filter(e => e.status >= 400 && e.status < 500).length,
    recent: errors,
  };

  const storageHealth = inspectStorage(dataDir, db);
  const backupStatus = inspectBackups(dataDir);

  const suspiciousAlerts = [];
  const recentAdminFails = failRows.filter(r => r.ev === 'admin.auth.fail' && r.ts >= now - HOUR_MS);
  if (recentAdminFails.length >= 5) {
    suspiciousAlerts.push({
      id: 'admin-auth-spike',
      severity: 'high',
      code: 'admin_auth_fail_spike',
      message: `${recentAdminFails.length} failed admin login attempts in the last hour`,
      count: recentAdminFails.length,
      ts: recentAdminFails[recentAdminFails.length - 1].ts,
    });
  }
  const recentDenied = failRows.filter(r => r.ev === 'admin.denied' && r.ts >= now - DAY_MS);
  if (recentDenied.length >= 3) {
    suspiciousAlerts.push({
      id: 'admin-denied-spike',
      severity: 'medium',
      code: 'admin_denied_spike',
      message: `${recentDenied.length} unauthorized admin portal access attempts in the last 24 hours`,
      count: recentDenied.length,
      ts: recentDenied[recentDenied.length - 1].ts,
    });
  }
  const recentLockouts = failRows.filter(
    r => (r.ev === 'auth.password.locked' || r.ev === 'auth.throttled') && r.ts >= now - DAY_MS
  );
  if (recentLockouts.length > 0) {
    suspiciousAlerts.push({
      id: 'auth-lockouts',
      severity: 'medium',
      code: 'auth_lockouts',
      message: `${recentLockouts.length} authentication rate-limit or lockout event(s) in the last 24 hours`,
      count: recentLockouts.length,
      ts: recentLockouts[recentLockouts.length - 1].ts,
    });
  }
  const auditClears = auditRows.filter(r => r.ev === 'admin.audit.clear');
  if (auditClears.length > 0) {
    const lastClear = auditClears[auditClears.length - 1];
    suspiciousAlerts.push({
      id: 'audit-cleared',
      severity: 'info',
      code: 'audit_log_cleared',
      message: `Audit log was cleared ${auditClears.length} time(s)`,
      count: auditClears.length,
      ts: Number(lastClear.ts) || now,
    });
  }
  const recent5xx = errors.filter(e => e.status >= 500 && e.ts >= now - HOUR_MS);
  if (recent5xx.length >= 5) {
    suspiciousAlerts.push({
      id: 'api-5xx-burst',
      severity: 'high',
      code: 'api_5xx_burst',
      message: `${recent5xx.length} server 5xx error(s) recorded in the last hour`,
      count: recent5xx.length,
      ts: recent5xx[0].ts,
    });
  }
  if (dataDir && !storageHealth.writable) {
    suspiciousAlerts.push({
      id: 'storage-unwritable',
      severity: 'high',
      code: 'storage_unwritable',
      message: 'Data directory is not writable',
      count: 1,
      ts: now,
    });
  }

  const admins = adminAuth?.listAdmins?.() || [];
  const adminMethods = adminAuth?.methods?.() || {};
  const resolvedSettings = typeof settings?.getAll === 'function' ? settings.getAll() : settings;
  const securityConfig = {
    adminConfigured: Boolean(adminAuth?.isConfigured?.()),
    adminCount: Array.isArray(admins) ? admins.length : 0,
    activeAdmins: Array.isArray(admins) ? admins.filter(a => !a.disabled).length : 0,
    passkeysConfigured: Boolean(adminMethods.passkey),
    passwordLoginConfigured: Boolean(adminMethods.password),
    auditLoggingEnabled: auditLoggingEnabled !== undefined
      ? Boolean(auditLoggingEnabled)
      : (storageHealth.auditLogExists || auditRows.length > 0),
    coachEnabled: Boolean(coachConfig?.isEnabled?.()),
    coachConnected: Boolean(coachConfig?.isConnected?.()),
    secretPresent: Boolean(storageHealth.secretExists),
    maintenanceMode: Boolean(resolvedSettings?.system?.maintenanceMode),
  };

  return {
    adminLogins,
    failedAttempts,
    activeAdminSessions,
    roleChanges,
    suspiciousAlerts,
    apiErrors,
    storageHealth,
    backupStatus,
    securityConfig,
  };
}
