import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from '../durable.js';

const MAX_ROWS = 5000;
const str = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const bodyText = (value, max = 4000) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);

export class InAppNotificationStore {
  constructor({ file = null, maxRows = MAX_ROWS, now = Date.now } = {}) {
    this.file = file;
    this.maxRows = maxRows;
    this.now = now;
    if (this.file) fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.rows = this.#load();
  }

  #load() {
    if (!this.file) return [];
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(saved?.rows) ? saved.rows.slice(-this.maxRows) : [];
    } catch {
      return [];
    }
  }

  #persist() {
    if (!this.file) return;
    atomicWrite(this.file, JSON.stringify({ v: 1, rows: this.rows }), 0o600);
  }

  pushForUser(userId, { event = 'admin.announcement', title = '', body = '', campaignId = null, expiresAt = null, dedupeKey = null } = {}) {
    const uid = str(userId, 80);
    const cleanBody = bodyText(body, 4000);
    const cleanTitle = str(title, 160);
    if (!uid) throw new Error('userId is required');
    if (!cleanBody && !cleanTitle) throw new Error('notification content is required');
    const cleanDedupe = dedupeKey ? str(dedupeKey, 220) : null;
    if (cleanDedupe) {
      const existing = this.rows.find(row => row.userId === uid && row.dedupeKey === cleanDedupe);
      if (existing) return { ...existing };
    }
    const createdAt = this.now();
    const row = {
      id: 'inapp_' + crypto.randomBytes(9).toString('base64url'),
      userId: uid,
      event: str(event, 60) || 'admin.announcement',
      title: cleanTitle || 'GymOn',
      body: cleanBody || cleanTitle,
      campaignId: campaignId ? str(campaignId, 100) : null,
      readAt: null,
      createdAt,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
      ...(cleanDedupe ? { dedupeKey: cleanDedupe } : {}),
    };
    this.rows.push(row);
    if (this.rows.length > this.maxRows) {
      // Prune expired entries before evicting active history.
      const unexpired = this.rows.filter(item => item.expiresAt === null || item.expiresAt > createdAt);
      this.rows = (unexpired.length >= this.rows.length - this.maxRows ? unexpired : this.rows).slice(-this.maxRows);
    }
    this.#persist();
    return { ...row };
  }

  listForUser(userId, { includeRead = true, includeExpired = false, limit = 100 } = {}) {
    const uid = str(userId, 80);
    if (!uid) return [];
    const now = this.now();
    const cap = Math.max(1, Math.min(500, Number(limit) || 100));
    return this.rows
      .filter(row => row.userId === uid
        && (includeRead || row.readAt === null)
        && (includeExpired || row.expiresAt === null || row.expiresAt > now))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap)
      .map(row => ({ ...row }));
  }

  unreadCount(userId) {
    return this.listForUser(userId, { includeRead: false, includeExpired: false, limit: 500 }).length;
  }

  markRead(userId, ids = null) {
    const uid = str(userId, 80);
    if (!uid) return { updated: 0, readAt: null };
    const now = this.now();
    let targetIds = null;
    if (Array.isArray(ids)) targetIds = new Set(ids.map(v => str(v, 100)).filter(Boolean));
    else if (typeof ids === 'string' && ids !== 'all') targetIds = new Set([str(ids, 100)]);
    let updated = 0;
    for (const row of this.rows) {
      if (row.userId !== uid || row.readAt !== null) continue;
      if (targetIds && !targetIds.has(row.id)) continue;
      row.readAt = now;
      updated += 1;
    }
    if (updated > 0) this.#persist();
    return { updated, readAt: updated > 0 ? now : null };
  }

  listRecent({ limit = 100, event = '', campaignId = '', userId = '' } = {}) {
    const cap = Math.max(1, Math.min(500, Number(limit) || 100));
    const ev = str(event, 60);
    const cid = str(campaignId, 100);
    const uid = str(userId, 80);
    return this.rows
      .filter(row => (!ev || row.event === ev) && (!cid || row.campaignId === cid) && (!uid || row.userId === uid))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap)
      .map(row => ({ ...row }));
  }

  removeUser(userId) {
    const uid = str(userId, 80);
    const before = this.rows.length;
    this.rows = this.rows.filter(row => row.userId !== uid);
    if (this.rows.length !== before) this.#persist();
  }
}
