'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { COURSES, YEARS, LOCATIONS, SCHOOL_TYPES, DOCS, GENERAL_DOCS, PRIORITY_DOCS, CRITERIA, DEFAULT_CRITERIA, INCOME_BANDS } = require('./config');
const store = require('./db'); // SQLite database (tables, demo data and the functions used below)
const { hashPassword, checkPassword, createLimiter } = require('./security');
const { computeScore } = require('./scoring');
const { buildAnalytics } = require('./analytics');
const { fail, needText, needNumber, deadlineInfo, csvCell } = require('./utils');
const { sendMail } = require('./mailer');

const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const UPLOAD_DIR = store.UPLOAD_DIR;
const AUDIT_FILE = path.join(store.DATA_DIR, 'audit.log');
const MAX_FILE = 5 * 1024 * 1024;
const uid = () => crypto.randomUUID();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tokenKey = (token) => crypto.createHash('sha256').update(token).digest('hex'); // only hashes of tokens are stored
const DUMMY_PASSWORD = hashPassword('not-a-real-password'); // checked when the e-mail is unknown, so timing does not reveal accounts

/* ------------------------------------------------------------------ *
 * Tamper-evident audit log: every entry stores the hash of the previous one
 * ------------------------------------------------------------------ */
const auditHash = (e) => crypto.createHash('sha256').update(JSON.stringify([e.seq, e.at, e.actor, e.action, e.target, e.detail, e.prev])).digest('hex');
const actorOf = (u) => (u ? `${u.role}:${u.email}` : 'anonymous');
function audit(actor, action, target, detail = '') {
  const last = store.audit.last();
  const e = { seq: last ? last.seq + 1 : 1, at: new Date().toISOString(), actor, action, target: String(target), detail: String(detail).slice(0, 300), prev: last ? last.hash : 'GENESIS' };
  e.hash = auditHash(e);
  store.audit.append(e);
  try { fs.appendFileSync(AUDIT_FILE, JSON.stringify(e) + '\n'); } catch (err) { console.error('audit.log write failed', err.message); }
}
function verifyAudit() {
  let prev = 'GENESIS';
  const all = store.audit.all();
  for (const e of all) { if (e.prev !== prev || auditHash(e) !== e.hash) return { intact: false, brokenAt: e.seq, entries: all.length }; prev = e.hash; }
  return { intact: true, entries: all.length, head: prev };
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */
const publicUser = (u) => ({ id: u.id, role: u.role, name: u.name, email: u.email, course: u.course || '', year: u.year || '', school: u.school || '' });

function scholarshipView(s) {
  return { ...s, ...deadlineInfo(s), slotsLeft: s.slots == null ? null : Math.max(0, s.slots - store.applications.countApproved(s.id)) };
}

function requiredDocKeys(s, groups) {
  const keys = [...s.docs];
  for (const g of groups) if (PRIORITY_DOCS[g] && !keys.includes(PRIORITY_DOCS[g])) keys.push(PRIORITY_DOCS[g]);
  return keys;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const norm = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();

// One snapshot of the data for a request: all applications, all scholarships and (cached) scores
function makeCtx() {
  const apps = store.applications.all();
  const sch = new Map(store.scholarships.all().map(s => [s.id, s]));
  const scores = new Map();
  const score = (a) => {
    if (!scores.has(a.id)) scores.set(a.id, computeScore(a, sch.get(a.scholarshipId)));
    return scores.get(a.id);
  };
  return { apps, sch, score };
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
  const docs = Object.entries(a.docs).map(([key, d]) => ({ key, label: DOCS[key] || key, status: d.status, note: d.note || '', filename: d.filename, hasFile: !!d.file }));
  // rank by verified score; ties: earlier submission first
  const same = ctx.apps.filter(x => x.scholarshipId === a.scholarshipId)
    .sort((p, q) => ctx.score(q) - ctx.score(p) || p.createdAt.localeCompare(q.createdAt));
  return {
    id: a.id, code: a.code, createdAt: a.createdAt, name: a.name, email: a.email, school: a.school, schoolType: a.schoolType,
    course: a.course, year: a.year, gwa: a.gwa, income: a.income, size: a.size, perCapita: Math.round(a.income / a.size),
    groups: a.groups, essay: a.essay, essayScore: a.essayScore, status: a.status, decisionNote: a.decisionNote || '',
    scholarship: s ? s.name : '(removed)', score: ctx.score(a), rank: same.findIndex(x => x.id === a.id) + 1, rankOf: same.length,
    slots: s ? s.slots : null, slotsLeft: s && s.slots != null ? Math.max(0, s.slots - store.applications.countApproved(s.id)) : null,
    flags: flagsFor(a, ctx), docs,
    verifiedCount: docs.filter(d => d.status === 'Verified').length, docCount: docs.length
  };
}

/* ---- file handling ---- */
function sniff(buf) {
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 5 && buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}
const MIME = { jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };
function decodeFile(f, label) {
  if (!f || typeof f.data !== 'string') fail(`${label} is missing.`);
  const b64 = f.data.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0) fail(`${label} is empty.`);
  if (buf.length > MAX_FILE) fail(`${label} is larger than 5 MB.`);
  const ext = sniff(buf);
  if (!ext) fail(`${label} must be a JPG, PNG or PDF file.`);
  return { buf, ext, name: String(f.name || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 80) };
}
const removeFile = (name) => { if (name) fs.unlink(path.join(UPLOAD_DIR, name), () => {}); };

/* ------------------------------------------------------------------ *
 * App, sessions, security
 * ------------------------------------------------------------------ */
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-src https://www.google.com; frame-ancestors 'none'"
  });
  next();
});
app.use(express.json({ limit: '50mb' }));

