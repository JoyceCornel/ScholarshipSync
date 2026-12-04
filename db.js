// db.js - SQLite database: tables, demo data and the functions the routes use to read/write data.
// Uses Node's built-in SQLite (Node.js 22.13 or newer), so there is nothing extra to install.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { hashPassword } = require('./security');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  console.error('This project needs Node.js 22.13 or newer (built-in SQLite). You have ' + process.version + '.');
  process.exit(1);
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data'); // DATA_DIR is only changed by the automated tests
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'scholarship.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

/* =====================================================
   1. TABLES
   users 1---* applications *---1 scholarships
   applications 1---* documents
   ===================================================== */
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  course TEXT, year TEXT, school TEXT,
  consentAt TEXT                     -- when the student accepted the terms
);

CREATE TABLE IF NOT EXISTS scholarships (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sponsor TEXT NOT NULL,
  location TEXT NOT NULL,
  deadline TEXT NOT NULL,            -- YYYY-MM-DD
  slots INTEGER,                     -- NULL = unlimited
  description TEXT,
  courses TEXT NOT NULL DEFAULT '[]',   -- JSON list, empty = all courses
  years TEXT NOT NULL DEFAULT '[]',     -- JSON list, empty = all year levels
  docs TEXT NOT NULL DEFAULT '[]',      -- JSON list of required document keys
  criteria TEXT NOT NULL,               -- JSON list of scoring criteria
  createdAt TEXT NOT NULL,
  closedEarly INTEGER NOT NULL DEFAULT 0   -- 1 = an admin closed it before the deadline
);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL REFERENCES users(id),
  scholarshipId TEXT NOT NULL REFERENCES scholarships(id),
  name TEXT, email TEXT, school TEXT, schoolType TEXT, course TEXT, year TEXT,
  gwa REAL, income REAL, size INTEGER,
  priorityGroups TEXT NOT NULL DEFAULT '[]',  -- JSON list, e.g. ["pwd"]
  essay TEXT,
  essayScore REAL,
  status TEXT NOT NULL DEFAULT 'Submitted',   -- Submitted / Under review / Approved / Declined
  decisionNote TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  decidedAt TEXT
);

CREATE TABLE IF NOT EXISTS documents (
  applicationId TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  docKey TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending',     -- Pending / Verified / Rejected
  note TEXT NOT NULL DEFAULT '',
  filename TEXT,
  file TEXT,
  rejections INTEGER NOT NULL DEFAULT 0,      -- how many times an admin rejected this document (for analytics)
  sha256 TEXT,                                -- fingerprint of the uploaded file (duplicate detection)
  PRIMARY KEY (applicationId, docKey)
);

CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

