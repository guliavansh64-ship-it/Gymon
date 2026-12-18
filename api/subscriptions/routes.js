const safeString = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  s = s.replace(/\r?\n/g, ' ');
  // Guard spreadsheet imports against formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function gatewayPublicStatus(subscriptions) {
  const gw = subscriptions.config?.().paymentGateway;
  if (!gw || !gw.provider) {
    return {
      enabled: false,
      provider: null,
      mode: 'test',
      publicKey: '',
      hasWebhookSecret: false,
      hasApiKey: false,
      reason: 'No GymOn payment gateway has been selected or configured.',
    };
  }
  return {
    enabled: gw.enabled !== false,
    hostedCheckoutEnabled: gw.hostedCheckoutEnabled !== false,
    ...(gw.hostedCheckoutReason ? { hostedCheckoutReason: gw.hostedCheckoutReason } : {}),
    provider: gw.provider,
    mode: gw.mode || 'test',
    publicKey: gw.publicKey || '',
    ...(gw.baseUrl ? { baseUrl: gw.baseUrl } : {}),
    ...(gw.baseUrls ? { baseUrls: { ...gw.baseUrls } } : {}),
    hasWebhookSecret: !!gw.hasWebhookSecret,
    hasApiKey: !!gw.hasApiKey,
    reason: gw.enabled !== false ? (gw.reason || null) : 'Selected GymOn payment gateway is disabled.',
  };
}

function resolveRequestOrigin(req, fallbackOrigin = '') {
  const raw = safeString(req?.headers?.origin, 300) || safeString(fallbackOrigin, 300);
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.origin : '';
  } catch {
    return '';
  }
}

function paymentFiltersFrom(req) {
  const q = new URL(req.url, 'http://x').searchParams;
  return {
    status: safeString(q.get('status'), 30),
    q: safeString(q.get('q'), 100),
    from: safeString(q.get('from'), 40) || null,
    to: safeString(q.get('to'), 40) || null,
    method: safeString(q.get('method'), 40),
  };
}

