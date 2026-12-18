import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SubscriptionSystem } from '../subscriptions/core.js';

test('ZETpay test and live credentials and API URLs stay isolated when switching modes', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-payment-env-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dataDir, 'secret'), secret, { mode: 0o600 });
  const calls = [];
  const db = {
    productPlans: [{ id: 'monthly', name: 'Monthly', durationDays: 30, durationMonths: 0, enabled: true, visible: true, priceMinor: 39900, promotionalPriceMinor: null, currency: 'INR' }],
    productConfig: { trialEnabled: false, trialDays: 7, paymentGateway: null },
    productSubscriptions: [], productPayments: [],
  };
  const user = { id: 'u1', name: 'Gym Member' };
  const sys = new SubscriptionSystem({
    db,
    saveDb: () => {},
    users: () => [user],
    dataDir,
    secret,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), key: init.headers['X-ZetAPI-Key'] });
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: { order_id: 'test-order', payment_url: 'https://pay.example/test-order' } }) };
    },
  });
  const liveKey = 'live-key-never-returned';
  const testKey = 'test-key-only';

  sys.setConfig({ paymentGateway: { provider: 'zetpay', mode: 'live', enabled: true, baseUrl: 'https://live.example', apiKey: liveKey } });
  sys.setConfig({ paymentGateway: { provider: 'zetpay', mode: 'test', enabled: true, baseUrl: 'https://sandbox.example', apiKey: testKey } });
  assert.equal(sys.config().paymentGateway.baseUrl, 'https://sandbox.example');
  assert.equal(sys.config().paymentGateway.hasApiKey, true);

  await sys.startCheckout('u1', 'monthly');
  assert.equal(calls[0].url, 'https://sandbox.example/api/developer/create-order');
  assert.equal(calls[0].key, testKey);

  sys.setConfig({ paymentGateway: { provider: 'zetpay', mode: 'live', enabled: true, baseUrl: 'https://live.example' } });
  await sys.startCheckout('u1', 'monthly');
  assert.equal(calls[1].url, 'https://live.example/api/developer/create-order');
  assert.equal(calls[1].key, liveKey);
  assert.equal(fs.readFileSync(path.join(dataDir, 'payment-secrets.json'), 'utf8').includes(liveKey), false);
  assert.equal(fs.readFileSync(path.join(dataDir, 'payment-secrets.json'), 'utf8').includes(testKey), false);
});

