'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { getSmtpConfig, validateSmtpConfig, isMailConfigured, sendMail, resetTransporter } = require('../mailer');

function withEnv(vars, fn) {
  const saved = {};
  for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  resetTransporter();
  try {
    return fn();
  } finally {
    for (const k in saved) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetTransporter();
  }
}

test('strips spaces from Gmail 16-character App Passwords', () => {
  withEnv({
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'sender@gmail.com',
    SMTP_PASS: 'abcd efgh ijkl mnop'
  }, () => {
    const cfg = getSmtpConfig();
    assert.strictEqual(cfg.pass, 'abcdefghijklmnop');
    assert.deepStrictEqual(validateSmtpConfig(cfg), []);
  });
});

test('warns when Gmail SMTP_PASS is not 16 characters', () => {
  withEnv({
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'sender@gmail.com',
    SMTP_PASS: 'jqfqdfayvkvzns' // 14 chars (invalid App Password)
  }, () => {
    const warnings = validateSmtpConfig(getSmtpConfig());
    assert.ok(warnings.some(w => w.includes('14 characters') && w.includes('16 alphanumeric characters')));
  });
});

test('warns on port/secure TLS mismatches', () => {
  withEnv({
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'true',
    SMTP_USER: 'sender@gmail.com',
    SMTP_PASS: 'abcdefghijklmnop'
  }, () => {
    const warnings = validateSmtpConfig(getSmtpConfig());
    assert.ok(warnings.some(w => w.includes('587') && w.includes('SMTP_SECURE=false')));
  });
});

test('returns false and logs cleanly when SMTP_HOST is not configured', async () => {
  const prevHost = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  resetTransporter();
  try {
    assert.strictEqual(isMailConfigured(), false);
    const result = await sendMail({ to: 'student@example.com', subject: 'Test', text: '123456' });
    assert.strictEqual(result, false);
  } finally {
    if (prevHost !== undefined) process.env.SMTP_HOST = prevHost;
    resetTransporter();
  }
});
