const DAY_MS = 24 * 60 * 60 * 1000;
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const records = value => Array.isArray(value) ? value.filter(record) : [];

const PAID_PAYMENT_STATUSES = new Set(['paid', 'succeeded', 'success', 'completed']);
const REFUNDED_PAYMENT_STATUSES = new Set(['refunded', 'partially_refunded']);
const FAILED_PAYMENT_STATUSES = new Set(['failed', 'declined', 'cancelled', 'canceled', 'error']);
const PENDING_PAYMENT_STATUSES = new Set(['pending', 'processing', 'requires_action', 'open']);

const roundPct = (num, den, decimals = 1) => {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
  const factor = 10 ** decimals;
  return Math.round((num / den) * 100 * factor) / factor;
};

const roundRatio = (num, den, decimals = 4) => {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
  const factor = 10 ** decimals;
  return Math.round((num / den) * factor) / factor;
};

function sanitizeReason(value) {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!clean) return 'delivery-failed';
  return clean
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[phone]')
    .slice(0, 80);
}

function isoDay(ms) {
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return null;
  try { return new Date(ms).toISOString().slice(0, 10); } catch { return null; }
}

function timestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function workoutDay(workout) {
  const day = typeof workout?.d === 'string' ? workout.d : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const parsed = Date.parse(`${day}T00:00:00.000Z`);
    if (Number.isFinite(parsed) && isoDay(parsed) === day) return day;
  }
  const started = timestamp(workout?.start);
  return started === null ? null : isoDay(started);
}

function dayDistance(iso, fromMs) {
  const t = Date.parse(`${iso}T00:00:00.000Z`);
  return Number.isFinite(t) ? Math.floor((t - fromMs) / DAY_MS) : -1;
}

function dayStart(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && isoDay(parsed) === value ? parsed : null;
}

/**
 * Resolve the reporting window. Presets keep their old bounds (7, 30, 90 days) and the newer
 * 1/180/365 windows; an explicit from/to pair overrides the preset when both are valid calendar
 * days and the span is at most a year. Anything else falls back to 30 days, as before.
 */
export function resolveAdminRange({ now = Date.now(), days = 30, from = null, to = null } = {}) {
  const preset = [1, 7, 30, 90, 180, 365].includes(Number(days)) ? Number(days) : 30;
  const todayMs = Math.floor(now / DAY_MS) * DAY_MS;
  let startMs = todayMs - (preset - 1) * DAY_MS;
  let endMs = todayMs;
  const customFrom = dayStart(from);
  const customTo = dayStart(to);
  if (customFrom !== null && customTo !== null && customFrom <= customTo && customTo <= todayMs) {
    const span = Math.round((customTo - customFrom) / DAY_MS) + 1;
    if (span >= 1 && span <= 366) {
      startMs = customFrom;
      endMs = customTo;
    }
  }
  const boundedDays = Math.round((endMs - startMs) / DAY_MS) + 1;
  const bucketDays = boundedDays <= 31 ? 1 : boundedDays <= 200 ? 7 : 30;
  return {
    days: boundedDays,
    fromMs: startMs,
    toMs: endMs,
    from: isoDay(startMs),
    to: isoDay(endMs),
    bucket: bucketDays === 1 ? 'day' : bucketDays === 7 ? 'week' : 'month',
    bucketDays,
  };
}