const SESSION_MS = 7 * 864e5;
store.sessions.purgeExpired();
store.resets.purgeExpired();

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  store.sessions.create(tokenKey(token), user.id, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${IS_PROD ? '; Secure' : ''}`);
}
app.use((req, res, next) => {
  const token = parseCookies(req).sid;
  const s = token && store.sessions.get(tokenKey(token));
  if (s && s.expires > Date.now()) {
    req.user = store.users.findById(s.userId);
    req.token = token;
  } else if (s) store.sessions.delete(tokenKey(token));
  next();
});
const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in.' }));
const needRole = (role) => (req, res, next) => (!req.user ? res.status(401).json({ error: 'Please log in.' })
  : req.user.role !== role ? res.status(403).json({ error: 'You do not have access to this.' }) : next());

const hits = new Map();
const RELAX = process.env.NODE_ENV === 'test' ? 1000 : 1; // the automated tests make many requests quickly
function limit(max, windowMs) {
  return (req, res, next) => {
    const k = req.ip + req.path, now = Date.now();
    if (hits.size > 500) {
      for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
    }
    const h = hits.get(k) && hits.get(k).reset > now ? hits.get(k) : { n: 0, reset: now + windowMs };
    h.n++; hits.set(k, h);
    if (h.n > max * RELAX) return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    next();
  };
}
const loginLimiter = createLimiter(8, 15 * 60e3); // 8 wrong passwords per ip + e-mail, then a 15 minute wait
const wrap = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res, next)).catch(next); }; // for async handlers

/* ------------------------------------------------------------------ *
 * Public + auth routes
 * ------------------------------------------------------------------ */
app.get('/api/options', (req, res) => res.json({
  courses: COURSES, years: YEARS, locations: LOCATIONS, schoolTypes: SCHOOL_TYPES,
  docs: DOCS, generalDocs: GENERAL_DOCS, priorityDocs: PRIORITY_DOCS, criteria: CRITERIA, defaultCriteria: DEFAULT_CRITERIA
}));

app.get('/api/auth/me', (req, res) => res.json({ user: req.user ? publicUser(req.user) : null }));

app.post('/api/auth/signup', limit(20, 15 * 60e3), (req, res) => {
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
  if (store.users.findByEmail(email)) fail('An account with this e-mail already exists.', 409);
  const user = { id: uid(), role: 'student', name, email, course, year, school, consentAt: new Date().toISOString(), password: hashPassword(pw) };
  store.users.insert(user);
  audit(actorOf(user), 'account.created', email, 'consent recorded');
  startSession(res, user);
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', limit(15, 15 * 60e3), (req, res) => {
  const b = req.body || {};
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const pw = typeof b.password === 'string' ? b.password : '';
  if (!email || !pw) fail('Enter your e-mail and password.');
  const key = req.ip + '|' + email;
  const wait = loginLimiter.minutesLeft(key);
  if (wait) fail(`Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`, 429);
  const user = store.users.findByEmail(email);
  const ok = checkPassword(pw, user ? user.password : DUMMY_PASSWORD);
  if (!user || !ok || (b.role && user.role !== b.role)) {
    loginLimiter.hit(key);
    fail('Incorrect e-mail or password for this account type.', 401);
  }
  loginLimiter.clear(key);
  startSession(res, user);
  if (user.role === 'admin') audit(actorOf(user), 'auth.login', email);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.token) store.sessions.delete(tokenKey(req.token));
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.post('/api/auth/forgot', limit(8, 15 * 60e3), wrap(async (req, res) => {
  const email = needText((req.body || {}).email, 'E-mail', 1, 120).toLowerCase();
  const user = store.users.findByEmail(email);
  const out = { message: 'If that e-mail has an account, a reset code has been sent.' };
  if (user) {
    const token = crypto.randomBytes(16).toString('hex');
    store.resets.create(tokenKey(token), user.id, Date.now() + 30 * 60e3);
    const sent = await sendMail({
      to: user.email, subject: 'Scholarship Sync password reset',
      text: `Hello ${user.name},\n\nYour password reset code is:\n\n${token}\n\nIt expires in 30 minutes. If you did not ask for this, you can ignore this e-mail.`
    });
    if (!IS_PROD && !sent) out.devToken = token; // development only: shown on screen when no e-mail was sent
  }
  res.json(out);
}));

app.post('/api/auth/reset', limit(10, 15 * 60e3), (req, res) => {
  const b = req.body || {};
  const key = tokenKey(String(b.token || ''));
  const r = store.resets.get(key);
  if (!r || r.expires < Date.now()) fail('That reset code is invalid or has expired.');
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 200) fail('Password must be at least 8 characters.');
  const user = store.users.findById(r.userId);
  if (!user) fail('That reset code is invalid or has expired.');
  store.users.setPassword(user.id, hashPassword(pw));
  store.resets.delete(key);
  store.sessions.deleteForUser(user.id);
  audit(actorOf(user), 'auth.password_reset', user.email);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', needUser, limit(10, 15 * 60e3), (req, res) => {
  const b = req.body || {};
  if (!checkPassword(typeof b.current === 'string' ? b.current : '', req.user.password)) fail('Your current password is incorrect.', 401);
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 200) fail('New password must be at least 8 characters.');
  if (pw === b.current) fail('Choose a password different from the current one.');
  store.users.setPassword(req.user.id, hashPassword(pw));
  store.sessions.deleteForUser(req.user.id, tokenKey(req.token)); // log out every other device
  audit(actorOf(req.user), 'auth.password_changed', req.user.email);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ *
 * Scholarships
 * ------------------------------------------------------------------ */
app.get('/api/scholarships', needUser, (req, res) => {
  const { q = '', course = '', year = '', location = '', deadline = '' } = req.query;
  const needle = String(q).toLowerCase().trim();
  const list = store.scholarships.all().map(scholarshipView).filter(s => {
    if (needle && !`${s.name} ${s.sponsor} ${s.description}`.toLowerCase().includes(needle)) return false;
    if (course && s.courses.length && !s.courses.includes(course)) return false;
    if (year && s.years.length && !s.years.includes(year)) return false;
    if (location && s.location !== location && s.location !== 'Nationwide') return false;
    if (deadline === 'closed' && !s.closed) return false;
    if (deadline === '30' && (s.closed || s.daysLeft > 30)) return false;
    if (deadline === '365' && (s.closed || s.daysLeft > 365)) return false;
    return true;
  });
  list.sort((a, b) => (a.closed - b.closed) || a.deadline.localeCompare(b.deadline));
  res.json({ scholarships: list });
});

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
    } else if (def.range) { min = Number(c.min); max = Number(c.max); if (!Number.isFinite(min)) min = null; if (!Number.isFinite(max)) max = null; }
    return { key: def.key, enabled, weight, min, max };
  });
  if (!criteria.some(c => c.enabled)) fail('Enable at least one scoring criterion.');
  return { name, sponsor, location, deadline, description, slots, courses, years, docs, criteria };
}

app.post('/api/scholarships', needRole('admin'), (req, res) => {
  const s = { id: uid(), ...cleanScholarship(req.body || {}), closedEarly: false, createdAt: new Date().toISOString() };
  store.scholarships.insert(s);
  audit(actorOf(req.user), 'scholarship.created', s.name);
  res.status(201).json({ scholarship: scholarshipView(store.scholarships.get(s.id)) });
});

app.put('/api/scholarships/:id', needRole('admin'), (req, res) => {
  const s = store.scholarships.get(req.params.id);
  if (!s) fail('Scholarship not found.', 404);
  const clean = cleanScholarship(req.body || {});
  const approved = store.applications.countApproved(s.id);
  if (clean.slots != null && clean.slots < approved) fail(`Slots cannot be lower than the ${approved} students already approved.`, 409);
  store.scholarships.update({ id: s.id, ...clean });
  audit(actorOf(req.user), 'scholarship.updated', clean.name);
  res.json({ scholarship: scholarshipView(store.scholarships.get(s.id)) });
});

app.patch('/api/scholarships/:id/closed', needRole('admin'), (req, res) => {
  const s = store.scholarships.get(req.params.id);
  if (!s) fail('Scholarship not found.', 404);
  const closed = (req.body || {}).closed === true;
  store.scholarships.setClosed(s.id, closed);
  audit(actorOf(req.user), closed ? 'scholarship.closed' : 'scholarship.reopened', s.name);
  res.json({ scholarship: scholarshipView(store.scholarships.get(s.id)) });
});

/* ------------------------------------------------------------------ *
 * Student applications
 * ------------------------------------------------------------------ */
app.get('/api/applications/mine', needRole('student'), (req, res) => {
  const mine = store.applications.byUser(req.user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(a => {
    const s = store.scholarships.get(a.scholarshipId);
    return { id: a.id, code: a.code, scholarshipId: a.scholarshipId, scholarship: s ? s.name : '(removed)', status: a.status, createdAt: a.createdAt };
  });
  res.json({ applications: mine });
});

app.post('/api/applications', needRole('student'), limit(30, 15 * 60e3), (req, res) => {
  const b = req.body || {};
  const s = store.scholarships.get(b.scholarshipId);
  if (!s) fail('Choose a scholarship first.');
  if (deadlineInfo(s).closed) fail('This scholarship is already closed.');
  const name = needText(b.name, 'Full name', 2, 80);
  const email = needText(b.email, 'Email', 1, 120).toLowerCase(); if (!EMAIL_RE.test(email)) fail('Enter a valid email.');
  const school = needText(b.school, 'School', 1, 120);
  const schoolType = needText(b.schoolType, 'School type', 1, 20); if (!SCHOOL_TYPES.includes(schoolType)) fail('Choose a school type.');
  const course = needText(b.course, 'Course', 1, 80); if (!COURSES.includes(course)) fail('Choose a course from the list.');
  const year = needText(b.year, 'Year level', 1, 20); if (!YEARS.includes(year)) fail('Choose a year level from the list.');
  const gwa = needNumber(b.gwa, 'GWA'); if (gwa < 1 || gwa > 5) fail('GWA must be between 1.00 and 5.00.');
  const income = needNumber(b.income, 'Household income'); if (income < 0 || income > 1e9) fail('Enter a valid household income.');
  const size = needNumber(b.size, 'Household size'); if (!Number.isInteger(size) || size < 1 || size > 30) fail('Household size must be a whole number from 1 to 30.');
  const essay = needText(b.essay, 'Essay', 20, 3000);
  const groups = Object.keys(PRIORITY_DOCS).filter(g => b[g] === true);

  if (s.courses.length && !s.courses.includes(course)) fail('Your course is not eligible for this scholarship.');
  if (s.years.length && !s.years.includes(year)) fail('Your year level is not eligible for this scholarship.');
  const mine = store.applications.byUser(req.user.id);
  if (mine.some(a => a.status === 'Approved')) fail('You already have an approved scholarship, so you cannot apply again.', 409);
  if (mine.some(a => a.scholarshipId === s.id)) fail('You already applied to this scholarship.', 409);

  const keys = requiredDocKeys(s, groups);
  const files = {};
  const incoming = b.docs && typeof b.docs === 'object' ? b.docs : {};
  for (const k of keys) files[k] = decodeFile(incoming[k], DOCS[k]);

  const id = uid();
  const docs = {};
  const written = [];
  let code;
  try {
    for (const k of keys) {
      const f = files[k];
      const file = `${id}_${k}.${f.ext}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, file), f.buf);
      written.push(file);
      docs[k] = { status: 'Pending', note: '', filename: f.name, file, sha256: sha(f.buf), rejections: 0 };
    }
    store.transaction(() => {
      code = `SCH-${new Date().getFullYear()}-${String(store.applications.nextNumber()).padStart(4, '0')}`;
      store.applications.insert({
        id, code, userId: req.user.id, scholarshipId: s.id, name, email, school, schoolType, course, year, gwa, income, size,
        groups, essay, essayScore: null, status: 'Submitted', decisionNote: '', createdAt: new Date().toISOString(), decidedAt: null, docs
      });
    });
  } catch (err) {
    written.forEach(removeFile); // do not leave uploaded files behind if saving failed
    throw err;
  }
  audit(actorOf(req.user), 'application.submitted', code, s.name);
  res.status(201).json({ code });
});

