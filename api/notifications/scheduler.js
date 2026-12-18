const DAY_MS = 86400000;

function dueDay(endAt, now) {
  return Math.ceil((endAt - now) / DAY_MS);
}

export class NotificationScheduler {
  constructor({ users, subscriptions, manager, save, reminders = () => ({}), onExpired = null, campaigns = null, now = Date.now, intervalMs = 60000 }) {
    this.users = users;
    this.subscriptions = subscriptions;
    this.manager = manager;
    this.save = save;
    this.onExpired = onExpired;
    this.campaigns = campaigns;
    this.reminders = reminders;
    this.now = now;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.running = false;
  }

  // Fire and forget, but never leave a rejected promise behind: enqueueEvent writes to disk and
  // can throw, and an unhandled rejection here would take the whole API process down.
  #emit(user, event, key, variables) {
    this.manager.enqueueEvent(user, event, key, variables).catch(() => {});
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.now();
      const reminderConfig = this.reminders() || {};
      for (const sub of this.subscriptions()) {
        if (!sub || !Number.isFinite(sub.expiresAt)) continue;
        const user = this.users().find(row => row.id === sub.userId);
        if (!user || user.disabled) continue;
        const variables = {
          plan_name: sub.planName || '', plan_price: sub.planPrice || '',
          expiry_date: new Date(sub.expiresAt).toISOString().slice(0, 10),
          transaction_id: sub.paymentId || '',
        };
        if (sub.status === 'expired') {
          const followAt = Number.isFinite(sub.expiredAt) ? sub.expiredAt : sub.expiresAt;
          const delay = (Number.isInteger(reminderConfig.afterExpiryDays) ? reminderConfig.afterExpiryDays : 3) * DAY_MS;
          if (reminderConfig.afterExpiryEnabled !== false && now >= followAt + delay) {
            const family = sub.kind === 'trial' ? 'trial' : 'subscription';
            this.#emit(user, `${family}.after_expiry`, `subscription:${sub.id}:after-expiry`, { ...variables, remaining_days: 0 });
          }
          continue;
        }
        if (sub.status !== 'active') continue;
        if (sub.expiresAt <= now) {
          sub.status = 'expired';
          sub.updatedAt = now;
          sub.expiredAt = sub.expiresAt;
          this.save();
          try { this.onExpired?.(sub, user); } catch {}
          this.#emit(user, sub.kind === 'trial' ? 'trial.expired' : 'subscription.expired',
            `subscription:${sub.id}:expired`, { ...variables, remaining_days: 0 });
          continue;
        }
        // A reminder is due once the remaining time has dropped into its window, not only on the
        // exact day it opens: the tick runs every minute but the process may be down for a day, and
        // an instance restarted on day 2 of a 7-day trial would otherwise never send the 3-day
        // notice. The dedupe key keeps each window to a single delivery.
        const remaining = dueDay(sub.expiresAt, now);
        const family = sub.kind === 'trial' ? 'trial' : 'subscription';
        if (reminderConfig.remind3Days !== false && remaining <= 3 && remaining > 1) this.#emit(user, `${family}.ending_3_days`,
          `subscription:${sub.id}:ending:3`, { ...variables, remaining_days: remaining });
        if (reminderConfig.remind1Day !== false && remaining <= 1 && remaining > 0) this.#emit(user, `${family}.ending_1_day`,
          `subscription:${sub.id}:ending:1`, { ...variables, remaining_days: remaining });
      }
      if (this.campaigns) {
        try { await this.campaigns.checkDueCampaigns(now); } catch {}
      }
    } finally {
      this.running = false;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.intervalMs);
    this.timer.unref?.();
    this.tick().catch(() => {});
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}
