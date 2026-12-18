/* Safe Admin Backup & Database Health Management (Module 16).
 *
 * Inspects JSON/NDJSON store integrity under DATA_DIR, lists manual backups and
 * deletion-guard snapshots, packages sanitized backups (never exporting DATA_DIR/secret,
 * admin.json, or runtime OAuth/API tokens), and restores verified backups safely after
 * creating an automatic pre-restore-<timestamp>.json snapshot. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, syncDir } from '../durable.js';

const SAFE_BACKUP_FILENAME = /^[a-zA-Z0-9._-]+\.json$/;
const SAFE_STATE_FILENAME = /^state-[a-zA-Z0-9_-]+\.json$/;

const BACKUP_STORE_FILES = Object.freeze([
  'db.json',
  'admin-settings.json',
  'notifications.json',
  'coach.json',
  'catalogue-admin.json',
  'campaigns.json',
  'in-app-notifications.json',
]);

const ALLOWED_RESTORE_FILES = new Set(BACKUP_STORE_FILES);

const SENSITIVE_TOKEN_KEYS = new Set([
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'idtoken',
  'id_token',
  'oauthtoken',
  'oauth_token',
  'apikey',
  'api_key',
  'clientsecret',
  'client_secret',
  'bearertoken',
  'privatekey',
  'private_key',
  'sealed',
  'sealedkey',
  'encryptionkey',
  'secret',
  'signingsecret',
  'webhooksecret',
  'bottoken',
  'authtoken',
  'setuptoken',
  'sessiontoken',
  'credential',
  'credentials',
]);

function problem(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);
const cleanText = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function resolveDataDir(dataDir) {
  if (!dataDir || typeof dataDir !== 'string') throw problem('missing-data-dir', 'dataDir is required', 400);
  return path.resolve(dataDir);
}

export function assertSafeBackupId(id) {
  const name = String(id ?? '');
  if (!SAFE_BACKUP_FILENAME.test(name) || name === '.' || name === '..' || name.includes('..') || name.includes('/') || name.includes('\\')) {
    throw problem('invalid-backup-id', 'Backup filename must match /^[a-zA-Z0-9._-]+\\.json$/ without path traversal.', 400);
  }
  return name;
}

function safeChildPath(dir, filename) {
  const safeName = assertSafeBackupId(filename);
  const resolvedDir = path.resolve(dir);
  const resolvedTarget = path.resolve(resolvedDir, safeName);
  if (path.dirname(resolvedTarget) !== resolvedDir || path.relative(resolvedDir, resolvedTarget) !== safeName) {
    throw problem('invalid-backup-id', 'Backup filename escapes backup directory.', 400);
  }
  return resolvedTarget;
}

/** Deterministic JSON serialization so SHA-256 verification survives formatting or key-order changes. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function computeFilesChecksum(files) {
  return crypto.createHash('sha256').update(canonicalJson(files)).digest('hex');
}

function sanitizeValue(value, stats = { redactedCount: 0 }) {
  if (Array.isArray(value)) return value.map(item => sanitizeValue(item, stats));
  if (!isRecord(value)) return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_TOKEN_KEYS.has(key.toLowerCase())) {
      if (val !== undefined && val !== null && val !== '') stats.redactedCount += 1;
      continue;
    }
    out[key] = sanitizeValue(val, stats);
  }
  return out;
}

function sanitizeStoreData(filename, parsed, stats) {
  const cleaned = sanitizeValue(parsed, stats);
  if (filename === 'db.json' && isRecord(cleaned)) {
    if (Array.isArray(cleaned.deviceLinks) && cleaned.deviceLinks.length) stats.redactedCount += cleaned.deviceLinks.length;
    delete cleaned.deviceLinks;
  }
  return cleaned;
}

function countJsonRecords(filename, parsed) {
  if (Array.isArray(parsed)) return parsed.length;
  if (!isRecord(parsed)) return 0;
  if (filename === 'db.json') {
    return (Array.isArray(parsed.users) ? parsed.users.length : 0)
      + (Array.isArray(parsed.productSubscriptions) ? parsed.productSubscriptions.length : 0)
      + (Array.isArray(parsed.productPayments) ? parsed.productPayments.length : 0);
  }
  if (filename === 'admin.json') {
    return parsed.id ? 1 : 0;
  }
  if (filename === 'catalogue-admin.json') {
    return Object.keys(isRecord(parsed.exerciseOverrides) ? parsed.exerciseOverrides : {}).length
      + (Array.isArray(parsed.customExercises) ? parsed.customExercises.length : 0)
      + (Array.isArray(parsed.workouts) ? parsed.workouts.length : 0)
      + (Array.isArray(parsed.programs) ? parsed.programs.length : 0);
  }
  if (Array.isArray(parsed.items)) return parsed.items.length;
  if (Array.isArray(parsed.rows)) return parsed.rows.length;
  if (Array.isArray(parsed.campaigns)) return parsed.campaigns.length;
  if (Array.isArray(parsed.notifications)) return parsed.notifications.length;
  return Object.keys(parsed).length;
}

function inspectJsonFile(rootDir, relName) {
  const fullPath = path.join(rootDir, relName);
  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { name: relName, kind: 'json', status: 'missing', exists: false, sizeBytes: 0, mtime: null, recordCount: 0 };
    }
    return { name: relName, kind: 'json', status: 'corrupt', exists: true, sizeBytes: 0, mtime: null, recordCount: 0, error: err.message };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { name: relName, kind: 'json', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'not a regular file' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') {
      return { name: relName, kind: 'json', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'root JSON value must be object or array' };
    }
    const details = relName === 'db.json' && isRecord(parsed) ? {
      users: Array.isArray(parsed.users) ? parsed.users.length : 0,
      subscriptions: Array.isArray(parsed.productSubscriptions) ? parsed.productSubscriptions.length : 0,
      payments: Array.isArray(parsed.productPayments) ? parsed.productPayments.length : 0,
    } : relName === 'admin.json' && isRecord(parsed) ? {
      configured: Boolean(parsed.id && parsed.username),
      passkeys: Array.isArray(parsed.creds) ? parsed.creds.length : 0,
    } : undefined;
    return {
      name: relName,
      kind: 'json',
      status: 'ok',
      exists: true,
      sizeBytes: stat.size,
      mtime: stat.mtime.toISOString(),
      recordCount: countJsonRecords(relName, parsed),
      ...(details ? { details } : {}),
    };
  } catch (err) {
    return { name: relName, kind: 'json', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: err.message };
  }
}

function inspectAuditLog(rootDir) {
  const name = 'audit.log';
  const fullPath = path.join(rootDir, name);
  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { name, kind: 'ndjson', status: 'missing', exists: false, sizeBytes: 0, mtime: null, recordCount: 0 };
    return { name, kind: 'ndjson', status: 'corrupt', exists: true, sizeBytes: 0, mtime: null, recordCount: 0, error: err.message };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { name, kind: 'ndjson', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'not a regular file' };
  }
  try {
    const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0);
    for (let i = 0; i < lines.length; i += 1) {
      JSON.parse(lines[i]);
    }
    return { name, kind: 'ndjson', status: 'ok', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: lines.length };
  } catch (err) {
    return { name, kind: 'ndjson', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'corrupt JSON line in audit.log' };
  }
}

function inspectSecretFile(rootDir) {
  const name = 'secret';
  const fullPath = path.join(rootDir, name);
  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { name, kind: 'secret', status: 'missing', exists: false, sizeBytes: 0, mtime: null, recordCount: 0 };
    return { name, kind: 'secret', status: 'corrupt', exists: true, sizeBytes: 0, mtime: null, recordCount: 0, error: err.message };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { name, kind: 'secret', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'not a regular file' };
  }
  const raw = fs.readFileSync(fullPath, 'utf8').trim();
  if (raw.length < 16) {
    return { name, kind: 'secret', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'secret key material is empty or too short' };
  }
  return { name, kind: 'secret', status: 'ok', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 1 };
}

function dirTotalBytes(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) total += dirTotalBytes(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  } catch { /* ignore unreadable child */ }
  return total;
}