// Status lookup by code. Anyone signed in as a student sees status only; the owner also gets notes and actions.
app.get('/api/track/:code', needRole('student'), (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  if (!/^SCH-\d{4}-\d{4,}$/.test(code)) fail('That application code is not valid.');
  const a = store.applications.getByCode(code);
  if (!a) fail('No application found with that code.', 404);
  const s = store.scholarships.get(a.scholarshipId);
  const mine = a.userId === req.user.id;
  const decided = a.status === 'Approved' || a.status === 'Declined';
  res.json({
    id: mine ? a.id : undefined, mine, code: a.code, status: a.status, scholarship: s ? s.name : '(removed)', submittedAt: a.createdAt,
    decisionNote: mine ? a.decisionNote || '' : '',
    canWithdraw: mine && a.status === 'Submitted',
    docs: Object.entries(a.docs).map(([k, d]) => ({
      key: k, label: DOCS[k] || k, status: d.status, note: mine ? d.note || '' : '',
      hasFile: mine && !!d.file, canReupload: mine && !decided && d.status === 'Rejected'
    }))
  });
});

// Student replaces a document an admin rejected
app.put('/api/applications/:id/docs/:key', needRole('student'), limit(30, 15 * 60e3), (req, res) => {
  const a = store.applications.get(req.params.id);
  if (!a || a.userId !== req.user.id) fail('Application not found.', 404);
  if (a.status === 'Approved' || a.status === 'Declined') fail('This application has already been decided.', 409);
  const d = a.docs[req.params.key];
  if (!d) fail('Document not found.', 404);
  if (d.status !== 'Rejected') fail('Only rejected documents can be replaced.', 409);
  const f = decodeFile((req.body || {}).file, DOCS[req.params.key]);
  const file = `${a.id}_${req.params.key}_${Date.now()}.${f.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), f.buf);
  const oldHash = d.sha256 ? d.sha256.slice(0, 12) : 'n/a';
  const oldFile = d.file;
  Object.assign(d, { status: 'Pending', note: '', filename: f.name, file, sha256: sha(f.buf) });
  store.applications.save(a);
  removeFile(oldFile);
  audit(actorOf(req.user), 'document.replaced', `${a.code}/${req.params.key}`, `sha256 ${oldHash} -> ${d.sha256.slice(0, 12)}`);
  res.json({ ok: true });
});

// Student withdraws an application that has not been reviewed yet
app.delete('/api/applications/:id', needRole('student'), (req, res) => {
  const a = store.applications.get(req.params.id);
  if (!a || a.userId !== req.user.id) fail('Application not found.', 404);
  if (a.status !== 'Submitted') fail('Only applications that have not been reviewed yet can be withdrawn.', 409);
  store.applications.delete(a.id);
  Object.values(a.docs).forEach(d => removeFile(d.file));
  audit(actorOf(req.user), 'application.withdrawn', a.code);
  res.json({ ok: true });
});

app.get('/api/files/:id/:key', needUser, (req, res) => {
  const a = store.applications.get(req.params.id);
  if (!a || (req.user.role !== 'admin' && a.userId !== req.user.id)) fail('File not found.', 404);
  const d = a.docs[req.params.key];
  if (!d || !d.file) fail('File not found.', 404);
  const fullPath = path.join(UPLOAD_DIR, d.file);
  if (!fs.existsSync(fullPath)) fail('File not found.', 404);
  const ext = path.extname(d.file).slice(1);
  res.set({ 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Disposition': `inline; filename="${String(d.filename).replace(/"/g, '')}"` });
  res.sendFile(fullPath);
});

