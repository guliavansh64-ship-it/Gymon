/* Sign in with an e-mail address: six digits go to the inbox, typing them back signs the person
 * in (or creates the profile, when the address is new). The code is the credential, so it is kept
 * only as a hash, lives ten minutes, and is burned on the fifth wrong guess. Addresses that are
 * asked too often are paused rather than answered, with the answer the same whether or not a
 * profile uses the address — the one exception is `registered`, which tells the app to offer
 * "create a profile" and is already public through POST /api/register/password.
 *
 * Nothing here talks to a mail server. It takes a `send` function (the SMTP provider the admin
 * configured) and a clock, so the rules are testable without a network; the route glue in
 * server.js supplies both. With no mail provider the sheet is refused with a plain answer.
 */
import crypto from 'node:crypto';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const RESEND_MS = 60 * 1000;
export const MAX_SENDS_PER_HOUR = 5;
export const MAX_TRIES = 5;

const digits = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
// What a person types: six digits, with spaces or dashes in a pasted code tolerated.
export const cleanCode = raw => String(raw || '').replace(/\D/g, '').slice(0, 6);
const cleanEmail = raw => String(raw || '').normalize('NFKC').trim().toLowerCase();

export function createEmailCodes({ db, saveDb, secret, now = Date.now, ttlMs = CODE_TTL_MS, resendMs = RESEND_MS, maxSends = MAX_SENDS_PER_HOUR, maxTries = MAX_TRIES }) {
  const hash = (email, code) => crypto.createHmac('sha256', String(secret))
    .update(`gymon-email-code:${email}:${code}`).digest('hex');
  const bucket = () => (db.emailCodes && typeof db.emailCodes === 'object' ? db.emailCodes : (db.emailCodes = {}));

  // The stored row for an address, or null: expired rows are dropped as they are met.
  function rowFor(email) {
    const rows = bucket();
    const row = rows[email];
    if (!row) return null;
    if (!(row.exp > now()) || !(row.sends || []).length) { delete rows[email]; return null; }
    return row;
  }

  /* Ask for a code. Answers { status: 'sent' } or { status: 'wait', retryAfter } when this address
     (or this caller, counted by the route) asked too recently. `send(code)` delivers it; a
     failure there is not the person's, so the row is dropped and the error goes up. */
  async function issue(rawEmail) {
    const email = cleanEmail(rawEmail);
    if (!email) return { status: 'invalid' };
    const t = now();
    const row = rowFor(email);
    if (row && t - row.sentAt < resendMs) return { status: 'wait', retryAfter: Math.ceil((resendMs - (t - row.sentAt)) / 1000) };
    const recent = ((row?.sends) || []).filter(ts => t - ts < 3600000);
    if (recent.length >= maxSends) return { status: 'wait', retryAfter: Math.ceil((recent[0] + 3600000 - t) / 1000) };
    const code = digits();
    bucket()[email] = { h: hash(email, code), exp: t + ttlMs, tries: 0, sentAt: t, sends: [...recent, t] };
    saveDb?.();
    return { status: 'sent', email, code, expires: t + ttlMs };
  }

  /* Send it back. `{ status: 'ok' }` means this address proved its inbox just now; anything else
     says why not, and only 'wrong' is worth counting against the caller. */
  function redeem(rawEmail, rawCode) {
    const email = cleanEmail(rawEmail);
    const code = cleanCode(rawCode);
    if (!email || code.length !== 6) return { status: 'invalid' };
    const row = rowFor(email);
    if (!row) return { status: 'expired' };
    if (row.tries >= maxTries) return { status: 'locked' };
    const a = Buffer.from(hash(email, code), 'hex');
    const b = Buffer.from(row.h, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      row.tries += 1;
      // Out of tries: the code is spent, not paused. Leaving the row in place would let the row
      // answer "locked" for the rest of its life, and a second guess at the last step would find
      // no row at all and be told "expired" — the same thing, said once.
      if (row.tries >= maxTries) { delete bucket()[email]; saveDb?.(); return { status: 'locked' }; }
      saveDb?.();
      return { status: 'wrong' };
    }
    delete bucket()[email];
    saveDb?.();
    return { status: 'ok', email };
  }

  // Burn an address's pending code (a wrong-and-locked attempt, a sign-out, a profile removed).
  function forget(rawEmail) {
    const email = cleanEmail(rawEmail);
    if (bucket()[email]) { delete bucket()[email]; saveDb?.(); }
  }

  return { issue, redeem, forget };
}

/* The mail itself: plain text, the code first, and what it is for, in the system's voice. */
export function emailCodeMessage({ code, ttlMinutes = 10, appName = 'GymOn' }) {
  const subject = `${code} is your ${appName} sign-in code`;
  const text = [
    `${appName} sign-in code`,
    '',
    `    ${code}`,
    '',
    `Type it in the ${appName} app to sign in. It works once and lasts ${ttlMinutes} minutes.`,
    'If you did not ask for this, ignore this message: nobody can sign in without the code.',
  ].join('\n');
  return { subject, text };
}
