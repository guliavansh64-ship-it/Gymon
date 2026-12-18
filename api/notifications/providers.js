import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { ProviderError, providerMessage } from './errors.js';

export const SMS_BASE_URL = 'https://api.smsgatewayoffical.online';
export const SENDDESK_BASE_URL = 'https://senddesk.toolsnetwork.online/api';
export const INDIAMAIL_DOCS_URL = 'https://indiamail.toolsnetwork.online/?i=1#developers';
const REQUEST_TIMEOUT_MS = 12000;

const string = (value, max = 5000) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function normalizePhone(value) {
  const raw = string(value, 80);
  if (!raw) return null;
  const compact = raw.replace(/[\s().-]/g, '');
  if (/^\d{10}$/.test(compact)) return compact; // SMS Gateway documents bare 10-digit numbers too.
  if (!/^\+?\d{11,15}$/.test(compact)) return null;
  return compact.startsWith('+') ? compact : '+' + compact;
}

export function phoneDigits(value) {
  const normalized = normalizePhone(value);
  return normalized ? normalized.replace(/^\+/, '') : null;
}

function retryAfterMs(response) {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw.trim())) return Math.min(3600000, Math.ceil(Number(raw) * 1000));
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, Math.min(3600000, date - Date.now())) : 0;
}

async function requestJson(fetchImpl, provider, url, { method = 'GET', apiKey, body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new ProviderError('Provider API key is not configured.', { status: 409, code: 'missing-key' });
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        'X-API-Key': apiKey,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
      redirect: 'error',
    });
    let raw = '';
    try { raw = (await response.text()).slice(0, 16384); }
    catch {
      throw new ProviderError('Provider response could not be read.', { status: 502, code: 'invalid-response', outcomeUnknown: method !== 'GET' });
    }
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { /* preserve only the status; provider bodies are untrusted */ }
    }
    if (!response.ok) {
      const status = response.status;
      const transient = status === 429 || (provider === 'sms' && status === 503);
      throw new ProviderError(providerMessage(provider, status), {
        status,
        code: status === 400 ? 'invalid-parameters'
          : status === 401 ? 'invalid-api-key'
            : status === 402 ? 'insufficient-balance'
              : status === 429 ? 'rate-limited'
                : status === 503 && provider === 'sms' ? 'device-offline'
                  : 'provider-error',
        retryAfterMs: transient ? (retryAfterMs(response) || (status === 429 ? 30000 : status === 503 ? 60000 : 0)) : 0,
      });
    }
    if (!data || typeof data !== 'object') {
      throw new ProviderError('Provider returned an invalid JSON response.', {
        status: 502, code: 'invalid-response', outcomeUnknown: method !== 'GET',
      });
    }
    return data;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    const timedOut = controller.signal.aborted || error?.name === 'AbortError';
    throw new ProviderError(timedOut ? 'Provider did not answer before the timeout.' : 'Provider could not be reached.', {
      status: 503,
      code: timedOut ? 'timeout' : 'network',
      outcomeUnknown: method !== 'GET',
    });
  } finally {
    clearTimeout(timeout);
  }
}

function requireSessionId(value) {
  const id = string(value, 60) || 'default';
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new ProviderError('Invalid SendDesk session ID.', { status: 400, code: 'invalid-session' });
  return id;
}

function smsPriority(value) {
  const v = String(value || 'NORMAL').toUpperCase();
  return ['HIGH', 'NORMAL', 'LOW'].includes(v) ? v : null;
}

function smsSlot(value) {
  return value === 0 || value === 1 ? value : null;
}