/* ------------------------------------------------------------------ *
 * Admin
 * ------------------------------------------------------------------ */
const STATUSES = ['Submitted', 'Under review', 'Approved', 'Declined'];

app.get('/api/admin/applications', needRole('admin'), (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  const status = String(req.query.status || '');
  const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize, 10) || 8));
  const ctx = makeCtx();
  let list = ctx.apps.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (status && STATUSES.includes(status)) list = list.filter(a => a.status === status);
  if (q) list = list.filter(a => `${a.code} ${a.id} ${a.name} ${a.email}`.toLowerCase().includes(q));
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const all = ctx.apps;
  res.json({
    applications: list.slice((page - 1) * pageSize, page * pageSize).map(a => adminView(a, ctx)), total, page, pages, pageSize,
    stats: { total: all.length, submitted: all.filter(a => a.status === 'Submitted').length, review: all.filter(a => a.status === 'Under review').length, approved: all.filter(a => a.status === 'Approved').length }
  });
});

function loadApp(req) {
  const a = store.applications.get(req.params.id);
  if (!a) fail('Application not found.', 404);
  return a;
}
const bump = (a) => { if (a.status === 'Submitted') a.status = 'Under review'; };
const lockIfDecided = (a) => { if (a.status === 'Approved' || a.status === 'Declined') fail('Clear the decision first to change this application.', 409); };
const viewOf = (id) => adminView(store.applications.get(id), makeCtx()); // fresh copy after a change

