// Integration test: starts the real app on a random port with a temporary database and walks through the main flows.
process.env.NODE_ENV = 'test';
const os = require('os'), fs = require('fs'), path = require('path'), http = require('http');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarship-test-'));

const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');
const store = require('../db');

let server, base;
test.before(() => new Promise(resolve => { server = http.createServer(app).listen(0, () => { base = 'http://127.0.0.1:' + server.address().port; resolve(); }); }));
test.after(() => { server.close(); });

async function call(method, url, body, cookie) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch (e) { /* not JSON, for example the CSV */ }
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(';')[0] : null };
}
const login = async (email, password, role) => (await call('POST', '/api/auth/login', { email, password, role })).cookie;
const pdf = (text) => ({ name: 'scan.pdf', data: Buffer.from('%PDF-1.4\n' + text).toString('base64') });

let admin, student, scholarshipId, appId, code;

test('public options and login protection', async () => {
  const opt = await call('GET', '/api/options');
  assert.strictEqual(opt.status, 200);
  assert.ok(opt.json.courses.includes('BS Information Technology'));
  assert.ok(opt.json.generalDocs.includes('indigency_cert'));
  assert.strictEqual((await call('GET', '/api/scholarships')).status, 401);
  const bad = await call('POST', '/api/auth/login', { email: 'admin@example.com', password: 'wrong-password', role: 'admin' });
  assert.strictEqual(bad.status, 401);
  assert.ok(bad.json && bad.json.error);
  assert.strictEqual((await call('GET', '/api/admin/analytics')).status, 401);
});

test('admin sees the analytics dashboard data; students cannot', async () => {
  admin = await login('admin@example.com', 'admin12345', 'admin');
  assert.ok(admin);
  const r = await call('GET', '/api/admin/analytics', null, admin);
  assert.strictEqual(r.status, 200);
  assert.ok(r.json.kpis.total >= 40);
  assert.strictEqual(r.json.timeline.labels.length, 30);
  assert.ok(r.json.competition.length >= 3 && r.json.shortlist.length >= 3);
  assert.ok(Array.isArray(r.json.insights) && r.json.docs.length > 0);
  const demo = await login('student@example.com', 'student123', 'student');
  assert.strictEqual((await call('GET', '/api/admin/analytics', null, demo)).status, 403);
  const eq = await call('GET', '/api/admin/equity', null, admin);
  assert.strictEqual(eq.status, 200);
  assert.strictEqual(eq.json.traits.length, 3);
});

test('student signs up, applies, and the rules are enforced', async () => {
  const base = { name: 'Test Student', email: 'tester@example.com', course: 'BS Information Technology', year: '1st year', school: 'Test University', password: 'password123' };
  assert.strictEqual((await call('POST', '/api/auth/signup', { ...base, consent: false })).status, 400);
  const up = await call('POST', '/api/auth/signup', { ...base, consent: true });
  assert.strictEqual(up.status, 201);
  student = up.cookie;
  assert.strictEqual((await call('POST', '/api/auth/signup', { ...base, consent: true })).status, 409);

  const list = await call('GET', '/api/scholarships', null, student);
  const s = list.json.scholarships.find(x => x.name === 'First Generation Scholars Fund');
  assert.ok(s && !s.closed);
  scholarshipId = s.id;

  const form = {
    scholarshipId, name: '=SUM(1+1)', email: 'tester@example.com', school: 'Test University', schoolType: 'Public',
    course: 'BS Information Technology', year: '1st year', gwa: 2, income: 12000, size: 4, firstgen: true,
    essay: 'I would be the first in my family to finish college.'
  };
  assert.strictEqual((await call('POST', '/api/applications', form, student)).status, 400); // no documents
  const wrongType = { income_cert: { name: 'a.txt', data: Buffer.from('plain text').toString('base64') }, enrollment: pdf('b'), firstgen_affidavit: pdf('c') };
  assert.strictEqual((await call('POST', '/api/applications', { ...form, docs: wrongType }, student)).status, 400);

  const docs = { income_cert: pdf('income'), enrollment: pdf('enrolled'), firstgen_affidavit: pdf('affidavit') }; // the priority group adds the affidavit
  const ok = await call('POST', '/api/applications', { ...form, docs }, student);
  assert.strictEqual(ok.status, 201);
  code = ok.json.code;
  assert.match(code, /^SCH-\d{4}-\d{4}$/);
  assert.strictEqual((await call('POST', '/api/applications', { ...form, docs }, student)).status, 409); // duplicate

  const track = await call('GET', '/api/track/' + code, null, student);
  assert.strictEqual(track.json.status, 'Submitted');
  assert.strictEqual(track.json.docs.length, 3);
  appId = track.json.id;
});

