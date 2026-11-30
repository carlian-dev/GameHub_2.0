# GameHub_2.0 — System Architecture

Onboarding document for the team. For setup and daily commands, see
`README.md`. For requirement-by-requirement progress, see `docs/`.

## 1. System overview

```
                         +------------------+
                         |  Google Identity |
                         |  Services (GIS)  |  ID token (login only)
                         +--------+---------+
                                     |
                                     v
   +----------+  HTTPS/JSON  +------------+  MongoDB driver  +--------------+
   | Browser  | <---------> | Node API   | <--------------> | Atlas        |
   | (static  |  session   | public/    |   gamehub_2_0    | cluster0     |
   |  HTML +  |  cookie    |  index.php |                  |              |
   |  JS, no  |            +------------+                  +--------------+
   |  build)  |
   +----------+  SMTP (invitations + reservation updates)
        |        +----------+     +------------------+
        +------> | Gmail    | <-> | nodemailer       |
                 | SMTP     |     | tokeninfo verify |
                 +----------+     +------------------+
```

* The Frontend is static files (no framework, no build step) served by any
  static server. It never contacts MongoDB or Google directly for data —
  every protected call goes to the Node API with the JWT auth cookie.
* The Backend is a single-entry Node/Express application (`server/src/server.js`):
  every request is routed from `server/src/routes/index.js` to route groups,
  then to controllers, services, and models.
* The database is MongoDB Atlas (`gamehub_2_0`), reached through one shared
  `MongoClient` per Node process (`server/src/config/db.js`).
* Two external services participate narrowly: Google verifies sign-in tokens
  and syncs reservations, and Gmail delivers staff and customer mail. Neither
  stores application state.

## 2. Backend layers

```
Request
  |
  v
server/src/server.js ......... Loads .env, starts Express server, set up
                               graceful shutdown, wires models → services →
                               controllers → routes.
  |
  v
server/src/routes/index.js ... Mounts route groups under /api:
                                public, auth, admin, tables, session,
                                transaction, report.
  |
  v
server/src/controllers/*.js  HTTP in/out only: parse body, call service,
                             send through view. No DB queries.
  |
  v
server/src/services/*.js     Business rules, transactions, audit logs.
                             Accept actor, now, db, mailer explicitly.
  |
  v
server/src/models/*.js       Named Mongo queries + BSON conversions.
                             Return plain objects.
  |
  +-- server/src/config/db.js ...... One MongoClient per process,
  |                                   database from MONGODB_DB.
  +-- server/src/config/env.js ... Env validation, fail-fast,
  |                                 assertTestDb guard.
  +-- server/src/views/*.js ...... JSON serializers (MVC View).
  +-- server/src/middleware/*.js . Auth guards, error mapping, not-found,
                                   CORS, session, rate limiting.
```

Conventions: controllers return plain objects; views serialize to JSON.
Errors are thrown (`HttpError(status, message)`) and converted centrally by
`errorHandler.js`, so every failure has the shape `{ok:false, error:"..."}`
with a correct status. Migrations and seed work are one-time scripts, never
per-request queries.

### 2.1 Admin settings and integration endpoints

- `GET /api/config` is public and exposes feature state only:
  `{"ok":true,"integrations":{"googleAuth":{"enabled":true,"clientId":"..."},"googleMaps":{"enabled":false,"apiKey":""},"recaptcha":{"enabled":false,"siteKey":""}},"exports":{"receiptPdf":true,"csvExport":true}}`.
  The settings documents are read in one query; disabled integrations expose
  empty credential strings, never stored values. A settings read failure fails
  closed for every integration (HTTP 200 with all disabled). Each credential
  resolves in this order: matching `*_OVERRIDE` env field (written by the
  super-admin Settings page), the normal env key, then the settings document. This means a
  seeded settings document no longer hides `RECAPTCHA_*`, `GOOGLE_CLIENT_ID`,
  or the Calendar defaults.
- `GET /api/admin/settings/integrations` requires an admin session and returns
  read-only cards: `key`, `name`, `description`, `available`, `enabled`,
  `updatedAt`, `updatedBy`. Credentials are never included, so this role can
  see whether a service is on without being able to view, add or replace keys.
- The old `PUT /api/admin/settings/integrations/{key}` route was removed.
  Administrators cannot change integrations; only the super administrator does.
- `GET /api/super-admin/settings/integrations` requires a `super_admin`
  session and returns the same cards plus credentials reduced to
  `{name,label,required,configured,masked,source}`. `source` is `override`,
  `db`, `env`, or empty and never exposes a value. Google client-ID masks use
  the last four identifying characters before
  `.apps.googleusercontent.com`, not the constant suffix.
- `PUT /api/super-admin/settings/integrations/{key}` accepts
  `{enabled?: bool, credentials?: {name: string}}`. An empty string clears the
  saved value and falls back to the normal env key; the integration
  auto-disables only when no required value remains. The handler writes only
  changed fields, commits the settings update plus its audit log entry
  (`integration_settings_update` when credentials change, otherwise
  `integration_toggle`) in one MongoDB transaction, then mirrors explicit
  values to the matching `*_OVERRIDE` keys in `server/.env`.
