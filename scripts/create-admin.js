'use strict';
// scripts/create-admin.js - Securely create an initial administrator account in MariaDB/MySQL.
// Usage: node --env-file-if-exists=.env scripts/create-admin.js
// Or pass values via environment variables: ADMIN_NAME="..." ADMIN_EMAIL="..." ADMIN_PASSWORD="..."

const crypto = require('crypto');
const readline = require('readline');
const { hashPassword } = require('../security');
const store = require('../db');

function ask(rl, question) {
  return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const name = process.env.ADMIN_NAME || (await ask(rl, 'Admin Name (e.g. Scholarship Office): '));
    const email = (process.env.ADMIN_EMAIL || (await ask(rl, 'Admin Email: '))).toLowerCase();
    const password = process.env.ADMIN_PASSWORD || (await ask(rl, 'Admin Password (min 12 chars recommended): '));

    if (!name || name.length < 2) throw new Error('Name must be at least 2 characters.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
    if (!password || password.length < 8) throw new Error('Password must be at least 8 characters.');

    const existing = await store.users.findByEmail(email);
    if (existing) {
      throw new Error(`An account with email "${email}" already exists.`);
    }

    await store.users.insert({
      id: crypto.randomUUID(),
      role: 'admin',
      name,
      email,
      password: hashPassword(password),
      course: null,
      year: null,
      school: null,
      consentAt: new Date().toISOString()
    });

    console.log(`Administrator account created for ${email}.`);
    console.log('You can now sign in at /portal-admin');
  } finally {
    rl.close();
    await store.close();
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