function inspectBackupDir(rootDir, dirName) {
  const label = dirName + '/';
  const fullPath = path.join(rootDir, dirName);
  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { name: label, kind: 'directory', status: 'missing', exists: false, sizeBytes: 0, mtime: null, recordCount: 0 };
    return { name: label, kind: 'directory', status: 'corrupt', exists: true, sizeBytes: 0, mtime: null, recordCount: 0, error: err.message };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { name: label, kind: 'directory', status: 'corrupt', exists: true, sizeBytes: stat.size, mtime: stat.mtime.toISOString(), recordCount: 0, error: 'expected a real directory' };
  }
  const entries = fs.readdirSync(fullPath, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
  const recordCount = dirName === 'admin-backups'
    ? entries.filter(e => e.isFile() && SAFE_BACKUP_FILENAME.test(e.name)).length
    : entries.filter(e => e.isDirectory()).length;
  return {
    name: label,
    kind: 'directory',
    status: 'ok',
    exists: true,
    sizeBytes: dirTotalBytes(fullPath),
    mtime: stat.mtime.toISOString(),
    recordCount,
  };
}

export function inspectDataHealth({ dataDir, now = Date.now } = {}) {
  const rootDir = resolveDataDir(dataDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw problem('missing-data-dir', 'dataDir does not exist or is not a directory', 404);
  }

  const checks = [
    inspectJsonFile(rootDir, 'db.json'),
    inspectJsonFile(rootDir, 'admin.json'),
    inspectJsonFile(rootDir, 'admin-settings.json'),
    inspectJsonFile(rootDir, 'notifications.json'),
    inspectJsonFile(rootDir, 'coach.json'),
    inspectJsonFile(rootDir, 'catalogue-admin.json'),
    inspectJsonFile(rootDir, 'campaigns.json'),
    inspectJsonFile(rootDir, 'in-app-notifications.json'),
    inspectAuditLog(rootDir),
    inspectSecretFile(rootDir),
    inspectBackupDir(rootDir, 'admin-backups'),
    inspectBackupDir(rootDir, 'admin-deletion-backups'),
  ];

  let stateCount = 0;
  let stateCorrupt = 0;
  let stateBytes = 0;
  try {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !SAFE_STATE_FILENAME.test(entry.name)) continue;
      stateCount += 1;
      const full = path.join(rootDir, entry.name);
      stateBytes += fs.statSync(full).size;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!isRecord(parsed)) stateCorrupt += 1;
      } catch {
        stateCorrupt += 1;
      }
    }
  } catch { /* ignore */ }

  let writable = false;
  try {
    fs.accessSync(rootDir, fs.constants.W_OK);
    writable = true;
  } catch { writable = false; }

  const summaryCounts = { ok: 0, missing: 0, corrupt: 0 };
  for (const item of checks) summaryCounts[item.status] = (summaryCounts[item.status] || 0) + 1;

  const dbCheck = checks.find(c => c.name === 'db.json');
  const overallStatus = (summaryCounts.corrupt > 0 || stateCorrupt > 0)
    ? 'corrupt'
    : (dbCheck?.status === 'ok' ? 'healthy' : 'incomplete');

  return {
    checkedAt: now(),
    overallStatus,
    writable,
    migration: {
      schemaVersion: 1,
      storeFormat: 'atomic-json',
      upToDate: summaryCounts.corrupt === 0,
      checks: summaryCounts,
    },
    checks,
    userStates: {
      count: stateCount,
      corruptCount: stateCorrupt,
      totalBytes: stateBytes,
    },
  };
}

