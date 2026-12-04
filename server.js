'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const rateLimit = require('express-rate-limit');

const { COURSES, YEARS, LOCATIONS, SCHOOL_TYPES, DOCS, GENERAL_DOCS, PRIORITY_DOCS, CRITERIA, DEFAULT_CRITERIA, INCOME_BANDS } = require('./config');
const store = require('./db');
const { hashPassword, checkPassword, hashOtp, verifyOtpHash, createLimiter } = require('./security');
const { computeScore } = require('./scoring');
const { buildAnalytics } = require('./analytics');
const { fail, needText, needNumber, deadlineInfo, csvCell } = require('./utils');
const { sendMail, verifyMailer, isMailConfigured } = require('./mailer');

const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const IS_TEST = process.env.NODE_ENV === 'test';
const UPLOAD_DIR = store.UPLOAD_DIR;
const AUDIT_FILE = path.join(store.DATA_DIR, 'audit.log');
const MAX_FILE = 5 * 1024 * 1024;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_ATTEMPTS = 5;

const uid = () => crypto.randomUUID();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tokenKey = (token) => crypto.createHash('sha256').update(token).digest('hex');
const DUMMY_PASSWORD = hashPassword('not-a-real-password');

/* ------------------------------------------------------------------ *
 * Tamper-evident audit log
 * ------------------------------------------------------------------ */
const auditHash = (e) => crypto.createHash('sha256').update(JSON.stringify([e.seq, e.at, e.actor, e.action, e.target, e.detail, e.prev])).digest('hex');
const actorOf = (u) => (u ? `${u.role}:${u.email}` : 'anonymous');

async function audit(actor, action, target, detail = '') {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await store.audit.last();
    const e = {
      seq: last ? last.seq + 1 : 1,
      at: new Date().toISOString(),
      actor,
      action,
      target: String(target),
      detail: String(detail).slice(0, 300),
      prev: last ? last.hash : 'GENESIS'
    };
    e.hash = auditHash(e);
    try {
      await store.audit.append(e);
      try { fs.appendFileSync(AUDIT_FILE, JSON.stringify(e) + '\n'); } catch { /* ignore on ephemeral/read-only hosts */ }
      return;
    } catch (err) {
      if ((err.errno === 1062 || err.code === 'ER_DUP_ENTRY') && attempt < 4) continue;
      throw err;
    }
  }
}

async function verifyAudit() {
  let prev = 'GENESIS';
  const all = await store.audit.all();
  for (const e of all) {
    if (e.prev !== prev || auditHash(e) !== e.hash) return { intact: false, brokenAt: e.seq, entries: all.length };
    prev = e.hash;
  }
  return { intact: true, entries: all.length, head: prev };
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */
const publicUser = (u) => ({
  id: u.id, role: u.role, name: u.name, email: u.email,
  course: u.course || '', year: u.year || '', school: u.school || ''
});

async function scholarshipView(s) {
  const approved = await store.applications.countApproved(s.id);
  return { ...s, ...deadlineInfo(s), slotsLeft: s.slots == null ? null : Math.max(0, s.slots - approved) };
}

function requiredDocKeys(s, groups) {
  const keys = [...s.docs];
  for (const g of groups) if (PRIORITY_DOCS[g] && !keys.includes(PRIORITY_DOCS[g])) keys.push(PRIORITY_DOCS[g]);
  return keys;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const norm = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();

async function makeCtx() {
  const [apps, allScholarships] = await Promise.all([store.applications.all(), store.scholarships.all()]);
  const sch = new Map(allScholarships.map(s => [s.id, s]));
  const approvedCounts = new Map();
  for (const a of apps) {
    if (a.status === 'Approved') approvedCounts.set(a.scholarshipId, (approvedCounts.get(a.scholarshipId) || 0) + 1);
  }
  const scores = new Map();
  const score = (a) => {
    if (!scores.has(a.id)) scores.set(a.id, computeScore(a, sch.get(a.scholarshipId)));
    return scores.get(a.id);
  };
  return { apps, sch, approvedCounts, score };
}

function flagsFor(a, ctx) {
  const out = [];
  for (const [k, d] of Object.entries(a.docs)) {
    if (!d.sha256) continue;
    const dup = ctx.apps.find(x => x.id !== a.id && x.userId !== a.userId && Object.values(x.docs).some(y => y.sha256 === d.sha256));
    if (dup) out.push(`${DOCS[k] || k}: identical file also used in ${dup.code}`);
  }
  const twin = ctx.apps.find(x => x.id !== a.id && x.userId !== a.userId && norm(x.name) === norm(a.name) && norm(x.school) === norm(a.school));
  if (twin) out.push(`Same name and school as ${twin.code} (different account)`);
  return out;
}

function adminView(a, ctx) {
  const s = ctx.sch.get(a.scholarshipId);
  const docs = Object.entries(a.docs).map(([key, d]) => ({
    key, label: DOCS[key] || key, status: d.status, note: d.note || '', filename: d.filename, hasFile: !!d.file, rejections: d.rejections || 0
  }));
  const same = ctx.apps.filter(x => x.scholarshipId === a.scholarshipId)
    .sort((p, q) => ctx.score(q) - ctx.score(p) || p.createdAt.localeCompare(q.createdAt));
  const approved = ctx.approvedCounts.get(a.scholarshipId) || 0;
  return {
    id: a.id, code: a.code, createdAt: a.createdAt, name: a.name, email: a.email, school: a.school, schoolType: a.schoolType,
    course: a.course, year: a.year, gwa: a.gwa, income: a.income, size: a.size, perCapita: Math.round(a.income / a.size),
    groups: a.groups, essay: a.essay, essayScore: a.essayScore, status: a.status, decisionNote: a.decisionNote || '',
    scholarship: s ? s.name : '(removed)', score: ctx.score(a), rank: same.findIndex(x => x.id === a.id) + 1, rankOf: same.length,
    slots: s ? s.slots : null, slotsLeft: s && s.slots != null ? Math.max(0, s.slots - approved) : null,
    flags: flagsFor(a, ctx), docs,
    verifiedCount: docs.filter(d => d.status === 'Verified').length, docCount: docs.length
  };
}

/* ---- file handling (Multer multipart/form-data + magic-byte sniffing) ---- */
function sniff(buf) {
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}
const MIME = { jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };

function validateUploadedFile(file, label) {
  if (!file || !Buffer.isBuffer(file.buffer)) fail(`${label} is missing.`);
  if (file.buffer.length === 0) fail(`${label} is empty.`);
  if (file.buffer.length > MAX_FILE) fail(`${label} is larger than 5 MB.`);
  const ext = sniff(file.buffer);
  if (!ext) fail(`${label} must be a JPG, PNG or PDF file.`);
  return {
    buf: file.buffer,
    ext,
    name: String(file.originalname || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 80)
  };
}
const removeFile = (name) => { if (name) fs.unlink(path.join(UPLOAD_DIR, name), () => {}); };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE, files: 12 }
});