- A credential that is added or replaced is first proved against the provider
  that issues it (`server/src/services/integrationValidation.service.js`, wired
  into `settings.update()`): Maps Geocoding, the Google OAuth authorize endpoint
  for a client ID, and a service-account JWT exchange plus one `events.list`
  read for Calendar. A rejected value answers HTTP 422 with the provider's own
  reason and is never written — no settings document change and no `.env`
  change — so the card can keep the editor open with the error under the field.
  An unreachable provider answers 502 instead of storing an unproven key. Google
  has no server-side way to judge a reCAPTCHA site key or secret (`siteverify`
  blames the missing visitor token, not the secret), so both reCAPTCHA values —
  like a Calendar triple that is still partial — are stored with an explanatory
  `verification.notes` entry; clearing a value needs no check. Provider text is
  scrubbed of token-shaped strings before it is echoed, and the update response
  carries `verification: {provider, credentials, notes}` (never a secret) so the
  UI can confirm "verified with …".
- The `settings` collection owns activation state (`unique key`) and stores the
  encrypted copy of super-admin credentials. Credential resolution additionally
  consults the `*_OVERRIDE` env fields and the normal env defaults as described
  above. `npm run setup:settings` creates the documents once (idempotent
  upsert); the seed's empty credential fields deliberately fall through to
  `.env`.

## 3. Authentication and authorization model

Account lifecycle (single administrator plus a least-privilege super
administrator, both created directly in the database):

```
  registration (cashier) / Google (admin)
        |
        v
     pending --approve--> active --archive--> archived
        |                     |
     decline              unarchive
        v                     |
     declined  (terminal) ----
```

* Only `active` accounts receive a session. `pending`, `archived`,
  `declined`, and anything else are rejected with distinct 403 messages.
* Cashiers register with first name, last name, a chosen unique username,
  and a password (bcrypt). Cashier accounts carry no email and no Google
  binding; their login is username + password with a direct session.
* The single administrator signs in with email + password or Google
  (verified server-side against the `googleAuth` setting, falling back to
  `GOOGLE_CLIENT_ID` only while no settings document exists; unknown emails
  404, non-staff emails 403). No endpoint creates administrators.
* The super administrator signs in with email + password or Google; sign-in
  does not ask for an authenticator code. Its only data access is
  `/api/super-admin/settings/integrations`: list activation state and masked
  credentials, and send `{enabled}` and/or `{credentials}` + `code` for one
  integration (a current authenticator code is required for any credential
  change; a toggle needs none). The app is paired from the Authenticator app
  (2FA) section on the API Integrations page
  through its own `/api/super-admin/2fa` endpoints, and credential changes
  stay blocked until it is. Up to five devices can be paired at once, each
  with its own encrypted secret; a code from any of them is accepted, and a
  device can be removed individually (the last one only by turning 2FA off).
  Every regular `/api/admin/`
  endpoint treats it as unauthorized. A global `superAdminScope` middleware
  additionally rejects `/api/admin/*`, `/api/cashier/*`, and the full
  reservation list for this role, so endpoints that only check for a login
  cannot be reached either. The service layer enforces the split even if a
  route guard is bypassed.
* Authentication is stateless JWT (HS256 signed with `JWT_SECRET`). Login and
  Google sign-in return the token and set it as the `AUTH_COOKIE_NAME`
  (`gh_token`) HttpOnly cookie — `sameSite=lax`, `path=/`, `secure` in
  production, `JWT_TTL_SECONDS` (12h default). `Authorization: Bearer` is
  accepted as well. Nothing is stored server-side: logout clears the cookie and
  bumps `users.tokenVersion`, and the middleware rejects any token whose `ver`
  claim is older.
* `GET /api/me` re-reads the account from Atlas on every guarded page load,
  so an archive or role change takes effect immediately.

## 4. Data model (Atlas `gamehub_2_0`)

| Collection | Key fields | Indexes |
|---|---|---|
| `users` | email (admins/legacy) / username (cashiers), passwordHash (bcrypt), googleSub, role (`admin`, `super_admin`, `cashier`), status, names, schedule, authProvider | unique partial `email`, unique sparse `username` |
| `tables` | name (unique), status (available/occupied/reserved/maintenance), archived flag | unique `name` |
| `rates` | type (regular/special), pricePerHour, active | (tiny; type lookup) |
| `sessions` | tableId, tableName, customerName, cashierId, cashierName, startTime, endTime, plannedMinutes, status, pricePerHour, rateType, closedAt, createdAt, updatedAt | unique partial `tableId` where `status="active"` |
| `transactions` | ref (unique GH-YYYYMMDD-XXXX), sessionId (unique), tableId, tableName, customerName, cashierId, cashierName, minutes, billedHours, pricePerHour, rateType, total, method, received, change, paidAt, createdAt | unique `ref`, unique `sessionId`, compound `{paidAt, method}` |
| `activityLogs` | actorId, action, target, at, meta | `{at}` |
| `settings` | key (`googleAuth`, `googleMaps`, `googleCalendar`, `recaptcha`, `receiptPdf`, `csvExport`), enabled, credentials, updatedAt, updatedBy | unique `key` |
| `healthcheck` | heartbeat document | — |