export class SmsGatewayService {
  constructor({ apiKey, fetchImpl = globalThis.fetch, baseUrl = SMS_BASE_URL } = {}) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async sendSms({ phoneNumber, message, simSlot = 0, priority = 'NORMAL' }) {
    const phone = normalizePhone(phoneNumber);
    const text = string(message, 5000);
    const slot = smsSlot(simSlot);
    const level = smsPriority(priority);
    if (!phone || !text || slot === null || !level) {
      throw new ProviderError('A valid phone number, message, SIM slot and priority are required.', { status: 400, code: 'invalid-parameters' });
    }
    const data = await requestJson(this.fetch, 'sms', this.baseUrl + '/api/send-sms', {
      method: 'POST', apiKey: this.apiKey,
      body: { phoneNumber: phone, message: text, simSlot: slot, priority: level },
    });
    const receipt = String(data.deliveryReceipt || '').toUpperCase();
    return {
      requestId: string(data.requestId, 120) || null,
      status: receipt === 'DELIVERED' ? 'delivered' : 'accepted',
      providerStatus: string(data.status, 40) || null,
      deliveryReceipt: receipt || null,
      recipient: string(data.recipient, 80) || phone,
      simSlot: Number.isInteger(data.simSlot) ? data.simSlot : slot,
      smsParts: Number.isInteger(data.smsParts) ? Math.max(0, data.smsParts) : null,
      simCarrier: string(data.simCarrier, 80) || null,
      latencyMs: Number.isFinite(data.latencyMs) ? Math.max(0, data.latencyMs) : null,
      timestamp: Number.isFinite(data.timestamp) ? data.timestamp : null,
    };
  }

  async getStatus(requestId) {
    const id = string(requestId, 120);
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new ProviderError('Invalid SMS request ID.', { status: 400, code: 'invalid-id' });
    const data = await requestJson(this.fetch, 'sms', `${this.baseUrl}/api/status/${encodeURIComponent(id)}`, { apiKey: this.apiKey });
    const state = string(data.status, 40).toUpperCase();
    return {
      requestId: string(data.requestId, 120) || id,
      status: state === 'DELIVERED' ? 'delivered' : state === 'FAILED' ? 'failed' : 'pending',
      providerStatus: state || null,
      deliveredAt: Number.isFinite(data.deliveredAt) ? data.deliveredAt : null,
      carrierACK: string(data.carrierACK, 80) || null,
      signalRssiDbm: Number.isFinite(data.signalRssiDbm) ? data.signalRssiDbm : null,
    };
  }

  async getBalance() {
    const data = await requestJson(this.fetch, 'sms', this.baseUrl + '/api/balance', { apiKey: this.apiKey });
    return {
      status: string(data.status, 40) || null,
      smsBalance: string(data.smsBalance, 60) || null,
      dailyLimit: Number.isFinite(data.dailyLimit) ? Math.max(0, data.dailyLimit) : null,
      sentToday: Number.isFinite(data.sentToday) ? Math.max(0, data.sentToday) : null,
      deviceOnline: typeof data.deviceOnline === 'boolean' ? data.deviceOnline : null,
      batteryPercent: Number.isFinite(data.batteryPercent) ? Math.max(0, Math.min(100, data.batteryPercent)) : null,
      activeSimSlots: Number.isInteger(data.activeSimSlots) ? Math.max(0, data.activeSimSlots) : null,
    };
  }
}