/* ------------------------------------------------------------------ *
 * App, security headers, body limits, rate limiters
 * ------------------------------------------------------------------ */
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY !== 'false') {
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
}

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-src 'self' https://www.google.com; frame-ancestors 'none'"
  });
  next();
});

// Keep global JSON limit tight (1 MB); file uploads use multipart/form-data via Multer
app.use(express.json({ limit: '1mb' }));

const SESSION_MS = 7 * 864e5;
const wrap = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res, next)).catch(next); };

function makeRateLimit(max, windowMs, message) {
  return rateLimit({
    windowMs,
    limit: IS_TEST ? max * 1000 : max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message }
  });
}

const authLoginLimiter = makeRateLimit(15, 15 * 60e3, 'Too many login attempts. Please try again later.');
const otpRequestLimiter = makeRateLimit(5, 15 * 60e3, 'Too many verification code requests. Please wait before trying again.');
const otpVerifyLimiter = makeRateLimit(15, 15 * 60e3, 'Too many verification attempts. Please try again later.');
const signupLimiter = makeRateLimit(20, 15 * 60e3, 'Too many signup attempts. Please try again later.');
const appSubmitLimiter = makeRateLimit(30, 15 * 60e3, 'Too many submissions. Please try again later.');
const loginLimiter = createLimiter(8, 15 * 60e3);

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

