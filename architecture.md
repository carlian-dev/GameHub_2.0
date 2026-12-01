# GameHub_2.0 — System Architecture

Onboarding document for the team. For setup and daily commands, see
`README.md`. For requirement-by-requirement progress, see `docs/`.

## 1. System overview

```
  +--------------------+  HTTP/JSON + JWT cookie  +----------------------+
  | Browser            | <----------------------> | Node.js / Express API|
  | Static HTML/CSS/JS |                           | server/src           |
  | Frontend :5500     |                           +-----+-----------+----+
  +---------+----------+                                 |           |
            | GIS ID token                       MongoDB |           | SMTP / API
            v                                            v           v
  +------------------+                           +--------------+  +-----------------------+
  | Google Identity  |                           | MongoDB Atlas|  | Gmail / Google Calendar|
  | Services         |                           | gamehub_2_0  |  | Mail + optional sync   |
  +------------------+                           +--------------+  +-----------------------+
```

* The Frontend is static files (no framework, no build step) served by any
  static server. It never contacts MongoDB or Google directly for data —
  protected calls go to the Node API with the JWT auth cookie. Google Identity
  Services runs in the browser for Google sign-in and sends an ID token to the
  API for verification.
* The active Backend is Node.js/Express (`server/src/server.js`); the archived
  PHP backend is not part of runtime. Requests pass through the Express app
  and API middleware, then from route groups to controllers, services, and models.
* The database is MongoDB Atlas (`gamehub_2_0`), reached through one shared
  `MongoClient` per Node process (`server/src/config/db.js`).
* Gmail delivers invitations and reservation messages. Google Calendar can
  sync reservations when configured. These integrations do not own the
  application's core records.
* Local development uses HTTP on separate frontend/backend ports. Public HTTPS
  termination is a deployment concern documented in
  `docs/SSL_TLS_Remediation_Plan.md`; the current Node server listens on HTTP.

## 2. Backend layers

```
Request
  |
  v
server/src/server.js ......... Loads .env, starts Express server, set up
                               graceful shutdown and session-expiry sweep.
  |
  v
server/src/app.js ............ Configures CORS, rate limiting, body parsing,
                               root probe, not-found and error handling.
  |
  v
server/src/bootstrap.js ...... Connects to MongoDB and wires models → services
                               → controllers → routes before accepting traffic.
  |
  v
server/src/routes/index.js ... Mounts route groups under /api and applies
                               authentication, global write/action limits,
                               super-admin scope and feature-access checks.
  |
  v
server/src/routes/*.js ....... Defines endpoint paths, HTTP methods and
                               route-specific middleware.
  |
  v
server/src/controllers/index.js HTTP input/output; calls services and returns
                               JSON responses. No database queries.
  |
  v
server/src/services/*.js ...... Business rules and workflows, including
                               transactions, integrations and audit logging.
  |
  v
server/src/models/*.js ........ Named MongoDB queries and data conversions.
  |
  +-- server/src/config/db.js ... One MongoClient per process.
  +-- server/src/config/env.js .. Environment validation and fail-fast startup.
  +-- server/src/views/index.js . Response serialization helpers.
  +-- server/src/middleware/ ... Authentication/RBAC, feature access,
                                  rate limits, 404 and centralized errors.
```

`server/src/bootstrap.js` is the composition root: it creates the dependencies
and supplies them to the application. Controllers handle HTTP, services own
business decisions, and models own database access. Errors are mapped centrally
by `errorHandler.js` to the API error response shape. Setup and seed work belongs
in one-time scripts, not request handlers.

### 2.1 Current endpoint map

Every endpoint below is mounted under `/api`. The route files are the source of
truth for methods, paths and route middleware; `routes/index.js` registers the
groups on the API router.

| Route group | Main endpoint families | Purpose / access |
|---|---|---|
| `public.routes.js` | `GET /health`, `GET /config`, `GET /tables/availability`, `GET /rates`; reservation create, hold, lookup and cancel routes | Public health/config and customer-facing availability/reservation flow. `GET /reservations` and cashier reservation decisions are staff operations even though registered in this group. |
| `auth.routes.js` | `POST /login`, `POST /auth/google`, cashier registration, invitation lookup, forgot/reset password; `POST /logout`, `GET /me`, profile and self activity routes | Public authentication and registration endpoints plus authenticated current-user/profile functions. |
| `admin.routes.js` | `/admin/invitations`, `/admin/cashiers`, `/admin/admins`, `/admin/settings/integrations`, `/admin/activity-logs` | Admin staff and invitation management, read-only integration status, and audit history. |
| `superAdmin.routes.js` | `/super-admin/settings/integrations`, `/super-admin/settings/login-protection`, `/super-admin/settings/feature-access`, `/super-admin/2fa` | Super-admin integration credentials/toggles, login rate-limit settings, role feature access, and authenticator devices. |
| `tables.routes.js` | `/admin/tables`, `/admin/rates`, `GET /cashier/tables` | Admin table/rate management and cashier table listing. Public availability is in `public.routes.js`. |
| `session.routes.js` | `/admin/sessions`, `/cashier/sessions` and cashier session start/extend/end/cancel | View and manage billiard sessions. |
| `products.routes.js` | `/admin/products`, `/cashier/products` | Admin product catalogue management and cashier read-only menu. |
| `orders.routes.js` | `/cashier/sessions/:id/bill`, `/cashier/sessions/:id/orders` | View a session bill; cashiers add, update, and remove order lines. |
| `transaction.routes.js` | `/cashier/transactions`, `/admin/transactions` | Record and list payment transactions; both roles have scoped reads. |
| `report.routes.js` | `/admin/reports/daily`, `/monthly`, `/income`, `/export` | Admin summaries and CSV export. |