function computePaymentsAnalytics({ payments, config, paymentGateway, series, indexForDay, todayMs, now }) {
  const rows = records(payments);
  const gatewayActive = Boolean(paymentGateway || config?.paymentGateway);
  const revenueSeries = series.map(({ from, to }) => ({
    from,
    to,
    revenueMinor: 0,
    refundedMinor: 0,
    netRevenueMinor: 0,
    paidCount: 0,
    failedCount: 0,
  }));

  const weekStartMs = todayMs - 6 * DAY_MS;
  const monthStartMs = todayMs - 29 * DAY_MS;
  const currencies = new Set();

  let totalRevenueMinor = 0;
  let weeklyRevenueMinor = 0;
  let monthlyRevenueMinor = 0;
  let refundedMinor = 0;
  let paidCount = 0;
  let pendingCount = 0;
  let failedCount = 0;
  let refundedCount = 0;
  let verifiedRecords = 0;

  for (const row of rows) {
    const status = String(row.status || '').trim().toLowerCase();
    const hasAmountMinor = Number.isSafeInteger(row.amountMinor) && row.amountMinor >= 0;
    const amountMinor = hasAmountMinor ? row.amountMinor : 0;
    const currency = typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency.trim().toUpperCase())
      ? row.currency.trim().toUpperCase()
      : null;

    const isPaid = PAID_PAYMENT_STATUSES.has(status) && hasAmountMinor;
    const isRefunded = REFUNDED_PAYMENT_STATUSES.has(status) && hasAmountMinor;
    const isFailed = FAILED_PAYMENT_STATUSES.has(status);
    const isPending = PENDING_PAYMENT_STATUSES.has(status);

    if (!isPaid && !isRefunded && !isFailed && !isPending) continue;
    verifiedRecords += 1;
    if (currency) currencies.add(currency);

    const at = timestamp(row.paidAt ?? row.createdAt ?? row.updatedAt ?? row.at ?? row.ts);
    const day = at === null ? null : isoDay(at);
    const bucketIdx = day ? indexForDay(day) : -1;

    if (isPaid) {
      paidCount += 1;
      totalRevenueMinor += amountMinor;
      const partialRefund = Number.isSafeInteger(row.refundedMinor) && row.refundedMinor > 0
        ? Math.min(amountMinor, row.refundedMinor)
        : 0;
      refundedMinor += partialRefund;
      if (at !== null && at >= weekStartMs && at <= now) weeklyRevenueMinor += amountMinor;
      if (at !== null && at >= monthStartMs && at <= now) monthlyRevenueMinor += amountMinor;
      if (bucketIdx >= 0) {
        revenueSeries[bucketIdx].revenueMinor += amountMinor;
        revenueSeries[bucketIdx].refundedMinor += partialRefund;
        revenueSeries[bucketIdx].paidCount += 1;
      }
    } else if (isRefunded) {
      refundedCount += 1;
      const refundAmt = status === 'partially_refunded' && Number.isSafeInteger(row.refundedMinor) && row.refundedMinor >= 0
        ? Math.min(amountMinor, row.refundedMinor)
        : amountMinor;
      totalRevenueMinor += amountMinor;
      refundedMinor += refundAmt;
      if (at !== null && at >= weekStartMs && at <= now) weeklyRevenueMinor += amountMinor;
      if (at !== null && at >= monthStartMs && at <= now) monthlyRevenueMinor += amountMinor;
      if (bucketIdx >= 0) {
        revenueSeries[bucketIdx].revenueMinor += amountMinor;
        revenueSeries[bucketIdx].refundedMinor += refundAmt;
      }
    } else if (isFailed) {
      failedCount += 1;
      if (bucketIdx >= 0) revenueSeries[bucketIdx].failedCount += 1;
    } else if (isPending) {
      pendingCount += 1;
    }
  }

  for (const bucket of revenueSeries) {
    bucket.netRevenueMinor = Math.max(0, bucket.revenueMinor - bucket.refundedMinor);
  }

  const available = verifiedRecords > 0 || gatewayActive;
  const netRevenueMinor = Math.max(0, totalRevenueMinor - refundedMinor);
  const attempts = paidCount + refundedCount + failedCount + pendingCount;
  const settled = paidCount + refundedCount;
  const defaultCurrency = typeof config?.currency === 'string' && /^[A-Z]{3}$/.test(config.currency.trim().toUpperCase())
    ? config.currency.trim().toUpperCase()
    : null;
  const currency = !available
    ? null
    : (currencies.size === 1 ? Array.from(currencies)[0] : (currencies.size > 1 ? 'MIXED' : defaultCurrency));

  return {
    recordedPayments: rows.length,
    verifiedRevenueMinor: available ? totalRevenueMinor : null,
    totalRevenueMinor: available ? totalRevenueMinor : 0,
    weeklyRevenueMinor: available ? weeklyRevenueMinor : 0,
    monthlyRevenueMinor: available ? monthlyRevenueMinor : 0,
    refundedMinor: available ? refundedMinor : 0,
    netRevenueMinor: available ? netRevenueMinor : 0,
    currency,
    paidCount,
    pendingCount,
    failedCount,
    refundedCount,
    failureRate: available ? roundPct(failedCount, attempts) : 0,
    refundRate: available ? roundPct(refundedCount, settled) : 0,
    available,
    reason: available
      ? null
      : 'No GymOn payment gateway is selected or configured; verified revenue and payment-failure analytics are unavailable.',
    revenueSeries,
  };
}