export function listBackups({ dataDir } = {}) {
  const rootDir = resolveDataDir(dataDir);
  const backupsDir = path.join(rootDir, 'admin-backups');
  const deletionDir = path.join(rootDir, 'admin-deletion-backups');

  const backups = [];
  if (fs.existsSync(backupsDir) && fs.lstatSync(backupsDir).isDirectory()) {
    for (const entry of fs.readdirSync(backupsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isFile()) continue;
      if (!SAFE_BACKUP_FILENAME.test(entry.name)) continue;
      const fullPath = path.join(backupsDir, entry.name);
      const stat = fs.statSync(fullPath);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const manifest = isRecord(parsed?.manifest) ? parsed.manifest : {};
        const files = isRecord(parsed?.files) ? parsed.files : {};
        const checksumValid = typeof manifest.checksum === 'string'
          && manifest.checksum.toLowerCase() === computeFilesChecksum(files);
        backups.push({
          id: entry.name,
          filename: entry.name,
          kind: cleanText(parsed?.kind || manifest.kind || 'manual', 40),
          createdAt: parsed?.createdAt || manifest.createdAt || stat.mtime.toISOString(),
          createdAtMs: Number.isFinite(parsed?.createdAtMs) ? parsed.createdAtMs : stat.mtimeMs,
          createdBy: cleanText(parsed?.createdBy || manifest.createdBy || 'admin', 80),
          note: cleanText(parsed?.note || manifest.note || '', 300),
          sizeBytes: stat.size,
          fileCount: Object.keys(files).length,
          checksum: manifest.checksum || null,
          checksumValid,
          status: checksumValid ? 'ok' : 'corrupt',
        });
      } catch {
        backups.push({
          id: entry.name,
          filename: entry.name,
          kind: 'unknown',
          createdAt: stat.mtime.toISOString(),
          createdAtMs: stat.mtimeMs,
          createdBy: null,
          note: '',
          sizeBytes: stat.size,
          fileCount: 0,
          checksum: null,
          checksumValid: false,
          status: 'corrupt',
        });
      }
    }
  }
  backups.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

  const deletionBackups = [];
  if (fs.existsSync(deletionDir) && fs.lstatSync(deletionDir).isDirectory()) {
    for (const entry of fs.readdirSync(deletionDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.pending-') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const snapDir = path.join(deletionDir, entry.name);
      const manifestPath = path.join(snapDir, 'manifest.json');
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const createdAt = manifest?.createdAt || null;
        deletionBackups.push({
          id: entry.name,
          purpose: manifest?.purpose || 'admin-user-deletion',
          createdAt,
          createdAtMs: createdAt ? (Date.parse(createdAt) || 0) : 0,
          createdBy: cleanText(manifest?.createdBy || '', 80) || null,
          targetId: cleanText(manifest?.targetId || '', 80) || null,
          targetName: cleanText(manifest?.targetName || '', 80) || null,
          sizeBytes: dirTotalBytes(snapDir),
          valid: fs.existsSync(path.join(snapDir, 'snapshot', 'db.json')),
        });
      } catch {
        deletionBackups.push({
          id: entry.name,
          purpose: 'admin-user-deletion',
          createdAt: null,
          createdAtMs: 0,
          createdBy: null,
          targetId: null,
          targetName: null,
          sizeBytes: dirTotalBytes(snapDir),
          valid: false,
        });
      }
    }
  }
  deletionBackups.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

  return {
    backups,
    deletionBackups,
    totalBackups: backups.length,
    totalDeletionBackups: deletionBackups.length,
  };
}

