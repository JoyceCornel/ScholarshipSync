# Scholarship Sync
 
A scholarship application and review system with a Business Analytics dashboard.
Node.js + Express backend, SQLite database, plain HTML/CSS/JavaScript front end.
 
## Setup
1. Install **Node.js 22.13 or newer** (the database uses Node's built-in SQLite).
2. Copy `index.html`, `styles.css`, `app.js` and the `assets/` folder (fonts.css, logo.png, ...) into a folder named `public/` next to `server.js`.
3. `npm install`
4. `npm start` -> http://localhost:3000
5. `npm test` runs the automated tests (scoring, security, analytics, and the whole API).
 
Demo logins: `student@example.com` / `student123`, `admin@example.com` / `admin12345` (Admin tab).
The first start creates `data/scholarship.db` with demo scholarships and about 40 made-up applications so the Analytics page has data
(start with `SEED_DEMO_DATA=false` to get only the two demo logins). Uploaded files go to `data/uploads/`. Delete `data/` to reset.
Set `NODE_ENV=production` behind HTTPS (enables Secure cookies and hides the development reset code).
 
## Project files
| File | Job |
|---|---|
| `server.js` | Express routes, sessions, validation, error handling |
| `db.js` | SQLite tables, demo data, and all database functions |
| `scoring.js` | Weighted score (0-100) from verified documents |
| `analytics.js` | Descriptive, diagnostic, predictive and prescriptive analytics |
| `security.js` | Password hashing, login rate limiter |
| `mailer.js` | Sends e-mail (SMTP) or prints it to the console |
| `config.js`, `utils.js` | Shared lists/settings and small helpers |
| `tests/` | Automated tests (`npm test`) |
 
## Business analytics (Admin > Analytics)
- **Descriptive:** KPIs, applications per day, status and score distribution.
- **Diagnostic:** approval rate by course, document rejection rate, equity report by group and income.
- **Predictive:** applications expected by each deadline. A linear-regression trend line is fitted to the daily applications of the last 28 days and extended to the deadline (each daily forecast is kept between 0 and twice the recent average).
- **Prescriptive:** recommended awardees per scholarship and plain-language insights. The admin always makes the final decision.
- Essay scores are entered by the admin on purpose: the essay is the one criterion that needs human judgement, so it is not automated.
 
## Features
- Student: sign-up with consent, login, forgot/reset and change password, scholarship search and eligibility checks, application with document upload, tracking, re-upload of rejected documents, withdraw before review.
- Admin: verify or reject documents (reason required), essay scoring, approve or decline with a note, slots per scholarship (approval blocked when full), close/reopen early, CSV export, duplicate-file and duplicate-name flags.
- Audit log (Admin > Audit log): hash-chained entries stored in the database and appended to `data/audit.log`. A banner shows whether the chain is intact.
- Security: salted scrypt passwords, constant-time check, HttpOnly cookies, saved sessions (hashed), role checks, rate limits, security headers, file type checked by signature.
 
## Integrations (what is connected to what)
| Integration | Type | Where |
|---|---|---|
| SQLite database (`node:sqlite`) | Database | `db.js` -> `data/scholarship.db` |
| SMTP e-mail (nodemailer, e.g. Gmail) | External service | `mailer.js`: reset codes and decision e-mails |
| Google Maps embed | External API | Scholarship details (area) and Apply page (school preview) |
| Google Calendar link + `.ics` file | External service | Scholarship details: deadline reminder |
| Chart.js | Library | Analytics, Equity pages (served from `node_modules`) |

The Content-Security-Policy in `server.js` only allows `https://www.google.com` frames, so the maps work and nothing else loads from outside.
Maps and Google Calendar need an internet connection; the rest of the system works offline.

## E-mail (optional)
Without setup, e-mails (password reset code, application decision) are printed in the server console, and the reset code is shown on screen in development mode.
Easiest way: copy `.env.example` to `.env`, fill it in, and run `npm start` (the `.env` file is loaded automatically).
Or set these before `npm start` (example for Gmail with an "app password"):
```
set SMTP_HOST=smtp.gmail.com
set SMTP_PORT=587
set SMTP_USER=you@gmail.com
set SMTP_PASS=your-app-password
set MAIL_FROM=Scholarship Sync <you@gmail.com>
```
(PowerShell: `$env:SMTP_HOST="smtp.gmail.com"`, and so on.)
 