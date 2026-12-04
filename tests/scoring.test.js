const test = require('node:test');
const assert = require('node:assert');
const { computeScore } = require('../scoring');

const criteria = (over = {}) => [
  { key: 'gwa', enabled: true, weight: 40, min: 3, max: 1, ...over.gwa },
  { key: 'income', enabled: true, weight: 30, min: 20000, max: 0, ...over.income },
  { key: 'priority', enabled: true, weight: 15, min: null, max: null, ...over.priority },
  { key: 'essay', enabled: true, weight: 15, min: null, max: null, ...over.essay }
];
const scholarship = (over = {}) => ({ docs: ['report_card', 'income_cert'], criteria: criteria(), ...over });
const application = (over = {}) => ({
  gwa: 1, income: 0, size: 4, groups: [], essayScore: null,
  docs: { report_card: { status: 'Pending' }, income_cert: { status: 'Pending' } }, ...over
});

test('no scholarship gives 0', () => assert.strictEqual(computeScore(application(), null), 0));

test('points only count once the proof document is Verified', () => {
  const a = application({ essayScore: 100 });
  assert.strictEqual(computeScore(a, scholarship()), 15); // only the essay counts
  a.docs.report_card.status = 'Verified';
  assert.strictEqual(computeScore(a, scholarship()), 55); // + GWA 1.0 = 40
  a.docs.income_cert.status = 'Verified';
  assert.strictEqual(computeScore(a, scholarship()), 85); // + income 0 = 30
});

test('a criterion whose document the scholarship does not require needs no verification', () => {
  const s = scholarship({ docs: [], criteria: criteria({ gwa: { weight: 100 }, income: { enabled: false, weight: 0 }, priority: { enabled: false, weight: 0 }, essay: { enabled: false, weight: 0 } }) });
  assert.strictEqual(computeScore(application({ docs: {} }), s), 100);
});

test('values outside the range are limited to 0-100 points', () => {
  const a = application({ gwa: 5 });
  a.docs.report_card.status = 'Verified';
  assert.strictEqual(computeScore(a, scholarship()), 0);
});

test('priority group needs its own verified document', () => {
  const onlyPriority = criteria({ gwa: { enabled: false, weight: 0 }, income: { enabled: false, weight: 0 }, essay: { enabled: false, weight: 0 } });
  const a = application({ groups: ['pwd'], docs: { pwd_id: { status: 'Pending' } } });
  const s = scholarship({ docs: [], criteria: onlyPriority });
  assert.strictEqual(computeScore(a, s), 0);
  a.docs.pwd_id.status = 'Verified';
  assert.strictEqual(computeScore(a, s), 100);
});