async function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  await store.sessions.create(tokenKey(token), user.id, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${IS_PROD ? '; Secure' : ''}`);
}

app.use(wrap(async (req, res, next) => {
  const token = parseCookies(req).sid;
  const s = token ? await store.sessions.get(tokenKey(token)) : null;
  if (s && s.expires > Date.now()) {
    req.user = await store.users.findById(s.userId);
    req.token = token;
  } else if (s) {
    await store.sessions.delete(tokenKey(token));
  }
  next();
}));

const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in.' }));
const needRole = (role) => (req, res, next) => (!req.user
  ? res.status(401).json({ error: 'Please log in.' })
  : req.user.role !== role
    ? res.status(403).json({ error: 'You do not have access to this.' })
    : next());

/* ------------------------------------------------------------------ *
 * Public + auth routes
 * ------------------------------------------------------------------ */
app.get('/api/options', (req, res) => res.json({
  courses: COURSES, years: YEARS, locations: LOCATIONS, schoolTypes: SCHOOL_TYPES,
  docs: DOCS, generalDocs: GENERAL_DOCS, priorityDocs: PRIORITY_DOCS, criteria: CRITERIA, defaultCriteria: DEFAULT_CRITERIA
}));

app.get('/api/auth/me', (req, res) => res.json({ user: req.user ? publicUser(req.user) : null }));

app.post('/api/auth/signup', signupLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const name = needText(b.name, 'Name', 2, 80);
  const email = needText(b.email, 'E-mail', 1, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) fail('Enter a valid e-mail address.');
  const course = needText(b.course, 'Course', 1, 80); if (!COURSES.includes(course)) fail('Choose a course from the list.');
  const year = needText(b.year, 'Year', 1, 20); if (!YEARS.includes(year)) fail('Choose a year from the list.');
  const school = needText(b.school, 'University', 1, 120);
  if (b.consent !== true) fail('Please accept the Terms and data-processing consent to create an account.');
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8) fail('Password must be at least 8 characters.');
  if (pw.length > 200) fail('Password is too long.');
  if (await store.users.findByEmail(email)) fail('An account with this e-mail already exists.', 409);

  const user = {
    id: uid(), role: 'student', name, email, course, year, school,
    consentAt: new Date().toISOString(), password: hashPassword(pw)
  };
  await store.users.insert(user);
  await audit(actorOf(user), 'account.created', email, 'consent recorded');
  await startSession(res, user);
  res.status(201).json({ user: publicUser(user) });
}));

// Student-only login endpoint (admin accounts cannot log in here)
app.post('/api/auth/login', authLoginLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const pw = typeof b.password === 'string' ? b.password : '';
  if (!email || !pw) fail('Enter your e-mail and password.');
  const key = req.ip + '|student|' + email;
  const wait = loginLimiter.minutesLeft(key);
  if (wait) fail(`Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`, 429);

  const user = await store.users.findByEmail(email);
  const ok = checkPassword(pw, user ? user.password : DUMMY_PASSWORD);
  if (!user || !ok || user.role !== 'student') {
    loginLimiter.hit(key);
    fail('Incorrect e-mail or password.', 401);
  }
  loginLimiter.clear(key);
  await startSession(res, user);
  res.json({ user: publicUser(user) });
}));

// Dedicated unlinked admin login endpoint (strictly enforces role === 'admin')
app.post('/api/auth/admin/login', authLoginLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const pw = typeof b.password === 'string' ? b.password : '';
  if (!email || !pw) fail('Enter your e-mail and password.');
  const key = req.ip + '|admin|' + email;
  const wait = loginLimiter.minutesLeft(key);
  if (wait) fail(`Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`, 429);

  const user = await store.users.findByEmail(email);
  const ok = checkPassword(pw, user ? user.password : DUMMY_PASSWORD);
  if (!user || !ok) {
    loginLimiter.hit(key);
    fail('Incorrect e-mail or password.', 401);
  }
  if (user.role !== 'admin') {
    loginLimiter.hit(key);
    fail('Access denied. Administrator account required.', 403);
  }
  loginLimiter.clear(key);
  await startSession(res, user);
  await audit(actorOf(user), 'auth.login', email);
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  if (req.token) await store.sessions.delete(tokenKey(req.token));
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
}));

// Step 1 of student OTP password reset: send 6-digit code to student email via SMTP
app.post('/api/auth/forgot', otpRequestLimiter, wrap(async (req, res) => {
  const email = needText((req.body || {}).email, 'E-mail', 1, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) fail('Enter a valid e-mail address.');

  const user = await store.users.findByEmail(email);
  if (!user || user.role !== 'student') {
    if (!IS_PROD && !IS_TEST) {
      console.log(`[auth/forgot] No student account found for "${email}" (found=${user ? user.role : 'none'}). No email sent.`);
    }
  } else {
    const otp = String(crypto.randomInt(100000, 1000000));
    await store.resets.createOrReplace(user.id, hashOtp(otp), Date.now() + OTP_TTL_MS);
    const safeName = String(user.name || 'Student').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const sent = await sendMail({
      to: user.email,
      subject: 'Scholarship Sync — Password Reset Verification Code',
      text: `Hello ${user.name},\n\nYour 6-digit verification code is:\n\n${otp}\n\nThis code expires in 10 minutes. If you did not request a password reset, please ignore this email.`,
      html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1e2649">
        <h2 style="margin:0 0 12px;color:#1859a6">Scholarship Sync</h2>
        <p>Hello ${safeName},</p>
        <p>Use the 6-digit verification code below to reset your password:</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;background:#f0f5fc;border:1px solid #d4e2f4;border-radius:8px;padding:16px;margin:20px 0;color:#1e2649">${otp}</div>
        <p style="font-size:13px;color:#5b677e">This code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.</p>
      </div>`
    });
    if (!sent && isMailConfigured()) {
      await store.resets.deleteByUserId(user.id);
      fail('We could not send the verification email right now. Please try again later or contact the scholarship office.', 503);
    }
  }

  res.json({
    message: 'If a student account exists for that email address, a 6-digit verification code has been sent.'
  });
}));

// Step 2: Verify the 6-digit OTP before allowing password change
app.post('/api/auth/verify-otp', otpVerifyLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const email = needText(b.email, 'E-mail', 1, 120).toLowerCase();
  const otp = String(b.otp || '').trim();
  if (!/^\d{6}$/.test(otp)) fail('Enter the 6-digit verification code.');

  const user = await store.users.findByEmail(email);
  const r = user && user.role === 'student' ? await store.resets.getByUserId(user.id) : null;
  if (!r) fail('Invalid or expired verification code.');

  if (r.expires < Date.now()) {
    await store.resets.deleteByUserId(user.id);
    fail('Verification code has expired. Please request a new one.');
  }
  if (r.attempts >= OTP_MAX_ATTEMPTS) {
    fail('Too many invalid attempts. Please request a new verification code.', 429);
  }
  if (!verifyOtpHash(otp, r.otpHash)) {
    await store.resets.incrementAttempts(user.id);
    fail('Invalid verification code.');
  }

  const resetToken = crypto.randomBytes(24).toString('hex');
  await store.resets.markVerified(user.id, tokenKey(resetToken));
  res.json({ ok: true, resetToken });
}));