Index strategy: uniqueness where identity demands it, and compound filters
matching the list endpoints (`{role,status}`, `{status,archived}`). At current
volumes every query is sub-millisecond; measured request time is dominated by
TLS/handshake to the cluster region, not by query shape.

## 5. Frontend structure

```
Frontend/
  index.html               Customer landing (hero, location, map)
  login/index.html         Redirect so bare /login resolves
  src/function/auth/       Login (single step + Google), cashier signup form
  src/function/admin/      Admin dashboard, staff, credentials, operations
  src/function/super-admin/ Integration, login protection, and security pages
  src/function/cashiers/   Cashier dashboard
  src/function/tables/     Tables, rates page, sessions view
  src/function/shared/     Landing status logic
  js/config.js             Single Backend base URL
  js/api.js                One fetch wrapper per endpoint (auth cookie always sent)
  js/dash.js               Shell behavior, admin settings gear menu, shared dialogs
  css/styles.css           Landing + auth theme
  css/dashboard.css        Staff shell theme (tokens, sidebar, cards, tables, badges, dialogs)
  css/settings.css         Admin settings page, integration cards, gear menu (admin only)
```

* Pages are paired 1:1 with backend areas (`auth/`, `admin/`, `tables/`…),
  so any screen can be explained as "this page calls these endpoints".
* Guards run before render: each protected page calls `GET /api/me` and
  bounces by role. Login redirects by role to the matching dashboard.
* All confirmations and inputs use the shared dialog system
  (`dashConfirm`, `dashPrompt`, `dashSelect`, `dashEditCashier` time pickers);
  no native browser popups remain.
* The design language is fixed: cream serif display type, green primary,
  gold accents, near-black surfaces; no external fonts, icons, or images —
  the stack works fully offline (except Google Identity Services, which
  inherently requires Google).

## 6. Security rules (non-negotiable)

1. Secrets live only in `server/.env` (ignored by git). The Frontend must
   never see connection strings, mail passwords, or hashes.
2. Every state-changing and every listing endpoint re-checks the JWT and the
   live user document server-side; role comes from the verified claims plus
   that document, never from request data.
   Integration credentials are admin-only and activation is super-admin-only;
   neither role can exercise the other's capability.
3. Passwords are bcrypt-hashed and invite tokens are SHA-256-hashed; plain
   values never touch the database, logs, or responses. List endpoints
   project hashes out.
4. Destructive actions are gated twice: a role guard plus an explicit
   Yes/No dialog (archive/unarchive). All mutations write to
   `activityLogs` with actor and target, and every password/Google sign-in
   and sign-out is logged too. Admins read the trail at
   `GET /api/admin/activity-logs` (page `Frontend/src/function/admin/activity.html`).
5. CORS allows exactly one configured Frontend origin with credentials;
   Frontend and Backend share the `localhost` host so the JWT auth cookie applies.
6. Validation is allow-list style per endpoint (roles, statuses, name and
   username shapes, positive prices); unknown fields are ignored, never stored.
7. Rate limiting protects every `/api` request (`express-rate-limit`, in-memory
   per process): a broad per-IP budget, a tighter write budget per user, a
   failed-attempt budget for login/authenticator-change/register/invite lookups, and a
   guest-only reservation budget. Rejections are `429` with `Retry-After`; see
   `server/src/middleware/rateLimit.js` and the `*_RATE_LIMIT_*` env keys.

## 7. Performance notes

* Measured September 2026 on development servers (`node --watch`, single-threaded):
  simple reads 185–1200ms end to end against tiny collections — connection
  setup dominates, not queries. Do not micro-optimize query shape at this scale.
* Concrete inefficiencies already removed: per-request index creation and rate
  seeding moved to one-time setup scripts; list endpoints project minimal
  fields; dashboard fetches independent counts in parallel.
* Watch items for growth: add the compound indexes in section 4 before
  collections pass thousands of documents; keep mail sending and token
  verification off the login critical path if they ever block UX; prefer
  production Node (persistent topology) and the nearest Atlas region.

## 8. Roadmap (from `docs/`)

* Session lifecycle (start/extend/end/timer) with per-minute billing.
* Reservations with overlap protection and guest lookup by reference.
* Food & beverage catalog and ordering (no inventory tracking).
* Cash/GCash payments with change calculation and digital receipts.
* Reports (daily/monthly/usage/hours), date filtering, CSV export.
* Cashier-role endpoints under `server/src/routes/` as the session and
  billing features land.