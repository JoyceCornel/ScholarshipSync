const test = require('node:test');
const assert = require('node:assert');
const { hashPassword, checkPassword, hashOtp, verifyOtpHash, createLimiter } = require('../security');

test('passwords are salted with bcrypt and checked', () => {
  const a = hashPassword('secret123'), b = hashPassword('secret123');
  assert.notStrictEqual(a, b); // different salt every time
  assert.ok(a.startsWith('$2'));
  assert.ok(!a.includes('secret123'));
  assert.ok(checkPassword('secret123', a));
  assert.ok(!checkPassword('wrong', a));
});

test('OTP hashing and verification work with timing-safe comparison', () => {
  const otp = '482910';
  const hashed = hashOtp(otp);
  assert.notStrictEqual(hashed, otp);
  assert.ok(verifyOtpHash(otp, hashed));
  assert.ok(!verifyOtpHash('000000', hashed));
});

test('checkPassword does not crash on missing or broken stored values', () => {
  assert.strictEqual(checkPassword('x', undefined), false);
  assert.strictEqual(checkPassword('x', 'nocolon'), false);
});

test('limiter blocks after too many hits, and can be cleared', () => {
  const limiter = createLimiter(3, 60000);
  assert.strictEqual(limiter.minutesLeft('k'), 0);
  limiter.hit('k'); limiter.hit('k');
  assert.strictEqual(limiter.minutesLeft('k'), 0);
  limiter.hit('k');
  assert.ok(limiter.minutesLeft('k') >= 1);
  assert.strictEqual(limiter.minutesLeft('other'), 0);
  limiter.clear('k');
  assert.strictEqual(limiter.minutesLeft('k'), 0);
});

test('limiter forgets hits after the time window', async () => {
  const limiter = createLimiter(1, 30);
  limiter.hit('k');
  assert.ok(limiter.minutesLeft('k') >= 1);
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(limiter.minutesLeft('k'), 0);
});