// Step 3: Set new password (hashed with bcrypt) using verified resetToken
app.post('/api/auth/reset', otpVerifyLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const resetToken = String(b.resetToken || '').trim();
  if (!resetToken) fail('Please verify your 6-digit code first.');
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 200) fail('Password must be at least 8 characters.');

  const r = await store.resets.getByResetToken(tokenKey(resetToken));
  if (!r || r.expires < Date.now()) fail('Your verification session has expired. Please request a new code.');

  const user = await store.users.findById(r.userId);
  if (!user || user.role !== 'student') fail('Your verification session is invalid.');

  await store.users.setPassword(user.id, hashPassword(pw));
  await store.resets.deleteByUserId(user.id);
  await store.sessions.deleteForUser(user.id);
  await audit(actorOf(user), 'auth.password_reset', user.email);
  res.json({ ok: true });
}));

app.post('/api/auth/change-password', needUser, otpVerifyLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  if (!checkPassword(typeof b.current === 'string' ? b.current : '', req.user.password)) fail('Your current password is incorrect.', 401);
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 200) fail('New password must be at least 8 characters.');
  if (pw === b.current) fail('Choose a password different from the current one.');

  await store.users.setPassword(req.user.id, hashPassword(pw));
  await store.sessions.deleteForUser(req.user.id, tokenKey(req.token));
  await audit(actorOf(req.user), 'auth.password_changed', req.user.email);
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ *
 * Scholarships
 * ------------------------------------------------------------------ */
app.get('/api/scholarships', needUser, wrap(async (req, res) => {
  const { q = '', course = '', year = '', location = '', deadline = '' } = req.query;
  const needle = String(q).toLowerCase().trim();
  const all = await store.scholarships.all();
  const views = await Promise.all(all.map(scholarshipView));
  const list = views.filter(s => {
    if (needle && !`${s.name} ${s.sponsor} ${s.description}`.toLowerCase().includes(needle)) return false;
    if (course && s.courses.length && !s.courses.includes(course)) return false;
    if (year && s.years.length && !s.years.includes(year)) return false;
    if (location && s.location !== location && s.location !== 'Batangas Province (All)') return false;
    if (deadline === 'closed' && !s.closed) return false;
    if (deadline === '30' && (s.closed || s.daysLeft > 30)) return false;
    if (deadline === '365' && (s.closed || s.daysLeft > 365)) return false;
    return true;
  });
  list.sort((a, b) => (a.closed - b.closed) || a.deadline.localeCompare(b.deadline));
  res.json({ scholarships: list });
}));

function cleanScholarship(b) {
  const name = needText(b.name, 'Name', 3, 120);
  const sponsor = needText(b.sponsor, 'Sponsor', 2, 120);
  const location = needText(b.location, 'Location', 1, 40); if (!LOCATIONS.includes(location)) fail('Choose a location from the list.');
  const deadline = needText(b.deadline, 'Deadline', 1, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || isNaN(new Date(deadline + 'T00:00:00'))) fail('Enter a valid deadline.');
  const description = typeof b.description === 'string' ? b.description.trim().slice(0, 1500) : '';
  const pickList = (v, allowed, label) => {
    const arr = Array.isArray(v) ? v : [];
    if (!arr.every(x => allowed.includes(x))) fail(`Invalid ${label}.`);
    return [...new Set(arr)];
  };
  const courses = pickList(b.courses, COURSES, 'course');
  const years = pickList(b.years, YEARS, 'year level');
  const docs = pickList(b.docs, GENERAL_DOCS, 'document');
  let slots = null;
  if (b.slots !== '' && b.slots != null) {
    slots = needNumber(b.slots, 'Slots');
    if (!Number.isInteger(slots) || slots < 1 || slots > 100000) fail('Slots must be a whole number of 1 or more, or left blank for unlimited.');
  }
  const input = Array.isArray(b.criteria) ? b.criteria : [];
  const criteria = CRITERIA.map(def => {
    const c = input.find(x => x && x.key === def.key) || {};
    const enabled = !!c.enabled;
    let weight = 0, min = null, max = null;
    if (enabled) {
      weight = needNumber(c.weight, `${def.label} weight`);
      if (weight <= 0 || weight > 100) fail(`${def.label} weight must be between 1 and 100.`);
      if (def.range) {
        min = needNumber(c.min, `${def.label} min value`); max = needNumber(c.max, `${def.label} max value`);
        if (min === max) fail(`${def.label}: min and max values must differ.`);
      }
      if (def.proof && def.proof !== 'priority' && !docs.includes(def.proof)) fail(`${def.label} needs the "${DOCS[def.proof]}" document to be required.`);
    } else if (def.range) {
      min = Number(c.min); max = Number(c.max);
      if (!Number.isFinite(min)) min = null;
      if (!Number.isFinite(max)) max = null;
    }
    return { key: def.key, enabled, weight, min, max };
  });
  if (!criteria.some(c => c.enabled)) fail('Enable at least one scoring criterion.');
  return { name, sponsor, location, deadline, description, slots, courses, years, docs, criteria };
}

app.post('/api/scholarships', needRole('admin'), wrap(async (req, res) => {
  const s = { id: uid(), ...cleanScholarship(req.body || {}), closedEarly: false, createdAt: new Date().toISOString() };
  await store.scholarships.insert(s);
  await audit(actorOf(req.user), 'scholarship.created', s.name);
  res.status(201).json({ scholarship: await scholarshipView(await store.scholarships.get(s.id)) });
}));