test('admin reviews documents, student re-uploads, admin approves', async () => {
  const doc = (key, body) => call('PATCH', `/api/admin/applications/${appId}/docs/${key}`, body, admin);
  assert.strictEqual((await doc('income_cert', { status: 'Rejected' })).status, 400); // a reason is required
  const rej = await doc('income_cert', { status: 'Rejected', note: 'The scan is blurry.' });
  assert.strictEqual(rej.status, 200);
  assert.strictEqual(rej.json.application.status, 'Under review');
  assert.strictEqual((await call('PATCH', `/api/admin/applications/${appId}/decision`, { decision: 'approved' }, admin)).status, 409);

  const put = (key, text) => call('PUT', `/api/applications/${appId}/docs/${key}`, { file: pdf(text) }, student);
  assert.strictEqual((await put('enrollment', 'x')).status, 409); // only rejected documents can be replaced
  assert.strictEqual((await put('income_cert', 'clearer scan')).status, 200);

  for (const key of ['income_cert', 'enrollment', 'firstgen_affidavit']) {
    assert.strictEqual((await doc(key, { status: 'Verified' })).status, 200);
  }
  assert.strictEqual((await call('PATCH', `/api/admin/applications/${appId}/essay`, { score: 80 }, admin)).status, 200);
  const approved = await call('PATCH', `/api/admin/applications/${appId}/decision`, { decision: 'approved', note: 'Congratulations' }, admin);
  assert.strictEqual(approved.status, 200);
  assert.strictEqual(approved.json.application.status, 'Approved');
  assert.ok(approved.json.application.score > 0);

  // an approved student cannot apply again
  const other = (await call('GET', '/api/scholarships', null, student)).json.scholarships.find(x => x.name === 'Future Builders Scholarship');
  const again = await call('POST', '/api/applications', { scholarshipId: other.id, name: 'Test Student', email: 'tester@example.com', school: 'Test University', schoolType: 'Public', course: 'BS Information Technology', year: '1st year', gwa: 2, income: 1, size: 1, essay: 'x'.repeat(30), docs: {} }, student);
  assert.strictEqual(again.status, 409);
});

test('audit log chain is intact, and CSV export is safe', async () => {
  const log = await call('GET', '/api/admin/audit', null, admin);
  assert.strictEqual(log.json.chain.intact, true);
  assert.ok(log.json.entries.some(e => e.action === 'decision.approved'));
  const csv = await call('GET', '/api/admin/export.csv', null, admin);
  assert.ok(csv.text.includes(code));
  assert.ok(csv.text.includes(`"'=SUM(1+1)"`)); // formula neutralised
});

test('sessions are saved in the database as hashes, and logout ends them', async () => {
  const token = student.split('=')[1];
  const rows = store.db.prepare('SELECT tokenHash FROM sessions').all().map(r => r.tokenHash);
  assert.ok(rows.length > 0 && !rows.includes(token));
  await call('POST', '/api/auth/logout', {}, student);
  assert.strictEqual((await call('GET', '/api/auth/me', null, student)).json.user, null);
});

test('password reset works with the code and the old password stops working', async () => {
  const forgot = await call('POST', '/api/auth/forgot', { email: 'tester@example.com' });
  assert.ok(forgot.json.devToken); // development mode, e-mail not configured
  assert.strictEqual((await call('POST', '/api/auth/reset', { token: 'wrong', password: 'newpassword1' })).status, 400);
  assert.strictEqual((await call('POST', '/api/auth/reset', { token: forgot.json.devToken, password: 'newpassword1' })).status, 200);
  assert.strictEqual((await call('POST', '/api/auth/login', { email: 'tester@example.com', password: 'password123' })).status, 401);
  assert.strictEqual((await call('POST', '/api/auth/login', { email: 'tester@example.com', password: 'newpassword1' })).status, 200);
  assert.strictEqual((await call('POST', '/api/auth/reset', { token: forgot.json.devToken, password: 'another12345' })).status, 400); // a code works once
});

test('a student can withdraw an application before review', async () => {
  const up = await call('POST', '/api/auth/signup', { name: 'Second Student', email: 'second@example.com', course: 'BS Nursing', year: '2nd year', school: 'S', password: 'password123', consent: true });
  const cookie = up.cookie;
  const s = (await call('GET', '/api/scholarships', null, cookie)).json.scholarships.find(x => x.name === 'Community Health Grant');
  const sent = await call('POST', '/api/applications', {
    scholarshipId: s.id, name: 'Second Student', email: 'second@example.com', school: 'S', schoolType: 'Private', course: 'BS Nursing', year: '2nd year',
    gwa: 1.5, income: 9000, size: 5, essay: 'I want to serve my community as a nurse.', docs: { report_card: pdf('r'), income_cert: pdf('i'), school_id: pdf('s') }
  }, cookie);
  assert.strictEqual(sent.status, 201);
  const track = await call('GET', '/api/track/' + sent.json.code, null, cookie);
  assert.strictEqual(track.json.canWithdraw, true);
  assert.strictEqual((await call('DELETE', '/api/applications/' + track.json.id, null, cookie)).status, 200);
  assert.strictEqual((await call('GET', '/api/track/' + sent.json.code, null, cookie)).status, 404);
});

test('closing a scholarship early blocks new applications and reopening restores it', async () => {
  const closed = await call('PATCH', `/api/scholarships/${scholarshipId}/closed`, { closed: true }, admin);
  assert.strictEqual(closed.status, 200);
  assert.strictEqual(closed.json.scholarship.closed, true);
  assert.strictEqual(closed.json.scholarship.closedEarly, true);

  const up = await call('POST', '/api/auth/signup', { name: 'Third Student', email: 'third@example.com', course: 'BS Information Technology', year: '1st year', school: 'T', password: 'password123', consent: true });
  const blocked = await call('POST', '/api/applications', {
    scholarshipId, name: 'Third Student', email: 'third@example.com', school: 'T', schoolType: 'Public', course: 'BS Information Technology', year: '1st year',
    gwa: 1.5, income: 9000, size: 4, essay: 'I want to apply for this S&T grant.', docs: { income_cert: pdf('i'), enrollment: pdf('e') }
  }, up.cookie);
  assert.strictEqual(blocked.status, 400);
  assert.match(blocked.json.error, /closed/i);

  const reopened = await call('PATCH', `/api/scholarships/${scholarshipId}/closed`, { closed: false }, admin);
  assert.strictEqual(reopened.status, 200);
  assert.strictEqual(reopened.json.scholarship.closed, false);
});