function buildUniqueBackupFilename(backupsDir, prefix, ts) {
  if (prefix === 'pre-restore') {
    const direct = `pre-restore-${ts}.json`;
    if (!fs.existsSync(path.join(backupsDir, direct))) return direct;
    return `pre-restore-${ts}-${crypto.randomBytes(3).toString('hex')}.json`;
  }
  const isoStamp = new Date(ts).toISOString().replace(/[:.]/g, '-');
  return `${prefix}-${isoStamp}-${crypto.randomBytes(4).toString('hex')}.json`;
}

export function createBackup({ dataDir, createdBy = 'admin', kind = 'manual', note = '', includeUserStates = false, now = Date.now } = {}) {
  const rootDir = resolveDataDir(dataDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw problem('missing-data-dir', 'dataDir does not exist or is not a directory', 404);
  }
  const backupsDir = path.join(rootDir, 'admin-backups');
  fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  const dirStat = fs.lstatSync(backupsDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw problem('invalid-backup-dir', 'admin-backups must be a real directory', 500);
  }

  const ts = now();
  const safeKind = ['manual', 'pre-restore', 'scheduled', 'auto'].includes(kind) ? kind : 'manual';
  const prefix = safeKind === 'pre-restore' ? 'pre-restore' : 'backup';
  const filename = buildUniqueBackupFilename(backupsDir, prefix, ts);
  const targetPath = safeChildPath(backupsDir, filename);

  const files = {};
  const corruptSkipped = [];
  const stats = { redactedCount: 0 };

  for (const name of BACKUP_STORE_FILES) {
    const full = path.join(rootDir, name);
    if (!fs.existsSync(full)) continue;
    const fstat = fs.lstatSync(full);
    if (fstat.isSymbolicLink() || !fstat.isFile()) {
      if (safeKind === 'pre-restore') { corruptSkipped.push(name); continue; }
      throw problem('corrupt-store-file', `${name} is not a regular file`, 409);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      files[name] = sanitizeStoreData(name, parsed, stats);
    } catch (err) {
      if (safeKind === 'pre-restore') {
        corruptSkipped.push(name);
      } else {
        throw problem('corrupt-store-file', `${name} contains invalid JSON (${err.message})`, 409);
      }
    }
  }

  const allStateNames = fs.readdirSync(rootDir).filter(f => SAFE_STATE_FILENAME.test(f)).sort();
  let includedStates = 0;
  if (includeUserStates) {
    for (const stateName of allStateNames) {
      const full = path.join(rootDir, stateName);
      const fstat = fs.lstatSync(full);
      if (fstat.isSymbolicLink() || !fstat.isFile()) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        files[stateName] = sanitizeValue(parsed, stats);
        includedStates += 1;
      } catch {
        if (safeKind === 'pre-restore') corruptSkipped.push(stateName);
      }
    }
  }

  const checksum = computeFilesChecksum(files);
  const createdAt = new Date(ts).toISOString();
  const cleanCreator = cleanText(createdBy || 'admin', 80) || 'admin';
  const cleanNote = cleanText(note, 300);
  const recordCounts = Object.fromEntries(
    Object.entries(files).map(([name, val]) => [name, countJsonRecords(name, val)])
  );

  const manifest = {
    schemaVersion: 1,
    storeFormat: 'atomic-json',
    backupId: filename,
    kind: safeKind,
    createdAt,
    createdBy: cleanCreator,
    note: cleanNote,
    fileNames: Object.keys(files).sort(),
    fileCount: Object.keys(files).length,
    recordCounts,
    redactedSecretsCount: stats.redactedCount,
    excluded: ['secret', 'admin.json', 'coach-auth-*.json', 'credential/OAuth runtime tokens'],
    ...(corruptSkipped.length ? { corruptSkipped } : {}),
    checksumAlgorithm: 'sha256',
    checksum,
  };

  const archive = {
    format: 'gymon-backup',
    schemaVersion: 1,
    id: filename,
    kind: safeKind,
    createdAt,
    createdAtMs: ts,
    createdBy: cleanCreator,
    note: cleanNote,
    stateStats: {
      included: Boolean(includeUserStates),
      totalFiles: allStateNames.length,
      includedFiles: includedStates,
    },
    manifest,
    files,
  };

  const serialized = JSON.stringify(archive, null, 2);
  atomicWrite(targetPath, serialized, 0o600);
  syncDir(backupsDir);

  return {
    id: filename,
    filename,
    kind: safeKind,
    createdAt,
    createdAtMs: ts,
    createdBy: cleanCreator,
    note: cleanNote,
    sizeBytes: Buffer.byteLength(serialized, 'utf8'),
    manifest,
  };
}