function computeNotificationsAnalytics({ notificationSummary, notifications, fromMs, now }) {
  const summary = record(notificationSummary) ? notificationSummary : {};
  const rawRows = records(Array.isArray(notifications) && notifications.length ? notifications : summary.rows);
  const byChannel = {};
  const failedMap = new Map();

  let delivered = Number(summary.delivered) || 0;
  let accepted = Number(summary.accepted) || 0;
  let pending = Number(summary.pending) || 0;
  let failed = Number(summary.failed) || 0;
  let unknown = Number(summary.unknown) || 0;
  const queued = Number(summary.queued) || 0;

  if (rawRows.length > 0) {
    delivered = 0;
    accepted = 0;
    pending = 0;
    failed = 0;
    unknown = 0;

    for (const row of rawRows) {
      const at = timestamp(row.requestedAt ?? row.createdAt ?? row.at ?? row.ts);
      if (at !== null && (at < fromMs || at > now)) continue;
      const channel = String(row.channel || 'unknown').trim().toLowerCase().slice(0, 24) || 'unknown';
      const status = String(row.status || 'unknown').trim().toLowerCase();

      if (!byChannel[channel]) {
        byChannel[channel] = { total: 0, delivered: 0, accepted: 0, pending: 0, failed: 0, unknown: 0 };
      }
      byChannel[channel].total += 1;

      if (status === 'delivered') { delivered += 1; byChannel[channel].delivered += 1; }
      else if (status === 'accepted') { accepted += 1; byChannel[channel].accepted += 1; }
      else if (status === 'pending') { pending += 1; byChannel[channel].pending += 1; }
      else if (status === 'failed') { failed += 1; byChannel[channel].failed += 1; }
      else { unknown += 1; byChannel[channel].unknown += 1; }

      if (status === 'failed' || status === 'unknown') {
        const event = String(row.event || 'unknown').trim().slice(0, 60) || 'unknown';
        const reason = sanitizeReason(row.error || row.providerStatus || status);
        const key = `${channel}|${event}|${reason}`;
        const prev = failedMap.get(key) || { channel, event, reason, count: 0 };
        prev.count += 1;
        failedMap.set(key, prev);
      }
    }
  } else if (record(summary.byChannel)) {
    for (const [ch, stats] of Object.entries(summary.byChannel)) {
      if (record(stats)) byChannel[ch] = { ...stats };
    }
  }

  const totalAttempted = delivered + accepted + pending + failed + unknown;
  const failedBreakdown = Array.from(failedMap.values())
    .sort((a, b) => b.count - a.count || a.channel.localeCompare(b.channel))
    .slice(0, 25);

  return {
    ...summary,
    totalAttempted,
    delivered,
    accepted,
    pending,
    failed,
    unknown,
    queued,
    deliveryRatePct: roundPct(delivered + accepted, totalAttempted),
    failureRatePct: roundPct(failed + unknown, totalAttempted),
    byChannel,
    failedBreakdown,
  };
}

function countInRangeItems(input, fromMs, now, filterFn = null) {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.max(0, Math.floor(input));
  if (record(input)) return Math.max(0, Number(input.inRange ?? input.total ?? input.count ?? 0) || 0);
  if (!Array.isArray(input)) return 0;
  let count = 0;
  for (const item of input) {
    if (filterFn && !filterFn(item)) continue;
    if (record(item)) {
      const at = timestamp(item.createdAt ?? item.at ?? item.ts ?? item.startedAt ?? item.updatedAt);
      if (at !== null && (at < fromMs || at > now)) continue;
    }
    count += 1;
  }
  return count;
}

/**
 * Build an aggregate-only admin report from the server's current records.
 * No user identifiers, contact values, workout names or exercise-level details are returned.
 */