app.patch('/api/admin/applications/:id/docs/:key', needRole('admin'), (req, res) => {
  const a = loadApp(req); lockIfDecided(a);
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
    if (d.status !== 'Rejected') d.rejections = (d.rejections || 0) + 1; // counted for the analytics page
  }
  d.status = st; d.note = reason; bump(a);
  store.applications.save(a);
  audit(actorOf(req.user), 'document.' + st.toLowerCase(), `${a.code}/${req.params.key}`, reason);
  res.json({ application: viewOf(a.id) });
});

app.patch('/api/admin/applications/:id/essay', needRole('admin'), (req, res) => {
  const a = loadApp(req); lockIfDecided(a);
  const v = (req.body || {}).score;
  if (v === null || v === '') a.essayScore = null;
  else {
    const n = needNumber(v, 'Essay score');
    if (n < 0 || n > 100) fail('Essay score must be between 0 and 100.');
    a.essayScore = Math.round(n * 10) / 10;
  }
  bump(a);
  store.applications.save(a);
  audit(actorOf(req.user), 'essay.scored', a.code, String(a.essayScore));
  res.json({ application: viewOf(a.id) });
});

app.patch('/api/admin/applications/:id/decision', needRole('admin'), (req, res) => {
  const a = loadApp(req);
  const { decision: d, note } = req.body || {};
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length > 300) fail('The note is too long (300 characters max).');
  const s = store.scholarships.get(a.scholarshipId);
  if (d === 'approved') {
    if (Object.values(a.docs).some(x => x.status !== 'Verified')) fail('Verify every required document before approving.', 409);
    if (store.applications.byUser(a.userId).some(x => x.id !== a.id && x.status === 'Approved')) fail('This student already has an approved scholarship.', 409);
    if (s && s.slots != null && a.status !== 'Approved' && store.applications.countApproved(s.id) >= s.slots) fail(`All ${s.slots} slots for this scholarship are already filled.`, 409);
    a.status = 'Approved'; a.decisionNote = text;
  } else if (d === 'declined') { a.status = 'Declined'; a.decisionNote = text; }
  else if (d === 'none') { a.status = 'Under review'; a.decisionNote = ''; }
  else fail('Invalid decision.');
  a.decidedAt = d === 'none' ? null : new Date().toISOString();
  store.applications.save(a);
  audit(actorOf(req.user), d === 'none' ? 'decision.cleared' : 'decision.' + d, a.code, text);
  if (d !== 'none') {
    sendMail({ // the student is told by e-mail (logged in the console if e-mail is not set up)
      to: a.email, subject: `Your scholarship application ${a.code}: ${a.status}`,
      text: `Hello ${a.name},\n\nYour application ${a.code} for ${s ? s.name : 'the scholarship'} was ${a.status.toLowerCase()}.${text ? '\n\nNote from the scholarship office: ' + text : ''}\n\nYou can track it any time on Scholarship Sync.`
    });
  }
  res.json({ application: viewOf(a.id) });
});

