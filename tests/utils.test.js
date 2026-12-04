// utils.js - small helpers used by several files

// Throw an error with an HTTP status. The error handler in server.js sends it as JSON.
function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function needText(value, label, min, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < min) fail(label + ' is required.');
  if (text.length > max) fail(label + ' is too long.');
  return text;
}

function needNumber(value, label) {
  const number = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(number)) {
    fail(label + ' must be a number.');
  }
  return number;
}

// A scholarship closes early if flagged by an admin, or at the end of its deadline day.
function deadlineInfo(scholarship) {
  if (scholarship && scholarship.closedEarly) return { closed: true, daysLeft: 0 };
  const endOfDay = new Date(scholarship.deadline + 'T23:59:59');
  const msLeft = endOfDay - new Date();
  return { closed: msLeft < 0, daysLeft: Math.max(0, Math.ceil(msLeft / 86400000)) };
}

// Quote a CSV cell. A leading = + - @ is neutralised so Excel cannot run it as a formula.
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

const round1 = (n) => Math.round(n * 10) / 10;

module.exports = { fail, needText, needNumber, deadlineInfo, csvCell, round1 };
