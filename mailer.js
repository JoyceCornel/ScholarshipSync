// mailer.js - sends real e-mail when SMTP is configured, otherwise prints the message in the server console.
// Set these environment variables to turn on real e-mail (for example a Gmail "app password"):
//   SMTP_HOST=smtp.gmail.com  SMTP_PORT=587  SMTP_USER=you@gmail.com  SMTP_PASS=app-password  MAIL_FROM="Scholarship Sync <you@gmail.com>"
// sendMail never throws: it returns true if the e-mail was sent, false if it was only logged or failed.

let transporter; // undefined = not set up yet, null = e-mail is off

function getTransporter() {
  if (transporter !== undefined) return transporter;
  transporter = null;
  if (!process.env.SMTP_HOST) return transporter;
  try {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
    });
  } catch (error) {
    console.error('E-mail is off: the nodemailer package is missing. Run npm install.');
  }
  return transporter;
}

async function sendMail({ to, subject, text }) {
  const mail = getTransporter();
  if (!mail) {
    console.log(`[e-mail not configured] To: ${to} | Subject: ${subject}\n${text}`);
    return false;
  }
  try {
    await mail.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER || 'no-reply@scholarshipsync.local', to, subject, text });
    return true;
  } catch (error) {
    console.error('E-mail could not be sent:', error.message);
    return false;
  }
}

module.exports = { sendMail };
