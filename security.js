// security.js - bcrypt password hashing, SHA-256 OTP hashing, and rate limiting.
'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const BCRYPT_ROUNDS = 12;

function hashPassword(password) {
  return bcrypt.hashSync(String(password), BCRYPT_ROUNDS);
}

function checkPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string' || !stored.startsWith('$2')) {
    return false;
  }
  try {
    return bcrypt.compareSync(password, stored);
  } catch {
    return false;
  }
}

function hashOtp(otp) {
  return crypto.createHash('sha256').update(String(otp)).digest('hex');
}

function verifyOtpHash(otp, storedHash) {
  if (typeof storedHash !== 'string' || !/^[0-9a-f]{64}$/i.test(storedHash)) {
    return false;
  }
  const actual = Buffer.from(hashOtp(otp), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Counts attempts per key (for example "ip|email") inside a time window.
// Used to slow down password guessing: after too many failures the key is blocked for a while.
function createLimiter(maxHits, windowMs) {
  const hits = {}; // key -> { count, start }
  function current(key) {
    const entry = hits[key];
    if (entry && Date.now() - entry.start > windowMs) { delete hits[key]; return undefined; } // window is over
    return entry;
  }
  return {
    // 0 = allowed, otherwise how many minutes the person must wait
    minutesLeft(key) {
      const entry = current(key);
      if (!entry || entry.count < maxHits) return 0;
      return Math.ceil((entry.start + windowMs - Date.now()) / 60000);
    },
    hit(key) {
      const entry = current(key);
      if (entry) entry.count += 1;
      else hits[key] = { count: 1, start: Date.now() };
    },
    clear(key) { delete hits[key]; }
  };
}

module.exports = { hashPassword, checkPassword, hashOtp, verifyOtpHash, createLimiter };
