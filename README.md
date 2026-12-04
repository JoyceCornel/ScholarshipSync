# Scholarship Sync

A scholarship application and review system with a Business Analytics dashboard.
Node.js + Express backend, **MariaDB / MySQL** database, and plain HTML/CSS/JavaScript frontend.

## Setup

### 1. Database Setup (MariaDB / MySQL)
1. Open **phpMyAdmin**, **MySQL Workbench**, or your MySQL/MariaDB CLI.
2. Import `schema.sql` to create the `scholarship_sync` database, all tables, foreign keys, indexes, and default scholarship programs.
   - CLI example: `mysql -u root -p < schema.sql`

### 2. Environment Configuration (`.env`)
1. Copy `.env.EXAMPLE` to `.env` in the project root:
   - `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` — your MariaDB/MySQL connection credentials.
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` — SMTP credentials (e.g., Gmail with a Google App Password) for sending 6-digit password reset OTPs and application decision emails.
   - `NODE_ENV=production` — enables `Secure` session cookies behind HTTPS.

### 3. Install Dependencies & Create Initial Admin
1. Install **Node.js 20.6 or newer**.
2. Install packages:
   ```bash
   npm install
   ```
3. Create your initial administrator account securely (passwords are hashed with `bcrypt`):
   ```bash
   npm run create-admin
   ```
4. Start the server:
   ```bash
   npm start
   ```
   - Student portal: `http://localhost:3000/`
   - Administrator portal (unlinked): `http://localhost:3000/portal-admin`

## Security & Architecture Highlights
- **Database:** MariaDB / MySQL via `mysql2/promise` connection pool with prepared statements on every query.
- **Authentication & Passwords:** `bcrypt` password hashing (12 rounds), `HttpOnly` / `SameSite=Lax` persistent sessions stored as SHA-256 hashes, and role-isolated login endpoints (`/api/auth/login` for students, `/api/auth/admin/login` for admins).
- **Gmail OTP Password Reset:** 6-digit verification codes hashed with SHA-256, 10-minute expiration, attempt limits, and mandatory OTP verification before setting a new password.
- **File Uploads:** `multipart/form-data` via `multer` (5 MB per file, magic-byte validation for JPG/PNG/PDF), keeping the global JSON body limit at 1 MB.
- **Rate Limiting:** `express-rate-limit` protecting login, signup, OTP request/verification, and application submission endpoints.
- **Audit Log:** Tamper-evident SHA-256 hash-chained entries stored in the `audit` table and `data/audit.log`.

## Project Files
| File | Purpose |
|---|---|
| `schema.sql` | MariaDB / MySQL database schema and default scholarships |
| `scripts/create-admin.js` | Interactive CLI script to create an administrator account securely |
| `server.js` | Express routes, Multer uploads, rate limiters, sessions, validation |
| `db.js` | MariaDB / MySQL pool and prepared-statement data access layer |
| `scoring.js` | Weighted score (0–100) from verified documents |
| `analytics.js` | Descriptive, diagnostic, predictive, and prescriptive analytics |
| `security.js` | `bcrypt` password hashing, OTP hashing, and rate-limit helpers |
| `mailer.js` | SMTP email sender (`nodemailer`) |
| `config.js`, `utils.js` | Shared options and validation helpers |
| `tests/` | Automated tests (`npm test`) |
