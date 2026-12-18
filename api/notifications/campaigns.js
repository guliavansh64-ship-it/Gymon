import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from '../durable.js';
import { CHANNELS } from './events.js';

const TARGETS = new Set(['all', 'active_subscribers', 'trial_users', 'expired_subscribers', 'selected']);
const DAY_MS = 86400000;
const str = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const bodyText = (value, max = 4000) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);

function parseTimestamp(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const ts = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ts)) throw Object.assign(new Error(`${label} must be a valid timestamp`), { status: 400, code: 'invalid-timestamp' });
  return ts;
}

export class CampaignManager {
  constructor({ file = null, users, subscriptions, manager, now = Date.now } = {}) {
    this.file = file;
    this.users = users;
    this.subscriptions = subscriptions;
    this.manager = manager;
    this.now = now;
    if (this.file) fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.campaigns = this.#load();
  }

  #load() {
    if (!this.file) return [];
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(saved?.campaigns) ? saved.campaigns : [];
    } catch {
      return [];
    }
  }

  #persist() {
    if (!this.file) return;
    atomicWrite(this.file, JSON.stringify({ v: 1, campaigns: this.campaigns }), 0o600);
  }

  #require(id) {
    const found = this.campaigns.find(item => item.id === str(id, 100));
    if (!found) throw Object.assign(new Error('campaign not found'), { status: 404, code: 'campaign-not-found' });
    return found;
  }

  #validatePayload(input = {}, existing = null) {
    const now = this.now();
    const title = input.title !== undefined ? str(input.title, 160) : (existing?.title || '');
    const rawBody = input.body !== undefined ? input.body : (input.content !== undefined ? input.content : existing?.body);
    const body = bodyText(rawBody, 4000);
    if (!title) throw Object.assign(new Error('campaign title is required'), { status: 400, code: 'missing-title' });
    if (!body) throw Object.assign(new Error('campaign body is required'), { status: 400, code: 'missing-body' });

    const target = input.target !== undefined ? str(input.target, 40) : (existing?.target || 'all');
    if (!TARGETS.has(target)) throw Object.assign(new Error('invalid campaign target'), { status: 400, code: 'invalid-target' });

    let userIds = existing?.userIds || [];
    if (input.userIds !== undefined || target !== existing?.target) {
      if (target === 'selected') {
        const list = Array.isArray(input.userIds) ? [...new Set(input.userIds.filter(id => typeof id === 'string').map(id => id.trim()).filter(Boolean))] : [];
        if (!list.length || list.length > 500) throw Object.assign(new Error('select between 1 and 500 users'), { status: 400, code: 'invalid-users' });
        userIds = list;
      } else {
        userIds = [];
      }
    }

    const channels = input.channels !== undefined
      ? (Array.isArray(input.channels) ? [...new Set(input.channels.map(c => str(c, 20)))] : [])
      : (existing?.channels || ['in_app']);
    if (!channels.length || channels.some(ch => !CHANNELS.includes(ch))) {
      throw Object.assign(new Error('select at least one supported notification channel'), { status: 400, code: 'invalid-channels' });
    }
    if (channels.includes('sms') && body.length > 1200) {
      throw Object.assign(new Error('SMS campaign content is limited to 1200 characters'), { status: 400, code: 'sms-too-long' });
    }

    const promotional = input.promotional !== undefined ? input.promotional : (existing?.promotional ?? false);
    if (typeof promotional !== 'boolean') throw Object.assign(new Error('promotional must be a boolean'), { status: 400, code: 'invalid-promotional' });

    const scheduledAt = input.scheduledAt !== undefined ? parseTimestamp(input.scheduledAt, 'scheduledAt') : (existing?.scheduledAt ?? null);
    if (scheduledAt !== null && scheduledAt > now + 90 * DAY_MS) {
      throw Object.assign(new Error('campaigns can be scheduled up to 90 days ahead'), { status: 400, code: 'schedule-too-far' });
    }
    const expiresAt = input.expiresAt !== undefined ? parseTimestamp(input.expiresAt, 'expiresAt') : (existing?.expiresAt ?? null);
    if (expiresAt !== null && scheduledAt !== null && expiresAt <= scheduledAt) {
      throw Object.assign(new Error('expiresAt must be later than scheduledAt'), { status: 400, code: 'invalid-expiry' });
    }

    return { title, body, target, userIds, channels, promotional, scheduledAt, expiresAt };
  }

  list({ status = '', limit = 100 } = {}) {
    const cleanStatus = str(status, 20);
    const cap = Math.max(1, Math.min(500, Number(limit) || 100));
    return this.campaigns
      .filter(item => !cleanStatus || item.status === cleanStatus)
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap)
      .map(item => structuredClone(item));
  }

  get(id) {
    const found = this.campaigns.find(item => item.id === str(id, 100));
    return found ? structuredClone(found) : null;
  }

  create(input = {}, { adminId = null } = {}) {
    const now = this.now();
    const valid = this.#validatePayload(input);
    const status = valid.scheduledAt !== null ? 'scheduled' : 'draft';
    const campaign = {
      id: 'cmp_' + crypto.randomBytes(9).toString('base64url'),
      ...valid,
      status,
      publishedAt: null,
      expiredAt: null,
      createdBy: adminId ? str(adminId, 80) : null,
      createdAt: now,
      updatedAt: now,
      stats: { targeted: 0, queued: 0, skipped: 0 },
    };
    this.campaigns.push(campaign);
    this.#persist();
    return structuredClone(campaign);
  }

  update(id, patch = {}) {
    const campaign = this.#require(id);
    if (campaign.status === 'published' || campaign.status === 'expired') {
      throw Object.assign(new Error('published or expired campaigns cannot be edited'), { status: 409, code: 'campaign-locked' });
    }
    const valid = this.#validatePayload(patch, campaign);
    Object.assign(campaign, valid);
    if (patch.status === 'draft' && valid.scheduledAt === null) campaign.status = 'draft';
    else if (valid.scheduledAt !== null) campaign.status = 'scheduled';
    campaign.updatedAt = this.now();
    this.#persist();
    return structuredClone(campaign);
  }

  delete(id) {
    const targetId = str(id, 100);
    const idx = this.campaigns.findIndex(item => item.id === targetId);
    if (idx < 0) throw Object.assign(new Error('campaign not found'), { status: 404, code: 'campaign-not-found' });
    this.campaigns.splice(idx, 1);
    this.#persist();
    return { deleted: true, id: targetId };
  }

  resolveTargets(campaign, now = this.now()) {
    const allUsers = (this.users?.() || []).filter(user => user && !user.disabled);
    if (campaign.target === 'all') return allUsers;
    if (campaign.target === 'selected') {
      const wanted = new Set(Array.isArray(campaign.userIds) ? campaign.userIds : []);
      return allUsers.filter(user => wanted.has(user.id));
    }

    const subs = this.subscriptions?.() || [];
    const activeSubUsers = new Set();
    const activeTrialUsers = new Set();
    const anyActiveUsers = new Set();
    const expiredSubUsers = new Set();

    for (const sub of subs) {
      if (!sub || !sub.userId) continue;
      const isActive = sub.status === 'active' && Number.isFinite(sub.expiresAt) && sub.expiresAt > now;
      const isExpired = sub.status === 'expired' || (sub.status === 'active' && Number.isFinite(sub.expiresAt) && sub.expiresAt <= now);
      if (isActive) {
        anyActiveUsers.add(sub.userId);
        if (sub.kind === 'trial') activeTrialUsers.add(sub.userId);
        else activeSubUsers.add(sub.userId);
      } else if (isExpired && sub.kind !== 'trial') {
        expiredSubUsers.add(sub.userId);
      }
    }

    if (campaign.target === 'active_subscribers') return allUsers.filter(user => activeSubUsers.has(user.id));
    if (campaign.target === 'trial_users') return allUsers.filter(user => activeTrialUsers.has(user.id));
    if (campaign.target === 'expired_subscribers') return allUsers.filter(user => expiredSubUsers.has(user.id) && !anyActiveUsers.has(user.id));
    return [];
  }

  async publishCampaign(id, { now = this.now() } = {}) {
    const campaign = this.#require(id);
    if (campaign.status === 'expired' || (Number.isFinite(campaign.expiresAt) && campaign.expiresAt <= now)) {
      if (campaign.status !== 'expired') {
        campaign.status = 'expired';
        campaign.expiredAt = campaign.expiresAt || now;
        campaign.updatedAt = now;
        this.#persist();
      }
      throw Object.assign(new Error('cannot publish an expired campaign'), { status: 409, code: 'campaign-expired' });
    }
    if (campaign.status === 'published') {
      return { campaign: structuredClone(campaign), duplicate: true, ...campaign.stats };
    }

    const targets = this.resolveTargets(campaign, now);
    let queued = 0;
    let skipped = 0;
    for (const user of targets) {
      const result = await this.manager.enqueueEvent(user, 'admin.announcement', `campaign:${campaign.id}`, {
        title: campaign.title,
        announcement_content: campaign.body,
        campaignId: campaign.id,
        promotional: campaign.promotional === true,
        expiresAt: campaign.expiresAt,
      }, { channels: campaign.channels, scheduledAt: now, ignoreEventChannelRule: true });
      queued += result.queued || 0;
      if (!result.queued) skipped += 1;
    }

    if (campaign.channels.includes('in_app')) {
      await this.manager.processQueue({ channels: ['in_app'] });
    }

    campaign.status = 'published';
    campaign.publishedAt = now;
    campaign.updatedAt = now;
    campaign.stats = { targeted: targets.length, queued, skipped };
    this.#persist();
    return { campaign: structuredClone(campaign), duplicate: false, ...campaign.stats };
  }

  async checkDueCampaigns(now = this.now()) {
    let changed = false;
    let expired = 0;
    const publishedIds = [];

    for (const campaign of this.campaigns) {
      if ((campaign.status === 'published' || campaign.status === 'scheduled') && Number.isFinite(campaign.expiresAt) && campaign.expiresAt <= now) {
        campaign.status = 'expired';
        campaign.expiredAt = now;
        campaign.updatedAt = now;
        expired += 1;
        changed = true;
      }
    }

    const due = this.campaigns.filter(
      campaign => campaign.status === 'scheduled'
        && Number.isFinite(campaign.scheduledAt)
        && campaign.scheduledAt <= now
        && (!Number.isFinite(campaign.expiresAt) || campaign.expiresAt > now),
    );
    for (const campaign of due) {
      await this.publishCampaign(campaign.id, { now });
      publishedIds.push(campaign.id);
    }

    if (changed) this.#persist();
    return { published: publishedIds.length, publishedIds, expired };
  }
}
