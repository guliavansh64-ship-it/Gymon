import { ContactVerificationService } from './contacts.js';

export function contactRoutes({ json, readBody, readSession, contactService, inApp = null, audit = () => {} }) {
  const resolveInApp = () => (typeof inApp === 'function' ? inApp() : inApp);
  const userGuard = fn => async (req, res) => {
    const user = readSession(req);
    if (!user) return json(res, 401, { error: 'not signed in' });
    try { await fn(req, res, user); }
    catch (error) {
      if (error?.status) return json(res, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      throw error;
    }
  };
  return {
    'GET /api/account/contacts': userGuard(async (_req, res, user) => json(res, 200, contactService.view(user))),
    'PUT /api/account/contacts': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const view = contactService.saveContacts(user, { email: body.email, phone: body.phone });
      audit(req, 'contact.saved', { user });
      json(res, 200, { ok: true, ...view });
    }),
    'POST /api/account/contacts/email/start': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = await contactService.begin(user, 'email', body.email);
      audit(req, 'contact.email.challenge', { user });
      json(res, 200, result);
    }),
    'POST /api/account/contacts/phone/start': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = await contactService.begin(user, 'phone', body.phone);
      audit(req, 'contact.phone.challenge', { user });
      json(res, 200, result);
    }),
    'POST /api/account/contacts/email/verify': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = contactService.verify(user, 'email', body.code);
      audit(req, 'contact.email.verified', { user });
      json(res, 200, { ...result, ...contactService.view(user) });
    }),
    'POST /api/account/contacts/phone/verify': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      const result = contactService.verify(user, 'phone', body.code);
      audit(req, 'contact.phone.verified', { user });
      json(res, 200, { ...result, ...contactService.view(user) });
    }),
    'PUT /api/account/notification-preferences': userGuard(async (req, res, user) => {
      const body = await readBody(req);
      json(res, 200, contactService.updatePreferences(user, body));
    }),
    'GET /api/account/notifications': userGuard(async (req, res, user) => {
      const store = resolveInApp();
      if (!store) return json(res, 200, { notifications: [], unreadCount: 0 });
      const q = new URL(req.url, 'http://x').searchParams;
      const includeRead = q.get('includeRead') !== '0' && q.get('unread') !== '1';
      const limit = Number(q.get('limit')) || 100;
      const notifications = store.listForUser(user.id, { includeRead, limit });
      const unreadCount = store.unreadCount(user.id);
      json(res, 200, { notifications, unreadCount });
    }),
    'POST /api/account/notifications/read': userGuard(async (req, res, user) => {
      const store = resolveInApp();
      if (!store) return json(res, 200, { updated: 0, readAt: null, unreadCount: 0 });
      const body = await readBody(req);
      const ids = body.all === true ? 'all' : (body.ids !== undefined ? body.ids : (body.id !== undefined ? body.id : 'all'));
      const result = store.markRead(user.id, ids);
      const unreadCount = store.unreadCount(user.id);
      json(res, 200, { ...result, unreadCount });
    }),
  };
}

export { ContactVerificationService };
