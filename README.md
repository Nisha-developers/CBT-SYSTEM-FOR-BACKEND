# CBT Backend

Node.js + Express 5 + MySQL API for the CBT school system.

## Setup
1. `npm install`
2. Create the database: `mysql -u root -p < database/mysql.sql`
3. Copy `.env.example` → `.env`, fill it in. **`ACCESS_TOKEN_SECRET` and `REFRESH_TOKEN_SECRET` are required** (two different random strings, 32+ chars):
   `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
4. `npm run dev` (or `npm start`) → `http://localhost:5000`. The server refuses to start on a bad config.

For an existing database, back it up and apply any migrations in `database/migrations/` that have not already been run, in filename order. Do not apply these migrations to a fresh database created from the current `database/mysql.sql` schema.

If the API reports `Unknown column 'e.class_id'` or `Unknown column 'class_id'` for exam configs or result releases, the existing database has not been migrated to class-wide scope. After applying migrations `001`–`006` if they have not already been applied, run migrations `007` and `008` in order from the project root using Windows Command Prompt:

`mysql -u root -p cbt_system < database\migrations\007_class_wide_exam_configs.sql`

`mysql -u root -p cbt_system < database\migrations\008_subject_assignments_by_arm.sql`

Replace `root` with the MySQL account used by your installation. Migration `007` collapses duplicate arm-level configs by keeping the oldest config; records attached only to discarded configs are deleted, and partial arm-level result releases are withheld. Migration `008` repairs subject assignments if an earlier version of migration `007` converted them to class scope; those prior class-level assignments are applied to every arm, so review and adjust them per arm in school setup afterward. Back up the database and review duplicate configs before running migrations. Do not rerun an already-completed migration.

## Architecture (strict layers — each file only talks to the layer below)
```
routes/       URL → middleware chain → controller       (no logic)
controllers/  read req.valid.*, call ONE service, send the response   (only place with req / res)
services/     business rules, transactions, orchestration            (no SQL, no req/res)
models/       ALL SQL lives here; explicit columns, never SELECT *   (no business rules)
validations/  strict zod schemas (unknown fields rejected, trimmed, length/pattern/range checked)
middleware/   auth, validate, rate limits, origin check, upload, errors
utils/        jwt, hash, cookies, transaction, errors, response, dates
config/       env (validated at boot), db pool
constants/    roles, exam types, limits
database/     mysql.sql
tests/        e2e.js (141 checks)
```
Request path: `route → [rate limit] → [auth] → validate → controller → service → model → MySQL`.
Every editable/deletable record is addressed by its **uid** (UUID); integer ids never leave the database.

## Authentication (access token + rotating refresh token)
- **Access token** — JWT, 15 min, signed with `ACCESS_TOKEN_SECRET`, sent as `Authorization: Bearer …`, kept **in memory** by the frontend (never localStorage).
- **Refresh token** — JWT, 7 days, signed with a *different* secret, delivered as an **httpOnly + SameSite cookie scoped to `/api/auth`** (JavaScript can't read it). Only its SHA-256 hash is stored (`refresh_tokens`).
- **Silent renewal** — on a 401 the frontend calls `POST /api/auth/refresh`; the cookie is traded for a new access token **and a new refresh token** (rotation), then the failed request is replayed.
- **Theft detection** — presenting an already-used refresh token (outside a 10 s duplicate-request window) revokes the whole session family.
- **Instant revocation** — `authenticate` re-checks the account in the DB on every request, so deactivated/deleted/demoted users lose access immediately; their refresh tokens are revoked too. Changing a student's password signs out their other devices.
- **Logout** revokes the session server-side and clears the cookie. `POST /auth/logout-all` signs out everywhere.
- **Restricted exam room** — `POST /auth/exam-login` verifies admin credentials but issues an `exam_operator`-scoped session. That session can only list active exams and open one; admin/dashboard APIs reject it. `GET /exams/room/available` lists active current-term exams with class, subject, and type. `POST /exams/room/open` accepts `{ "examId": "obj-..." }` and returns exam instructions plus a 30-minute `examAccessToken`.
- **Candidate exam access** — use the `examAccessToken` to fetch `GET /exams/room/session` and start `POST /exams/:id/start` with `{ "studentId": "..." }`. Starting verifies the student’s class, arm, and optional-subject enrollment, then returns a short-lived `candidateAccessToken` bound to that student, exam, and attempt. Use that token for the existing paper, answer, and submit endpoints. Student login tokens cannot access exam-taking endpoints; student login remains available for the results portal.

## Security measures
- helmet headers, `x-powered-by` off, strict CORS allow-list with credentials, body size limits (100 kb; 3 MB only for school routes carrying a logo), upload limits (10 MB, real PDF/DOCX magic bytes checked).
- Rate limiting: login = 5 wrong attempts / 15 min **per account + IP** (a shared school IP can't lock everyone out) plus a broad per-IP backstop; signup/setup, refresh and uploads are limited too.
- Origin check on the cookie endpoints (`/auth/refresh`, `/auth/logout`) against `CLIENT_ORIGIN` (CSRF).
- bcrypt (native, non-blocking; 12 rounds) with timing-equalised failed logins and one generic error message.
- Password policy for admins/students-who-change-it: 8–72 chars, letter + number.
- Validation on **every** route: `params`, `query` and `body`; unknown keys, wrong types (arrays/objects instead of strings), control characters, impossible dates, out-of-range numbers and oversized strings are rejected with 422 before any service runs. SQL is always parameterised.
- Central error handler: no stack traces or SQL in responses.

## Deployment notes
- Frontend and API on the **same site** (e.g. `app.school.com` + `api.school.com`): keep `COOKIE_SAMESITE=strict`.
- **Different sites** (e.g. `*.vercel.app` + `*.onrender.com`): `COOKIE_SAMESITE=none` and HTTPS (`COOKIE_SECURE=true`).
- Behind nginx / a host proxy: `TRUST_PROXY=1` so rate limits use real client IPs.
- Set `CLIENT_ORIGIN` to your real frontend URL(s).

## Other behaviour
- Student default password = last name (any case) until changed. OBJ exams auto-marked on submit; theory marked by a teacher.
- Schools assign subjects independently to any of their configured class arms. For the same subject, class, and term, there is one shared OBJ config and one shared theory config for every arm offering that subject. OBJ and theory percentage marks must add up to exactly 100%. Theory scores are entered manually by a teacher and capped at the theory percentage mark.
- Theory exams have no configured question total; upload at least one question to make the exam ready. OBJ question-count rules are unchanged.
- Students can start another exam after submitting their current exam; they do not need an individual admin release between exams. Admin release remains for publishing class results.
- Students take exams through the restricted exam room, not from their result-portal login. Opening an exam activates a token-scoped exam session; the student ID starts the individual timed attempt.
- OBJ answers are saved on every click; theory answers are written in the booklet and only exam submission status is recorded. The timer is server-side. Each student gets a random subset of the question pool.
- Students only see results after the admin releases them for that class + term.
- PDF/Word import extracts to a preview; nothing is saved until confirmed. `ANTHROPIC_API_KEY` enables AI extraction.

## Tests
`npm test` — end-to-end checks (auth, rotation/theft, rate limiting, validation, exams, results). **Run on a fresh database**; it ends by deleting the school.