export class SendDeskWhatsAppService {
  constructor({ apiKey, sessionId = 'default', fetchImpl = globalThis.fetch, baseUrl = SENDDESK_BASE_URL } = {}) {
    this.apiKey = apiKey;
    this.sessionId = requireSessionId(sessionId);
    this.fetch = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async listSessions() {
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/sessions', { apiKey: this.apiKey });
    const rows = Array.isArray(data) ? data : Array.isArray(data.sessions) ? data.sessions : [];
    return rows.slice(0, 100).map(row => ({
      sessionId: string(row?.sessionId, 60), status: string(row?.status, 40),
      phone: string(row?.me?.id || row?.phone, 80) || null,
      pushName: string(row?.me?.pushName, 80) || null,
      engine: string(row?.engine, 40) || null,
      uptime: Number.isFinite(row?.uptime) ? Math.max(0, row.uptime) : null,
    }));
  }

  async startSession(sessionId = this.sessionId) {
    const id = requireSessionId(sessionId);
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/sessions/start', {
      method: 'POST', apiKey: this.apiKey, body: { sessionId: id, scanQrInTerminal: false },
    });
    return { success: data.success === true, sessionId: id, status: string(data.status, 40) || null, message: string(data.message, 180) || null };
  }

  async getQr(sessionId = this.sessionId) {
    const id = requireSessionId(sessionId);
    const data = await requestJson(this.fetch, 'whatsapp', `${this.baseUrl}/sessions/${encodeURIComponent(id)}/qr`, { apiKey: this.apiKey });
    const qr = string(data.qr, 4096);
    if (!qr) throw new ProviderError('SendDesk has not returned a pairing QR code yet.', { status: 409, code: 'qr-not-ready' });
    return { sessionId: id, qr, format: string(data.format, 20) || 'raw' };
  }

  async sessionStatus(sessionId = this.sessionId) {
    const id = requireSessionId(sessionId);
    const data = await requestJson(this.fetch, 'whatsapp', `${this.baseUrl}/sessions/${encodeURIComponent(id)}/status`, { apiKey: this.apiKey });
    return {
      sessionId: string(data.sessionId, 60) || id,
      status: string(data.status, 40) || 'UNKNOWN',
      connected: typeof data.connected === 'boolean' ? data.connected : String(data.status || '').toUpperCase() === 'WORKING',
      phone: string(data.phone, 80) || null,
    };
  }

  async stopSession(sessionId = this.sessionId) {
    const id = requireSessionId(sessionId);
    const data = await requestJson(this.fetch, 'whatsapp', `${this.baseUrl}/sessions/${encodeURIComponent(id)}/stop`, {
      method: 'POST', apiKey: this.apiKey, body: {},
    });
    return { success: data.success === true, sessionId: id, status: string(data.status, 40) || 'STOPPED' };
  }

  async checkNumber(number, sessionId = this.sessionId) {
    const digits = phoneDigits(number);
    if (!digits || digits.length < 11) throw new ProviderError('Enter an international phone number with its country code.', { status: 400, code: 'invalid-phone' });
    const id = requireSessionId(sessionId);
    const data = await requestJson(this.fetch, 'whatsapp', `${this.baseUrl}/sessions/${encodeURIComponent(id)}/contacts/check/${encodeURIComponent(digits)}`, { apiKey: this.apiKey });
    return { number: string(data.number, 30) || digits, isRegistered: data.isRegistered === true, jid: string(data.jid, 100) || null };
  }

  async sendText({ phoneNumber, chatId, text, sessionId = this.sessionId }) {
    const digits = phoneDigits(phoneNumber || chatId?.replace(/@c\.us$/i, ''));
    const content = string(text, 4096);
    const id = requireSessionId(sessionId);
    if (!digits || digits.length < 11 || !content) throw new ProviderError('An international recipient and message are required.', { status: 400, code: 'invalid-parameters' });
    const url = new URL(this.baseUrl + '/message/send-text');
    url.searchParams.set('sessionId', id);
    const data = await requestJson(this.fetch, 'whatsapp', url.toString(), {
      method: 'POST', apiKey: this.apiKey, body: { chatId: `${digits}@c.us`, text: content },
    });
    const providerStatus = string(data.status, 40).toUpperCase();
    return {
      messageId: string(data.id, 160) || null,
      status: providerStatus === 'PENDING' ? 'pending' : providerStatus === 'DELIVERED' ? 'delivered' : 'accepted',
      providerStatus: providerStatus || null,
      timestamp: Number.isFinite(data.timestamp) ? data.timestamp : null,
    };
  }

  async sendMedia({ phoneNumber, chatId, url, filename, caption }) {
    const digits = phoneDigits(phoneNumber || chatId?.replace(/@c\.us$/i, ''));
    let mediaUrl;
    try { mediaUrl = new URL(String(url || '')); } catch { mediaUrl = null; }
    if (!digits || digits.length < 11 || !mediaUrl || mediaUrl.protocol !== 'https:') {
      throw new ProviderError('A valid recipient and HTTPS media URL are required.', { status: 400, code: 'invalid-parameters' });
    }
    const body = { chatId: `${digits}@c.us`, url: mediaUrl.toString() };
    if (filename) body.filename = string(filename, 120);
    if (caption) body.caption = string(caption, 1000);
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/message/send-media', {
      method: 'POST', apiKey: this.apiKey, body,
    });
    return { messageId: string(data.id, 160) || null, status: 'accepted', providerStatus: null, timestamp: Number.isFinite(data.timestamp) ? data.timestamp : null };
  }

  async sendPoll({ phoneNumber, chatId, pollName, pollOptions }) {
    const digits = phoneDigits(phoneNumber || chatId?.replace(/@c\.us$/i, ''));
    const title = string(pollName, 256);
    const choices = Array.isArray(pollOptions) ? pollOptions.map(v => string(v, 100)).filter(Boolean).slice(0, 12) : [];
    if (!digits || digits.length < 11 || !title || choices.length < 2) throw new ProviderError('An international recipient and a poll with 2–12 options are required.', { status: 400, code: 'invalid-parameters' });
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/message/send-poll', {
      method: 'POST', apiKey: this.apiKey, body: { chatId: `${digits}@c.us`, pollName: title, pollOptions: choices },
    });
    return { messageId: string(data.id, 160) || null, status: 'accepted', providerStatus: null, timestamp: Number.isFinite(data.timestamp) ? data.timestamp : null };
  }

  async walletBalance() {
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/wallet/balance', { apiKey: this.apiKey });
    return {
      balance: Number.isFinite(data.balance) ? data.balance : null,
      currency: string(data.currency, 8) || 'INR',
      lowBalance: typeof data.lowBalance === 'boolean' ? data.lowBalance : null,
    };
  }

  async walletPricing() {
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/wallet/pricing', { apiKey: this.apiKey });
    return {
      currency: string(data.currency, 8) || 'INR',
      rate: string(data.rate, 100) || null,
      costPerMessage: Number.isFinite(data.costPerMessage) ? data.costPerMessage : null,
      minimumRecharge: Number.isFinite(data.minimumRecharge) ? data.minimumRecharge : null,
      lowBalanceThreshold: Number.isFinite(data.lowBalanceThreshold) ? data.lowBalanceThreshold : null,
    };
  }

  async createWalletOrder({ amount, customerMobile } = {}) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 100 || value > 1000000) throw new ProviderError('Wallet recharge must be at least ₹100.', { status: 400, code: 'invalid-amount' });
    const mobile = customerMobile ? phoneDigits(customerMobile) : null;
    if (customerMobile && !mobile) throw new ProviderError('Enter a valid customer mobile number.', { status: 400, code: 'invalid-phone' });
    const body = { amount: value, ...(mobile ? { customer_mobile: mobile.slice(-10) } : {}) };
    const data = await requestJson(this.fetch, 'whatsapp', this.baseUrl + '/wallet/create-order', { method: 'POST', apiKey: this.apiKey, body });
    let paymentUrl = null;
    try {
      const url = new URL(String(data.paymentUrl || ''));
      if (url.protocol === 'https:' && url.hostname === 'app.zetpay.online') paymentUrl = url.toString();
    } catch { /* never return an unverified provider redirect */ }
    return { orderId: string(data.orderId, 120) || null, amount: Number.isFinite(data.amount) ? data.amount : value, mode: string(data.mode, 20) || null, paymentUrl };
  }

  async verifyWalletOrder(orderId) {
    const id = string(orderId, 120);
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new ProviderError('Invalid wallet order ID.', { status: 400, code: 'invalid-order' });
    const data = await requestJson(this.fetch, 'whatsapp', `${this.baseUrl}/wallet/verify-order/${encodeURIComponent(id)}`, {
      method: 'POST', apiKey: this.apiKey, body: {},
    });
    return {
      orderId: id,
      status: string(data.status, 40).toLowerCase() || 'unknown',
      balance: Number.isFinite(data.balance) ? data.balance : null,
      message: string(data.message, 180) || null,
    };
  }
}

