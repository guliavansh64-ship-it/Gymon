/* Standalone admin authentication (#separate-admin): completely isolated from user-app accounts
   in db.json and from user session cookies (gymsid). Admins authenticate only through
   /api/admin/auth/* against DATA_DIR/admin.json and receive a dedicated gymon_admin cookie. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './durable.js';
import { hashPassword, verifyPassword, passwordProblem, nameKey, MIN_LENGTH, MAX_LENGTH } from './password.js';
import { MAX_PASSKEYS, passkeyName, transportsOf } from './passkeys-store.js';
import { ROLE_IDS, ROLES, defaultPermissionsForRole, normalizeRolePermissions } from './admin/rbac.js';

const PARAMS = { ln: 15, r: 8, p: 1 };
const DUMMY_HASH = '$scrypt$v=1$ln=15,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const MAX_SESSIONS = 200;
const LAST_SEEN_PERSIST_MS = 60 * 1000;
const ROLE_SET = new Set(ROLE_IDS);
const POLICY_ERRORS = {
  'too-short': `the password needs at least ${MIN_LENGTH} characters`,
  'too-long': `the password can have at most ${MAX_LENGTH} characters`,
  'too-common': 'this password is too easy to guess',
};

function cleanUsername(raw) {
  return String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function cleanIp(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
  return s || null;
}

function cleanUa(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return s || null;
}

function validateUsername(username) {
  const clean = cleanUsername(username);
  if (clean.length < 2 || clean.length > 40) {
    return { ok: false, error: 'enter an admin username (2 to 40 characters)', code: 'username-invalid' };
  }
  return { ok: true, clean };
}

function normalizeAdminRow(raw, { defaultRole = 'admin', defaultOwner = false } = {}) {
  const hasCreds = Array.isArray(raw?.creds) && raw.creds.length > 0;
  if (!raw || typeof raw !== 'object' || !raw.id || !raw.username || (!raw.pw && !hasCreds)) return null;
  const role = ROLE_SET.has(raw.role) ? raw.role : defaultRole;
  const now = new Date().toISOString();
  return {
    id: String(raw.id),
    username: String(raw.username),
    key: raw.key || nameKey(raw.username),
    pw: raw.pw || null,
    creds: Array.isArray(raw.creds) ? raw.creds : [],
    sv: Number.isInteger(raw.sv) ? raw.sv : 0,
    role,
    owner: role === 'super_admin' ? true : (raw.owner !== undefined ? !!raw.owner : defaultOwner),
    disabled: !!raw.disabled,
    lastLoginAt: raw.lastLoginAt || null,
    lastLoginIp: cleanIp(raw.lastLoginIp),
    created: raw.created || now,
    updatedAt: raw.updatedAt || raw.created || now,
  };
}

function normalizeRoleOverrides(rawRoles) {
  const out = {};
  if (!rawRoles || typeof rawRoles !== 'object' || Array.isArray(rawRoles)) return out;
  for (const role of ROLE_IDS) {
    if (role === 'super_admin') continue;
    if (Array.isArray(rawRoles[role])) {
      out[role] = normalizeRolePermissions(rawRoles[role], role);
    }
  }
  return out;
}

function normalizeSessionRow(raw) {
  if (!raw || typeof raw !== 'object' || !raw.sid || !raw.adminId) return null;
  return {
    sid: String(raw.sid),
    adminId: String(raw.adminId),
    username: String(raw.username || ''),
    role: ROLE_SET.has(raw.role) ? raw.role : 'admin',
    createdAt: raw.createdAt || new Date().toISOString(),
    lastSeenAt: raw.lastSeenAt || raw.createdAt || new Date().toISOString(),
    expiresAt: raw.expiresAt || null,
    ip: cleanIp(raw.ip),
    userAgent: cleanUa(raw.userAgent),
    revokedAt: raw.revokedAt || null,
  };
}

function pruneSessions(sessions) {
  if (!Array.isArray(sessions) || sessions.length <= MAX_SESSIONS) return sessions || [];
  const now = Date.now();
  const isActive = s => !s.revokedAt && (!s.expiresAt || Date.parse(s.expiresAt) > now);
  const active = sessions.filter(isActive);
  if (active.length >= MAX_SESSIONS) return active.slice(active.length - MAX_SESSIONS);
  const inactive = sessions.filter(s => !isActive(s));
  const keepInactive = inactive.slice(Math.max(0, inactive.length - (MAX_SESSIONS - active.length)));
  return [...keepInactive, ...active];
}

export function createAdminAuth({ dataDir, secret, secure = false, sameSite = 'Lax', sessionDays = 90, env = process.env }) {
  const file = path.join(dataDir, 'admin.json');
  const COOKIE = secure ? '__Host-gymon_admin' : 'gymon_admin';
  const SECURE_ATTR = secure ? ' Secure;' : '';
  const maxAge = Math.max(1, Number(sessionDays) || 90) * 86400;

  let store = null;
  let migratedFromLegacy = false;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      if (parsed.version === 2 && Array.isArray(parsed.admins)) {
        const admins = parsed.admins
          .map((row, i) => normalizeAdminRow(row, { defaultRole: i === 0 ? 'super_admin' : 'admin', defaultOwner: i === 0 }))
          .filter(Boolean);
        if (admins.length > 0) {
          let primaryId = admins.some(a => a.id === parsed.primaryId) ? parsed.primaryId : admins[0].id;
          const pIdx = admins.findIndex(a => a.id === primaryId);
          if (pIdx > 0) {
            const [primary] = admins.splice(pIdx, 1);
            admins.unshift(primary);
          }
          store = {
            version: 2,
            primaryId,
            admins,
            roles: normalizeRoleOverrides(parsed.roles),
            sessions: pruneSessions((Array.isArray(parsed.sessions) ? parsed.sessions : []).map(normalizeSessionRow).filter(Boolean)),
          };
        }
      } else {
        const primary = normalizeAdminRow(parsed, { defaultRole: 'super_admin', defaultOwner: true });
        if (primary) {
          store = {
            version: 2,
            primaryId: primary.id,
            admins: [primary],
            roles: {},
            sessions: [],
          };
          migratedFromLegacy = true;
        }
      }
    }
  } catch { /* not configured yet */ }

  const save = () => {
    if (!store) return;
    store.sessions = pruneSessions(store.sessions);
    atomicWrite(file, JSON.stringify(store, null, 2), 0o600);
  };

  if (migratedFromLegacy) {
    try { save(); } catch { /* read-only dir during check */ }
  }

  // Optional zero-touch bootstrap via ADMIN_USERNAME + ADMIN_PASSWORD environment variables.
  if (!store && env.ADMIN_USERNAME && env.ADMIN_PASSWORD) {
    const username = cleanUsername(env.ADMIN_USERNAME);
    const problem = passwordProblem(env.ADMIN_PASSWORD);
    if (username.length >= 2 && username.length <= 40 && !problem) {
      const salt = crypto.randomBytes(16);
      const key = crypto.scryptSync(String(env.ADMIN_PASSWORD).normalize('NFKC'), salt, 32, {
        N: 2 ** PARAMS.ln, r: PARAMS.r, p: PARAMS.p, maxmem: 128 * 2 ** PARAMS.ln * PARAMS.r + 16 * 1024 * 1024
      });
      const now = new Date().toISOString();
      const primary = {
        id: 'adm_' + crypto.randomBytes(6).toString('hex'),
        username,
        key: nameKey(username),
        pw: `$scrypt$v=1$ln=${PARAMS.ln},r=${PARAMS.r},p=${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`,
        creds: [],
        sv: 0,
        role: 'super_admin',
        owner: true,
        disabled: false,
        lastLoginAt: null,
        lastLoginIp: null,
        created: now,
        updatedAt: now,
      };
      store = { version: 2, primaryId: primary.id, admins: [primary], roles: {}, sessions: [] };
      save();
    }
  }

  const primaryAdmin = () => {
    if (!store || !store.admins.length) return null;
    return store.admins.find(a => a.id === store.primaryId) || store.admins[0];
  };

  const resolveAdmin = adminId => {
    if (!store) return null;
    if (adminId === undefined || adminId === null || adminId === '') return primaryAdmin();
    return store.admins.find(a => a.id === adminId) || null;
  };

  const rolePermissions = role => normalizeRolePermissions(store?.roles, role);

  const sign = payload => {
    const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    return payload + '.' + mac;
  };

  const verifySig = token => {
    const i = token.lastIndexOf('.');
    if (i < 0) return null;
    const payload = token.slice(0, i), mac = token.slice(i + 1);
    const expect = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    try {
      if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
    } catch { return null; }
    return payload;
  };

  const cookieValues = (req, name) => {
    const out = [];
    for (const c of (req?.headers?.cookie || '').split(';')) {
      const i = c.indexOf('=');
      if (i < 0) continue;
      if (c.slice(0, i).trim() === name) out.push(c.slice(i + 1).trim());
    }
    return out;
  };

  const readToken = req => {
    const vals = cookieValues(req, COOKIE);
    if (!vals.length || vals.some(v => v !== vals[0])) return null;
    return vals[0];
  };

  const credsOf = (adm = primaryAdmin()) => (Array.isArray(adm?.creds) ? adm.creds : []);

  const formatPublicAdmin = (adm, sid = null) => {
    if (!adm) return null;
    const role = ROLE_SET.has(adm.role) ? adm.role : 'admin';
    return {
      id: adm.id,
      username: adm.username,
      name: adm.username,
      admin: true,
      owner: role === 'super_admin' || !!adm.owner,
      standalone: true,
      role,
      permissions: rolePermissions(role),
      disabled: !!adm.disabled,
      hasPassword: !!adm.pw,
      passkeyCount: credsOf(adm).length,
      lastLoginAt: adm.lastLoginAt || null,
      lastLoginIp: adm.lastLoginIp || null,
      created: adm.created || null,
      sid: sid ?? adm.sid ?? null,
    };
  };

  const publicAdmin = (admOrRef, sid = null) => {
    if (admOrRef === undefined) return formatPublicAdmin(primaryAdmin(), sid);
    if (!admOrRef) return null;
    if (typeof admOrRef === 'string') return formatPublicAdmin(resolveAdmin(admOrRef), sid);
    const live = store?.admins?.find(a => a.id === admOrRef.id) || admOrRef;
    return formatPublicAdmin(live, sid ?? admOrRef.sid ?? null);
  };

  const methods = () => (!store
    ? { passkey: true, password: true }
    : {
      passkey: store.admins.some(a => !a.disabled && credsOf(a).length > 0),
      password: store.admins.some(a => !a.disabled && !!a.pw),
    });

  const makeCredRow = cred => {
    const now = new Date().toISOString();
    const label = passkeyName(cred.name);
    return {
      id: cred.id,
      publicKey: cred.publicKey,
      counter: cred.counter || 0,
      transports: transportsOf(cred.transports),
      ...(label ? { name: label } : {}),
      created: now,
      lastUsed: now,
    };
  };

  function issueSession(adm, meta = {}) {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const exp = nowMs + maxAge * 1000;
    const sid = 'sid_' + crypto.randomBytes(8).toString('hex');
    if (store) {
      store.sessions.push({
        sid,
        adminId: adm.id,
        username: adm.username,
        role: adm.role,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(exp).toISOString(),
        ip: cleanIp(meta?.ip),
        userAgent: cleanUa(meta?.ua),
        revokedAt: null,
      });
      store.sessions = pruneSessions(store.sessions);
    }
    const tok = sign(`adm:${adm.id}:${exp}:${adm.sv || 0}:${sid}`);
    const cookie = `${COOKIE}=${tok}; Path=/; Max-Age=${maxAge}; HttpOnly;${SECURE_ATTR} SameSite=${sameSite}`;
    return { cookie, sid };
  }

  function makeCookie(adm = primaryAdmin(), meta = {}) {
    if (!adm) return null;
    const { cookie } = issueSession(adm, meta);
    if (store) save();
    return cookie;
  }

  const clearCookie = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly;${SECURE_ATTR} SameSite=${sameSite}`;

  function readSession(req, meta = {}) {
    if (!store) return null;
    const tok = readToken(req);
    if (!tok) return null;
    const payload = verifySig(tok);
    if (!payload) return null;
    const parts = payload.split(':');
    if ((parts.length !== 4 && parts.length !== 5) || parts[0] !== 'adm') return null;
    const [, id, exp, ver, sid = null] = parts;
    if (!id) return null;
    const expNum = Number(exp);
    if (!Number.isFinite(expNum) || expNum < Date.now()) return null;
    const adm = store.admins.find(a => a.id === id);
    if (!adm || adm.disabled) return null;
    const claimed = Number(ver);
    if (!Number.isInteger(claimed) || claimed !== (adm.sv || 0)) return null;

    if (parts.length === 5) {
      if (!sid) return null;
      const sess = store.sessions.find(s => s.sid === sid && s.adminId === adm.id);
      if (!sess || sess.revokedAt) return null;
      const nowMs = Date.now();
      const nextIp = cleanIp(meta?.ip);
      const nextUa = cleanUa(meta?.ua ?? req?.headers?.['user-agent']);
      const prevSeenMs = Date.parse(sess.lastSeenAt || 0) || 0;
      const metaChanged = (nextIp && nextIp !== sess.ip) || (nextUa && nextUa !== sess.userAgent);
      sess.lastSeenAt = new Date(nowMs).toISOString();
      sess.username = adm.username;
      sess.role = adm.role;
      if (nextIp) sess.ip = nextIp;
      if (nextUa) sess.userAgent = nextUa;
      if (metaChanged || nowMs - prevSeenMs >= LAST_SEEN_PERSIST_MS) {
        try { save(); } catch { /* best-effort lastSeen persistence */ }
      }
    }

    return {
      id: adm.id,
      username: adm.username,
      name: adm.username,
      admin: true,
      owner: adm.role === 'super_admin' || !!adm.owner,
      isStandaloneAdmin: true,
      role: adm.role,
      permissions: rolePermissions(adm.role),
      sid: sid || null,
    };
  }

  async function setup({ username, password, ip, ua }) {
    if (store) return { ok: false, status: 409, error: 'admin account already configured', code: 'already-configured' };
    const u = validateUsername(username);
    if (!u.ok) return { ok: false, status: 400, error: u.error, code: u.code };
    const prob = passwordProblem(password, u.clean);
    if (prob) return { ok: false, status: 400, error: POLICY_ERRORS[prob] || 'invalid password', code: prob };
    const pw = await hashPassword(password);
    if (store) return { ok: false, status: 409, error: 'admin account already configured', code: 'already-configured' };
    const now = new Date().toISOString();
    const primary = {
      id: 'adm_' + crypto.randomBytes(6).toString('hex'),
      username: u.clean,
      key: nameKey(u.clean),
      pw,
      creds: [],
      sv: 0,
      role: 'super_admin',
      owner: true,
      disabled: false,
      lastLoginAt: now,
      lastLoginIp: cleanIp(ip),
      created: now,
      updatedAt: now,
    };
    store = { version: 2, primaryId: primary.id, admins: [primary], roles: {}, sessions: [] };
    const { cookie, sid } = issueSession(primary, { ip, ua });
    save();
    return { ok: true, admin: publicAdmin(primary, sid), cookie };
  }

  function setupWithPasskey({ id, username, cred, ip, ua }) {
    if (store) return { ok: false, status: 409, error: 'admin account already configured', code: 'already-configured' };
    const u = validateUsername(username);
    if (!u.ok) return { ok: false, status: 400, error: u.error, code: u.code };
    if (!cred?.id || !cred?.publicKey) return { ok: false, status: 400, error: 'invalid passkey credential', code: 'invalid-credential' };
    const now = new Date().toISOString();
    const primary = {
      id: id || ('adm_' + crypto.randomBytes(6).toString('hex')),
      username: u.clean,
      key: nameKey(u.clean),
      pw: null,
      creds: [makeCredRow(cred)],
      sv: 0,
      role: 'super_admin',
      owner: true,
      disabled: false,
      lastLoginAt: now,
      lastLoginIp: cleanIp(ip),
      created: now,
      updatedAt: now,
    };
    store = { version: 2, primaryId: primary.id, admins: [primary], roles: {}, sessions: [] };
    const { cookie, sid } = issueSession(primary, { ip, ua });
    save();
    return { ok: true, admin: publicAdmin(primary, sid), cookie };
  }

  function listPasskeys(adminId) {
    const adm = resolveAdmin(adminId);
    const passkeys = credsOf(adm).map(({ id, name, created, lastUsed, transports }) => ({
      id,
      name: name || null,
      created: created || null,
      lastUsed: lastUsed || null,
      transports: transports || [],
    }));
    const ways = passkeys.length + (adm?.pw ? 1 : 0);
    return {
      passkeys,
      hasPassword: !!adm?.pw,
      lastWayIn: ways <= 1,
      maxPasskeys: MAX_PASSKEYS,
    };
  }

  function findCredEntry(credId) {
    if (!store || !credId) return null;
    for (const adm of store.admins) {
      const cred = credsOf(adm).find(c => c.id === credId);
      if (cred) return { adm, cred };
    }
    return null;
  }

  function findCred(credId) {
    const hit = findCredEntry(credId);
    if (!hit) return null;
    // Keep top-level credential fields for existing WebAuthn callers alongside { admin, cred }.
    return {
      ...hit.cred,
      cred: hit.cred,
      admin: formatPublicAdmin(hit.adm),
    };
  }

  function credDescriptors(adminId) {
    if (!store) return [];
    if (adminId !== undefined && adminId !== null && adminId !== '') {
      const adm = resolveAdmin(adminId);
      return credsOf(adm).map(c => ({ id: c.id, transports: c.transports || [] }));
    }
    return store.admins
      .filter(a => !a.disabled)
      .flatMap(a => credsOf(a).map(c => ({ id: c.id, transports: c.transports || [] })));
  }

  function loginWithPasskey(credId, newCounter, meta = {}) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const hit = findCredEntry(credId);
    if (!hit) return { ok: false, status: 404, error: 'unknown admin passkey', code: 'unknown-credential' };
    const { adm, cred } = hit;
    if (adm.disabled) return { ok: false, status: 403, error: 'admin account is disabled', code: 'account-disabled' };
    const now = new Date().toISOString();
    cred.counter = newCounter;
    cred.lastUsed = now;
    adm.lastLoginAt = now;
    if (cleanIp(meta?.ip)) adm.lastLoginIp = cleanIp(meta.ip);
    adm.updatedAt = now;
    const { cookie, sid } = issueSession(adm, meta);
    save();
    return { ok: true, admin: publicAdmin(adm, sid), cookie };
  }

  function addCred(cred, adminId) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured', code: 'not-configured' };
    const adm = resolveAdmin(adminId);
    if (!adm) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    const list = credsOf(adm);
    if (list.length >= MAX_PASSKEYS) {
      return { ok: false, status: 409, error: `admin account can have at most ${MAX_PASSKEYS} passkeys`, code: 'passkey-limit' };
    }
    if (findCredEntry(cred.id)) {
      return { ok: false, status: 409, error: 'passkey already registered', code: 'credential-exists' };
    }
    adm.creds = [...list, makeCredRow(cred)];
    adm.updatedAt = new Date().toISOString();
    save();
    return { ok: true, ...listPasskeys(adm.id), admin: publicAdmin(adm) };
  }

  function removeCred(credId, adminId) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured', code: 'not-configured' };
    const adm = resolveAdmin(adminId);
    if (!adm) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    const list = [...credsOf(adm)];
    const idx = list.findIndex(c => c.id === credId);
    if (idx < 0) return { ok: false, status: 404, error: 'passkey not found', code: 'not-found' };
    if (list.length + (adm.pw ? 1 : 0) <= 1) {
      return { ok: false, status: 409, error: 'cannot remove the last sign-in method for the admin account', code: 'last-way-in' };
    }
    const [removed] = list.splice(idx, 1);
    adm.creds = list;
    adm.updatedAt = new Date().toISOString();
    save();
    return { ok: true, removed, ...listPasskeys(adm.id), admin: publicAdmin(adm) };
  }

  async function login({ username, password, ip, ua }, meta = {}) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const key = nameKey(cleanUsername(username));
    const pw = typeof password === 'string' ? password : '';
    const adm = key ? store.admins.find(a => a.key === key) || null : null;
    const hash = adm && adm.pw ? adm.pw : DUMMY_HASH;
    const match = await verifyPassword(pw, hash);
    if (adm && !adm.pw) {
      if (adm.disabled) return { ok: false, status: 403, error: 'admin account is disabled', code: 'account-disabled' };
      return { ok: false, status: 401, error: 'this admin account signs in with a passkey', code: 'use-passkey' };
    }
    if (!adm || !adm.pw || !match) {
      return { ok: false, status: 401, error: 'wrong admin username or password', code: 'bad-credentials' };
    }
    if (adm.disabled) {
      return { ok: false, status: 403, error: 'admin account is disabled', code: 'account-disabled' };
    }
    const reqIp = cleanIp(ip ?? meta?.ip);
    const reqUa = cleanUa(ua ?? meta?.ua);
    const now = new Date().toISOString();
    adm.lastLoginAt = now;
    if (reqIp) adm.lastLoginIp = reqIp;
    adm.updatedAt = now;
    const { cookie, sid } = issueSession(adm, { ip: reqIp, ua: reqUa });
    save();
    return { ok: true, admin: publicAdmin(adm, sid), cookie };
  }

  function revokeSessionsForAdmin(adminId, now = new Date().toISOString()) {
    if (!store) return 0;
    let count = 0;
    for (const s of store.sessions) {
      if (s.adminId === adminId && !s.revokedAt) {
        s.revokedAt = now;
        count++;
      }
    }
    return count;
  }

  async function changePassword({ adminId, currentPassword, newPassword }) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured', code: 'not-configured' };
    const adm = resolveAdmin(adminId);
    if (!adm) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    if (adm.pw) {
      const curOk = await verifyPassword(typeof currentPassword === 'string' ? currentPassword : '', adm.pw);
      if (!curOk) return { ok: false, status: 401, error: 'wrong current password', code: 'bad-credentials' };
    }
    const prob = passwordProblem(newPassword, adm.username);
    if (prob) return { ok: false, status: 400, error: POLICY_ERRORS[prob] || 'invalid password', code: prob };
    const pw = await hashPassword(newPassword);
    const live = resolveAdmin(adm.id);
    if (!live) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    const now = new Date().toISOString();
    live.pw = pw;
    live.sv = (live.sv || 0) + 1;
    live.updatedAt = now;
    revokeSessionsForAdmin(live.id, now);
    const { cookie, sid } = issueSession(live);
    save();
    return { ok: true, admin: publicAdmin(live, sid), cookie };
  }

  function listAdmins() {
    if (!store) return [];
    return store.admins.map(a => formatPublicAdmin(a));
  }

  async function createAdmin({ username, password, role = 'admin' } = {}) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const u = validateUsername(username);
    if (!u.ok) return { ok: false, status: 400, error: u.error, code: u.code };
    if (!ROLE_SET.has(role)) return { ok: false, status: 400, error: 'invalid admin role', code: 'invalid-role' };
    const key = nameKey(u.clean);
    if (store.admins.some(a => a.key === key)) {
      return { ok: false, status: 409, error: 'admin username already exists', code: 'username-exists' };
    }
    const prob = passwordProblem(password, u.clean);
    if (prob) return { ok: false, status: 400, error: POLICY_ERRORS[prob] || 'invalid password', code: prob };
    const pw = await hashPassword(password);
    if (store.admins.some(a => a.key === key)) {
      return { ok: false, status: 409, error: 'admin username already exists', code: 'username-exists' };
    }
    const now = new Date().toISOString();
    const adm = {
      id: 'adm_' + crypto.randomBytes(6).toString('hex'),
      username: u.clean,
      key,
      pw,
      creds: [],
      sv: 0,
      role,
      owner: role === 'super_admin',
      disabled: false,
      lastLoginAt: null,
      lastLoginIp: null,
      created: now,
      updatedAt: now,
    };
    store.admins.push(adm);
    save();
    return { ok: true, admin: formatPublicAdmin(adm) };
  }

  function updateAdmin(arg1, arg2) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const opts = typeof arg1 === 'string' ? { id: arg1, ...(arg2 || {}) } : (arg1 || {});
    const { id, role, disabled, actorId } = opts;
    const adm = store.admins.find(a => a.id === id);
    if (!adm) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    if (role !== undefined && !ROLE_SET.has(role)) {
      return { ok: false, status: 400, error: 'invalid admin role', code: 'invalid-role' };
    }
    if (disabled !== undefined && typeof disabled !== 'boolean') {
      return { ok: false, status: 400, error: 'disabled must be a boolean', code: 'invalid-disabled' };
    }
    const nextRole = role !== undefined ? role : adm.role;
    const nextDisabled = disabled !== undefined ? disabled : !!adm.disabled;
    if (actorId && actorId === adm.id && nextDisabled) {
      return { ok: false, status: 409, error: 'cannot disable your own admin account', code: 'cannot-disable-self' };
    }
    if (adm.role === 'super_admin' && !adm.disabled && (nextRole !== 'super_admin' || nextDisabled)) {
      const activeSupers = store.admins.filter(a => a.role === 'super_admin' && !a.disabled);
      if (activeSupers.length <= 1) {
        return { ok: false, status: 409, error: 'cannot demote or disable the last active super admin', code: 'last-super-admin' };
      }
    }
    const now = new Date().toISOString();
    const disabling = !adm.disabled && nextDisabled;
    adm.role = nextRole;
    adm.owner = nextRole === 'super_admin';
    adm.disabled = nextDisabled;
    adm.updatedAt = now;
    for (const s of store.sessions) {
      if (s.adminId === adm.id && !s.revokedAt) s.role = nextRole;
    }
    if (disabling) {
      adm.sv = (adm.sv || 0) + 1;
      revokeSessionsForAdmin(adm.id, now);
    }
    save();
    return { ok: true, admin: formatPublicAdmin(adm) };
  }

  function deleteAdmin(arg1, opts = {}) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const id = typeof arg1 === 'object' && arg1 !== null ? arg1.id : arg1;
    const actorId = (typeof arg1 === 'object' && arg1 !== null ? arg1.actorId : undefined) ?? opts?.actorId;
    const idx = store.admins.findIndex(a => a.id === id);
    if (idx < 0) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    const adm = store.admins[idx];
    if (actorId && actorId === adm.id) {
      return { ok: false, status: 409, error: 'cannot delete your own admin account', code: 'cannot-delete-self' };
    }
    if (adm.role === 'super_admin') {
      const remainingActiveSupers = store.admins.filter(a => a.id !== adm.id && a.role === 'super_admin' && !a.disabled);
      if (remainingActiveSupers.length === 0) {
        return { ok: false, status: 409, error: 'cannot delete the last active super admin', code: 'last-super-admin' };
      }
    }
    if (store.admins.length <= 1) {
      return { ok: false, status: 409, error: 'cannot delete the last admin account', code: 'last-admin' };
    }
    const now = new Date().toISOString();
    revokeSessionsForAdmin(adm.id, now);
    store.admins.splice(idx, 1);
    if (store.primaryId === adm.id) {
      const nextPrimary = store.admins.find(a => a.role === 'super_admin' && !a.disabled) || store.admins[0];
      store.primaryId = nextPrimary.id;
    }
    save();
    return { ok: true, deleted: { id: adm.id, username: adm.username, role: adm.role } };
  }

  function listRoles() {
    return ROLE_IDS.map(id => ({
      id,
      label: ROLES[id].label,
      description: ROLES[id].description,
      mutable: ROLES[id].mutable,
      permissions: rolePermissions(id),
      defaultPermissions: defaultPermissionsForRole(id),
      customized: !!(store?.roles && Array.isArray(store.roles[id])),
      adminCount: store ? store.admins.filter(a => a.role === id).length : 0,
    }));
  }

  function setRolePermissions(role, permissions) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    if (!ROLE_SET.has(role)) return { ok: false, status: 400, error: 'unknown admin role', code: 'invalid-role' };
    if (role === 'super_admin') {
      return { ok: false, status: 409, error: 'super_admin always retains full permissions', code: 'immutable-role' };
    }
    if (permissions === null || permissions === undefined) {
      delete store.roles[role];
    } else if (Array.isArray(permissions)) {
      store.roles[role] = normalizeRolePermissions(permissions, role);
    } else {
      return { ok: false, status: 400, error: 'permissions must be an array or null', code: 'invalid-permissions' };
    }
    save();
    return { ok: true, role: listRoles().find(r => r.id === role) };
  }

  function listSessions({ includeRevoked = false, adminId } = {}) {
    if (!store) return [];
    const now = Date.now();
    const adminById = new Map(store.admins.map(a => [a.id, a]));
    return store.sessions
      .filter(s => {
        if (adminId && s.adminId !== adminId) return false;
        if (includeRevoked) return true;
        const adm = adminById.get(s.adminId);
        if (!adm || adm.disabled) return false;
        if (s.revokedAt) return false;
        if (s.expiresAt && Date.parse(s.expiresAt) <= now) return false;
        return true;
      })
      .map(s => {
        const adm = adminById.get(s.adminId);
        return {
          ...s,
          username: adm ? adm.username : s.username,
          role: adm ? adm.role : s.role,
          active: !s.revokedAt && (!s.expiresAt || Date.parse(s.expiresAt) > now) && !adm?.disabled,
        };
      })
      .sort((a, b) => Date.parse(b.lastSeenAt || b.createdAt) - Date.parse(a.lastSeenAt || a.createdAt));
  }

  function revokeSession(sid) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    if (!sid || typeof sid !== 'string') return { ok: false, status: 400, error: 'session id required', code: 'invalid-session' };
    const sess = store.sessions.find(s => s.sid === sid);
    if (!sess) return { ok: false, status: 404, error: 'session not found', code: 'not-found' };
    if (!sess.revokedAt) {
      sess.revokedAt = new Date().toISOString();
      save();
    }
    return { ok: true, session: { ...sess } };
  }

  function revokeAdminSessions(adminId) {
    if (!store) return { ok: false, status: 409, error: 'admin account not configured yet', code: 'not-configured' };
    const adm = store.admins.find(a => a.id === adminId);
    if (!adm) return { ok: false, status: 404, error: 'admin not found', code: 'not-found' };
    const now = new Date().toISOString();
    const revokedCount = revokeSessionsForAdmin(adm.id, now);
    adm.sv = (adm.sv || 0) + 1;
    adm.updatedAt = now;
    save();
    return { ok: true, adminId: adm.id, revokedCount };
  }

  return {
    COOKIE,
    isConfigured: () => !!store,
    getRecord: () => primaryAdmin(),
    publicAdmin,
    methods,
    validateUsername,
    listPasskeys,
    findCred,
    credDescriptors,
    readSession,
    makeCookie,
    clearCookie,
    setup,
    setupWithPasskey,
    login,
    loginWithPasskey,
    addCred,
    removeCred,
    changePassword,
    listAdmins,
    createAdmin,
    updateAdmin,
    deleteAdmin,
    listRoles,
    setRolePermissions,
    listSessions,
    revokeSession,
    revokeAdminSessions,
  };
}
