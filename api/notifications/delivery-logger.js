import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from '../durable.js';

const MAX_ROWS = 3000;
const MAX_JOBS = 1500;
const MAX_SEEN = 8000;
const RETRY_VAR_KEYS = ['plan_name', 'plan_price', 'expiry_date', 'remaining_days', 'renewal_link', 'transaction_id', 'announcement_content', 'title', 'campaignId', 'promotional', 'expiresAt'];
const str = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
const numeric = value => Number.isFinite(value) && value >= 0 ? value : null;

function sanitizeRetryVariables(event, variables) {
  if (!variables || typeof variables !== 'object') return null;
  if (String(event || '').startsWith('contact.') || event === 'admin.test') return null;
  const out = {};
  for (const key of RETRY_VAR_KEYS) {
    if (variables[key] !== undefined) out[key] = variables[key];
  }
  return Object.keys(out).length ? out : null;
}

export class NotificationDeliveryLogger {
  constructor({ file, now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.state = this.#load();
  }

  #load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const rows = Array.isArray(saved?.rows) ? saved.rows.slice(-MAX_ROWS) : [];
      const jobs = Array.isArray(saved?.jobs) ? saved.jobs.slice(0, MAX_JOBS) : [];
      const seen = Array.isArray(saved?.seen) ? saved.seen.slice(-MAX_SEEN) : [];
      // A process crash after the provider accepted a request but before the result was saved is
      // not safely retryable: these APIs do not document idempotency keys. Preserve an explicit
      // unknown state and drop the job rather than risking a duplicate message after restart.
      const active = [];
      for (const job of jobs) {
        if (job?.status === 'sending') {
          const row = rows.find(x => x.id === job.deliveryId);
          if (row) { row.status = 'unknown'; row.error = 'Server restarted during provider request; delivery outcome is unknown.'; row.updatedAt = this.now(); }
        } else active.push(job);
      }
      this.state = { v: 1, rows, jobs: active, seen };
      return this.state;
    } catch {
      return { v: 1, rows: [], jobs: [], seen: [] };
    }
  }

  #persist() {
    atomicWrite(this.file, JSON.stringify(this.state), 0o600);
  }

  #newId() { return 'nd_' + crypto.randomBytes(9).toString('base64url'); }

  hasEvent(key) { return this.state.seen.includes(str(key, 220)); }

  markEvent(key) {
    const safe = str(key, 220);
    if (!safe || this.hasEvent(safe)) return false;
    this.state.seen.push(safe);
    if (this.state.seen.length > MAX_SEEN) this.state.seen = this.state.seen.slice(-MAX_SEEN);
    this.#persist();
    return true;
  }

  enqueue({ dedupeKey, event, channel, userId, variables, nextAt }) {
    const key = str(dedupeKey, 220);
    if (!key) throw new Error('notification idempotency key required');
    if (this.state.jobs.some(job => job.dedupeKey === key) || this.state.rows.some(row => row.dedupeKey === key)) return { queued: false, duplicate: true };
    if (this.state.jobs.length >= MAX_JOBS) return { queued: false, full: true };
    const id = this.#newId();
    const job = {
      id, dedupeKey: key, event: str(event, 60), channel: str(channel, 20),
      userId: str(userId, 80), variables: variables && typeof variables === 'object' ? structuredClone(variables) : {},
      createdAt: this.now(), nextAt: Number.isFinite(nextAt) && nextAt > this.now() ? nextAt : this.now(), attempts: 0, status: 'queued', deliveryId: null,
    };
    this.state.jobs.push(job);
    this.#persist();
    return { queued: true, id };
  }

  begin(job, details) {
    const deliveryId = this.#newId();
    const event = str(details.event || job.event, 60);
    const retryVariables = sanitizeRetryVariables(event, details.variables || job.variables);
    const row = {
      id: deliveryId,
      dedupeKey: job.dedupeKey,
      userId: str(details.userId || job.userId, 80) || null,
      userName: str(details.userName || '', 80) || null,
      event,
      channel: str(details.channel || job.channel, 20),
      recipient: str(details.recipient, 254),
      templateId: str(details.templateId || job.event, 80),
      provider: str(details.provider, 40),
      providerMessageId: null,
      campaignId: str(details.campaignId || job.variables?.campaignId || '', 100) || null,
      scheduledAt: numeric(job.nextAt),
      requestedAt: this.now(),
      updatedAt: this.now(),
      status: 'pending',
      error: null,
      retryCount: Number.isInteger(job.attempts) ? Math.max(0, job.attempts) : 0,
      providerStatus: null,
      deliveredAt: null,
      ...(retryVariables ? { retryVariables } : {}),
    };
    this.state.rows.push(row);
    this.state.rows = this.state.rows.slice(-MAX_ROWS);
    job.status = 'sending';
    job.deliveryId = deliveryId;
    this.#persist();
    return row;
  }

  get(id) {
    const row = this.state.rows.find(x => x.id === id);
    return row ? structuredClone(row) : null;
  }

  eligibleForRetry(id) {
    const row = this.state.rows.find(x => x.id === id);
    return !!row && row.status === 'failed' && !String(row.event || '').startsWith('contact.') && row.event !== 'admin.test';
  }

  updateDelivery(id, patch = {}) {
    const row = this.state.rows.find(x => x.id === id);
    if (!row) return null;
    if (patch.status) row.status = ['pending', 'delivered', 'accepted', 'failed', 'unknown'].includes(patch.status) ? patch.status : 'failed';
    if (patch.providerMessageId !== undefined) row.providerMessageId = str(patch.providerMessageId, 160) || null;
    if (patch.error !== undefined) row.error = str(patch.error, 240) || null;
    if (patch.providerStatus !== undefined) row.providerStatus = str(patch.providerStatus, 60) || null;
    if (patch.deliveredAt !== undefined) row.deliveredAt = numeric(patch.deliveredAt);
    if (patch.retryCount !== undefined) row.retryCount = Number.isInteger(patch.retryCount) ? Math.max(0, patch.retryCount) : row.retryCount;
    row.updatedAt = this.now();
    this.#persist();
    return { ...row };
  }

  finishJob(job, { retryAfterMs = 0 } = {}) {
    const found = this.state.jobs.find(x => x.id === job.id);
    if (!found) return;
    if (retryAfterMs > 0 && found.attempts < 2) {
      found.attempts += 1;
      found.status = 'queued';
      found.deliveryId = null;
      found.nextAt = this.now() + Math.min(3600000, Math.max(1000, retryAfterMs));
    } else {
      this.state.jobs = this.state.jobs.filter(x => x.id !== job.id);
    }
    this.#persist();
  }

  discardJob(job) {
    this.state.jobs = this.state.jobs.filter(x => x.id !== job.id);
    this.#persist();
  }

  dueJobs(now = this.now()) {
    return this.state.jobs.filter(job => job.status === 'queued' && job.nextAt <= now).slice(0, 50);
  }

  list({ channel = '', status = '', user = '', from = null, to = null, limit = 100 } = {}) {
    const lo = numeric(from), hi = numeric(to);
    const q = str(user, 80).toLowerCase();
    return this.state.rows.filter(row => (!channel || row.channel === channel)
      && (!status || row.status === status)
      && (!q || String(row.userId || '').toLowerCase().includes(q) || String(row.userName || '').toLowerCase().includes(q))
      && (!lo || row.requestedAt >= lo) && (!hi || row.requestedAt <= hi))
      .slice(-Math.max(1, Math.min(500, Number(limit) || 100))).reverse().map(({ retryVariables: _rv, ...row }) => ({ ...row }));
  }

  summary({ from, to } = {}) {
    const lo = numeric(from), hi = numeric(to);
    const ranged = lo !== null || hi !== null;
    const rows = ranged ? this.state.rows.filter(row => (lo === null || row.requestedAt >= lo) && (hi === null || row.requestedAt <= hi)) : this.state.rows;
    const counts = { pending: 0, accepted: 0, delivered: 0, failed: 0, unknown: 0, queued: this.state.jobs.length };
    for (const row of rows) if (row.status in counts) counts[row.status] += 1;
    return ranged ? { ...counts, retainedRows: rows.length, historyLimit: MAX_ROWS } : counts;
  }

  removeUser(userId) {
    const id = str(userId, 80);
    this.state.rows = this.state.rows.filter(row => row.userId !== id);
    this.state.jobs = this.state.jobs.filter(job => job.userId !== id);
    this.state.seen = this.state.seen.filter(key => !key.endsWith(':' + id));
    this.#persist();
  }
}