export function getBackupFile(id, { dataDir } = {}) {
  const rootDir = resolveDataDir(dataDir);
  const backupsDir = path.join(rootDir, 'admin-backups');
  const fullPath = safeChildPath(backupsDir, id);

  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') throw problem('backup-not-found', 'backup file not found', 404);
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw problem('invalid-backup-file', 'backup entry is not a regular file', 400);
  }

  const content = fs.readFileSync(fullPath, 'utf8');
  let archive;
  try {
    archive = JSON.parse(content);
  } catch {
    throw problem('corrupt-backup', 'backup file is not valid JSON', 400);
  }
  const checksumValid = isRecord(archive?.manifest)
    && isRecord(archive?.files)
    && typeof archive.manifest.checksum === 'string'
    && archive.manifest.checksum.toLowerCase() === computeFilesChecksum(archive.files);

  return {
    id: path.basename(fullPath),
    filename: path.basename(fullPath),
    sizeBytes: stat.size,
    checksumValid,
    content,
    archive,
  };
}

export function deleteBackup(id, { dataDir } = {}) {
  const rootDir = resolveDataDir(dataDir);
  const backupsDir = path.join(rootDir, 'admin-backups');
  const fullPath = safeChildPath(backupsDir, id);

  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch (err) {
    if (err?.code === 'ENOENT') throw problem('backup-not-found', 'backup file not found', 404);
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw problem('invalid-backup-file', 'backup entry is not a regular file', 400);
  }
  fs.unlinkSync(fullPath);
  syncDir(backupsDir);
  return { deleted: true, id: path.basename(fullPath) };
}

