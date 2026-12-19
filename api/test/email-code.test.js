/* Sign in with an e-mail code (email-code.js): the code is the credential, so what matters is
   that it is unguessable, short-lived, single-use, limited per address, and that a wrong guess
   costs something. No network here: a clock and a code reader stand in for both. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmailCodes, emailCodeMessage, CODE_TTL_MS, RESEND_MS, MAX_SENDS_PER_HOUR, MAX_TRIES } from '../email-code.js';

const setup = () => {
  let t = 1_700_000_000_000;
  const db = { users: [] };
  const clock = () => t;
  const codes = createEmailCodes({ db, saveDb: () => {}, secret: 'test-secret', now: clock });
  const advance = ms => { t += ms; };
  return { db, codes, advance, now: clock };
};

test('the code is six digits, hashed at rest, and works once', async () => {
  const { db, codes } = setup();
  const made = await codes.issue('ada@example.com');
  assert.equal(made.status, 'sent');
  assert.match(made.code, /^\d{6}$/);
  // What is stored is not the code: a db.json read by anyone must not sign in.
  assert.ok(!JSON.stringify(db).includes(made.code));
  assert.equal(codes.redeem('ada@example.com', made.code).status, 'ok');
  assert.equal(codes.redeem('ada@example.com', made.code).status, 'expired');
});

test('the address is folded the way every other sign-in folds it', async () => {
  const { codes } = setup();
  const made = await codes.issue('  Ada@Example.COM ');
  assert.equal(made.email, 'ada@example.com');
  assert.equal(codes.redeem('ADA@example.com', made.code).status, 'ok');
});

test('a pasted code with spaces or dashes still matches', async () => {
  const { codes } = setup();
  const made = await codes.issue('ada@example.com');
  const spaced = made.code.slice(0, 3) + ' ' + made.code.slice(3);
  assert.equal(codes.redeem('ada@example.com', spaced).status, 'ok');
});

test('it expires ten minutes after it was sent', async () => {
  const { codes, advance } = setup();
  const made = await codes.issue('ada@example.com');
  advance(CODE_TTL_MS - 1);
  assert.equal(codes.redeem('ada@example.com', made.code).status, 'ok');
  const again = await codes.issue('ada@example.com');
  advance(CODE_TTL_MS);
  assert.equal(codes.redeem('ada@example.com', again.code).status, 'expired');
});

test('five wrong guesses burn it, and no sixth is even tried', async () => {
  const { codes } = setup();
  const made = await codes.issue('ada@example.com');
  const wrong = made.code === '000000' ? '111111' : '000000';
  for (let i = 1; i < MAX_TRIES; i++) assert.equal(codes.redeem('ada@example.com', wrong).status, 'wrong');
  assert.equal(codes.redeem('ada@example.com', wrong).status, 'locked');
  // The real code is dead too: the row is spent, not just paused.
  assert.equal(codes.redeem('ada@example.com', made.code).status, 'expired');
});

test('one code a minute, five an hour, then a wait', async () => {
  const { codes, advance } = setup();
  assert.equal((await codes.issue('ada@example.com')).status, 'sent');
  const soon = await codes.issue('ada@example.com');
  assert.equal(soon.status, 'wait');
  assert.ok(soon.retryAfter > 0 && soon.retryAfter <= RESEND_MS / 1000);
  advance(RESEND_MS);
  for (let i = 1; i < MAX_SENDS_PER_HOUR; i++) {
    assert.equal((await codes.issue('ada@example.com')).status, 'sent');
    advance(RESEND_MS);
  }
  const capped = await codes.issue('ada@example.com');
  assert.equal(capped.status, 'wait');
  // An hour after the first send, the window has room again.
  advance(3600000);
  assert.equal((await codes.issue('ada@example.com')).status, 'sent');
});

test('a code for one address never opens another', async () => {
  const { codes } = setup();
  const made = await codes.issue('ada@example.com');
  assert.equal(codes.redeem('grace@example.com', made.code).status, 'expired');
});

test('the message leads with the code and says what it is for', () => {
  const { subject, text } = emailCodeMessage({ code: '482913', appName: 'GymOn' });
  assert.match(subject, /482913/);
  assert.match(text, /482913/);
  assert.match(text, /10 minutes/);
  assert.match(text, /ignore/);
});
