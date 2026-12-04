// analytics.js - Business Analytics for the scholarship data (reads the JSON database in server.js).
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