Authorization is intentionally not inferred from the URL group alone: route
middleware and controller/service checks enforce the required role. In
particular, super-admin access is restricted to its own settings and account
functions, while administrative operations belong to the admin/cashier roles.

### 2.2 Admin settings and integration endpoints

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
  does not ask for an authenticator code. This role manages integrations,
  login-protection settings, feature access and its own authenticator devices
  through the `/api/super-admin/...` routes. A current authenticator code is
  required for integration credential changes and other protected 2FA actions;
  toggling an integration alone does not require step-up verification. Up to
  five devices can be paired, and a device can be removed individually. The
  global `superAdminScope` blocks operational admin/cashier endpoints and the
  full reservation list for this role.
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
| `reservations` | customer/contact details, reference, table/date/time, status, hold/Calendar metadata | reference and overlap/hold constraints |
| `reservationLocks` / `reservationHolds` | short-lived reservation leases and guest-form holds | TTL indexes for expiry |
| `invitations` | invited email, token hash, expiry and use state | token lookup / expiry |
| `products` | food/beverage catalogue fields, active/archive state | product lookup/list indexes |
| `transactions` | ref (unique GH-YYYYMMDD-XXXX), sessionId (unique), tableId, tableName, customerName, cashierId, cashierName, minutes, billedHours, pricePerHour, rateType, total, method, received, change, paidAt, createdAt | unique `ref`, unique `sessionId`, compound `{paidAt, method}` |
| `activityLogs` | actorId, action, target, at, meta | `{at}` |
| `settings` | integration settings plus feature-access and login-rate-limit configuration | unique `key` |
| `healthcheck` | heartbeat document | — |

Food-and-beverage order lines are embedded in the related session document
(`sessions.fnbOrders`); they do not have a separate MongoDB collection.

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
  src/function/admin/      Admin dashboard, staff, menu/products, settings,
                            transactions and activity log
  src/function/super-admin/ Integrations, feature access, login protection,
                            security and activity pages
  src/function/cashiers/   Cashier dashboard, sessions, reservations, tables,
                            menu, settings and activity pages
  src/function/tables/     Admin tables, rates and sessions pages
  src/function/shared/     Shared customer-facing status logic
  js/config.js             Single Backend base URL
  js/api.js                Shared fetch wrapper; includes auth cookie
  js/dash.js               Dashboard shell behavior and shared dialogs
  js/loading.js            Shared request loading indicator
  js/nav.js                Shared navigation behavior
  js/reservations.js       Shared reservation helpers
  css/styles.css           Landing + auth theme
  css/dashboard.css        Staff shell theme
  css/settings.css         Settings and integration-card styles
```

* Frontend areas broadly mirror backend features, but are not a strict 1:1
  mapping: for example, public reservation and availability endpoints are
  registered in `public.routes.js`, while their UI and helper code spans
  shared frontend files.
* Protected pages check `GET /api/me` and redirect based on the signed-in
  user's role. Login redirects to the matching dashboard.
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
2. Every protected state-changing and listing endpoint verifies the JWT and
   live user document server-side; role comes from the authenticated user,
   never from request data. The super-admin manages integration credentials
   and activation; the admin can view integration status only.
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
7. Rate limiting protects `/api` with in-memory per-process limits:
   a global per-IP budget, write and identical-action limits, plus targeted
   limits for authentication, guest reservations, staff lists, reports/exports,
   audit logs, notifications, integration checks, profile edits and health
   checks. Rejections are `429` with `Retry-After`; see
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

## 8. Current capabilities and deployment work

The current route set includes authentication and staff administration, table
and rate management, reservations, session lifecycle, product catalogue and
session orders, transactions, reports, audit logs, integration settings, and
feature-access controls. The roadmap bullets in older sprint notes describe
planned work at the time those notes were written; use the live route files and
current sprint documentation to establish implementation status.

Production HTTPS is separate from application routing. The repository's
`docs/SSL_TLS_Remediation_Plan.md` describes the proposed reverse-proxy
architecture, public hostnames and verification criteria; it is not evidence
that public TLS deployment has already been completed.