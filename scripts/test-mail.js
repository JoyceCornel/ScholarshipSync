'use strict';
// scripts/test-mail.js - Verify SMTP credentials and optionally send a test email.
// Usage:
//   npm run test-mail
//   npm run test-mail -- recipient@gmail.com

const { verifyMailer, sendMail, getSmtpConfig } = require('../mailer');

async function main() {
  const cfg = getSmtpConfig();
  if (!cfg) {
    console.error('SMTP_HOST is not configured in .env.');
    process.exit(1);
  }

  console.log(`Testing SMTP connection to ${cfg.host}:${cfg.port} (secure=${cfg.secure}, user=${cfg.user || 'none'})...`);
  const check = await verifyMailer();
  if (!check.ok) {
    process.exit(1);
  }

  const recipient = process.argv[2] || cfg.user;
  if (!recipient) {
    console.log('SMTP login verified. Pass an email address to send a test email: npm run test-mail -- you@gmail.com');
    return;
  }

  console.log(`Sending test email to ${recipient}...`);
  const sent = await sendMail({
    to: recipient,
    subject: 'Scholarship Sync — SMTP Test Email',
    text: 'Your Scholarship Sync SMTP configuration is working properly!',
    html: '<p>Your <strong>Scholarship Sync</strong> SMTP configuration is working properly!</p>'
  });

  if (!sent) process.exit(1);
  console.log('Test email sent successfully! Check your inbox (and spam folder).');
}

main().catch((err) => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
