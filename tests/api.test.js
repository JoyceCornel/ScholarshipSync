// Integration test: starts the real Express app on a random port and walks through the main API flows.
// DB-backed tests run automatically when MariaDB/MySQL is reachable and skip cleanly otherwise.
'use strict';

process.env.NODE_ENV = 'test';
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarship-test-'));

const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');
const store = require('../db');
const { hashPassword, hashOtp } = require('../security');

let server;
let base;
let dbReady = false;
const runId = crypto.randomBytes(4).toString('hex');

const createdUserIds = [];
const createdScholarshipIds = [];
const createdAppIds = [];

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, () => {
      base = 'http://127.0.0.1:' + server.address().port;
      resolve();
    });
  });
  try {
    await store.ping();
    dbReady = true;
  } catch {
    dbReady = false;
  }
});

test.after(async () => {
  if (dbReady) {
    try {
      for (const id of createdAppIds) await store.query('DELETE FROM applications WHERE id = ?', [id]);
      for (const id of createdScholarshipIds) await store.query('DELETE FROM scholarships WHERE id = ?', [id]);
      for (const id of createdUserIds) await store.query('DELETE FROM users WHERE id = ?', [id]);
    } catch { /* ignore cleanup errors */ }
  }
  await store.close();
  await new Promise((resolve) => server.close(resolve));
});

async function call(method, url, body, cookie) {
  const headers = { ...(cookie ? { Cookie: cookie } : {}) };
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { /* non-JSON such as CSV */ }
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(';')[0] : null };
}

function pdfBlob(text) {
  return new Blob([Buffer.from('%PDF-1.4\n' + text)], { type: 'application/pdf' });
}

let adminCookie;
let studentCookie;
let studentEmail;
let studentId;
let scholarshipId;
let appId;
let appCode;

test('public options and unauthenticated route protection', async () => {
  const opt = await call('GET', '/api/options');
  assert.strictEqual(opt.status, 200);
  assert.ok(opt.json.courses.includes('BS Information Technology'));
  assert.ok(opt.json.generalDocs.includes('indigency_cert'));
  assert.strictEqual((await call('GET', '/api/scholarships')).status, 401);
  assert.strictEqual((await call('GET', '/api/admin/analytics')).status, 401);
});