-- Login sessions and password-reset codes are stored (as hashes), so they survive a server restart
CREATE TABLE IF NOT EXISTS sessions (tokenHash TEXT PRIMARY KEY, userId TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resets (tokenHash TEXT PRIMARY KEY, userId TEXT NOT NULL, expires INTEGER NOT NULL);

-- Tamper-evident audit log: every row stores the hash of the row before it
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  target TEXT NOT NULL, detail TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_applications_scholarship ON applications(scholarshipId);
CREATE INDEX IF NOT EXISTS idx_applications_user ON applications(userId);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);
`);

/* =====================================================
   2. SMALL HELPERS
   ===================================================== */
let transactionDepth = 0;
function transaction(work) {
  // Allow a transaction inside another one (only the outer one really starts and commits)
  if (transactionDepth > 0) return work();
  db.exec('BEGIN');
  transactionDepth = 1;
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    transactionDepth = 0;
  }
}
const toJson = (value) => JSON.stringify(value || []);
const fromJson = (text) => { try { return JSON.parse(text); } catch (e) { return []; } };

/* =====================================================
   3. USERS
   ===================================================== */
const users = {
  findByEmail: (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email),
  findById: (id) => (id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined),
  insert(u) {
    db.prepare('INSERT INTO users (id, role, name, email, password, course, year, school, consentAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.id, u.role, u.name, u.email, u.password, u.course || null, u.year || null, u.school || null, u.consentAt || null);
  },
  setPassword: (id, password) => db.prepare('UPDATE users SET password = ? WHERE id = ?').run(password, id)
};

/* =====================================================
   4. SCHOLARSHIPS
   ===================================================== */
function scholarshipFromRow(row) {
  if (!row) return undefined;
  return { ...row, closedEarly: !!row.closedEarly, courses: fromJson(row.courses), years: fromJson(row.years), docs: fromJson(row.docs), criteria: fromJson(row.criteria) };
}
const scholarships = {
  all: () => db.prepare('SELECT * FROM scholarships ORDER BY deadline').all().map(scholarshipFromRow),
  get: (id) => scholarshipFromRow(db.prepare('SELECT * FROM scholarships WHERE id = ?').get(id)),
  insert(s) {
    db.prepare(`INSERT INTO scholarships (id, name, sponsor, location, deadline, slots, description, courses, years, docs, criteria, createdAt, closedEarly)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.id, s.name, s.sponsor, s.location, s.deadline, s.slots ?? null, s.description || '',
        toJson(s.courses), toJson(s.years), toJson(s.docs), toJson(s.criteria), s.createdAt || new Date().toISOString(), s.closedEarly ? 1 : 0);
  },
  update(s) {
    db.prepare(`UPDATE scholarships SET name = ?, sponsor = ?, location = ?, deadline = ?, slots = ?, description = ?,
                courses = ?, years = ?, docs = ?, criteria = ? WHERE id = ?`)
      .run(s.name, s.sponsor, s.location, s.deadline, s.slots ?? null, s.description || '',
        toJson(s.courses), toJson(s.years), toJson(s.docs), toJson(s.criteria), s.id);
  },
  setClosed: (id, closed) => db.prepare('UPDATE scholarships SET closedEarly = ? WHERE id = ?').run(closed ? 1 : 0, id)
};

/* =====================================================
   5. APPLICATIONS (each one is loaded together with its documents)
   ===================================================== */
// In the code an application looks like: { ...columns, groups: ['pwd'], docs: { report_card: { status, note, ... } } }
function applicationFromRow(row, docRows) {
  const docs = {};
  for (const d of docRows) {
    docs[d.docKey] = { status: d.status, note: d.note, filename: d.filename, file: d.file, rejections: d.rejections, sha256: d.sha256 || null };
  }
  const { priorityGroups, ...rest } = row;
  return { ...rest, groups: fromJson(priorityGroups), docs };
}

function saveDocs(applicationId, docs) {
  const statement = db.prepare(`INSERT INTO documents (applicationId, docKey, status, note, filename, file, rejections, sha256)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(applicationId, docKey) DO UPDATE SET
      status = excluded.status, note = excluded.note, filename = excluded.filename, file = excluded.file,
      rejections = excluded.rejections, sha256 = excluded.sha256`);
  for (const key in docs) {
    const d = docs[key];
    statement.run(applicationId, key, d.status, d.note || '', d.filename ?? null, d.file ?? null, d.rejections || 0, d.sha256 ?? null);
  }
}