app.get('/api/admin/audit', needRole('admin'), (req, res) => {
  const pageSize = 20;
  const newest = store.audit.all().reverse();
  const total = newest.length, pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  res.json({ entries: newest.slice((page - 1) * pageSize, page * pageSize), total, page, pages, pageSize, chain: verifyAudit() });
});

app.get('/api/admin/export.csv', needRole('admin'), (req, res) => {
  const head = ['Code', 'Submitted', 'Name', 'Email', 'School', 'School type', 'Course', 'Year', 'Scholarship', 'GWA', 'Monthly income', 'Household size', 'Income per person', 'Priority groups', 'Documents verified', 'Essay score', 'Score', 'Rank', 'Status', 'Decision note', 'Flags'];
  const ctx = makeCtx();
  const rows = ctx.apps.map(a => adminView(a, ctx)).map(a => [
    a.code, a.createdAt, a.name, a.email, a.school, a.schoolType, a.course, a.year, a.scholarship, a.gwa, a.income, a.size, a.perCapita,
    a.groups.join('; '), `${a.verifiedCount}/${a.docCount}`, a.essayScore ?? '', a.score, `${a.rank}/${a.rankOf}`, a.status, a.decisionNote, a.flags.join(' | ')]);
  audit(actorOf(req.user), 'export.csv', `${rows.length} applications`);
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="applications-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.send('\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n'));
});

app.get('/api/admin/equity', needRole('admin'), (req, res) => {
  const apps = store.applications.all();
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
});

// Business analytics (descriptive, diagnostic, predictive, prescriptive) - see analytics.js
app.get('/api/admin/analytics', needRole('admin'), (req, res) => {
  res.json(buildAnalytics(store.applications.all(), store.scholarships.all(), { computeScore, deadlineInfo }));
});

/* ------------------------------------------------------------------ *
 * Static client + error handling
 * ------------------------------------------------------------------ */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use('/vendor/chart.js', express.static(path.join(__dirname, 'node_modules', 'chart.js', 'dist'))); // Chart.js installed by npm
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Upload is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on the server.' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Scholarship Sync running at http://localhost:${PORT}`);
    console.log('Demo logins -> student@example.com / student123   |   admin@example.com / admin12345');
  });
}

module.exports = app; // the automated tests use this