app.put('/api/scholarships/:id', needRole('admin'), wrap(async (req, res) => {
  const s = await store.scholarships.get(req.params.id);
  if (!s) fail('Scholarship not found.', 404);
  const clean = cleanScholarship(req.body || {});
  const approved = await store.applications.countApproved(s.id);
  if (clean.slots != null && clean.slots < approved) fail(`Slots cannot be lower than the ${approved} students already approved.`, 409);
  await store.scholarships.update({ id: s.id, ...clean });
  await audit(actorOf(req.user), 'scholarship.updated', clean.name);
  res.json({ scholarship: await scholarshipView(await store.scholarships.get(s.id)) });
}));

app.patch('/api/scholarships/:id/closed', needRole('admin'), wrap(async (req, res) => {
  const s = await store.scholarships.get(req.params.id);
  if (!s) fail('Scholarship not found.', 404);
  const closed = (req.body || {}).closed === true;
  await store.scholarships.setClosed(s.id, closed);
  await audit(actorOf(req.user), closed ? 'scholarship.closed' : 'scholarship.reopened', s.name);
  res.json({ scholarship: await scholarshipView(await store.scholarships.get(s.id)) });
}));

/* ------------------------------------------------------------------ *
 * Student applications (multipart/form-data via Multer)
 * ------------------------------------------------------------------ */
app.get('/api/applications/mine', needRole('student'), wrap(async (req, res) => {
  const apps = await store.applications.byUser(req.user.id);
  apps.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const allSch = await store.scholarships.all();
  const schMap = new Map(allSch.map(s => [s.id, s]));
  const mine = apps.map(a => {
    const s = schMap.get(a.scholarshipId);
    return { id: a.id, code: a.code, scholarshipId: a.scholarshipId, scholarship: s ? s.name : '(removed)', status: a.status, createdAt: a.createdAt };
  });
  res.json({ applications: mine });
}));

app.post('/api/applications', needRole('student'), appSubmitLimiter, upload.any(), wrap(async (req, res) => {
  const b = req.body || {};
  const s = await store.scholarships.get(b.scholarshipId);
  if (!s) fail('Choose a scholarship first.');
  if (deadlineInfo(s).closed) fail('This scholarship is already closed.');
  if (s.slots != null && (await store.applications.countApproved(s.id)) >= s.slots) {
    fail(`All ${s.slots} slots for this scholarship are already filled.`, 409);
  }
  const name = needText(b.name, 'Full name', 2, 80);
  // Lock application email, course, and year level to the signed-in student profile to prevent eligibility/notification spoofing
  const email = req.user.email.toLowerCase();
  const school = needText(b.school, 'School', 1, 120);
  const schoolType = needText(b.schoolType, 'School type', 1, 20); if (!SCHOOL_TYPES.includes(schoolType)) fail('Choose a school type.');
  const course = req.user.course || needText(b.course, 'Course', 1, 80);
  if (!COURSES.includes(course)) fail('Choose a course from the list.');
  const year = req.user.year || needText(b.year, 'Year level', 1, 20);
  if (!YEARS.includes(year)) fail('Choose a year level from the list.');
  const gwa = needNumber(b.gwa, 'GWA'); if (gwa < 1 || gwa > 5) fail('GWA must be between 1.00 and 5.00.');
  const income = needNumber(b.income, 'Household income'); if (income < 0 || income > 1e9) fail('Enter a valid household income.');
  const size = needNumber(b.size, 'Household size'); if (!Number.isInteger(size) || size < 1 || size > 30) fail('Household size must be a whole number from 1 to 30.');
  const essay = needText(b.essay, 'Essay', 20, 3000);
  const groups = Object.keys(PRIORITY_DOCS).filter(g => b[g] === true || b[g] === 'true' || b[g] === 'on');

  if (s.courses.length && !s.courses.includes(course)) fail('Your course is not eligible for this scholarship.');
  if (s.years.length && !s.years.includes(year)) fail('Your year level is not eligible for this scholarship.');
  const mine = await store.applications.byUser(req.user.id);
  if (mine.some(a => a.status === 'Approved')) fail('You already have an approved scholarship, so you cannot apply again.', 409);
  if (mine.some(a => a.scholarshipId === s.id)) fail('You already applied to this scholarship.', 409);

  const keys = requiredDocKeys(s, groups);
  const uploadedMap = new Map();
  for (const f of (req.files || [])) {
    uploadedMap.set(f.fieldname, f);
  }
  const files = {};
  for (const k of keys) {
    const file = uploadedMap.get(k) || uploadedMap.get('doc_' + k);
    files[k] = validateUploadedFile(file, DOCS[k]);
  }

  const id = uid();
  const docs = {};
  const written = [];
  let code;
  try {
    for (const k of keys) {
      const f = files[k];
      const file = `${id}_${k}.${f.ext}`;
      try {
        fs.writeFileSync(path.join(UPLOAD_DIR, file), f.buf);
        written.push(file);
      } catch { /* ignore disk write error on read-only/ephemeral hosts; fileData is stored in DB */ }
      docs[k] = { status: 'Pending', note: '', filename: f.name, file, sha256: sha(f.buf), rejections: 0, fileData: f.buf };
    }
    await store.documents.ensureReady();
    await store.transaction(async () => {
      const num = await store.applications.nextNumber();
      code = `SCH-${new Date().getFullYear()}-${String(num).padStart(4, '0')}`;
      await store.applications.insert({
        id, code, userId: req.user.id, scholarshipId: s.id, name, email, school, schoolType, course, year, gwa, income, size,
        groups, essay, essayScore: null, status: 'Submitted', decisionNote: '', createdAt: new Date().toISOString(), decidedAt: null, docs
      });
    });
  } catch (err) {
    written.forEach(removeFile);
    throw err;
  }
  await audit(actorOf(req.user), 'application.submitted', code, s.name);
  res.status(201).json({ code });
}));