export function subscriptionRoutes({ json, readBody, readSession, requireAdmin, subscriptions, audit = () => {}, origin = '' }) {
  const userGuard = fn => async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    try { await fn(req, res, user); }
    catch (error) {
      if (error?.status) return json(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      throw error;
    }
  };
  const adminGuard = (permission, fn) => async (req, res) => {
    const admin = requireAdmin(req, res, permission);
    if (!admin) return;
    try { await fn(req, res, admin); }
    catch (error) {
      if (error?.status) return json(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      throw error;
    }
  };

  const userNameMap = () => {
    const list = typeof subscriptions.users === 'function' ? subscriptions.users() : [];
    return new Map((Array.isArray(list) ? list : []).map(u => [u.id, u.name || '']));
  };

  const listPaymentsView = (req) => {
    const filters = paymentFiltersFrom(req);
    const names = userNameMap();
    const payments = subscriptions.listPayments(filters).map(row => ({
      ...row,
      userName: names.get(row.userId) || '(deleted user)',
    }));
    const reconciliation = subscriptions.paymentReconciliation({ from: filters.from, to: filters.to });
    const gw = gatewayPublicStatus(subscriptions);
    return { payments, reconciliation, gateway: gw, paymentGateway: gw };
  };

  return {
    'GET /api/subscription': userGuard(async (_req, res, user) => json(res, 200, subscriptions.summary(user.id))),
    'POST /api/subscription/trial': userGuard(async (req, res, user) => {
      const row = subscriptions.activateTrial(user.id);
      audit(req, 'subscription.trial.activated', { user, msg: row.id });
      json(res, 200, { subscription: row, ...subscriptions.summary(user.id) });
    }),
    'POST /api/subscription/activate': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const row = subscriptions.activateFreePlan(user.id, safeString(body.planId, 40));
      audit(req, 'subscription.activated', { user, msg: `${row.planId}:${row.id}` });
      json(res, 200, { subscription: row, ...subscriptions.summary(user.id) });
    }),
    'POST /api/subscription/cancel': userGuard(async (req, res, user) => {
      const row = subscriptions.cancelByUser(user.id);
      audit(req, 'subscription.cancelled', { user, msg: row.id });
      json(res, 200, { ok: true, subscription: row, ...subscriptions.summary(user.id) });
    }),
    'POST /api/subscription/checkout': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = await subscriptions.startCheckout(user.id, safeString(body.planId, 40), {
        gateway: safeString(body.gateway, 24),
        origin: resolveRequestOrigin(req, origin),
        redirectUrl: safeString(body.redirectUrl, 500),
        useEmbedded: body.useEmbedded === true,
      });
      audit(req, 'subscription.checkout', { user, msg: `${result.payment.planId}:${result.payment.id}` });
      json(res, 200, {
        ok: true,
        payment: result.payment,
        transaction: result.payment,
        paymentUrl: result.paymentUrl || null,
        orderId: result.orderId || null,
        gateway: gatewayPublicStatus(subscriptions),
      });
    }),
    'POST /api/subscription/checkout/verify': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = await subscriptions.verifyCheckout({
        userId: user.id,
        paymentId: safeString(body.paymentId, 100),
        orderId: safeString(body.orderId, 160),
      });
      if (result.paid && !result.duplicate) {
        audit(req, 'subscription.checkout.verified', { user, msg: `${result.payment?.planId}:${result.payment?.id}` });
      }
      json(res, 200, {
        ...result,
        ...subscriptions.summary(user.id),
      });
    }),
    'POST /api/subscription/webhook/{provider}': async (req, res) => {
      const provider = safeString(req.provider, 32).toLowerCase();
      try {
        const body = await readBody(req);
        const rawBody = typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)
          ? req.rawBody
          : JSON.stringify(body);
        const hdrs = req.headers || {};
        const signature = provider === 'stripe'
          ? (hdrs['stripe-signature'] || hdrs['x-webhook-signature'] || '')
          : provider === 'razorpay'
            ? (hdrs['x-razorpay-signature'] || hdrs['x-webhook-signature'] || '')
            : (hdrs['x-webhook-signature'] || hdrs['stripe-signature'] || hdrs['x-razorpay-signature'] || '');
        // ZetPay's published integration reference does not define webhooks. Treat callbacks
        // only as a hint to query order-status server-to-server; never trust callback fields.
        if (provider === 'zetpay') {
          const orderId = safeString(body?.zp_order || body?.order_id || body?.data?.order_id || body?.orderId || '', 160);
          const paymentId = safeString(body?.paymentId || body?.metadata?.paymentId || '', 100);
          const verified = await subscriptions.verifyCheckout({ paymentId: paymentId || orderId, orderId, allowAnyUser: true });
          if (verified.paid && !verified.duplicate) {
            audit(req, 'subscription.webhook', {
              uid: verified.payment?.userId,
              msg: `zetpay:paid:${verified.payment?.id || ''}`,
            });
          }
          return json(res, 200, { handled: true, ...verified });
        }
        const result = subscriptions.verifyWebhook({ provider, rawBody, signature, payload: body });
        if (result.handled && !result.duplicate) {
          audit(req, 'subscription.webhook', {
            uid: result.payment?.userId,
            msg: `${provider}:${result.payment?.status || 'handled'}:${result.payment?.id || ''}`,
          });
        }
        json(res, 200, result);
      } catch (error) {
        if (error?.status) {
          return json(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
        }
        throw error;
      }
    },

    'GET /api/admin/subscriptions': adminGuard('subscriptions.read', async (_req, res) => {
      subscriptions.reconcileExpired();
      const snapshot = subscriptions.adminSnapshot();
      json(res, 200, {
        ...snapshot,
        paymentGateway: gatewayPublicStatus(subscriptions),
      });
    }),
    'PUT /api/admin/subscriptions/config': adminGuard('subscriptions.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const saved = subscriptions.setConfig(body);
      audit(req, 'admin.subscription.config', { user: admin, msg: `trial:${saved.config.trialEnabled ? saved.config.trialDays : 'off'}d;plans:${saved.plans.length}` });
      json(res, 200, saved);
    }),
    'DELETE /api/admin/subscriptions/plan': adminGuard('subscriptions.manage', async (req, res, admin) => {
      const url = new URL(req.url, 'http://x');
      let planId = safeString(url.searchParams.get('planId') || url.searchParams.get('id'), 40);
      if (!planId) {
        const body = await readBody(req);
        planId = safeString(body.planId || body.id, 40);
      }
      const result = subscriptions.deletePlan(planId);
      audit(req, 'admin.subscription.plan.delete', { user: admin, msg: result.planId });
      json(res, 200, result);
    }),
    'POST /api/admin/subscriptions/grant': adminGuard('subscriptions.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const row = subscriptions.grantManual({
        userId: safeString(body.userId, 80), planId: safeString(body.planId, 40),
        days: Number.isInteger(body.days) ? body.days : 0, reason: safeString(body.reason, 240), adminId: admin.id,
      });
      audit(req, 'admin.subscription.manual-grant', { user: admin, uid: row.userId, name: row.planName, msg: row.adminReason || row.id });
      json(res, 200, { subscription: row });
    }),
    'POST /api/admin/subscriptions/extend': adminGuard('subscriptions.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const row = subscriptions.extend({
        subscriptionId: safeString(body.subscriptionId, 100), days: Number(body.days),
        reason: safeString(body.reason, 240), adminId: admin.id,
      });
      audit(req, 'admin.subscription.extended', { user: admin, uid: row.userId, name: row.planName, msg: `${body.days} days · ${row.adminExtension.reason || row.id}` });
      json(res, 200, { subscription: row });
    }),
    'POST /api/admin/subscriptions/cancel': adminGuard('subscriptions.manage', async (req, res, admin) => {
      const body = await readBody(req);
      const row = subscriptions.cancel({
        subscriptionId: safeString(body.subscriptionId, 100),
        reason: safeString(body.reason, 240), adminId: admin.id,
      });
      audit(req, 'admin.subscription.cancelled', { user: admin, uid: row.userId, name: row.planName, msg: row.adminCancellation.reason || row.id });
      json(res, 200, { subscription: row });
    }),
    'GET /api/admin/subscriptions/payments': adminGuard('payments.read', async (req, res) => {
      json(res, 200, listPaymentsView(req));
    }),
    'GET /api/admin/payments': adminGuard('payments.read', async (req, res) => {
      json(res, 200, listPaymentsView(req));
    }),
    'GET /api/admin/payments/export': adminGuard('payments.read', async (req, res, admin) => {
      const { payments } = listPaymentsView(req);
      const header = ['id', 'userId', 'userName', 'planId', 'planName', 'amountMinor', 'currency', 'method', 'gateway', 'gatewayRef', 'reference', 'status', 'refundStatus', 'refundedMinor', 'createdAt', 'paidAt', 'refundedAt', 'reason'];
      const lines = [header.join(',')];
      for (const p of payments) {
        lines.push([
          p.id, p.userId, p.userName, p.planId, p.planName, p.amountMinor, p.currency || '',
          p.method || '', p.gateway || '', p.gatewayRef || '', p.reference || '', p.status || '',
          p.refundStatus || 'none', p.refundedMinor ?? 0,
          p.createdAt ? new Date(p.createdAt).toISOString() : '',
          p.paidAt ? new Date(p.paidAt).toISOString() : '',
          p.refundedAt ? new Date(p.refundedAt).toISOString() : '',
          p.reason || p.refundReason || '',
        ].map(csvCell).join(','));
      }
      const csv = lines.join('\n') + '\n';
      audit(req, 'admin.payments.export', { user: admin, msg: `rows:${payments.length}` });
      if (typeof res.writeHead === 'function') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="gymon-payments.csv"',
          'Cache-Control': 'no-store',
        });
        res.end(csv);
      } else {
        json(res, 200, { csv });
      }
    }),
    'POST /api/admin/payments/record': adminGuard('payments.refund', async (req, res, admin) => {
      const body = await readBody(req);
      const result = subscriptions.recordManualPayment({
        userId: safeString(body.userId, 80),
        planId: safeString(body.planId, 40),
        amountMinor: body.amountMinor,
        currency: safeString(body.currency, 8),
        method: safeString(body.method || 'manual', 40),
        reference: safeString(body.reference, 120),
        adminId: admin.id,
        reason: safeString(body.reason, 240),
      });
      audit(req, 'admin.payment.record', { user: admin, uid: result.payment.userId, msg: `${result.payment.id}:${result.payment.amountMinor} ${result.payment.currency}` });
      json(res, 200, { ...result, reconciliation: subscriptions.paymentReconciliation() });
    }),
    'POST /api/admin/payments/refund': adminGuard('payments.refund', async (req, res, admin) => {
      const body = await readBody(req);
      const payment = subscriptions.refundPayment({
        paymentId: safeString(body.paymentId || body.id, 100),
        amountMinor: body.amountMinor,
        reason: safeString(body.reason, 240),
        adminId: admin.id,
      });
      audit(req, 'admin.payment.refund', { user: admin, uid: payment.userId, msg: `${payment.id}:${payment.refundStatus}` });
      json(res, 200, { payment, reconciliation: subscriptions.paymentReconciliation() });
    }),
    'POST /api/admin/payments/verify': adminGuard('payments.refund', async (req, res, admin) => {
      const body = await readBody(req);
      const result = await subscriptions.verifyCheckout({
        paymentId: safeString(body.paymentId || body.id, 100),
        orderId: safeString(body.orderId, 160),
        allowAnyUser: true,
      });
      audit(req, 'admin.payment.verify', {
        user: admin,
        uid: result.payment?.userId,
        msg: `${result.payment?.id}:${result.status}`,
      });
      json(res, 200, { ...result, reconciliation: subscriptions.paymentReconciliation() });
    }),
  };
}
