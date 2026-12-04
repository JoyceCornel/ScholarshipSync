// analytics.js - Business Analytics for the scholarship data (reads from the SQLite database).
// It covers the four levels of analytics:
//   Descriptive  - what happened?        (KPIs, charts, trends)
//   Diagnostic   - why / where?          (rejection rates by document, approval rates by course and income)
//   Predictive   - what will happen?     (projected applications by each deadline, from a linear-regression trend)
//   Prescriptive - what should we do?    (recommended awardees, plain-language insights)

const config = require('./config');
const { round1 } = require('./utils');

const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const median = (list) => {
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const percent = (part, whole) => (whole ? round1((part / whole) * 100) : null);
const isoDay = (date) => date.toISOString().slice(0, 10);
const DAY = 86400000;

/* ---------- Predictive model: linear regression on daily application counts ---------- */
const TREND_DAYS = 28;

// Least-squares line y = intercept + slope * x through the points (0, y0), (1, y1), ...
function trendLine(y) {
  const n = y.length, meanX = (n - 1) / 2, meanY = average(y);
  let top = 0, bottom = 0;
  y.forEach((value, x) => { top += (x - meanX) * (value - meanY); bottom += (x - meanX) ** 2; });
  const slope = bottom ? top / bottom : 0;
  return { slope, intercept: meanY - slope * meanX };
}

// Expected number of applications by the deadline = applications so far + the trend line's forecast for each remaining day.
// Each daily forecast is kept between 0 and twice the recent average, so a short burst cannot explode a long forecast.
function projectApplications(mine, daysLeft, now = Date.now()) {
  const counts = new Array(TREND_DAYS).fill(0);
  mine.forEach(a => {
    const age = Math.floor((now - new Date(a.createdAt).getTime()) / DAY);
    if (age >= 0 && age < TREND_DAYS) counts[TREND_DAYS - 1 - age] += 1;
  });
  const mean = average(counts), { slope, intercept } = trendLine(counts);
  let extra = 0;
  for (let k = 1; k <= daysLeft; k++) extra += Math.min(2 * mean, Math.max(0, intercept + slope * (TREND_DAYS - 1 + k)));
  return Math.round(mine.length + extra);
}

// Approval rate of one group of applications
function groupStats(label, group) {
  const approved = group.filter(a => a.status === 'Approved').length;
  const decided = group.filter(a => a.status === 'Approved' || a.status === 'Declined').length;
  return { label, applications: group.length, approved, decided, rate: percent(approved, decided) };
}
const STATUSES = ['Submitted', 'Under review', 'Approved', 'Declined'];
const isDecided = (a) => a.status === 'Approved' || a.status === 'Declined';
const docLabel = (key) => (config.DOCS[key] || key).replace(/ \(.*\)$/, '');

/* ---------- Main report used by GET /api/admin/analytics ---------- */
// apps = every application, scholarships = every scholarship, helpers = { computeScore, deadlineInfo }
function buildAnalytics(apps, scholarships, helpers) {
  const { computeScore, deadlineInfo } = helpers;
  const now = Date.now();
  const byId = new Map(scholarships.map(s => [s.id, s]));
  const scoreOf = (a) => { const s = byId.get(a.scholarshipId); return s ? computeScore(a, s) : 0; };
  const scores = apps.map(scoreOf);

  /* Descriptive: key numbers */
  const approved = apps.filter(a => a.status === 'Approved').length;
  const declined = apps.filter(a => a.status === 'Declined').length;
  const decidedApps = apps.filter(a => isDecided(a) && a.decidedAt);
  const days = decidedApps.map(a => (new Date(a.decidedAt) - new Date(a.createdAt)) / DAY).filter(d => d >= 0);
  const limited = scholarships.filter(s => s.slots != null);
  const approvedIn = (id) => apps.filter(a => a.scholarshipId === id && a.status === 'Approved').length;
  const gwas = apps.map(a => a.gwa).filter(Number.isFinite);
  const perCapita = apps.filter(a => a.size > 0).map(a => a.income / a.size);
  const kpis = {
    total: apps.length,
    approved, declined, pending: apps.length - approved - declined,
    approvalRate: percent(approved, approved + declined),
    avgScore: scores.length ? round1(average(scores)) : 0,
    medianScore: scores.length ? round1(median(scores)) : 0,
    avgProcessingDays: days.length ? round1(average(days)) : null,
    backlog: apps.filter(a => !isDecided(a) && (now - new Date(a.createdAt).getTime()) > 7 * DAY).length,
    avgGwa: gwas.length ? Math.round(average(gwas) * 100) / 100 : null,
    avgPerCapita: perCapita.length ? Math.round(average(perCapita)) : null,
    slotsFilled: limited.reduce((sum, s) => sum + Math.min(approvedIn(s.id), s.slots), 0),
    slotsTotal: limited.reduce((sum, s) => sum + s.slots, 0)
  };

  /* Descriptive: applications per day (last 30 days) and the running total */
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const labels = [], daily = [], cumulative = [];
  let running = apps.filter(a => new Date(a.createdAt) < new Date(today.getTime() - 29 * DAY)).length;
  for (let i = 29; i >= 0; i--) {
    const start = today.getTime() - i * DAY;
    const count = apps.filter(a => { const t = new Date(a.createdAt).getTime(); return t >= start && t < start + DAY; }).length;
    running += count;
    labels.push(isoDay(new Date(start + 12 * 3600000)).slice(5));
    daily.push(count); cumulative.push(running);
  }
  const status = Object.fromEntries(STATUSES.map(name => [name, apps.filter(a => a.status === name).length]));
  const scoreBins = { labels: ['0-20', '21-40', '41-60', '61-80', '81-100'], counts: [0, 0, 0, 0, 0] };
  scores.forEach(v => { scoreBins.counts[Math.min(4, Math.max(0, Math.ceil(v / 20) - 1))] += 1; });

  /* Diagnostic: where do we approve / reject? */
  const courses = [...new Set(apps.map(a => a.course).filter(Boolean))];
  const byCourse = courses.map(c => groupStats(c, apps.filter(a => a.course === c)))
    .sort((a, b) => b.applications - a.applications).slice(0, 8);
  const byIncome = config.INCOME_BANDS.map(([label, low, high]) => groupStats(label, apps.filter(a => a.income >= low && a.income < high)));
  const docTotals = {};
  apps.forEach(a => Object.entries(a.docs || {}).forEach(([key, d]) => {
    const row = docTotals[key] || (docTotals[key] = { key, label: docLabel(key), uploads: 0, rejections: 0 });
    row.uploads += 1; row.rejections += d.rejections || 0;
  }));
  const docs = Object.values(docTotals).map(d => ({ ...d, rate: d.uploads ? round1((d.rejections / d.uploads) * 100) : null }))
    .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));

  /* Predictive: expected applications by each deadline */
  const competition = scholarships.map(s => {
    const mine = apps.filter(a => a.scholarshipId === s.id);
    const info = deadlineInfo(s);
    const approvedHere = approvedIn(s.id);
    return {
      id: s.id, name: s.name, slots: s.slots ?? null, applications: mine.length, approved: approvedHere,
      slotsLeft: s.slots == null ? null : Math.max(0, s.slots - approvedHere),
      competition: s.slots ? round1(mine.length / s.slots) : null,
      closed: info.closed, daysLeft: info.daysLeft,
      projected: info.closed ? mine.length : projectApplications(mine, info.daysLeft, now)
    };
  });

  /* Prescriptive: recommended awardees (the admin still decides) */
  const shortlist = scholarships.map(s => {
    const limit = s.slots || 5;
    const picks = apps.filter(a => a.scholarshipId === s.id && a.status !== 'Declined')
      .map(a => {
        const list = Object.values(a.docs || {});
        const docsVerified = list.filter(d => d.status === 'Verified').length;
        return { a, score: scoreOf(a), docsVerified, docCount: list.length };
      })
      .sort((x, y) => (y.score - x.score) || (y.docsVerified - x.docsVerified) || (new Date(x.a.createdAt) - new Date(y.a.createdAt)))
      .slice(0, limit)
      .map((p, i) => ({
        rank: i + 1, code: p.a.code, name: p.a.name, score: p.score, status: p.a.status,
        docsVerified: p.docsVerified, docCount: p.docCount,
        ready: p.a.status !== 'Approved' && p.docCount > 0 && p.docsVerified === p.docCount
      }));
    return { scholarship: s.name, closed: deadlineInfo(s).closed, slots: s.slots ?? null, picks };
  });

  /* Plain-language insights */
  const insights = [];
  if (kpis.approvalRate !== null) insights.push(`The overall approval rate is ${kpis.approvalRate}% (${approved} approved, ${declined} declined).`);
  const rated = byCourse.filter(c => c.decided >= 2 && c.rate !== null).sort((a, b) => b.rate - a.rate);
  if (rated.length >= 2) insights.push(`${rated[0].label} has the highest approval rate (${rated[0].rate}%); ${rated[rated.length - 1].label} has the lowest (${rated[rated.length - 1].rate}%).`);
  const worstDoc = docs.find(d => d.uploads >= 3 && d.rate > 0);
  if (worstDoc) insights.push(`"${worstDoc.label}" is rejected most often (${worstDoc.rate} rejections per 100 uploads). Add clearer upload instructions for it.`);
  if (kpis.backlog > 0) insights.push(`${kpis.backlog} application${kpis.backlog === 1 ? ' has' : 's have'} waited more than 7 days for a decision.`);
  const crowded = competition.filter(c => !c.closed && c.slots && c.projected / c.slots >= 3).sort((a, b) => b.projected / b.slots - a.projected / a.slots)[0];
  if (crowded) insights.push(`${crowded.name} is expected to receive about ${crowded.projected} applications for ${crowded.slots} slots by its deadline.`);
  const quiet = competition.filter(c => !c.closed && c.slots && c.projected < c.slots)[0];
  if (quiet) insights.push(`${quiet.name} may not fill its ${quiet.slots} slots (about ${quiet.projected} applications expected). Consider promoting it.`);
  const readyCount = shortlist.reduce((n, g) => n + g.picks.filter(p => p.ready).length, 0);
  if (readyCount) insights.push(`${readyCount} recommended applicant${readyCount === 1 ? ' is' : 's are'} fully verified and ready for a decision.`);

  return { kpis, timeline: { labels, daily, cumulative }, status, scoreBins, byCourse, byIncome, docs, competition, shortlist, insights };
}

module.exports = { buildAnalytics, projectApplications, trendLine, groupStats };