function isRestorableFilename(name) {
  if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
  return ALLOWED_RESTORE_FILES.has(name) || SAFE_STATE_FILENAME.test(name);
}

function parseAndVerifyArchive(rawArchive) {
  let archive = rawArchive;
  if (typeof rawArchive === 'string') {
    try {
      archive = JSON.parse(rawArchive);
    } catch {
      throw problem('invalid-backup-json', 'backup payload is not valid JSON', 400);
    }
  }
  if (!isRecord(archive) || archive.format !== 'gymon-backup' || archive.schemaVersion !== 1) {
    throw problem('invalid-backup-format', 'backup must be a valid schemaVersion 1 gymon-backup archive', 400);
  }
  if (!isRecord(archive.manifest) || !isRecord(archive.files)) {
    throw problem('invalid-backup-manifest', 'backup manifest and files object are required', 400);
  }
  if (archive.manifest.checksumAlgorithm !== 'sha256' || typeof archive.manifest.checksum !== 'string' || !/^[0-9a-f]{64}$/i.test(archive.manifest.checksum)) {
    throw problem('invalid-backup-checksum', 'backup manifest must carry a valid SHA-256 checksum', 400);
  }
  const computed = computeFilesChecksum(archive.files);
  if (computed !== archive.manifest.checksum.toLowerCase()) {
    throw problem('checksum-mismatch', 'backup checksum verification failed; no live files were modified', 400);
  }

  const entries = Object.entries(archive.files);
  if (entries.length === 0) {
    throw problem('empty-backup', 'backup archive contains no restorable store files', 400);
  }
  for (const [name, data] of entries) {
    if (!isRestorableFilename(name)) {
      throw problem('disallowed-backup-file', `file "${name}" cannot be restored through backup restore`, 400);
    }
    if (data === null || typeof data !== 'object') {
      throw problem('invalid-store-payload', `restored file "${name}" must be a JSON object or array`, 400);
    }
    if (name === 'db.json' && (!isRecord(data) || !Array.isArray(data.users))) {
      throw problem('invalid-db-payload', 'restored db.json must be an object with a users array', 400);
    }
    if (SAFE_STATE_FILENAME.test(name) && !isRecord(data)) {
      throw problem('invalid-state-payload', `restored state file "${name}" must be a JSON object`, 400);
    }
  }
  return archive;
}

