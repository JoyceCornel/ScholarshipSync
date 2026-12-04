// security.js - password hashing. Passwords are never stored as plain text: we store "salt:hash".
const crypto = require('crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

// Constant-time comparison, so response time does not leak how much of the hash matched
function checkPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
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

module.exports = { hashPassword, checkPassword, createLimiter };