// IndiaMail is unreachable from this instance, re-checked on 2026-12-13: the host presents a
// certificate whose subject does not match `indiamail.toolsnetwork.online` (TLS verification
// fails), an unverified handshake ends with an unexpected EOF, and plain HTTP returns an empty
// reply. The documented page therefore cannot be read, and no indexed copy exists. This adapter
// intentionally has no guessed URL, auth header, endpoint or body: transactional email remains
// disabled until the provider contract can be read over a working, verifiable connection.
export class IndiaMailEmailService {
  constructor() { this.available = false; }
  async send() {
    throw new ProviderError('IndiaMail API documentation could not be verified; email sending is disabled.', {
      status: 503, code: 'documentation-unavailable',
    });
  }
  async testConnection() { return { ok: false, code: 'documentation-unavailable' }; }
}

const cleanHeader = (value, max = 200) => String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const validEmail = value => /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/.test(String(value || '').trim());

function createSmtpReader(initialSocket, timeoutMs) {
  let socket = initialSocket;
  let buffer = '';
  let closed = false;
  let pending = null;
  let timer = null;

  const armTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const wait = pending;
      pending = null;
      if (wait) wait.reject(new ProviderError('SMTP server timed out.', { status: 503, code: 'timeout' }));
      try { socket.destroy(); } catch {}
    }, timeoutMs);
    timer.unref?.();
  };

  const tryResolve = () => {
    if (!pending) return;
    const lines = buffer.split(/\r?\n/);
    if (lines.length < 2) return;
    // Last element after split is partial (or empty after trailing CRLF); scan complete lines.
    const completeCount = lines.length - 1;
    let code = null;
    const collected = [];
    for (let i = 0; i < completeCount; i++) {
      const line = lines[i];
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) continue;
      code = Number(match[1]);
      collected.push(match[3]);
      if (match[2] === ' ') {
        buffer = lines.slice(i + 1).join('\r\n');
        const wait = pending;
        pending = null;
        clearTimeout(timer);
        wait.resolve({ code, lines: collected, raw: collected.join('\n') });
        return;
      }
    }
  };

  const onData = chunk => { buffer += chunk.toString('utf8'); tryResolve(); };
  const onError = () => {
    closed = true;
    clearTimeout(timer);
    const wait = pending; pending = null;
    if (wait) wait.reject(new ProviderError('SMTP connection error.', { status: 503, code: 'network' }));
  };
  const onClose = () => {
    closed = true;
    clearTimeout(timer);
    const wait = pending; pending = null;
    if (wait) wait.reject(new ProviderError('SMTP server closed the connection unexpectedly.', { status: 503, code: 'network' }));
  };

  const attach = sock => {
    socket = sock;
    buffer = '';
    closed = false;
    sock.on('data', onData);
    sock.on('error', onError);
    sock.on('close', onClose);
  };

  const detach = () => {
    clearTimeout(timer);
    socket.removeListener('data', onData);
    socket.removeListener('error', onError);
    socket.removeListener('close', onClose);
  };

  attach(initialSocket);

  const readReply = () => {
    if (closed) return Promise.reject(new ProviderError('SMTP connection is closed.', { status: 503, code: 'network' }));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      armTimeout();
      tryResolve();
    });
  };

  const command = async (line, expectCodes = [250]) => {
    if (closed) throw new ProviderError('SMTP connection is closed.', { status: 503, code: 'network' });
    await new Promise((resolve, reject) => {
      socket.write(line + '\r\n', err => (err ? reject(new ProviderError('Failed writing to SMTP server.', { status: 503, code: 'network' })) : resolve()));
    });
    const reply = await readReply();
    if (!expectCodes.includes(reply.code)) {
      if (reply.code === 535 || reply.code === 534 || reply.code === 530) {
        throw new ProviderError('SMTP authentication failed.', { status: 401, code: 'invalid-smtp-credentials' });
      }
      const transient = reply.code >= 400 && reply.code < 500;
      throw new ProviderError(`SMTP server rejected request (${reply.code}).`, {
        status: transient ? 503 : 502,
        code: transient ? 'smtp-transient' : 'provider-error',
        retryAfterMs: transient ? 30000 : 0,
      });
    }
    return reply;
  };

  const upgradeTls = (host) => new Promise((resolve, reject) => {
    const oldSock = socket;
    detach();
    const secureSock = tls.connect({ socket: oldSock, servername: host });
    const onErr = () => {
      secureSock.removeListener('secureConnect', onReady);
      reject(new ProviderError('SMTP STARTTLS negotiation failed.', { status: 503, code: 'network' }));
    };
    const onReady = () => {
      secureSock.removeListener('error', onErr);
      attach(secureSock);
      resolve(secureSock);
    };
    secureSock.once('error', onErr);
    secureSock.once('secureConnect', onReady);
  });

  const close = () => {
    clearTimeout(timer);
    detach();
    try { socket.end(); } catch {}
    try { socket.destroy(); } catch {}
  };

  return { readReply, command, upgradeTls, close, get socket() { return socket; } };
}

