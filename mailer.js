// mailer.js - SMTP email sender (Nodemailer) with detailed diagnostics and Gmail App Password validation.
'use strict';

let transporter; // undefined = not initialized yet, null = SMTP disabled

function cleanEnv(name) {
  return String(process.env[name] || '').trim();
}

function isGmailHost(host) {
  return /(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i.test(host);
}

function getSmtpConfig() {
  const host = cleanEnv('SMTP_HOST');
  if (!host) return null;

  const port = Number(cleanEnv('SMTP_PORT')) || 587;
  const secureEnv = cleanEnv('SMTP_SECURE').toLowerCase();
  const secure = secureEnv === 'true' || (secureEnv === '' && port === 465);
  const user = cleanEnv('SMTP_USER');
  let pass = cleanEnv('SMTP_PASS');

  // Google displays App Passwords in 4-character groups separated by spaces; strip spaces automatically for Gmail.
  if (isGmailHost(host) && /\s/.test(pass)) {
    pass = pass.replace(/\s+/g, '');
  }

  return { host, port, secure, user, pass };
}

function validateSmtpConfig(cfg) {
  const warnings = [];
  if (!cfg) return warnings;

  if (!cfg.user || !cfg.pass) {
    warnings.push('SMTP_USER or SMTP_PASS is empty. Authenticated SMTP servers (such as Gmail) require both.');
  }
  if (isGmailHost(cfg.host) && cfg.pass && !/^[a-zA-Z0-9]{16}$/.test(cfg.pass)) {
    warnings.push(
      `Gmail SMTP_PASS is ${cfg.pass.length} characters. A Google App Password must be exactly 16 alphanumeric characters (no spaces) generated at https://myaccount.google.com/apppasswords — not your regular Gmail login password.`
    );
  }
  if (cfg.port === 465 && !cfg.secure) {
    warnings.push('SMTP_PORT is 465 but SMTP_SECURE is false. Port 465 requires SMTP_SECURE=true (or use port 587 with SMTP_SECURE=false).');
  }
  if (cfg.port === 587 && cfg.secure) {
    warnings.push('SMTP_PORT is 587 but SMTP_SECURE is true. Port 587 uses STARTTLS and requires SMTP_SECURE=false.');
  }
  return warnings;
}

function formatSmtpError(error, cfg) {
  const parts = [];
  if (error.code) parts.push(`code=${error.code}`);
  if (error.responseCode) parts.push(`responseCode=${error.responseCode}`);
  if (error.command) parts.push(`command=${error.command}`);
  if (error.response) parts.push(`response="${error.response}"`);
  if (!parts.length && error.message) parts.push(error.message);

  let hint = '';
  const msg = `${error.code || ''} ${error.responseCode || ''} ${error.message || ''} ${error.response || ''}`;
  if (/EAUTH|535|534|Username and Password not accepted|Application-specific password/i.test(msg)) {
    hint = cfg && isGmailHost(cfg.host)
      ? 'Hint: Gmail rejected the login. Ensure 2-Step Verification is ON, generate a 16-character App Password at https://myaccount.google.com/apppasswords, and set SMTP_PASS in .env (with no spaces).'
      : 'Hint: SMTP server rejected SMTP_USER / SMTP_PASS. Double-check your SMTP credentials in .env.';
  } else if (/ECONNECTION|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ESOCKET/i.test(msg)) {
    hint = 'Hint: Could not reach the SMTP server. Check internet access, firewall/antivirus blocking port 587/465, and SMTP_HOST/SMTP_PORT.';
  } else if (/wrong version number|SSL|TLS/i.test(msg)) {
    hint = 'Hint: TLS mismatch. Use SMTP_PORT=587 with SMTP_SECURE=false (STARTTLS), or SMTP_PORT=465 with SMTP_SECURE=true.';
  }
  return { summary: parts.join(' | ') || error.message || 'Unknown SMTP error', hint };
}

function isMailConfigured() {
  return !!getSmtpConfig();
}

function resetTransporter() {
  transporter = undefined;
}

function getTransporter() {
  if (transporter !== undefined) return transporter;
  transporter = null;

  const cfg = getSmtpConfig();
  if (!cfg) return transporter;

  for (const w of validateSmtpConfig(cfg)) {
    console.warn(`[mailer] WARNING: ${w}`);
  }

  try {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      requireTLS: !cfg.secure && cfg.port === 587,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  } catch (error) {
    console.error('[mailer] E-mail is off: the nodemailer package is missing. Run npm install.');
  }
  return transporter;
}

async function verifyMailer() {
  const cfg = getSmtpConfig();
  if (!cfg) {
    console.warn('[mailer] SMTP_HOST is not set — emails will only be printed to the server console.');
    return { ok: false, configured: false };
  }
  const mail = getTransporter();
  if (!mail) return { ok: false, configured: false };

  try {
    await mail.verify();
    console.log(`[mailer] SMTP ready (${cfg.host}:${cfg.port}, user=${cfg.user || 'none'})`);
    return { ok: true, configured: true };
  } catch (error) {
    const { summary, hint } = formatSmtpError(error, cfg);
    console.error(`[mailer] SMTP verification FAILED (${cfg.host}:${cfg.port}): ${summary}`);
    if (hint) console.error(`[mailer] ${hint}`);
    return { ok: false, configured: true, error: summary, hint };
  }
}

async function sendMail({ to, subject, text, html }) {
  const cfg = getSmtpConfig();
  const mail = getTransporter();
  if (!mail) {
    console.log(`[mailer:not-configured] To: ${to} | Subject: ${subject}\n${text}`);
    return false;
  }

  const from = cleanEnv('MAIL_FROM') || cfg.user || 'no-reply@scholarshipsync.local';
  try {
    const info = await mail.sendMail({ from, to, subject, text, ...(html ? { html } : {}) });
    console.log(`[mailer] Sent email to ${to} (messageId=${info.messageId})`);
    return true;
  } catch (error) {
    const { summary, hint } = formatSmtpError(error, cfg);
    console.error(`[mailer] Failed to send email to ${to}: ${summary}`);
    if (hint) console.error(`[mailer] ${hint}`);
    return false;
  }
}

module.exports = {
  sendMail,
  verifyMailer,
  isMailConfigured,
  getSmtpConfig,
  validateSmtpConfig,
  resetTransporter
};
