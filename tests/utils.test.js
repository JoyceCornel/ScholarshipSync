const test = require('node:test');
const assert = require('node:assert');
const { fail, needText, needNumber, deadlineInfo, csvCell, round1 } = require('../utils');

test('fail throws an error that carries an HTTP status', () => {
  assert.throws(() => fail('Nope', 404), (e) => e.message === 'Nope' && e.status === 404);
  assert.throws(() => fail('Default'), (e) => e.status === 400);
});

test('needText trims and checks the length', () => {
  assert.strictEqual(needText('  hello  ', 'Name', 2, 10), 'hello');
  assert.throws(() => needText('a', 'Name', 2, 10), /required/);
  assert.throws(() => needText(123, 'Name', 1, 10), /required/); // not a string
  assert.throws(() => needText('x'.repeat(11), 'Name', 1, 10), /too long/);
});

test('needNumber accepts numbers and numeric text, and rejects the rest', () => {
  assert.strictEqual(needNumber('12.5', 'GWA'), 12.5);
  assert.strictEqual(needNumber(0, 'Income'), 0);
  for (const bad of ['', null, undefined, 'abc', NaN, Infinity]) {
    assert.throws(() => needNumber(bad, 'Value'), /must be a number/);
  }
});

test('deadlineInfo: open until the end of the deadline day, or closed early', () => {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  assert.strictEqual(deadlineInfo({ deadline: day(0) }).closed, false); // today is still open
  assert.strictEqual(deadlineInfo({ deadline: day(-2) }).closed, true);
  assert.ok(deadlineInfo({ deadline: day(10) }).daysLeft >= 10);
  assert.deepStrictEqual(deadlineInfo({ deadline: day(10), closedEarly: true }), { closed: true, daysLeft: 0 });
});

test('csvCell quotes cells and neutralises spreadsheet formulas', () => {
  assert.strictEqual(csvCell('plain'), '"plain"');
  assert.strictEqual(csvCell('say "hi"'), '"say ""hi"""');
  assert.strictEqual(csvCell(null), '""');
  for (const bad of ['=SUM(1+1)', '+1', '-1', '@cmd']) assert.strictEqual(csvCell(bad), `"'${bad}"`);
});

test('round1 rounds to one decimal place', () => {
  assert.strictEqual(round1(1.26), 1.3);
  assert.strictEqual(round1(2), 2);
});