app.get('/api/track/:code', needRole('student'), wrap(async (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  if (!/^SCH-\d{4}-\d{4,}$/.test(code)) fail('That application code is not valid.');
  const a = await store.applications.getByCode(code);
  // RA 10173 privacy: only the owning student can view their application status and documents
  if (!a || a.userId !== req.user.id) fail('No application found with that code.', 404);
  const s = await store.scholarships.get(a.scholarshipId);
  const decided = a.status === 'Approved' || a.status === 'Declined';
  res.json({
    id: a.id, mine: true, code: a.code, status: a.status, scholarship: s ? s.name : '(removed)', submittedAt: a.createdAt,
    decisionNote: a.decisionNote || '',
    canWithdraw: a.status === 'Submitted',
    docs: Object.entries(a.docs).map(([k, d]) => ({
      key: k, label: DOCS[k] || k, status: d.status, note: d.note || '',
      filename: d.filename || '',
      hasFile: !!d.file, canReupload: !decided && d.status === 'Rejected'
    }))
  });
}));

// Student replaces a rejected document via multipart/form-data
app.put('/api/applications/:id/docs/:key', needRole('student'), appSubmitLimiter, upload.single('file'), wrap(async (req, res) => {
  const a = await store.applications.get(req.params.id);
  if (!a || a.userId !== req.user.id) fail('Application not found.', 404);
  if (a.status === 'Approved' || a.status === 'Declined') fail('This application has already been decided.', 409);
  const d = a.docs[req.params.key];
  if (!d) fail('Document not found.', 404);
  if (d.status !== 'Rejected') fail('Only rejected documents can be replaced.', 409);

  const f = validateUploadedFile(req.file, DOCS[req.params.key]);
  const file = `${a.id}_${req.params.key}_${Date.now()}.${f.ext}`;
  try { fs.writeFileSync(path.join(UPLOAD_DIR, file), f.buf); } catch { /* stored in DB */ }
  const oldHash = d.sha256 ? d.sha256.slice(0, 12) : 'n/a';
  const oldFile = d.file;
  Object.assign(d, { status: 'Pending', note: '', filename: f.name, file, sha256: sha(f.buf), fileData: f.buf });
  await store.applications.save(a);
  removeFile(oldFile);
  await audit(actorOf(req.user), 'document.replaced', `${a.code}/${req.params.key}`, `sha256 ${oldHash} -> ${d.sha256.slice(0, 12)}`);
  res.json({ ok: true });
}));

app.delete('/api/applications/:id', needRole('student'), wrap(async (req, res) => {
  const a = await store.applications.get(req.params.id);
  if (!a || a.userId !== req.user.id) fail('Application not found.', 404);
  if (a.status !== 'Submitted') fail('Only applications that have not been reviewed yet can be withdrawn.', 409);
  await store.applications.delete(a.id);
  Object.values(a.docs).forEach(d => removeFile(d.file));
  await audit(actorOf(req.user), 'application.withdrawn', a.code);
  res.json({ ok: true });
}));

app.get('/api/files/:id/:key', needUser, wrap(async (req, res) => {
  const a = await store.applications.get(req.params.id);
  if (!a || (req.user.role !== 'admin' && a.userId !== req.user.id)) fail('File not found.', 404);
  const d = a.docs[req.params.key];
  if (!d || !d.file) fail('File not found.', 404);
  const fullPath = path.resolve(UPLOAD_DIR, path.basename(d.file));
  const ext = path.extname(d.file).slice(1).toLowerCase();
  res.set({ 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Disposition': `inline; filename="${String(d.filename).replace(/"/g, '')}"` });
  if (fs.existsSync(fullPath)) {
    return res.sendFile(fullPath);
  }
  const blob = await store.documents.getData(a.id, req.params.key);
  if (!blob) fail('File not found.', 404);
  res.send(blob);
}));

/* ------------------------------------------------------------------ *
 * Admin routes (all protected by needRole('admin'))
 * ------------------------------------------------------------------ */
const STATUSES = ['Submitted', 'Under review', 'Approved', 'Declined'];

app.get('/api/admin/applications', needRole('admin'), wrap(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  const status = String(req.query.status || '');
  const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize, 10) || 8));
  const ctx = await makeCtx();
  let list = ctx.apps.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (status && STATUSES.includes(status)) list = list.filter(a => a.status === status);
  if (q) list = list.filter(a => `${a.code} ${a.id} ${a.name} ${a.email}`.toLowerCase().includes(q));
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const all = ctx.apps;
  res.json({
    applications: list.slice((page - 1) * pageSize, page * pageSize).map(a => adminView(a, ctx)),
    total, page, pages, pageSize,
    stats: {
      total: all.length,
      submitted: all.filter(a => a.status === 'Submitted').length,
      review: all.filter(a => a.status === 'Under review').length,
      approved: all.filter(a => a.status === 'Approved').length
    }
  });
}));