const applications = {
  all() {
    const docsByApplication = {};
    for (const d of db.prepare('SELECT * FROM documents').all()) {
      (docsByApplication[d.applicationId] = docsByApplication[d.applicationId] || []).push(d);
    }
    return db.prepare('SELECT * FROM applications ORDER BY createdAt').all()
      .map(row => applicationFromRow(row, docsByApplication[row.id] || []));
  },
  getBy(column, value) {
    const row = db.prepare(`SELECT * FROM applications WHERE ${column} = ?`).get(value); // column name is set in this file only
    return row ? applicationFromRow(row, db.prepare('SELECT * FROM documents WHERE applicationId = ?').all(row.id)) : undefined;
  },
  get: (id) => applications.getBy('id', id),
  getByCode: (code) => applications.getBy('code', code),
  byUser: (userId) => applications.all().filter(a => a.userId === userId),

  insert(a) {
    transaction(() => {
      db.prepare(`INSERT INTO applications (id, code, userId, scholarshipId, name, email, school, schoolType, course, year,
                  gwa, income, size, priorityGroups, essay, essayScore, status, decisionNote, createdAt, decidedAt)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(a.id, a.code, a.userId, a.scholarshipId, a.name, a.email, a.school, a.schoolType, a.course, a.year,
          a.gwa, a.income, a.size, toJson(a.groups), a.essay, a.essayScore ?? null, a.status, a.decisionNote || '',
          a.createdAt, a.decidedAt ?? null);
      saveDocs(a.id, a.docs);
    });
  },
  // Save the parts of an application that change after submission
  save(a) {
    transaction(() => {
      db.prepare('UPDATE applications SET essayScore = ?, status = ?, decisionNote = ?, decidedAt = ? WHERE id = ?')
        .run(a.essayScore ?? null, a.status, a.decisionNote || '', a.decidedAt ?? null, a.id);
      saveDocs(a.id, a.docs);
    });
  },
  // Next reference number: 2, 3, 4...  (used to build the code SCH-2026-0002)
  nextNumber() {
    db.prepare("INSERT OR IGNORE INTO counters (name, value) VALUES ('application', 0)").run();
    db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'application'").run();
    return db.prepare("SELECT value FROM counters WHERE name = 'application'").get().value;
  },
  delete: (id) => db.prepare('DELETE FROM applications WHERE id = ?').run(id), // its documents are deleted with it (ON DELETE CASCADE)
  countApproved: (scholarshipId) =>
    db.prepare("SELECT COUNT(*) AS n FROM applications WHERE scholarshipId = ? AND status = 'Approved'").get(scholarshipId).n
};

/* =====================================================
   6. DEMO DATA (only runs on an empty database)
   The sample applications are made up so the analytics page has something to show.
   Start the server with SEED_DEMO_DATA=false to get only the two demo logins and no sample applications.
   ===================================================== */
function daysFromNow(n) { return new Date(Date.now() + n * 86400000); }

// Small repeatable random generator, so the demo data is the same on every computer
let seedState = 2026;
function random() {
  seedState = (seedState * 1664525 + 1013904223) % 4294967296;
  return seedState / 4294967296;
}
const pick = (list) => list[Math.floor(random() * list.length)];

function seedDatabase() {
  const admin = { id: crypto.randomUUID(), role: 'admin', name: 'Scholarship Office', email: 'admin@example.com', password: hashPassword('admin12345') };
  const demoStudent = {
    id: crypto.randomUUID(), role: 'student', name: 'Demo Student', email: 'student@example.com',
    course: 'BS Information Technology', year: '3rd year', school: 'Demo State University', password: hashPassword('student123')
  };
  users.insert(admin);
  users.insert(demoStudent);

  const s1 = {
    id: crypto.randomUUID(), name: 'Future Builders Scholarship', sponsor: 'Builders Foundation', location: 'Nationwide',
    deadline: daysFromNow(24).toISOString().slice(0, 10), slots: 6,
    courses: ['BS Computer Science', 'BS Information Technology', 'BS Civil Engineering'], years: [],
    description: 'Supports tech and engineering students with strong grades and financial need.',
    docs: ['report_card', 'income_cert', 'enrollment'], criteria: config.DEFAULT_CRITERIA
  };
  const s2 = {
    id: crypto.randomUUID(), name: 'Community Health Grant', sponsor: 'Provincial Health Office', location: 'Calabarzon',
    deadline: daysFromNow(55).toISOString().slice(0, 10), slots: 4, courses: ['BS Nursing'], years: ['2nd year', '3rd year', '4th year'],
    description: 'Tuition support for nursing students who will serve their communities.',
    docs: ['report_card', 'income_cert', 'school_id'], criteria: config.DEFAULT_CRITERIA
  };
  const s3 = {
    id: crypto.randomUUID(), name: 'First Generation Scholars Fund', sponsor: 'Open Doors PH', location: 'Nationwide',
    deadline: daysFromNow(120).toISOString().slice(0, 10), slots: 8, courses: [], years: ['1st year', '2nd year'],
    description: 'For first-generation college students from any course, with emphasis on need and personal story.',
    docs: ['income_cert', 'enrollment'],
    criteria: [
      { key: 'gwa', enabled: false, weight: 0, min: 3, max: 1 },
      { key: 'income', enabled: true, weight: 40, min: 20000, max: 0 },
      { key: 'priority', enabled: true, weight: 30, min: null, max: null },
      { key: 'essay', enabled: true, weight: 30, min: null, max: null }
    ]
  };
  const s4 = {
    id: crypto.randomUUID(), name: 'Early Bird Award (closed)', sponsor: 'Alumni Association', location: 'Metro Manila',
    deadline: daysFromNow(-10).toISOString().slice(0, 10), slots: null, courses: [], years: [],
    description: 'A past scholarship kept for reference.', docs: ['report_card'],
    criteria: [
      { key: 'gwa', enabled: true, weight: 100, min: 3, max: 1 },
      { key: 'income', enabled: false, weight: 0, min: 20000, max: 0 },
      { key: 'priority', enabled: false, weight: 0, min: null, max: null },
      { key: 'essay', enabled: false, weight: 0, min: null, max: null }
    ]
  };
  const dostPrograms = buildDostPrograms();
  [s1, s2, s3, s4, ...dostPrograms].forEach(s => scholarships.insert(s));

  const pendingDocs = (keys) => Object.fromEntries(keys.map(k => [k, { status: 'Pending', note: '', filename: null, file: null, rejections: 0 }]));

  // The demo student's own application (the "sample code" button on the Track page uses it)
  applications.insert({
    id: crypto.randomUUID(), code: 'SCH-2026-0001', userId: demoStudent.id, scholarshipId: s1.id,
    name: demoStudent.name, email: demoStudent.email, school: demoStudent.school, schoolType: 'Public',
    course: demoStudent.course, year: demoStudent.year, gwa: 1.75, income: 18000, size: 5, groups: [],
    essay: 'I am the first in my family to reach college and this scholarship would help me focus on my studies.',
    essayScore: null, status: 'Submitted', decisionNote: '', createdAt: new Date().toISOString(), decidedAt: null,
    docs: pendingDocs(s1.docs)
  });
  applications.nextNumber(); // counter = 1

  if (process.env.SEED_DEMO_DATA === 'false') return;

  // ---- made-up applicants so the charts have data ----
  const sharedHash = hashPassword(crypto.randomBytes(8).toString('hex')); // nobody can log in as these students
  const plan = [[s1, 18], [s2, 12], [s3, 12]];
  const approvedSoFar = {};
  const rejectNotes = ['The scan is blurry or unreadable.', 'The document does not match the application.', 'The document is expired or incomplete.'];

  for (const [scholarship, count] of plan) {
    for (let i = 0; i < count; i++) {
      const number = applications.nextNumber();
      const student = {
        id: crypto.randomUUID(), role: 'student', name: 'Sample Student ' + number, email: 'sample' + number + '@example.com',
        password: sharedHash, school: 'Sample School'
      };
      const course = scholarship.courses.length ? pick(scholarship.courses) : pick(config.COURSES);
      const year = scholarship.years.length ? pick(scholarship.years) : pick(config.YEARS.slice(0, 4));
      student.course = course;
      student.year = year;
      users.insert(student);

      const groups = [];
      if (random() < 0.1) groups.push('pwd');
      if (random() < (scholarship === s3 ? 0.6 : 0.25)) groups.push('firstgen');
      const gwa = Math.round((1 + random() * 1.8) * 100) / 100;
      const size = 2 + Math.floor(random() * 7);
      const income = Math.round((8000 + Math.pow(random(), 1.5) * 52000) / 100) * 100;
      const daysAgo = 2 + Math.floor(random() * 44);
      const createdAt = new Date(Date.now() - daysAgo * 86400000);

      // Older applications are more likely to be decided; better applicants are more likely to be approved
      let status = 'Submitted';
      if (random() < Math.min(0.85, daysAgo / 30)) {
        const chance = 0.2 + 0.5 * ((2.8 - gwa) / 1.8) + (income / size < 4000 ? 0.15 : 0);
        status = random() < chance ? 'Approved' : 'Declined';
        approvedSoFar[scholarship.id] = approvedSoFar[scholarship.id] || 0;
        if (status === 'Approved' && approvedSoFar[scholarship.id] >= scholarship.slots) status = 'Declined';
        if (status === 'Approved') approvedSoFar[scholarship.id] += 1;
      } else if (random() < 0.5) {
        status = 'Under review';
      }

      const keys = [...scholarship.docs];
      groups.forEach(g => keys.push(config.PRIORITY_DOCS[g]));
      const docs = pendingDocs(keys);
      const rejectKey = pick(keys);
      for (const key of keys) {
        const d = docs[key];
        if (status === 'Approved') d.status = 'Verified';
        else if (status === 'Declined') d.status = 'Verified';
        else if (status === 'Under review') d.status = random() < 0.6 ? 'Verified' : 'Pending';
        const rejected = (status === 'Declined' && random() < 0.6 && key === rejectKey) || (status === 'Under review' && random() < 0.12 && key === rejectKey);
        if (rejected) { d.status = 'Rejected'; d.note = pick(rejectNotes); d.rejections = 1; }
      }

      const decided = status === 'Approved' || status === 'Declined';
      const decidedAt = decided ? new Date(Math.min(Date.now() - 3600000, createdAt.getTime() + (2 + random() * 10) * 86400000)) : null;
      applications.insert({
        id: crypto.randomUUID(), code: 'SCH-2026-' + String(number).padStart(4, '0'), userId: student.id, scholarshipId: scholarship.id,
        name: student.name, email: student.email, school: 'Sample School', schoolType: random() < 0.6 ? 'Public' : 'Private',
        course, year, gwa, income, size, groups, essay: 'Sample essay about why this scholarship is needed.',
        essayScore: status === 'Submitted' ? null : Math.round((45 + random() * 50) * 10) / 10,
        status, decisionNote: '', createdAt: createdAt.toISOString(), decidedAt: decidedAt ? decidedAt.toISOString() : null, docs
      });
    }
  }
}

function buildDostPrograms() {
  const stemCourses = [
    'BS Computer Science', 'BS Information Technology', 'BS Civil Engineering', 'BS Electronics Engineering',
    'BS Mechanical Engineering', 'BS Electrical Engineering', 'BS Biology', 'BS Chemistry', 'BS Physics',
    'BS Applied Mathematics', 'BS Statistics', 'BS Agriculture'
  ];
  return [
    {
      id: crypto.randomUUID(),
      name: 'DOST-SEI RA 7687 S&T Undergraduate Scholarship',
      sponsor: 'DOST Science Education Institute (SEI)',
      location: 'Nationwide',
      deadline: daysFromNow(45).toISOString().slice(0, 10),
      slots: 10,
      courses: stemCourses,
      years: ['1st year'],
      description: 'Need-based S&T scholarship under RA 7687 for talented Filipino students from economically disadvantaged families pursuing priority science, engineering, and technology degrees. Covers tuition subsidy, ₱8,000 monthly stipend, and book allowance with post-graduation service in the Philippines.',
      docs: ['report_card', 'income_cert', 'indigency_cert', 'good_moral', 'birth_cert'],
      criteria: [
        { key: 'gwa', enabled: true, weight: 35, min: 3, max: 1 },
        { key: 'income', enabled: true, weight: 35, min: 20000, max: 0 },
        { key: 'priority', enabled: true, weight: 15, min: null, max: null },
        { key: 'essay', enabled: true, weight: 15, min: null, max: null }
      ]
    },
    {
      id: crypto.randomUUID(),
      name: 'DOST-SEI Merit Scholarship Program',
      sponsor: 'DOST Science Education Institute (SEI)',
      location: 'Nationwide',
      deadline: daysFromNow(45).toISOString().slice(0, 10),
      slots: 8,
      courses: stemCourses,
      years: ['1st year'],
      description: 'Merit-based undergraduate scholarship for students demonstrating high aptitude in science and mathematics regardless of socioeconomic status. Includes tuition assistance, monthly living allowance, and thesis grant.',
      docs: ['report_card', 'enrollment', 'good_moral', 'birth_cert'],
      criteria: [
        { key: 'gwa', enabled: true, weight: 60, min: 3, max: 1 },
        { key: 'income', enabled: false, weight: 0, min: 20000, max: 0 },
        { key: 'priority', enabled: true, weight: 10, min: null, max: null },
        { key: 'essay', enabled: true, weight: 30, min: null, max: null }
      ]
    },
    {
      id: crypto.randomUUID(),
      name: 'RA 10612 Junior Level Science Scholarship (JLSS)',
      sponsor: 'DOST-SEI & DepEd Partnership',
      location: 'Nationwide',
      deadline: daysFromNow(65).toISOString().slice(0, 10),
      slots: 6,
      courses: [...stemCourses, 'BS Education'],
      years: ['3rd year'],
      description: 'Junior-level S&T scholarship for regular 3rd-year college students in priority STEM courses who commit to teach Science, Technology, Engineering, or Mathematics in secondary schools after graduation.',
      docs: ['report_card', 'enrollment', 'income_cert', 'good_moral'],
      criteria: [
        { key: 'gwa', enabled: true, weight: 40, min: 3, max: 1 },
        { key: 'income', enabled: true, weight: 25, min: 20000, max: 0 },
        { key: 'priority', enabled: true, weight: 15, min: null, max: null },
        { key: 'essay', enabled: true, weight: 20, min: null, max: null }
      ]
    }
  ];
}

if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
  transaction(seedDatabase);
} else if (process.env.SEED_DEMO_DATA !== 'false' && db.prepare('SELECT COUNT(*) AS n FROM scholarships').get().n <= 4 && db.prepare("SELECT COUNT(*) AS n FROM scholarships WHERE name LIKE 'DOST-SEI%'").get().n === 0) {
  transaction(() => buildDostPrograms().forEach(s => scholarships.insert(s)));
}

/* =====================================================
   7. SESSIONS, PASSWORD-RESET CODES AND AUDIT LOG
   ===================================================== */
const sessions = {
  create: (tokenHash, userId, expires) => db.prepare('INSERT INTO sessions (tokenHash, userId, expires) VALUES (?, ?, ?)').run(tokenHash, userId, expires),
  get: (tokenHash) => db.prepare('SELECT * FROM sessions WHERE tokenHash = ?').get(tokenHash),
  delete: (tokenHash) => db.prepare('DELETE FROM sessions WHERE tokenHash = ?').run(tokenHash),
  deleteForUser: (userId, exceptHash = '') => db.prepare('DELETE FROM sessions WHERE userId = ? AND tokenHash != ?').run(userId, exceptHash),
  purgeExpired: () => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now())
};
const resets = {
  create: (tokenHash, userId, expires) => db.prepare('INSERT INTO resets (tokenHash, userId, expires) VALUES (?, ?, ?)').run(tokenHash, userId, expires),
  get: (tokenHash) => db.prepare('SELECT * FROM resets WHERE tokenHash = ?').get(tokenHash),
  delete: (tokenHash) => db.prepare('DELETE FROM resets WHERE tokenHash = ?').run(tokenHash),
  purgeExpired: () => db.prepare('DELETE FROM resets WHERE expires < ?').run(Date.now())
};
const audit = {
  last() { const row = db.prepare('SELECT * FROM audit ORDER BY seq DESC LIMIT 1').get(); return row ? { ...row } : undefined; },
  all: () => db.prepare('SELECT * FROM audit ORDER BY seq').all().map(row => ({ ...row })),
  append: (e) => db.prepare('INSERT INTO audit (seq, at, actor, action, target, detail, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(e.seq, e.at, e.actor, e.action, e.target, e.detail, e.prev, e.hash)
};

module.exports = { db, users, scholarships, applications, sessions, resets, audit, transaction, DATA_DIR, UPLOAD_DIR };
