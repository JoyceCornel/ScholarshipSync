// db.js - MariaDB / MySQL database connection pool and prepared-statement data access layer.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const mysql = require('mysql2/promise');

const defaultDataDir = process.env.VERCEL
  ? path.join(os.tmpdir(), 'scholarship-sync')
  : path.join(__dirname, 'data');
const DATA_DIR = path.resolve(process.env.DATA_DIR || defaultDataDir);
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const useSsl = String(process.env.DB_SSL || '').toLowerCase() === 'true';
const sslConfig = useSsl
  ? {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: String(process.env.DB_SSL_REJECT_UNAUTHORIZED || '').toLowerCase() !== 'false'
    }
  : undefined;

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'scholarship_sync',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_SIZE) || 10,
  queueLimit: 0,
  charset: 'utf8mb4',
  ...(sslConfig ? { ssl: sslConfig } : {})
});

const txStorage = new AsyncLocalStorage();

function getRunner() {
  return txStorage.getStore() || pool;
}

async function query(sql, params = []) {
  const [rows] = await getRunner().execute(sql, params);
  return rows;
}

async function queryOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0];
}

async function transaction(work) {
  if (txStorage.getStore()) return work();
  const conn = await pool.getConnection();
  await conn.beginTransaction();
  try {
    const result = await txStorage.run(conn, work);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

const toJson = (value) => JSON.stringify(value || []);
const fromJson = (text) => {
  if (Array.isArray(text)) return text;
  try { return JSON.parse(text); } catch { return []; }
};

/* =====================================================
   1. USERS
   ===================================================== */
const users = {
  findByEmail: (email) => queryOne('SELECT * FROM users WHERE email = ? LIMIT 1', [email]),
  findById: (id) => (id ? queryOne('SELECT * FROM users WHERE id = ? LIMIT 1', [id]) : Promise.resolve(undefined)),
  async insert(u) {
    await query(
      'INSERT INTO users (id, role, name, email, password, course, year, school, consentAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [u.id, u.role, u.name, u.email, u.password, u.course || null, u.year || null, u.school || null, u.consentAt || null]
    );
  },
  async setPassword(id, password) {
    await query('UPDATE users SET password = ? WHERE id = ?', [password, id]);
  }
};

/* =====================================================
   2. SCHOLARSHIPS
   ===================================================== */
function scholarshipFromRow(row) {
  if (!row) return undefined;
  return {
    ...row,
    closedEarly: !!row.closedEarly,
    courses: fromJson(row.courses),
    years: fromJson(row.years),
    docs: fromJson(row.docs),
    criteria: fromJson(row.criteria)
  };
}

const scholarships = {
  async all() {
    const rows = await query('SELECT * FROM scholarships ORDER BY deadline ASC');
    return rows.map(scholarshipFromRow);
  },
  async get(id) {
    return scholarshipFromRow(await queryOne('SELECT * FROM scholarships WHERE id = ? LIMIT 1', [id]));
  },
  async insert(s) {
    await query(
      `INSERT INTO scholarships (id, name, sponsor, location, deadline, slots, description, courses, years, docs, criteria, createdAt, closedEarly)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        s.id, s.name, s.sponsor, s.location, s.deadline, s.slots ?? null, s.description || '',
        toJson(s.courses), toJson(s.years), toJson(s.docs), toJson(s.criteria),
        s.createdAt || new Date().toISOString(), s.closedEarly ? 1 : 0
      ]
    );
  },
  async update(s) {
    await query(
      `UPDATE scholarships SET name = ?, sponsor = ?, location = ?, deadline = ?, slots = ?, description = ?,
       courses = ?, years = ?, docs = ?, criteria = ? WHERE id = ?`,
      [
        s.name, s.sponsor, s.location, s.deadline, s.slots ?? null, s.description || '',
        toJson(s.courses), toJson(s.years), toJson(s.docs), toJson(s.criteria), s.id
      ]
    );
  },
  async setClosed(id, closed) {
    await query('UPDATE scholarships SET closedEarly = ? WHERE id = ?', [closed ? 1 : 0, id]);
  }
};

/* =====================================================
   3. APPLICATIONS & DOCUMENTS
   ===================================================== */
function applicationFromRow(row, docRows) {
  const docs = {};
  for (const d of docRows) {
    docs[d.docKey] = {
      status: d.status,
      note: d.note,
      filename: d.filename,
      file: d.file,
      rejections: d.rejections,
      sha256: d.sha256 || null
    };
  }
  const { priorityGroups, ...rest } = row;
  return { ...rest, groups: fromJson(priorityGroups), docs };
}

let fileDataReady = false;
async function ensureFileDataColumn() {
  if (fileDataReady) return;
  try {
    await pool.execute('ALTER TABLE documents ADD COLUMN fileData LONGBLOB NULL DEFAULT NULL');
  } catch (err) {
    // 1060 = ER_DUP_FIELDNAME (column already exists)
    if (err.errno !== 1060 && err.code !== 'ER_DUP_FIELDNAME') throw err;
  }
  fileDataReady = true;
}

const DOC_META_COLS = 'applicationId, docKey, status, note, filename, file, rejections, sha256';

async function saveDocs(applicationId, docs) {
  await ensureFileDataColumn();
  const sql = `INSERT INTO documents (applicationId, docKey, status, note, filename, file, rejections, sha256, fileData)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      status = VALUES(status),
      note = VALUES(note),
      filename = VALUES(filename),
      file = VALUES(file),
      rejections = VALUES(rejections),
      sha256 = VALUES(sha256),
      fileData = COALESCE(VALUES(fileData), fileData)`;
  for (const key in docs) {
    const d = docs[key];
    await query(sql, [
      applicationId, key, d.status, d.note || '', d.filename ?? null,
      d.file ?? null, d.rejections || 0, d.sha256 ?? null,
      Buffer.isBuffer(d.fileData) ? d.fileData : null
    ]);
  }
}

const documents = {
  ensureReady: ensureFileDataColumn,
  async getData(applicationId, docKey) {
    await ensureFileDataColumn();
    const row = await queryOne(
      'SELECT fileData FROM documents WHERE applicationId = ? AND docKey = ? LIMIT 1',
      [applicationId, docKey]
    );
    return row && row.fileData ? Buffer.from(row.fileData) : null;
  }
};

const APPLICATION_COLUMNS = new Set(['id', 'code']);

const applications = {
  async all() {
    const docRows = await query(`SELECT ${DOC_META_COLS} FROM documents`);
    const docsByApp = {};
    for (const d of docRows) {
      (docsByApp[d.applicationId] = docsByApp[d.applicationId] || []).push(d);
    }
    const appRows = await query('SELECT * FROM applications ORDER BY createdAt ASC');
    return appRows.map(row => applicationFromRow(row, docsByApp[row.id] || []));
  },
  async getBy(column, value) {
    if (!APPLICATION_COLUMNS.has(column)) throw new Error('Invalid lookup column');
    const row = await queryOne(`SELECT * FROM applications WHERE \`${column}\` = ? LIMIT 1`, [value]);
    if (!row) return undefined;
    const docRows = await query(`SELECT ${DOC_META_COLS} FROM documents WHERE applicationId = ?`, [row.id]);
    return applicationFromRow(row, docRows);
  },
  get: (id) => applications.getBy('id', id),
  getByCode: (code) => applications.getBy('code', code),
  async byUser(userId) {
    const appRows = await query('SELECT * FROM applications WHERE userId = ? ORDER BY createdAt ASC', [userId]);
    if (!appRows.length) return [];
    const ids = appRows.map(r => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const docRows = await query(`SELECT ${DOC_META_COLS} FROM documents WHERE applicationId IN (${placeholders})`, ids);
    const docsByApp = {};
    for (const d of docRows) {
      (docsByApp[d.applicationId] = docsByApp[d.applicationId] || []).push(d);
    }
    return appRows.map(row => applicationFromRow(row, docsByApp[row.id] || []));
  },
  async insert(a) {
    await transaction(async () => {
      await query(
        `INSERT INTO applications (id, code, userId, scholarshipId, name, email, school, schoolType, course, year,
          gwa, income, size, priorityGroups, essay, essayScore, status, decisionNote, createdAt, decidedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          a.id, a.code, a.userId, a.scholarshipId, a.name, a.email, a.school, a.schoolType, a.course, a.year,
          a.gwa, a.income, a.size, toJson(a.groups), a.essay, a.essayScore ?? null, a.status, a.decisionNote || '',
          a.createdAt, a.decidedAt ?? null
        ]
      );
      await saveDocs(a.id, a.docs);
    });
  },
  async save(a) {
    await transaction(async () => {
      await query(
        'UPDATE applications SET essayScore = ?, status = ?, decisionNote = ?, decidedAt = ? WHERE id = ?',
        [a.essayScore ?? null, a.status, a.decisionNote || '', a.decidedAt ?? null, a.id]
      );
      await saveDocs(a.id, a.docs);
    });
  },
  async nextNumber() {
    await query("INSERT IGNORE INTO counters (name, value) VALUES ('application', 0)");
    await query("UPDATE counters SET value = value + 1 WHERE name = 'application'");
    const row = await queryOne("SELECT value FROM counters WHERE name = 'application'");
    return row.value;
  },
  async delete(id) {
    await query('DELETE FROM applications WHERE id = ?', [id]);
  },
  async countApproved(scholarshipId) {
    const row = await queryOne(
      "SELECT COUNT(*) AS n FROM applications WHERE scholarshipId = ? AND status = 'Approved'",
      [scholarshipId]
    );
    return Number(row ? row.n : 0);
  }
};

/* =====================================================
   4. SESSIONS, OTP PASSWORD RESETS, AND AUDIT LOG
   ===================================================== */
const sessions = {
  create: (tokenHash, userId, expires) =>
    query('INSERT INTO sessions (tokenHash, userId, expires) VALUES (?, ?, ?)', [tokenHash, userId, expires]),
  get: (tokenHash) =>
    queryOne('SELECT * FROM sessions WHERE tokenHash = ? LIMIT 1', [tokenHash]),
  delete: (tokenHash) =>
    query('DELETE FROM sessions WHERE tokenHash = ?', [tokenHash]),
  deleteForUser: (userId, exceptHash = '') =>
    query('DELETE FROM sessions WHERE userId = ? AND tokenHash != ?', [userId, exceptHash]),
  purgeExpired: () =>
    query('DELETE FROM sessions WHERE expires < ?', [Date.now()])
};

const resets = {
  createOrReplace: (userId, otpHash, expires) =>
    query(
      `INSERT INTO resets (userId, otpHash, resetTokenHash, verified, attempts, expires, createdAt)
       VALUES (?, ?, NULL, 0, 0, ?, ?)
       ON DUPLICATE KEY UPDATE
         otpHash = VALUES(otpHash),
         resetTokenHash = NULL,
         verified = 0,
         attempts = 0,
         expires = VALUES(expires),
         createdAt = VALUES(createdAt)`,
      [userId, otpHash, expires, Date.now()]
    ),
  getByUserId: (userId) =>
    queryOne('SELECT * FROM resets WHERE userId = ? LIMIT 1', [userId]),
  incrementAttempts: (userId) =>
    query('UPDATE resets SET attempts = attempts + 1 WHERE userId = ?', [userId]),
  markVerified: (userId, resetTokenHash) =>
    query('UPDATE resets SET verified = 1, resetTokenHash = ? WHERE userId = ?', [resetTokenHash, userId]),
  getByResetToken: (resetTokenHash) =>
    queryOne('SELECT * FROM resets WHERE resetTokenHash = ? AND verified = 1 LIMIT 1', [resetTokenHash]),
  deleteByUserId: (userId) =>
    query('DELETE FROM resets WHERE userId = ?', [userId]),
  purgeExpired: () =>
    query('DELETE FROM resets WHERE expires < ?', [Date.now()])
};

const audit = {
  last: () => queryOne('SELECT * FROM audit ORDER BY seq DESC LIMIT 1'),
  all: () => query('SELECT * FROM audit ORDER BY seq ASC'),
  append: (e) =>
    query(
      'INSERT INTO audit (seq, at, actor, action, target, detail, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [e.seq, e.at, e.actor, e.action, e.target, e.detail, e.prev, e.hash]
    )
};

async function ping() {
  await query('SELECT 1');
}

async function close() {
  await pool.end();
}

module.exports = {
  pool,
  query,
  queryOne,
  users,
  scholarships,
  applications,
  documents,
  sessions,
  resets,
  audit,
  transaction,
  ping,
  close,
  DATA_DIR,
  UPLOAD_DIR
};
