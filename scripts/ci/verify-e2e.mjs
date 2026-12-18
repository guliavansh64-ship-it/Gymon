#!/usr/bin/env node
/**
 * End-to-end live-server, built-frontend, and documentation completeness verifier.
 * Uses only Node built-in modules and runs with zero paid services or API keys.
 *
 * Usage:
 *   node scripts/ci/verify-e2e.mjs
 *   node scripts/ci/verify-e2e.mjs --skip-dist
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const API_DIR = path.join(ROOT, 'api');
const DIST_DIR = path.join(ROOT, 'frontend', 'dist');
const SKIP_DIST = process.argv.includes('--skip-dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function logStep(label) {
  console.log(`\n[verify-e2e] ${label}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(err => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

function waitForApiPort(child, getLog, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`API server did not bind within ${timeoutMs}ms.\nLogs:\n${getLog()}`));
    }, timeoutMs);

    const check = () => {
      const m = /gym-api on :(\d+)/.exec(getLog());
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
    child.on('exit', (code, sig) => {
      clearTimeout(timer);
      reject(new Error(`API server exited early (code=${code}, sig=${sig}).\nLogs:\n${getLog()}`));
    });
  });
}

function extractCookies(res, existingJar = {}) {
  const jar = { ...existingJar };
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const header of raw) {
    const first = header.split(';')[0] || '';
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (!val || /Max-Age=0/i.test(header)) {
      delete jar[name];
    } else {
      jar[name] = val;
    }
  }
  return jar;
}

function formatCookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function apiReq(baseUrl, method, reqPath, { body, cookies = {}, headers = {} } = {}) {
  const cookieHeader = formatCookieHeader(cookies);
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      'Sec-Fetch-Site': 'same-origin',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    text,
    body: json,
    cookies: extractCookies(res, cookies),
  };
}

function createStaticAndProxyServer({ distDir, apiPort }) {
  const apiOrigin = `http://127.0.0.1:${apiPort}`;

  return http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/admin/') {
        res.writeHead(302, { Location: '/admin' });
        res.end();
        return;
      }

      if (pathname.startsWith('/api/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bodyBuf = Buffer.concat(chunks);
        const targetUrl = `${apiOrigin}${urlObj.pathname}${urlObj.search}`;
        const fwdHeaders = { ...req.headers };
        delete fwdHeaders.host;
        const upstream = await fetch(targetUrl, {
          method: req.method,
          headers: fwdHeaders,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
          redirect: 'manual',
        });
        const outHeaders = {};
        upstream.headers.forEach((v, k) => {
          if (k.toLowerCase() === 'transfer-encoding') return;
          outHeaders[k] = v;
        });
        const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
        if (setCookies.length) outHeaders['set-cookie'] = setCookies;
        const respBuf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, outHeaders);
        res.end(respBuf);
        return;
      }

      let relPath = pathname === '/' ? 'index.html' : pathname === '/admin' ? 'admin.html' : pathname.replace(/^\/+/, '');
      relPath = decodeURIComponent(relPath);
      const resolved = path.resolve(distDir, relPath);
      if (!resolved.startsWith(path.resolve(distDir))) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(resolved).pipe(res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(err?.message || err));
    }
  });
}

function collectHtmlAssetPaths(html) {
  const refs = new Set();
  const re = /\b(?:src|href)=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const val = m[1].trim();
    if (!val || val.startsWith('#') || val.startsWith('data:') || /^https?:\/\//i.test(val)) continue;
    refs.add(val.replace(/^\.\//, '').replace(/^\/+/, ''));
  }
  return [...refs];
}

function verifyDocumentationCompleteness() {
  logStep('Checking documentation completeness');
  const read = rel => {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing required documentation file: ${rel}`);
    return fs.readFileSync(full, 'utf8');
  };

  const setupDoc = read('docs/SETUP_AND_DEPLOYMENT.md');
  const readmeDoc = read('README.md');
  const docsIndex = read('docs/README.md');
  const selfHostingDoc = read('docs/SELF_HOSTING.md');
  const freeDoc = read('docs/SELF_HOSTING_FREE.md');
  const envExample = read('.env.example');

  // 1. Direct /admin links and standalone admin bootstrap instructions
  for (const snippet of [
    'http://localhost:8080/admin',
    'http://localhost:5173/admin',
    'https://<your-domain>/admin',
    'ADMIN_USERNAME',
    'ADMIN_PASSWORD',
    'admin.json',
    'gymon_admin',
  ]) {
    assert.ok(setupDoc.includes(snippet), `docs/SETUP_AND_DEPLOYMENT.md missing "${snippet}"`);
  }

  // 2. User Panel direct links
  for (const route of [
    '/#/home',
    '/#/plan',
    '/#/settings/look',
    '/#/settings/themes',
    '/#/settings/contacts',
    '/#/settings/subscription',
    '/#/subscription',
    '/#/coach',
    '/#/coach/intake',
  ]) {
    assert.ok(setupDoc.includes(route), `docs/SETUP_AND_DEPLOYMENT.md missing User Panel route "${route}"`);
  }

  // 3. Free local + public HTTPS deployment instructions
  for (const deploymentSnippet of [
    'DATA_DIR=./data',
    'docker compose',
    'Cloudflare Tunnel',
    'Tailscale Serve',
    'Caddy',
    'Nginx',
    'PASSWORD_LOGIN=1',
    'Built-in Free Coach',
  ]) {
    assert.ok(setupDoc.includes(deploymentSnippet), `docs/SETUP_AND_DEPLOYMENT.md missing "${deploymentSnippet}"`);
  }

  // 4. README & docs/README cross-links and free defaults summary
  assert.ok(readmeDoc.includes('docs/SETUP_AND_DEPLOYMENT.md'), 'README.md must link to docs/SETUP_AND_DEPLOYMENT.md');
  assert.ok(readmeDoc.includes('/admin'), 'README.md must summarize /admin access');
  assert.ok(readmeDoc.includes('Built-in Free AI Coach'), 'README.md must mention Built-in Free AI Coach');
  assert.ok(readmeDoc.includes('PASSWORD_LOGIN'), 'README.md must document PASSWORD_LOGIN');

  assert.ok(docsIndex.includes('SETUP_AND_DEPLOYMENT.md'), 'docs/README.md must link to SETUP_AND_DEPLOYMENT.md');
  assert.ok(selfHostingDoc.includes('SETUP_AND_DEPLOYMENT.md'), 'docs/SELF_HOSTING.md must cross-link SETUP_AND_DEPLOYMENT.md');
  assert.ok(selfHostingDoc.includes('/admin'), 'docs/SELF_HOSTING.md must document standalone /admin');
  assert.ok(freeDoc.includes('SETUP_AND_DEPLOYMENT.md'), 'docs/SELF_HOSTING_FREE.md must cross-link SETUP_AND_DEPLOYMENT.md');
  assert.ok(freeDoc.includes('/admin'), 'docs/SELF_HOSTING_FREE.md must document /admin');
  assert.ok(freeDoc.includes('PASSWORD_LOGIN=1'), 'docs/SELF_HOSTING_FREE.md must document PASSWORD_LOGIN=1');

  // 5. .env.example free defaults
  assert.ok(/^PASSWORD_LOGIN=1$/m.test(envExample), '.env.example must have PASSWORD_LOGIN=1 enabled by default');
  assert.ok(envExample.includes('ADMIN_USERNAME='), '.env.example must document ADMIN_USERNAME');
  assert.ok(envExample.includes('ADMIN_PASSWORD='), '.env.example must document ADMIN_PASSWORD');
  assert.ok(envExample.includes('DATA_DIR='), '.env.example must document DATA_DIR');

  console.log('  - All documentation completeness checks passed.');
}

async function pollCoachUntilIdle(baseUrl, cookies, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await apiReq(baseUrl, 'GET', '/api/coach/status', { cookies });
    assert.equal(st.status, 200, `GET /api/coach/status failed: ${st.text}`);
    if (!st.body.job) return st.body;
    await new Promise(r => setTimeout(r, 75));
  }
  throw new Error('Timed out waiting for Coach job completion');
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymon-e2e-'));
  let apiChild = null;
  let webServer = null;

  try {
    const webPort = await getFreePort();
    const origin = `http://127.0.0.1:${webPort}`;

    // Strip any paid/external provider env vars so the run proves zero-paid operation.
    const childEnv = { ...process.env };
    for (const key of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENROUTER_API_KEY',
      'COACH_DISABLED',
      'ADMIN_USERNAME',
      'ADMIN_PASSWORD',
      'PASSWORD_LOGIN',
      'SMS_GATEWAY_URL',
      'SMS_GATEWAY_TOKEN',
      'INDIAMAIL_API_KEY',
      'OIDC_ISSUER',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
    ]) {
      delete childEnv[key];
    }
    Object.assign(childEnv, {
      PORT: '0',
      DATA_DIR: tempDir,
      ORIGIN: origin,
      RP_ID: '127.0.0.1',
      ALLOW_GUEST: '1',
      TRUST_PROXY: '1',
    });

    logStep(`Starting api/server.js with fresh DATA_DIR=${tempDir}`);
    apiChild = spawn(process.execPath, ['server.js'], {
      cwd: API_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
    });
    let apiLog = '';
    apiChild.stdout.on('data', d => { apiLog += d.toString(); });
    apiChild.stderr.on('data', d => { apiLog += d.toString(); });

    const apiPort = await waitForApiPort(apiChild, () => apiLog);
    const apiBase = `http://127.0.0.1:${apiPort}`;
    console.log(`  - API listening on ${apiBase} (ORIGIN=${origin})`);

    // 1. Health & Public Config
    logStep('Verifying /api/health and /api/config');
    const health = await apiReq(apiBase, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.writable, true);

    const pubCfg = await apiReq(apiBase, 'GET', '/api/config');
    assert.equal(pubCfg.status, 200);
    assert.equal(pubCfg.body.password_login, true, 'PASSWORD_LOGIN must default to enabled');
    assert.equal(pubCfg.body.allow_guest, true, 'ALLOW_GUEST must be true');
    assert.equal(pubCfg.body.signed_in, false);

    // 2. Admin First-Time Setup, Login & Admin APIs
    logStep('Verifying standalone Admin setup, login, and Admin APIs');
    const admStatus0 = await apiReq(apiBase, 'GET', '/api/admin/auth/status');
    assert.equal(admStatus0.status, 200);
    assert.equal(admStatus0.body.configured, false);
    assert.equal(admStatus0.body.signedIn, false);
    assert.equal(admStatus0.body.methods.password, true);

    const admSetup = await apiReq(apiBase, 'POST', '/api/admin/auth/setup', {
      body: { username: 'e2eadmin', password: 'e2e-strong-passphrase-99' },
    });
    assert.equal(admSetup.status, 200, `Admin setup failed: ${admSetup.text}`);
    assert.ok(admSetup.cookies.gymon_admin, 'Expected gymon_admin cookie from admin setup');

    const admLogout = await apiReq(apiBase, 'POST', '/api/admin/auth/logout', { cookies: admSetup.cookies });
    assert.equal(admLogout.status, 200);
    assert.equal(admLogout.cookies.gymon_admin, undefined);

    const admLogin = await apiReq(apiBase, 'POST', '/api/admin/auth/login', {
      body: { username: 'e2eadmin', password: 'e2e-strong-passphrase-99' },
    });
    assert.equal(admLogin.status, 200, `Admin login failed: ${admLogin.text}`);
    const adminCookies = admLogin.cookies;
    assert.ok(adminCookies.gymon_admin, 'Expected gymon_admin cookie from admin login');

    const admUsers = await apiReq(apiBase, 'GET', '/api/admin/users', { cookies: adminCookies });
    assert.equal(admUsers.status, 200);
    assert.ok(Array.isArray(admUsers.body.users));

    const admSubs = await apiReq(apiBase, 'GET', '/api/admin/subscriptions', { cookies: adminCookies });
    assert.equal(admSubs.status, 200);
    assert.ok(Array.isArray(admSubs.body.plans) && admSubs.body.plans.length >= 4);

    const admCoach = await apiReq(apiBase, 'GET', '/api/admin/coach', { cookies: adminCookies });
    assert.equal(admCoach.status, 200);
    assert.equal(admCoach.body.enabled, true);
    assert.equal(admCoach.body.provider, 'builtin');
    assert.equal(admCoach.body.runtime.ok, true);

    const admAnalytics = await apiReq(apiBase, 'GET', '/api/admin/analytics', { cookies: adminCookies });
    assert.equal(admAnalytics.status, 200);
    assert.equal(admAnalytics.body.operations.storageWritable, true);

    // 3. User Registration, Password Login, Session Isolation & Contacts
    logStep('Verifying user registration, password login, session isolation, and Gmail/phone contacts');
    const reg = await apiReq(apiBase, 'POST', '/api/register/password', {
      body: { name: 'E2E Lifter', password: 'user-strong-passphrase-42' },
    });
    assert.equal(reg.status, 200, `User registration failed: ${reg.text}`);
    assert.ok(reg.cookies.gymsid, 'Expected gymsid cookie from registration');

    const userLogout = await apiReq(apiBase, 'POST', '/api/logout', { cookies: reg.cookies });
    assert.equal(userLogout.status, 200);

    const login = await apiReq(apiBase, 'POST', '/api/login/password', {
      body: { identifier: 'E2E Lifter', password: 'user-strong-passphrase-42' },
    });
    assert.equal(login.status, 200, `User password login failed: ${login.text}`);
    const userCookies = login.cookies;
    assert.ok(userCookies.gymsid, 'Expected gymsid cookie from password login');

    // User session must NOT access Admin APIs
    const isolated = await apiReq(apiBase, 'GET', '/api/admin/users', { cookies: userCookies });
    assert.equal(isolated.status, 403, 'User session must be refused on /api/admin/*');

    const me0 = await apiReq(apiBase, 'GET', '/api/me', { cookies: userCookies });
    assert.equal(me0.status, 200);
    assert.equal(me0.body.user.name, 'E2E Lifter');
    assert.equal(me0.body.user.admin, false);
    assert.equal('email' in me0.body.user, false, '/api/me must not leak email');
    const userId = me0.body.user.id;

    const authedCfg = await apiReq(apiBase, 'GET', '/api/config', { cookies: userCookies });
    assert.equal(authedCfg.status, 200);
    assert.equal(authedCfg.body.signed_in, true);
    assert.equal(authedCfg.body.coach?.enabled, true);
    assert.equal(authedCfg.body.coach?.provider, 'builtin');

    const contacts0 = await apiReq(apiBase, 'GET', '/api/account/contacts', { cookies: userCookies });
    assert.equal(contacts0.status, 200);
    assert.equal(contacts0.body.missingContacts, true);
    assert.equal(contacts0.body.selfServeContactSave, true);

    const contactsSaved = await apiReq(apiBase, 'PUT', '/api/account/contacts', {
      cookies: userCookies,
      body: { email: 'e2e.lifter@gmail.com', phone: '+1 555 234 5678' },
    });
    assert.equal(contactsSaved.status, 200, `PUT /api/account/contacts failed: ${contactsSaved.text}`);
    assert.equal(contactsSaved.body.ok, true);
    assert.equal(contactsSaved.body.missingContacts, false);
    assert.equal(contactsSaved.body.contacts.email.address, 'e2e.lifter@gmail.com');
    assert.equal(contactsSaved.body.contacts.phone.number, '+15552345678');

    const me1 = await apiReq(apiBase, 'GET', '/api/me', { cookies: userCookies });
    assert.equal(me1.status, 200);
    assert.equal('email' in me1.body.user, false, '/api/me must remain leak-free after saving contacts');
    assert.equal('contacts' in me1.body.user, false, '/api/me must not include contacts');

    const adminUserDetail = await apiReq(apiBase, 'GET', `/api/admin/user?id=${encodeURIComponent(userId)}`, {
      cookies: adminCookies,
    });
    assert.equal(adminUserDetail.status, 200);
    assert.deepEqual(adminUserDetail.body.user.contacts, {
      email: 'e2e.lifter@gmail.com',
      emailVerified: true,
      phone: '+15552345678',
      phoneVerified: true,
    });

    // 3b. Mobile Cookie-less Password Registration, Login & Bearer Auth
    logStep('Verifying mobile cookie-less password registration, login, and Bearer token auth');
    const mobileHeaders = { Origin: 'https://localhost', 'Sec-Fetch-Site': 'cross-site' };
    const mobileReg = await apiReq(apiBase, 'POST', '/api/mobile/register/password', {
      headers: mobileHeaders,
      body: { name: 'Mobile E2E Lifter', password: 'mobile-strong-passphrase-42' },
    });
    assert.equal(mobileReg.status, 200, `Mobile password registration failed: ${mobileReg.text}`);
    assert.equal(typeof mobileReg.body?.token, 'string', 'Expected bearer token from mobile register');
    assert.ok(mobileReg.body.token.length > 20, 'Expected non-empty bearer token from mobile register');
    assert.equal(mobileReg.body?.user?.name, 'Mobile E2E Lifter');
    assert.equal(mobileReg.body?.user?.admin, false);
    assert.equal(typeof mobileReg.body?.user?.id, 'string');
    assert.equal(mobileReg.headers.get('set-cookie'), null, 'Mobile register must not set a cookie');
    assert.deepEqual(
      typeof mobileReg.headers.getSetCookie === 'function' ? mobileReg.headers.getSetCookie() : [],
      [],
      'Mobile register must not emit Set-Cookie headers'
    );

    const mobileRegMe = await apiReq(apiBase, 'GET', '/api/me', {
      headers: { ...mobileHeaders, Authorization: `Bearer ${mobileReg.body.token}` },
    });
    assert.equal(mobileRegMe.status, 200, `GET /api/me with mobile register bearer failed: ${mobileRegMe.text}`);
    assert.equal(mobileRegMe.body.user.id, mobileReg.body.user.id);
    assert.equal(mobileRegMe.body.user.name, 'Mobile E2E Lifter');

    const mobileLogin = await apiReq(apiBase, 'POST', '/api/mobile/login/password', {
      headers: { Origin: 'capacitor://localhost', 'Sec-Fetch-Site': 'cross-site' },
      body: { identifier: 'Mobile E2E Lifter', password: 'mobile-strong-passphrase-42' },
    });
    assert.equal(mobileLogin.status, 200, `Mobile password login failed: ${mobileLogin.text}`);
    assert.equal(typeof mobileLogin.body?.token, 'string', 'Expected bearer token from mobile login');
    assert.ok(mobileLogin.body.token.length > 20, 'Expected non-empty bearer token from mobile login');
    assert.equal(mobileLogin.body?.user?.id, mobileReg.body.user.id);
    assert.equal(mobileLogin.body?.user?.name, 'Mobile E2E Lifter');
    assert.equal(mobileLogin.body?.user?.admin, false);
    assert.equal(mobileLogin.headers.get('set-cookie'), null, 'Mobile login must not set a cookie');
    assert.deepEqual(
      typeof mobileLogin.headers.getSetCookie === 'function' ? mobileLogin.headers.getSetCookie() : [],
      [],
      'Mobile login must not emit Set-Cookie headers'
    );

    const mobileMe = await apiReq(apiBase, 'GET', '/api/me', {
      headers: { ...mobileHeaders, Authorization: `Bearer ${mobileLogin.body.token}` },
    });
    assert.equal(mobileMe.status, 200, `GET /api/me with mobile login bearer failed: ${mobileMe.text}`);
    assert.equal(mobileMe.body.user.id, mobileReg.body.user.id);
    assert.equal(mobileMe.body.user.name, 'Mobile E2E Lifter');
    assert.equal(mobileMe.body.user.admin, false);

    const mobileAdminIsolated = await apiReq(apiBase, 'GET', '/api/admin/users', {
      headers: { ...mobileHeaders, Authorization: `Bearer ${mobileLogin.body.token}` },
    });
    assert.equal(mobileAdminIsolated.status, 403, 'Mobile bearer session must be refused on /api/admin/*');

    // 4. Free Trial & Free Self-Serve Subscription Lifecycle
    logStep('Verifying free trial and self-serve subscription activation/cancellation');
    const sub0 = await apiReq(apiBase, 'GET', '/api/subscription', { cookies: userCookies });
    assert.equal(sub0.status, 200);
    assert.equal(sub0.body.selfServeEnabled, true);
    assert.equal(sub0.body.trialEligible, true);

    const trial = await apiReq(apiBase, 'POST', '/api/subscription/trial', { cookies: userCookies, body: {} });
    assert.equal(trial.status, 200, `POST /api/subscription/trial failed: ${trial.text}`);
    assert.equal(trial.body.current.kind, 'trial');
    assert.equal(trial.body.current.status, 'active');

    const activate = await apiReq(apiBase, 'POST', '/api/subscription/activate', {
      cookies: userCookies,
      body: { planId: 'monthly' },
    });
    assert.equal(activate.status, 200, `POST /api/subscription/activate failed: ${activate.text}`);
    assert.equal(activate.body.current.planId, 'monthly');
    assert.equal(activate.body.current.status, 'active');

    const cancel = await apiReq(apiBase, 'POST', '/api/subscription/cancel', { cookies: userCookies, body: {} });
    assert.equal(cancel.status, 200, `POST /api/subscription/cancel failed: ${cancel.text}`);
    assert.equal(cancel.body.ok, true);
    assert.equal(cancel.body.current, null);

    // 5. Built-in Free AI Coach (Plan + Ask)
    logStep('Verifying Built-in Free AI Coach (plan generation and ask)');
    const syncState = await apiReq(apiBase, 'PUT', '/api/data', {
      cookies: userCookies,
      body: {
        state: {
          unit: 'kg',
          lang: 'en',
          routines: [],
          week: {},
          workouts: [],
          coach: {
            consent: { agreedAt: Date.now(), version: 3 },
            profile: {
              goal: 'muscle',
              experience: 'regular',
              daysPerWeek: 3,
              preferredDays: [1, 3, 5],
              sessionMin: 45,
              equipment: ['barbell', 'dumbbell', 'body weight'],
            },
          },
        },
      },
    });
    assert.equal(syncState.status, 200, `PUT /api/data failed: ${syncState.text}`);

    const planEnq = await apiReq(apiBase, 'POST', '/api/coach/plan', {
      cookies: userCookies,
      body: {
        intake: {
          goal: 'muscle',
          experience: 'regular',
          daysPerWeek: 3,
          preferredDays: [1, 3, 5],
          sessionMin: 45,
          equipment: ['barbell', 'dumbbell', 'body weight'],
        },
      },
    });
    assert.equal(planEnq.status, 202, `POST /api/coach/plan failed: ${planEnq.text}`);
    assert.ok(planEnq.body.job?.id);

    const afterPlan = await pollCoachUntilIdle(apiBase, userCookies);
    assert.equal(afterPlan.pending?.kind, 'create', `Expected pending create proposal: ${JSON.stringify(afterPlan)}`);
    assert.ok(afterPlan.pending.bundle.routines.length >= 1);
    assert.equal(Object.keys(afterPlan.pending.bundle.week).length, 3);

    const resolvePlan = await apiReq(apiBase, 'POST', '/api/coach/pending/resolve', {
      cookies: userCookies,
      body: { id: afterPlan.pending.id, dismissed: true },
    });
    assert.equal(resolvePlan.status, 200);

    const askEnq = await apiReq(apiBase, 'POST', '/api/coach/ask', {
      cookies: userCookies,
      body: { text: 'How long should I rest between heavy compound sets?' },
    });
    assert.equal(askEnq.status, 202, `POST /api/coach/ask failed: ${askEnq.text}`);
    assert.ok(askEnq.body.job?.id);

    const afterAsk = await pollCoachUntilIdle(apiBase, userCookies);
    assert.equal(afterAsk.pending?.kind, 'ask', `Expected pending ask answer: ${JSON.stringify(afterAsk)}`);
    assert.equal(typeof afterAsk.pending.answer, 'string');
    assert.ok(afterAsk.pending.answer.length > 10, 'Expected substantive Built-in AI Coach answer');

    // 6. Serve frontend/dist and verify User Panel + /admin + assets + proxy
    if (SKIP_DIST) {
      logStep('Skipping frontend/dist static verification (--skip-dist)');
    } else {
      logStep('Verifying frontend/dist static serving, /admin rewrite, assets, and /api proxy');
      const indexFile = path.join(DIST_DIR, 'index.html');
      const adminFile = path.join(DIST_DIR, 'admin.html');
      assert.ok(fs.existsSync(indexFile), `Missing ${indexFile}. Run "cd frontend && npm run build" first (or pass --skip-dist).`);
      assert.ok(fs.existsSync(adminFile), `Missing ${adminFile}. Run "cd frontend && npm run build" first (or pass --skip-dist).`);

      webServer = createStaticAndProxyServer({ distDir: DIST_DIR, apiPort });
      await new Promise((resolve, reject) => {
        webServer.once('error', reject);
        webServer.listen(webPort, '127.0.0.1', resolve);
      });

      const webRes = await fetch(`${origin}/`);
      assert.equal(webRes.status, 200);
      const indexHtml = await webRes.text();
      assert.ok(indexHtml.includes('<div id="root"></div>'), 'index.html missing #root');

      const adminRedirectRes = await fetch(`${origin}/admin/`, { redirect: 'manual' });
      assert.equal(adminRedirectRes.status, 302);
      assert.equal(adminRedirectRes.headers.get('location'), '/admin');

      const adminRes = await fetch(`${origin}/admin`);
      assert.equal(adminRes.status, 200);
      const adminHtml = await adminRes.text();
      assert.ok(adminHtml.includes('<div id="root"></div>'), 'admin.html missing #root');
      assert.ok(adminHtml.includes('GymOn Admin'), 'admin.html missing GymOn Admin title');

      const proxiedCfg = await apiReq(origin, 'GET', '/api/config');
      assert.equal(proxiedCfg.status, 200);
      assert.equal(proxiedCfg.body.password_login, true);

      const assets = new Set([
        ...collectHtmlAssetPaths(indexHtml),
        ...collectHtmlAssetPaths(adminHtml),
      ]);
      assert.ok(assets.size > 0, 'Expected built HTML files to reference static assets');

      for (const rel of assets) {
        const assetRes = await fetch(`${origin}/${rel}`);
        assert.equal(assetRes.status, 200, `Expected HTTP 200 for built asset /${rel}, got ${assetRes.status}`);
        const buf = await assetRes.arrayBuffer();
        assert.ok(buf.byteLength > 0, `Built asset /${rel} was empty`);
      }
      console.log(`  - Verified /, /admin, /admin/ -> 302 /admin, /api/config proxy, and ${assets.size} built assets.`);
    }

    // 7. Documentation Completeness
    verifyDocumentationCompleteness();

    console.log('\n[verify-e2e] ALL CHECKS PASSED.');
  } finally {
    if (webServer) {
      await new Promise(resolve => webServer.close(resolve));
    }
    if (apiChild && apiChild.exitCode === null && !apiChild.killed) {
      apiChild.kill('SIGTERM');
      await new Promise(resolve => {
        const t = setTimeout(() => {
          try { apiChild.kill('SIGKILL'); } catch {}
          resolve();
        }, 3000);
        apiChild.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('\n[verify-e2e] FAILED:', err?.stack || err);
  process.exit(1);
});
