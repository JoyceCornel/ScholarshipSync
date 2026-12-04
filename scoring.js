// scoring.js - turns an application into a score from 0 to 100
const { PRIORITY_DOCS } = require('./config');
 
// min gives 0 points, max gives 100 points (min can be bigger than max, e.g. GWA 3.0 -> 0, 1.0 -> 100)
function pointsBetween(value, min, max) {
  if (min === max) return 0;
  const points = ((value - min) / (max - min)) * 100;
  return Math.max(0, Math.min(100, points));
}
 
// Score = weighted average of the enabled criteria.
// A criterion earns points only once its proof document is "Verified" (when the scholarship requires that document).
function computeScore(application, scholarship) {
  if (!scholarship) return 0;
  const isVerified = (key) => application.docs[key] && application.docs[key].status === 'Verified';
  const proofOk = (key) => !scholarship.docs.includes(key) || isVerified(key);
  let totalWeight = 0;
  let earned = 0;
 
  for (const c of scholarship.criteria) {
    if (!c.enabled || c.weight <= 0) continue;
    totalWeight += c.weight;
    let points = 0;
 
    if (c.key === 'gwa' && proofOk('report_card')) {
      points = pointsBetween(application.gwa, c.min, c.max);
    } else if (c.key === 'income' && proofOk('income_cert')) {
      points = pointsBetween(application.income / application.size, c.min, c.max);
    } else if (c.key === 'priority') {
      const hasVerifiedProof = application.groups.some(g => isVerified(PRIORITY_DOCS[g]));
      points = hasVerifiedProof ? 100 : 0;
    } else if (c.key === 'essay') {
      points = application.essayScore === null ? 0 : application.essayScore;
    }
    earned += (c.weight * points) / 100;
  }
  return totalWeight === 0 ? 0 : Math.round((earned / totalWeight) * 1000) / 10;
}
 
module.exports = { computeScore };
 