async function loadApp(req) {
  const a = await store.applications.get(req.params.id);
  if (!a) fail('Application not found.', 404);
  return a;
}
const bump = (a) => { if (a.status === 'Submitted') a.status = 'Under review'; };
const lockIfDecided = (a) => { if (a.status === 'Approved' || a.status === 'Declined') fail('Clear the decision first to change this application.', 409); };
async function viewOf(id) {
  const [appRow, ctx] = await Promise.all([store.applications.get(id), makeCtx()]);
  return adminView(appRow, ctx);
}

app.patch('/api/admin/applications/:id/docs/:key', needRole('admin'), wrap(async (req, res) => {
  const a = await loadApp(req); lockIfDecided(a);
  const d = a.docs[req.params.key];
  if (!d) fail('Document not found.', 404);
  const { status: st, note } = req.body || {};
  if (!['Verified', 'Rejected', 'Pending'].includes(st)) fail('Invalid document status.');
  if (st === 'Verified' && !d.file) fail('There is no uploaded file to verify.');
  let reason = '';
  if (st === 'Rejected') {
    reason = typeof note === 'string' ? note.trim() : '';
    if (reason.length < 3) fail('Give the student a short reason for rejecting this document.');
    if (reason.length > 300) fail('The reason is too long (300 characters max).');
    if (d.status !== 'Rejected') d.rejections = (d.rejections || 0) + 1;
  }
  d.status = st; d.note = reason; bump(a);
  await store.applications.save(a);
  await audit(actorOf(req.user), 'document.' + st.toLowerCase(), `${a.code}/${req.params.key}`, reason);

  let emailSent = null;
  if (st === 'Rejected') {
    const s = await store.scholarships.get(a.scholarshipId);
    const docLabel = DOCS[req.params.key] || req.params.key;
    const schName = s ? s.name : 'your scholarship';
    const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    emailSent = await sendMail({
      to: a.email,
      subject: `Action Required (${a.code}): Please re-upload ${docLabel}`,
      text: `Hello ${a.name},\n\nYour uploaded document "${docLabel}" for ${schName} (Application ${a.code}) requires re-submission for re-evaluation.\n\nReason from the scholarship office:\n${reason}\n\nHow to re-upload:\n1. Log in to Scholarship Sync.\n2. Go to "Track application" and select ${a.code}.\n3. Click "Re-upload" next to ${docLabel} and attach a clearer/valid JPG, PNG, or PDF copy.\n\nOnce re-uploaded, the scholarship office will re-evaluate your document.`,
      html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1e2649">
        <h2 style="margin:0 0 12px;color:#1859a6">Scholarship Sync — Document Re-evaluation Needed</h2>
        <p>Hello ${escHtml(a.name)},</p>
        <p>Your uploaded document <strong>${escHtml(docLabel)}</strong> for <strong>${escHtml(schName)}</strong> (Application <code>${escHtml(a.code)}</code>) was rejected and needs to be re-uploaded for re-evaluation.</p>
        <div style="background:#fff5f5;border-left:4px solid #b4434e;padding:12px 16px;margin:16px 0;border-radius:4px">
          <strong style="color:#b4434e">Reason from the scholarship office:</strong><br>
          <span>${escHtml(reason)}</span>
        </div>
        <p><strong>How to re-upload:</strong></p>
        <ol style="padding-left:20px;line-height:1.6">
          <li>Log in to Scholarship Sync.</li>
          <li>Open <strong>Track application</strong> and select <strong>${escHtml(a.code)}</strong>.</li>
          <li>Click <strong>Re-upload</strong> next to <strong>${escHtml(docLabel)}</strong> and upload a valid JPG, PNG, or PDF file (up to 5 MB).</li>
        </ol>
        <p style="font-size:13px;color:#5b677e">Once submitted, your document status will return to Pending for admin re-evaluation.</p>
      </div>`
    });
  }

  res.json({ application: await viewOf(a.id), ...(emailSent !== null ? { emailSent } : {}) });
}));

app.patch('/api/admin/applications/:id/essay', needRole('admin'), wrap(async (req, res) => {
  const a = await loadApp(req); lockIfDecided(a);
  const v = (req.body || {}).score;
  if (v === null || v === '') a.essayScore = null;
  else {
    const n = needNumber(v, 'Essay score');
    if (n < 0 || n > 100) fail('Essay score must be between 0 and 100.');
    a.essayScore = Math.round(n * 10) / 10;
  }
  bump(a);
  await store.applications.save(a);
  await audit(actorOf(req.user), 'essay.scored', a.code, String(a.essayScore));
  res.json({ application: await viewOf(a.id) });
}));

app.patch('/api/admin/applications/:id/decision', needRole('admin'), wrap(async (req, res) => {
  const a = await loadApp(req);
  const { decision: d, note } = req.body || {};
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length > 300) fail('The note is too long (300 characters max).');
  const s = await store.scholarships.get(a.scholarshipId);
  if (d === 'approved') {
    if (Object.values(a.docs).some(x => x.status !== 'Verified')) fail('Verify every required document before approving.', 409);
    const essayEnabled = s && Array.isArray(s.criteria) && s.criteria.some(c => c.key === 'essay' && c.enabled && c.weight > 0);
    if (essayEnabled && a.essayScore === null) fail('Score the essay before approving this application.', 409);
    const userApps = await store.applications.byUser(a.userId);
    if (userApps.some(x => x.id !== a.id && x.status === 'Approved')) fail('This student already has an approved scholarship.', 409);
    if (s && s.slots != null && a.status !== 'Approved' && (await store.applications.countApproved(s.id)) >= s.slots) {
      fail(`All ${s.slots} slots for this scholarship are already filled.`, 409);
    }
    a.status = 'Approved'; a.decisionNote = text;
  } else if (d === 'declined') {
    a.status = 'Declined'; a.decisionNote = text;
  } else if (d === 'none') {
    a.status = 'Under review'; a.decisionNote = '';
  } else {
    fail('Invalid decision.');
  }
  a.decidedAt = d === 'none' ? null : new Date().toISOString();
  await store.applications.save(a);
  await audit(actorOf(req.user), d === 'none' ? 'decision.cleared' : 'decision.' + d, a.code, text);
  if (d !== 'none') {
    sendMail({
      to: a.email,
      subject: `Your scholarship application ${a.code}: ${a.status}`,
      text: `Hello ${a.name},\n\nYour application ${a.code} for ${s ? s.name : 'the scholarship'} was ${a.status.toLowerCase()}.${text ? '\n\nNote from the scholarship office: ' + text : ''}\n\nYou can track it any time on Scholarship Sync.`
    });
  }
  res.json({ application: await viewOf(a.id) });
}));

app.get('/api/admin/audit', needRole('admin'), wrap(async (req, res) => {
  const pageSize = 20;
  const all = await store.audit.all();
  const newest = all.slice().reverse();
  const total = newest.length, pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  res.json({ entries: newest.slice((page - 1) * pageSize, page * pageSize), total, page, pages, pageSize, chain: await verifyAudit() });
}));

app.get('/api/admin/export.csv', needRole('admin'), wrap(async (req, res) => {
  const head = ['Code', 'Submitted', 'Name', 'Email', 'School', 'School type', 'Course', 'Year', 'Scholarship', 'GWA', 'Monthly income', 'Household size', 'Income per person', 'Priority groups', 'Documents verified', 'Essay score', 'Score', 'Rank', 'Status', 'Decision note', 'Flags'];
  const ctx = await makeCtx();
  const rows = ctx.apps.map(a => adminView(a, ctx)).map(a => [
    a.code, a.createdAt, a.name, a.email, a.school, a.schoolType, a.course, a.year, a.scholarship, a.gwa, a.income, a.size, a.perCapita,
    a.groups.join('; '), `${a.verifiedCount}/${a.docCount}`, a.essayScore ?? '', a.score, `${a.rank}/${a.rankOf}`, a.status, a.decisionNote, a.flags.join(' | ')]);
  await audit(actorOf(req.user), 'export.csv', `${rows.length} applications`);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="applications-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.send('\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n'));
}));

app.get('/api/admin/equity', needRole('admin'), wrap(async (req, res) => {
  const apps = await store.applications.all();
  const group = (label, test) => {
    const m = apps.filter(test);
    const approved = m.filter(a => a.status === 'Approved').length;
    const decided = m.filter(a => a.status === 'Approved' || a.status === 'Declined').length;
    return { label, applications: m.length, approved, decided, rate: decided ? Math.round((approved / decided) * 1000) / 10 : null };
  };
  const approved = apps.filter(a => a.status === 'Approved').length;
  const declined = apps.filter(a => a.status === 'Declined').length;
  res.json({
    totals: {
      applications: apps.length, approved, declined, pending: apps.length - approved - declined,
      rate: approved + declined ? Math.round((approved / (approved + declined)) * 1000) / 10 : null
    },
    traits: [
      group('PWD', a => a.groups.includes('pwd')),
      group('First-generation', a => a.groups.includes('firstgen')),
      group('No priority group', a => a.groups.length === 0)
    ],
    income: INCOME_BANDS.map(([label, low, high]) => group(label, a => a.income >= low && a.income < high)),
    school: SCHOOL_TYPES.map(t => group(t, a => a.schoolType === t))
  });
}));

app.get('/api/admin/analytics', needRole('admin'), wrap(async (req, res) => {
  const [apps, schs] = await Promise.all([store.applications.all(), store.scholarships.all()]);
  res.json(buildAnalytics(apps, schs, { computeScore, deadlineInfo }));
}));

/* ------------------------------------------------------------------ *
 * Static client, dedicated unlinked admin route, & error handling
 * ------------------------------------------------------------------ */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use('/vendor/chart.js', express.static(path.join(__dirname, 'node_modules', 'chart.js', 'dist')));
app.use(express.static(path.join(__dirname, 'public')));

// Dedicated unlinked admin login route (no links from public pages)
app.get(['/portal-admin', '/admin-login'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Uploaded file is larger than 5 MB.' });
    return res.status(400).json({ error: 'Invalid file upload.' });
  }
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request payload is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on the server.' });
});

if (require.main === module) {
  (async () => {
    try {
      await store.ping();
      await store.sessions.purgeExpired();
      await store.resets.purgeExpired();
      app.listen(PORT, () => {
        console.log(`Scholarship Sync running at http://localhost:${PORT}`);
        verifyMailer();
      });
    } catch (err) {
      console.error('Failed to connect to MariaDB/MySQL:', err.message);
      process.exit(1);
    }
  })();
}

module.exports = app;