export async function restoreBackup({ backupId = null, payload = null, confirmPhrase, adminUsername = 'admin', dataDir, onReload = null, now = Date.now } = {}) {
  if (confirmPhrase !== 'RESTORE BACKUP') {
    throw problem('confirmation-required', "confirmPhrase must strictly equal 'RESTORE BACKUP'", 400);
  }
  const rootDir = resolveDataDir(dataDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw problem('missing-data-dir', 'dataDir does not exist or is not a directory', 404);
  }

  let archiveSource;
  let restoredFrom;
  if (backupId) {
    const file = getBackupFile(backupId, { dataDir: rootDir });
    archiveSource = file.archive;
    restoredFrom = file.id;
  } else if (payload !== null && payload !== undefined) {
    archiveSource = payload;
    restoredFrom = isRecord(payload) && payload.id ? cleanText(payload.id, 120) : 'uploaded-payload';
  } else {
    throw problem('missing-backup-source', 'either backupId or payload is required to restore', 400);
  }

  const archive = parseAndVerifyArchive(archiveSource);
  const includesStates = Object.keys(archive.files).some(name => SAFE_STATE_FILENAME.test(name));

  // Create automatic safety snapshot before altering any live store file.
  const preRestore = createBackup({
    dataDir: rootDir,
    createdBy: adminUsername || 'admin',
    kind: 'pre-restore',
    note: `Automatic pre-restore safety snapshot before restoring ${restoredFrom}`,
    includeUserStates: includesStates,
    now,
  });

  const restoredFiles = [];
  for (const [name, data] of Object.entries(archive.files)) {
    const target = path.join(rootDir, name);
    const text = JSON.stringify(data, null, 2);
    atomicWrite(target, text, 0o600);
    if (name === 'db.json') {
      atomicWrite(target + '.bak', text, 0o600);
    }
    restoredFiles.push(name);
  }
  syncDir(rootDir);

  let reloadResult = null;
  if (typeof onReload === 'function') {
    reloadResult = await onReload({
      restoredFiles,
      preRestoreBackupId: preRestore.id,
      restoredFrom,
      adminUsername: cleanText(adminUsername || 'admin', 80),
    });
  }

  return {
    restored: true,
    preRestoreBackupId: preRestore.id,
    restoredFiles: restoredFiles.sort(),
    restoredFrom,
    checksum: archive.manifest.checksum,
    reloaded: typeof onReload === 'function',
    requiresReload: typeof onReload !== 'function',
    ...(reloadResult !== null && reloadResult !== undefined ? { reloadResult } : {}),
    restoredAt: new Date(now()).toISOString(),
  };
}

export function createAdminBackups({ dataDir, now = Date.now } = {}) {
  const rootDir = resolveDataDir(dataDir);
  return {
    inspectDataHealth: () => inspectDataHealth({ dataDir: rootDir, now }),
    listBackups: () => listBackups({ dataDir: rootDir }),
    createBackup: opts => createBackup({ ...opts, dataDir: rootDir, now }),
    getBackupFile: id => getBackupFile(id, { dataDir: rootDir }),
    deleteBackup: id => deleteBackup(id, { dataDir: rootDir }),
    restoreBackup: opts => restoreBackup({ ...opts, dataDir: rootDir, now }),
  };
}