export function buildAdminAnalytics({
  users = [],
  readState = () => null,
  lastSyncOf = () => null,
  subscriptions = [],
  payments = [],
  plans = [],
  config = {},
  paymentGateway = null,
  notificationSummary = {},
  notifications = [],
  coachJobs = [],
  sharedItems = [],
  auditEvents = [],
  liveTrainingSessions = 0,
  storageWritable = null,
  auditLoggingEnabled = true,
  dataViewEnabled = false,
  now = Date.now(),
  days = 30,
  from: rangeFrom = null,
  to: rangeTo = null,
} = {}) {
  const resolved = resolveAdminRange({ now, days, from: rangeFrom, to: rangeTo });
  const boundedDays = resolved.days;
  const todayMs = Math.floor(now / DAY_MS) * DAY_MS;
  const fromMs = resolved.fromMs;
  const from = resolved.from;
  const to = resolved.to;
  const bucketDays = resolved.bucketDays;
  const bucketCount = Math.ceil(boundedDays / bucketDays);
  const series = Array.from({ length: bucketCount }, (_, index) => {
    const startMs = fromMs + index * bucketDays * DAY_MS;
    const endMs = Math.min(resolved.toMs, startMs + (bucketDays - 1) * DAY_MS);
    return {
      from: isoDay(startMs),
      to: isoDay(endMs),
      signups: 0,
      loggedWorkouts: 0,
      trainingProfiles: 0,
      _trainingUsers: new Set(),
    };
  });
  const indexForDay = day => {
    if (!day || day < from || day > to) return -1;
    const offset = dayDistance(day, fromMs);
    const index = Math.floor(offset / bucketDays);
    return index >= 0 && index < series.length ? index : -1;
  };

  const userRows = records(users);
  let enabledProfiles = 0;
  let disabledProfiles = 0;
  let createdInRange = 0;
  let syncedInRange = 0;
  let returningSyncedUsers = 0;
  let multiDayTrainingUsers = 0;
  let emailVerified = 0;
  let phoneVerified = 0;
  let bothContactsVerified = 0;
  let anyContactVerified = 0;
  let loggedWorkouts = 0;
  let totalStoredWorkouts = 0;
  let undatedWorkoutRecords = 0;
  let totalRoutines = 0;
  let usersWithRoutines = 0;
  const trainingUsers = new Set();

  for (const user of userRows) {
    if (user.disabled) disabledProfiles += 1;
    else enabledProfiles += 1;

    const createdAt = timestamp(user.created);
    const createdDay = createdAt === null ? null : isoDay(createdAt);
    const signupBucket = createdAt !== null && createdAt <= now ? indexForDay(createdDay) : -1;
    if (signupBucket >= 0) {
      createdInRange += 1;
      series[signupBucket].signups += 1;
    }

    const state = readState(user.id) || {};
    const lastSync = Number(lastSyncOf(user, state)) || 0;
    const isSynced = lastSync >= fromMs && lastSync <= now;
    if (isSynced) syncedInRange += 1;

    const emailOk = !!user.contacts?.email?.verifiedAt;
    const phoneOk = !!user.contacts?.phone?.verifiedAt;
    if (emailOk) emailVerified += 1;
    if (phoneOk) phoneVerified += 1;
    if (emailOk && phoneOk) bothContactsVerified += 1;
    if (emailOk || phoneOk) anyContactVerified += 1;

    const stateRoutines = records(state.routines);
    if (stateRoutines.length > 0) {
      totalRoutines += stateRoutines.length;
      usersWithRoutines += 1;
    }

    const stateWorkouts = records(state.workouts);
    totalStoredWorkouts += stateWorkouts.length;
    const distinctDays = new Set();
    for (const workout of stateWorkouts) {
      const wDay = workoutDay(workout);
      if (wDay) distinctDays.add(wDay);
      const bucket = indexForDay(wDay);
      if (bucket < 0) {
        if (!wDay) undatedWorkoutRecords += 1;
        continue;
      }
      loggedWorkouts += 1;
      trainingUsers.add(user.id);
      series[bucket].loggedWorkouts += 1;
      series[bucket]._trainingUsers.add(user.id);
    }
    if (distinctDays.size >= 2) multiDayTrainingUsers += 1;

    if (isSynced) {
      const returnedAfterSignup = createdAt === null
        || createdAt < fromMs
        || (lastSync - createdAt >= DAY_MS)
        || distinctDays.size >= 2;
      if (returnedAfterSignup) returningSyncedUsers += 1;
    }
  }

  for (const bucket of series) {
    bucket.trainingProfiles = bucket._trainingUsers.size;
    delete bucket._trainingUsers;
  }

  const rows = records(subscriptions);
  const activeRows = rows.filter(row => row.status === 'active' && Number(row.expiresAt) > now);
  const expiringBy = now + 7 * DAY_MS;
  const subscriptionSeries = series.map(({ from: bucketFrom, to: bucketTo }) => ({ from: bucketFrom, to: bucketTo, activated: 0 }));
  let subscriptionCreatedInRange = 0;

  const planMap = new Map();
  for (const plan of records(plans)) {
    const pid = String(plan.id || '');
    if (!pid) continue;
    planMap.set(pid, { planId: pid, planName: String(plan.name || pid), activeCount: 0, totalCount: 0 });
  }

  const trialUserIds = new Set();
  const nonTrialUsers = new Map(); // userId -> { total, paid, renewed }
  let expiredRows = 0;

  for (const row of rows) {
    const at = timestamp(row.createdAt ?? row.startedAt);
    if (at !== null && at >= fromMs && at <= now) {
      const bucket = indexForDay(isoDay(at));
      subscriptionCreatedInRange += 1;
      if (bucket >= 0) subscriptionSeries[bucket].activated += 1;
    }

    const isActive = row.status === 'active' && Number(row.expiresAt) > now;
    const isExpired = row.status === 'expired' || (row.status === 'active' && Number(row.expiresAt) <= now);
    if (row.status === 'expired') expiredRows += 1;

    const pid = String(row.planId || row.kind || 'unknown');
    const pName = String(row.planName || planMap.get(pid)?.planName || pid);
    if (!planMap.has(pid)) planMap.set(pid, { planId: pid, planName: pName, activeCount: 0, totalCount: 0 });
    const pEntry = planMap.get(pid);
    pEntry.totalCount += 1;
    if (isActive) pEntry.activeCount += 1;

    const uid = row.userId ? String(row.userId) : null;
    if (uid) {
      if (row.kind === 'trial') {
        trialUserIds.add(uid);
      } else {
        const entry = nonTrialUsers.get(uid) || { total: 0, activeOrPaid: false, paid: false, extended: false };
        entry.total += 1;
        if (isActive || row.paymentId || row.kind === 'paid') entry.activeOrPaid = true;
        if (row.paymentId || row.kind === 'paid') entry.paid = true;
        if (row.adminExtension) entry.extended = true;
        nonTrialUsers.set(uid, entry);
      }
    }
    void isExpired;
  }

  const totalExpiredCount = rows.filter(row => row.status === 'expired' || (row.status === 'active' && Number(row.expiresAt) <= now)).length;
  let convertedFromTrialUsers = 0;
  let paidConvertedFromTrialUsers = 0;
  for (const uid of trialUserIds) {
    const uSub = nonTrialUsers.get(uid);
    if (uSub?.activeOrPaid) convertedFromTrialUsers += 1;
    if (uSub?.paid) paidConvertedFromTrialUsers += 1;
  }
  let renewedUsers = 0;
  for (const entry of nonTrialUsers.values()) {
    if (entry.total >= 2 || entry.extended) renewedUsers += 1;
  }

  const planPopularity = Array.from(planMap.values())
    .sort((a, b) => b.activeCount - a.activeCount || b.totalCount - a.totalCount || a.planId.localeCompare(b.planId));

  const paymentsAnalytics = computePaymentsAnalytics({
    payments,
    config,
    paymentGateway,
    series,
    indexForDay,
    todayMs,
    now,
  });

  const notificationsAnalytics = computeNotificationsAnalytics({
    notificationSummary,
    notifications,
    fromMs,
    now,
  });

  const coachJobsInRange = countInRangeItems(coachJobs, fromMs, now);
  const sharedItemsCount = countInRangeItems(sharedItems, fromMs, now, item => item?.status !== 'removed');
  const auditEventsInRange = countInRangeItems(auditEvents, fromMs, now);

  const retention = {
    totalUsers: userRows.length,
    enabledUsers: enabledProfiles,
    syncedInRange,
    returningUsers: returningSyncedUsers,
    multiDayTrainingUsers,
    returningRatio: roundRatio(returningSyncedUsers, syncedInRange),
    returningPercent: roundPct(returningSyncedUsers, syncedInRange),
    syncedRatio: roundRatio(syncedInRange, enabledProfiles),
    syncedPercent: roundPct(syncedInRange, enabledProfiles),
    retentionRate: roundPct(returningSyncedUsers, enabledProfiles),
  };

  const conversions = {
    totalSignups: userRows.length,
    verifiedContactUsers: anyContactVerified,
    fullyVerifiedUsers: bothContactsVerified,
    trialUsers: trialUserIds.size,
    convertedFromTrialUsers,
    paidConvertedFromTrialUsers,
    renewedUsers,
    expiredSubscriptions: totalExpiredCount,
    signupToVerifiedContactPct: roundPct(anyContactVerified, userRows.length),
    signupToTrialPct: roundPct(trialUserIds.size, userRows.length),
    trialToActivePlanPct: roundPct(convertedFromTrialUsers, trialUserIds.size),
    trialToPaidPlanPct: roundPct(paidConvertedFromTrialUsers, trialUserIds.size),
    renewalRatePct: roundPct(renewedUsers, nonTrialUsers.size),
    expiryRatePct: roundPct(totalExpiredCount, rows.length),
  };

  const featureUsage = {
    workoutLogs: loggedWorkouts,
    totalStoredWorkouts,
    routines: totalRoutines,
    usersWithRoutines,
    coachJobs: coachJobsInRange,
    sharedItems: sharedItemsCount,
    auditEventsInRange,
  };

  return {
    generatedAt: now,
    range: { days: boundedDays, from, to, bucket: resolved.bucket },
    users: {
      totalProfiles: userRows.length,
      enabledProfiles,
      disabledProfiles,
      createdInRange,
      syncedInRange,
      series: series.map(({ from: bucketFrom, to: bucketTo, signups }) => ({ from: bucketFrom, to: bucketTo, signups })),
    },
    contacts: {
      emailVerified,
      phoneVerified,
      bothContactsVerified,
    },
    training: {
      loggedWorkouts,
      trainingProfiles: trainingUsers.size,
      undatedWorkoutRecords,
      series: series.map(({ from: bucketFrom, to: bucketTo, loggedWorkouts: count, trainingProfiles: profiles }) => ({
        from: bucketFrom, to: bucketTo, loggedWorkouts: count, trainingProfiles: profiles,
      })),
      definition: 'A workout counts when it is present in saved workout history and has a valid recorded date. This does not count abandoned live sessions.',
    },
    subscriptions: {
      active: activeRows.length,
      activeTrials: activeRows.filter(row => row.kind === 'trial').length,
      activeManualGrants: activeRows.filter(row => row.kind === 'manual').length,
      expiringWithin7Days: activeRows.filter(row => Number(row.expiresAt) <= expiringBy).length,
      createdInRange: subscriptionCreatedInRange,
      expiredRecords: expiredRows,
      series: subscriptionSeries,
    },
    payments: paymentsAnalytics,
    revenue: {
      available: paymentsAnalytics.available,
      totalRevenueMinor: paymentsAnalytics.totalRevenueMinor,
      weeklyRevenueMinor: paymentsAnalytics.weeklyRevenueMinor,
      monthlyRevenueMinor: paymentsAnalytics.monthlyRevenueMinor,
      refundedMinor: paymentsAnalytics.refundedMinor,
      netRevenueMinor: paymentsAnalytics.netRevenueMinor,
      currency: paymentsAnalytics.currency,
      paidCount: paymentsAnalytics.paidCount,
      pendingCount: paymentsAnalytics.pendingCount,
      failedCount: paymentsAnalytics.failedCount,
      refundedCount: paymentsAnalytics.refundedCount,
      failureRate: paymentsAnalytics.failureRate,
      refundRate: paymentsAnalytics.refundRate,
      revenueSeries: paymentsAnalytics.revenueSeries,
      reason: paymentsAnalytics.reason,
    },
    notifications: notificationsAnalytics,
    operations: {
      liveTrainingSessions: Math.max(0, Number(liveTrainingSessions) || 0),
      storageWritable: typeof storageWritable === 'boolean' ? storageWritable : null,
      auditLoggingEnabled: !!auditLoggingEnabled,
      adminDataViewEnabled: !!dataViewEnabled,
      serverBackupManaged: false,
    },
    analytics: {
      retention,
      conversions,
      planPopularity,
      notifications: notificationsAnalytics,
      payments: paymentsAnalytics,
      featureUsage,
    },
  };
}

export { workoutDay };