export class SmtpEmailService {
  constructor({ host = '', port = 587, secure = false, username = '', password = '', senderName = 'GymOn', senderEmail = '', timeoutMs = REQUEST_TIMEOUT_MS, transportImpl = null } = {}) {
    this.host = cleanHeader(host, 255);
    this.port = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : 587;
    this.secure = secure === true;
    this.username = cleanHeader(username, 254);
    this.password = typeof password === 'string' ? password : '';
    this.senderName = cleanHeader(senderName || 'GymOn', 80) || 'GymOn';
    this.senderEmail = cleanHeader(senderEmail, 254);
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REQUEST_TIMEOUT_MS;
    this.transportImpl = transportImpl;
  }

  async #openSession() {
    if (!this.host || /\s/.test(this.host)) {
      throw new ProviderError('SMTP host is not configured.', { status: 409, code: 'missing-smtp-host' });
    }
    if (this.transportImpl) return this.transportImpl({ host: this.host, port: this.port, secure: this.secure });

    const socket = await new Promise((resolve, reject) => {
      const sock = this.secure
        ? tls.connect({ host: this.host, port: this.port, servername: this.host })
        : net.createConnection({ host: this.host, port: this.port });
      const timer = setTimeout(() => {
        try { sock.destroy(); } catch {}
        reject(new ProviderError('SMTP connection timed out.', { status: 503, code: 'timeout' }));
      }, this.timeoutMs);
      timer.unref?.();
      const event = this.secure ? 'secureConnect' : 'connect';
      const onErr = () => {
        clearTimeout(timer);
        sock.removeListener(event, onConnect);
        reject(new ProviderError('Could not connect to SMTP server.', { status: 503, code: 'network' }));
      };
      const onConnect = () => {
        clearTimeout(timer);
        sock.removeListener('error', onErr);
        resolve(sock);
      };
      sock.once('error', onErr);
      sock.once(event, onConnect);
    });