test('role-isolated login, signup, multipart application, review, and approval', async (t) => {
  if (!dbReady) return t.skip('MariaDB/MySQL is not reachable in this environment');

  // Seed a temporary admin and scholarship for this test run
  const adminEmail = `admin-${runId}@example.com`;
  const adminPass = 'AdminPass1234!';
  const adminId = crypto.randomUUID();
  await store.users.insert({
    id: adminId, role: 'admin', name: 'Test Admin', email: adminEmail,
    password: hashPassword(adminPass), course: null, year: null, school: null,
    consentAt: new Date().toISOString()
  });
  createdUserIds.push(adminId);

  // Admin cannot log in through student endpoint
  assert.strictEqual((await call('POST', '/api/auth/login', { email: adminEmail, password: adminPass })).status, 401);

  // Admin logs in through dedicated admin endpoint
  const adminLogin = await call('POST', '/api/auth/admin/login', { email: adminEmail, password: adminPass });
  assert.strictEqual(adminLogin.status, 200);
  adminCookie = adminLogin.cookie;
  assert.ok(adminCookie);

  // Admin creates a scholarship
  const futureDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const schRes = await call('POST', '/api/scholarships', {
    name: `Test Grant ${runId}`,
    sponsor: 'Test Sponsor',
    location: 'Batangas Province (All)',
    deadline: futureDate,
    slots: 2,
    description: 'Integration test scholarship',
    courses: ['BS Information Technology'],
    years: ['1st year'],
    docs: ['income_cert', 'enrollment'],
    criteria: [
      { key: 'gwa', enabled: false, weight: 0, min: 3, max: 1 },
      { key: 'income', enabled: true, weight: 40, min: 20000, max: 0 },
      { key: 'priority', enabled: true, weight: 30, min: null, max: null },
      { key: 'essay', enabled: true, weight: 30, min: null, max: null }
    ]
  }, adminCookie);
  assert.strictEqual(schRes.status, 201);
  scholarshipId = schRes.json.scholarship.id;
  createdScholarshipIds.push(scholarshipId);

  // Student signs up
  studentEmail = `student-${runId}@example.com`;
  const signupBody = {
    name: 'Test Student', email: studentEmail, course: 'BS Information Technology',
    year: '1st year', school: 'Test University', password: 'password123', consent: true
  };
  assert.strictEqual((await call('POST', '/api/auth/signup', { ...signupBody, consent: false })).status, 400);
  const up = await call('POST', '/api/auth/signup', signupBody);
  assert.strictEqual(up.status, 201);
  studentCookie = up.cookie;
  studentId = up.json.user.id;
  createdUserIds.push(studentId);

  // Student cannot log in to admin endpoint or access analytics
  assert.strictEqual((await call('POST', '/api/auth/admin/login', { email: studentEmail, password: 'password123' })).status, 403);
  assert.strictEqual((await call('GET', '/api/admin/analytics', null, studentCookie)).status, 403);

  // Student submits multipart/form-data application
  const fd = new FormData();
  fd.append('scholarshipId', scholarshipId);
  fd.append('name', '=SUM(1+1)');
  fd.append('email', studentEmail);
  fd.append('school', 'Test University');
  fd.append('schoolType', 'Public');
  fd.append('course', 'BS Information Technology');
  fd.append('year', '1st year');
  fd.append('gwa', '1.75');
  fd.append('income', '12000');
  fd.append('size', '4');
  fd.append('firstgen', 'true');
  fd.append('essay', 'I would be the first in my family to finish college.');
  fd.append('income_cert', pdfBlob('income'), 'income.pdf');
  fd.append('enrollment', pdfBlob('enrolled'), 'enrollment.pdf');
  fd.append('firstgen_affidavit', pdfBlob('affidavit'), 'affidavit.pdf');

  const submitted = await call('POST', '/api/applications', fd, studentCookie);
  assert.strictEqual(submitted.status, 201);
  appCode = submitted.json.code;
  assert.match(appCode, /^SCH-\d{4}-\d{4,}$/);

  const track = await call('GET', '/api/track/' + appCode, null, studentCookie);
  assert.strictEqual(track.status, 200);
  assert.strictEqual(track.json.docs.length, 3);
  appId = track.json.id;
  createdAppIds.push(appId);

  // Admin rejects one document, student replaces via multipart PUT, admin verifies and approves
  assert.strictEqual((await call('PATCH', `/api/admin/applications/${appId}/docs/income_cert`, { status: 'Rejected', note: 'Blurry scan.' }, adminCookie)).status, 200);
  const reupFd = new FormData();
  reupFd.append('file', pdfBlob('clearer scan'), 'income-clear.pdf');
  assert.strictEqual((await call('PUT', `/api/applications/${appId}/docs/income_cert`, reupFd, studentCookie)).status, 200);

  for (const key of ['income_cert', 'enrollment', 'firstgen_affidavit']) {
    assert.strictEqual((await call('PATCH', `/api/admin/applications/${appId}/docs/${key}`, { status: 'Verified' }, adminCookie)).status, 200);
  }
  assert.strictEqual((await call('PATCH', `/api/admin/applications/${appId}/essay`, { score: 85 }, adminCookie)).status, 200);
  const approved = await call('PATCH', `/api/admin/applications/${appId}/decision`, { decision: 'approved', note: 'Congrats' }, adminCookie);
  assert.strictEqual(approved.status, 200);
  assert.strictEqual(approved.json.application.status, 'Approved');

  // CSV formula neutralization check
  const csv = await call('GET', '/api/admin/export.csv', null, adminCookie);
  assert.strictEqual(csv.status, 200);
  assert.ok(csv.text.includes(`"'=SUM(1+1)"`));

  // 3-step OTP password reset flow
  const otp = '654321';
  await store.resets.createOrReplace(studentId, hashOtp(otp), Date.now() + 600000);
  const verify = await call('POST', '/api/auth/verify-otp', { email: studentEmail, otp });
  assert.strictEqual(verify.status, 200);
  assert.ok(verify.json.resetToken);
  const reset = await call('POST', '/api/auth/reset', { resetToken: verify.json.resetToken, password: 'newpassword123' });
  assert.strictEqual(reset.status, 200);
  assert.strictEqual((await call('POST', '/api/auth/login', { email: studentEmail, password: 'password123' })).status, 401);
  assert.strictEqual((await call('POST', '/api/auth/login', { email: studentEmail, password: 'newpassword123' })).status, 200);
});
