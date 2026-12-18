import path from 'node:path';
import { NotificationConfigStore } from './config-store.js';
import { NotificationDeliveryLogger } from './delivery-logger.js';
import { NotificationManager } from './manager.js';
import { NotificationScheduler } from './scheduler.js';
import { InAppNotificationStore } from './in-app.js';
import { CampaignManager } from './campaigns.js';

export function createNotificationSystem({ dataDir, secret, users, subscriptions, saveDb, onExpired = null, now = Date.now, fetchImpl = globalThis.fetch, schedulerIntervalMs = 60000, queueIntervalMs = 5000 }) {
  const dir = path.join(dataDir, 'notifications');
  const config = new NotificationConfigStore({ dir, secret });
  const logger = new NotificationDeliveryLogger({ file: path.join(dir, 'deliveries.json'), now });
  const inApp = new InAppNotificationStore({ file: path.join(dataDir, 'in-app-notifications.json'), now });
  const manager = new NotificationManager({ config, logger, users, inApp, now, fetchImpl });
  const campaigns = new CampaignManager({ file: path.join(dataDir, 'campaigns.json'), users, subscriptions, manager, now });
  const scheduler = new NotificationScheduler({
    users, subscriptions, manager, save: saveDb, reminders: () => config.state.reminders,
    onExpired, campaigns, now, intervalMs: schedulerIntervalMs,
  });
  return {
    config, logger, manager, scheduler, inApp, campaigns,
    start() { manager.start(queueIntervalMs); scheduler.start(); },
    stop() { manager.stop(); scheduler.stop(); },
  };
}

export * from './events.js';
export * from './providers.js';
export * from './errors.js';
export * from './template-service.js';
export * from './delivery-logger.js';
export * from './config-store.js';
export * from './in-app.js';
export * from './campaigns.js';
