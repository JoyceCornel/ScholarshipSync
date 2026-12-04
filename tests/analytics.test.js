const test = require('node:test');
const assert = require('node:assert');
const { buildAnalytics, projectApplications, trendLine } = require('../analytics');

const DAY = 86400000;
const helpers = {
  computeScore: () => 50,
  deadlineInfo: (s) => ({ closed: false, daysLeft: s.daysLeft ?? 10 })
};

test('trendLine finds the slope of a straight line', () => {
  const { slope, intercept } = trendLine([0, 1, 2, 3]);
  assert.ok(Math.abs(slope - 1) < 1e-9 && Math.abs(intercept) < 1e-9);
});

test('projection: a steady pace continues, nothing is added when there are no applications', () => {
  const now = Date.now();
  const steady = Array.from({ length: 28 }, (_, i) => ({ createdAt: new Date(now - i * DAY - 3600000).toISOString() }));
  assert.strictEqual(projectApplications(steady, 10, now), 38); // 28 so far + 1 per day for 10 days
  assert.strictEqual(projectApplications([], 30, now), 0);
  assert.strictEqual(projectApplications(steady, 0, now), 28);
});

test('projection: a sudden burst cannot explode a long forecast', () => {
  const now = Date.now();
  const burst = Array.from({ length: 10 }, () => ({ createdAt: new Date(now - 3600000).toISOString() }));
  const projected = projectApplications(burst, 100, now);
  const mean = 10 / 28;
  assert.ok(projected - 10 <= Math.ceil(2 * mean * 100));
});

test('buildAnalytics works with no applications', () => {
  const r = buildAnalytics([], [{ id: 's1', name: 'S', slots: 3, deadline: '2999-01-01' }], helpers);
  assert.strictEqual(r.kpis.total, 0);
  assert.strictEqual(r.timeline.labels.length, 30);
  assert.deepStrictEqual(r.scoreBins.counts, [0, 0, 0, 0, 0]);
  assert.strictEqual(r.competition[0].projected, 0);
});

test('buildAnalytics counts statuses, document rejections and ready awardees', () => {
  const now = Date.now();
  const mk = (i, status, docStatus, rejections) => ({
    id: 'a' + i, code: 'SCH-2026-000' + i, scholarshipId: 's1', name: 'N' + i, course: 'BS IT', status,
    gwa: 2, income: 10000, size: 4, groups: [], createdAt: new Date(now - i * DAY).toISOString(),
    decidedAt: status === 'Approved' || status === 'Declined' ? new Date(now).toISOString() : null,
    docs: { report_card: { status: docStatus, rejections } }
  });
  const apps = [mk(1, 'Approved', 'Verified', 0), mk(2, 'Declined', 'Verified', 1), mk(3, 'Under review', 'Verified', 0), mk(4, 'Submitted', 'Rejected', 1)];
  const r = buildAnalytics(apps, [{ id: 's1', name: 'S', slots: 2, deadline: '2999-01-01' }], helpers);
  assert.strictEqual(r.kpis.total, 4);
  assert.strictEqual(r.kpis.approved, 1);
  assert.strictEqual(r.kpis.approvalRate, 50);
  assert.strictEqual(r.status.Declined, 1);
  assert.strictEqual(r.docs[0].uploads, 4);
  assert.strictEqual(r.docs[0].rejections, 2);
  assert.ok(r.shortlist[0].picks.some(p => p.ready)); // app 3 has every document verified and is not approved yet
  assert.ok(r.insights.some(t => t.includes('approval rate')));
});