    const reader = createSmtpReader(socket, this.timeoutMs);
    try {
      const banner = await reader.readReply();
      if (banner.code !== 220) throw new ProviderError('SMTP server returned an unexpected greeting.', { status: 502, code: 'provider-error' });
      let ehlo = await reader.command('EHLO gymon.local', [250]);
      if (!this.secure && ehlo.lines.some(line => /\bSTARTTLS\b/i.test(line))) {
        await reader.command('STARTTLS', [220]);
        await reader.upgradeTls(this.host);
        ehlo = await reader.command('EHLO gymon.local', [250]);
      }
      if (this.username && this.password) {
        const supportsPlain = ehlo.lines.some(line => /\bAUTH\b.*\bPLAIN\b/i.test(line));
        if (supportsPlain) {
          const token = Buffer.from(`\u0000${this.username}\u0000${this.password}`, 'utf8').toString('base64');
          await reader.command(`AUTH PLAIN ${token}`, [235]);
        } else {
          await reader.command('AUTH LOGIN', [334]);
          await reader.command(Buffer.from(this.username, 'utf8').toString('base64'), [334]);
          await reader.command(Buffer.from(this.password, 'utf8').toString('base64'), [235]);
        }
      }
      return reader;
    } catch (error) {
      reader.close();
      throw error;
    }
  }

  async testConnection() {
    const session = await this.#openSession();
    try {
      await session.command('NOOP', [250]);
      try { await session.command('QUIT', [221]); } catch {}
      return { ok: true, host: this.host, port: this.port, secure: this.secure, authenticated: !!(this.username && this.password) };
    } finally {
      session.close();
    }
  }

  async send({ to, subject = 'GymOn notification', text = '', html = '' } = {}) {
    const recipient = cleanHeader(to, 254);
    if (!validEmail(recipient)) throw new ProviderError('A valid recipient email address is required.', { status: 400, code: 'invalid-parameters' });
    const fromEmail = validEmail(this.senderEmail) ? this.senderEmail : (validEmail(this.username) ? this.username : '');
    if (!fromEmail) throw new ProviderError('Configure a valid SMTP sender email address first.', { status: 400, code: 'missing-sender-email' });
    const bodyText = String(text ?? '').replace(/\r?\n/g, '\r\n');
    const bodyHtml = typeof html === 'string' && html ? html.replace(/\r?\n/g, '\r\n') : '';
    if (!bodyText.trim() && !bodyHtml.trim()) throw new ProviderError('Email message content is required.', { status: 400, code: 'invalid-parameters' });

    const domain = fromEmail.split('@')[1] || 'gymon.local';
    const messageId = `<${crypto.randomUUID()}@${domain}>`;
    const safeName = this.senderName.replace(/["\\]/g, '');
    const safeSubject = cleanHeader(subject || 'GymOn notification', 200);
    const headers = [
      `From: "${safeName}" <${fromEmail}>`,
      `To: <${recipient}>`,
      `Subject: ${safeSubject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
    ];

    let payload;
    if (bodyHtml) {
      const boundary = 'gymon_' + crypto.randomBytes(12).toString('hex');
      headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
      payload = [
        ...headers, '',
        `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', '', bodyText,
        `--${boundary}`, 'Content-Type: text/html; charset=utf-8', '', bodyHtml,
        `--${boundary}--`,
      ].join('\r\n');
    } else {
      headers.push('Content-Type: text/plain; charset=utf-8');
      payload = [...headers, '', bodyText].join('\r\n');
    }
    const stuffed = payload.replace(/(^|\r\n)\./g, '$1..');

    const session = await this.#openSession();
    let dataSubmitted = false;
    try {
      await session.command(`MAIL FROM:<${fromEmail}>`, [250]);
      await session.command(`RCPT TO:<${recipient}>`, [250, 251]);
      await session.command('DATA', [354]);
      dataSubmitted = true;
      await session.command(stuffed + '\r\n.', [250]);
      try { await session.command('QUIT', [221]); } catch {}
      return { status: 'accepted', messageId, providerStatus: 'SMTP_250' };
    } catch (error) {
      if (dataSubmitted && error instanceof ProviderError && (error.code === 'timeout' || error.code === 'network')) {
        throw new ProviderError(error.message, { status: error.status, code: error.code, outcomeUnknown: true });
      }
      throw error;
    } finally {
      session.close();
    }
  }
}
