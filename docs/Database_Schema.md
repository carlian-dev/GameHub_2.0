# GameHub 2.0 — Normalized Logical Database Schema

## Purpose and scope

This document describes a **normalized logical schema** for GameHub 2.0. It is
intended for system documentation and explains the entities, keys, and
relationships without tying the design to one SQL vendor.

> **Important:** The running application uses MongoDB Atlas collections and
> MongoDB `ObjectId` references, not SQL tables with enforced foreign keys.
> Several current documents also contain useful display or billing snapshots.
> The tables below are the normalized relational view of the application's
> data, not a claim that a SQL migration or a MongoDB schema migration has
> already been performed.

For exact backend responsibilities and current API routes, see
[architecture.md](../architecture.md) and the route files under
`server/src/routes/`.

## Normalization rules used

- **First normal form (1NF):** each field stores one value; repeating groups
  such as a session's item list are represented as separate rows.
- **Second normal form (2NF):** every non-key field depends on the whole key.
  Child/detail tables use their own key or a composite key where appropriate.
- **Third normal form (3NF):** non-key fields describe their table's key, not
  another non-key field. Reusable facts such as roles, rates, and payment
  methods are kept in reference tables.
- Financial and historical snapshots (such as the price charged when a session
  began) are intentionally retained where they preserve what was true at the
  time of a business event.

## Entity relationship overview

```mermaid
erDiagram
    ROLES ||--o{ USERS : assigns
    ROLES ||--o{ INVITATIONS : invited_as
    USERS ||--o{ INVITATIONS : creates
    USERS ||--o{ SESSIONS : operates
    USERS ||--o{ TRANSACTIONS : records
    USERS ||--o{ ACTIVITY_LOGS : performs
    ACTIVITY_LOGS ||--o{ ACTIVITY_LOG_DETAILS : details
    USERS ||--o{ AUTHENTICATOR_DEVICES : pairs

    CUSTOMERS ||--o{ RESERVATIONS : makes
    CUSTOMERS o|--o{ SESSIONS : uses
    BILLIARD_TABLES ||--o{ RESERVATIONS : requested_for
    BILLIARD_TABLES ||--o{ SESSIONS : used_by
    RESERVATIONS ||--o| RESERVATION_CHECK_INS : checked_in
    SESSIONS ||--o| RESERVATION_CHECK_INS : creates
    RATES ||--o{ SESSIONS : priced_with

    SESSIONS ||--o{ SESSION_ORDER_LINES : contains
    PRODUCTS ||--o{ SESSION_ORDER_LINES : ordered_as
    PRODUCT_CATEGORIES ||--o{ PRODUCTS : categorizes
    SESSIONS ||--o| TRANSACTIONS : settled_by
    PAYMENT_METHODS ||--o{ TRANSACTIONS : paid_using
    TRANSACTIONS ||--|{ TRANSACTION_LINES : itemizes
    PRODUCTS o|--o{ TRANSACTION_LINES : snapshot_of

    INTEGRATIONS ||--o{ INTEGRATION_CREDENTIALS : has
    USERS o|--o{ INTEGRATIONS : updates
    ROLES ||--o{ ROLE_FEATURE_ACCESS : receives
    FEATURES ||--o{ ROLE_FEATURE_ACCESS : controls
    USERS ||--o{ ROLE_FEATURE_ACCESS : updates
```

`o|` means optional/zero-or-one; `o{` means optional/many; `||` means exactly
one. A reservation may be checked in to create a session, and a session may
have no reservation when it is a walk-in.

## Core tables

IDs below are shown as `UUID` for a database-independent relational schema.
They correspond to MongoDB `_id` values (`ObjectId`) in the current
implementation. Timestamps should be stored consistently in UTC.

### Identity and staff

#### `ROLES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `role_id` | UUID | PK | Role identifier. |
| `code` | VARCHAR(30) | NOT NULL, UNIQUE | Stable value: `admin`, `cashier`, or `super_admin`. |
| `name` | VARCHAR(80) | NOT NULL | Human-readable role name. |

#### `USERS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `user_id` | UUID | PK | Staff account identifier. |
| `role_id` | UUID | FK → `ROLES.role_id`, NOT NULL | Account role. |
| `email` | VARCHAR(254) | NULL, UNIQUE when present | Email used for staff identity or contact. |
| `username` | VARCHAR(80) | NULL, UNIQUE when present | Cashier username. |
| `password_hash` | VARCHAR(255) | NULL | Bcrypt password hash; never store the raw password. |
| `google_subject` | VARCHAR(255) | NULL, UNIQUE when present | Google identity subject, if linked. |
| `auth_provider` | VARCHAR(30) | NOT NULL | For example `password` or `google`. |
| `first_name` | VARCHAR(80) | NULL | Given name. |
| `last_name` | VARCHAR(80) | NULL | Family name. |
| `display_name` | VARCHAR(160) | NULL | User-selected/display name. |
| `email_verified` | BOOLEAN | NOT NULL DEFAULT FALSE | Whether email has been verified. |
| `schedule` | VARCHAR(80) | NULL | Optional schedule text. |
| `status` | VARCHAR(20) | NOT NULL | `pending`, `active`, `archived`, or `declined`. |
| `token_version` | INTEGER | NOT NULL DEFAULT 1 | Invalidates older JWTs after logout/revocation. |
| `record_version` | INTEGER | NOT NULL DEFAULT 1 | Optimistic concurrency version for edits. |
| `created_at` | TIMESTAMP | NOT NULL | Creation time. |
| `updated_at` | TIMESTAMP | NULL | Last update time. |

**Constraints:** At least one of `email` or `username` should identify the
account. Email and username uniqueness should apply only when the corresponding
value is present, matching the current application’s partial unique indexes.
An account's role comes from this table relationship, not request data.

#### `INVITATIONS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `invitation_id` | UUID | PK | Invitation identifier. |
| `email` | VARCHAR(254) | NOT NULL | Invited address. |
| `role_id` | UUID | FK → `ROLES.role_id`, NOT NULL | Role granted at registration. |
| `token_hash` | CHAR(64) | NOT NULL, UNIQUE | SHA-256 hash of the invitation token. |
| `created_by_user_id` | UUID | FK → `USERS.user_id`, NOT NULL | Admin who created the invitation. |
| `created_at` | TIMESTAMP | NOT NULL | Creation time. |
| `expires_at` | TIMESTAMP | NOT NULL | Expiration time. |
| `used_at` | TIMESTAMP | NULL | Set when redeemed; NULL means unused. |
| `revoked_at` | TIMESTAMP | NULL | Set when revoked. |

The raw invitation token is delivered to the invitee but only its hash is
persisted.

#### `AUTHENTICATOR_DEVICES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `device_id` | UUID | PK | Authenticator device identifier. |
| `user_id` | UUID | FK → `USERS.user_id`, NOT NULL | Owning super-admin account. |
| `label` | VARCHAR(100) | NULL | Optional device label. |
| `secret_encrypted` | TEXT | NOT NULL | Encrypted TOTP secret; never store it in plaintext. |
| `created_at` | TIMESTAMP | NOT NULL | Pairing time. |
| `last_used_at` | TIMESTAMP | NULL | Optional successful-use time. |

**Constraint:** no more than five active devices per user, per current
application rules.

### Customers, tables, rates, and reservations

#### `CUSTOMERS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `customer_id` | UUID | PK | Customer/guest identifier. |
| `full_name` | VARCHAR(120) | NOT NULL | Customer name. |
| `email` | VARCHAR(254) | NULL | Contact email. |
| `contact_number` | VARCHAR(25) | NULL | Contact phone number. |
| `created_at` | TIMESTAMP | NOT NULL | First recorded time. |

This table is part of the normalized logical design. The current app records
guest details directly on reservation/session documents and does not currently
have a separate customer collection.

#### `BILLIARD_TABLES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `table_id` | UUID | PK | Table identifier. |
| `name` | VARCHAR(80) | NOT NULL, UNIQUE | Display name. |
| `condition_status` | VARCHAR(20) | NOT NULL | `in_service` or `maintenance`. |
| `is_archived` | BOOLEAN | NOT NULL DEFAULT FALSE | Whether the table is archived. |
| `record_version` | INTEGER | NOT NULL DEFAULT 1 | Version for concurrent edits. |
| `created_at` | TIMESTAMP | NOT NULL | Creation time. |
| `updated_at` | TIMESTAMP | NULL | Last update time. |

Availability (`available`, `occupied`, or `reserved`) is derived from active
sessions and blocking reservations; it is not stored as a second independent
fact in this normalized design. The current MongoDB application does store an
operational `status` on each table document.

#### `RATES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `rate_id` | UUID | PK | Rate identifier. |
| `rate_type` | VARCHAR(30) | NOT NULL, UNIQUE | Current types include `regular` and `special`. |
| `price_per_hour` | DECIMAL(10,2) | NOT NULL, CHECK > 0 | Current hourly rate. |
| `is_active` | BOOLEAN | NOT NULL DEFAULT TRUE | Whether the rate is available. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |

#### `RESERVATIONS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `reservation_id` | UUID | PK | Reservation identifier. |
| `reference` | VARCHAR(30) | NOT NULL, UNIQUE | Customer lookup reference. |
| `customer_id` | UUID | FK → `CUSTOMERS.customer_id`, NOT NULL | Guest who made the request. |
| `table_id` | UUID | FK → `BILLIARD_TABLES.table_id`, NOT NULL | Requested table. |
| `start_at` | TIMESTAMP | NOT NULL | Requested start time. |
| `duration_minutes` | INTEGER | NOT NULL, CHECK > 0 | Requested duration. |
| `status` | VARCHAR(20) | NOT NULL | Reservation lifecycle state, e.g. pending/accepted/rejected/cancelled/expired/completed. |
| `calendar_event_id` | VARCHAR(255) | NULL | External Calendar event identifier, if synced. |
| `created_at` | TIMESTAMP | NOT NULL | Request creation time. |
| `updated_at` | TIMESTAMP | NULL | Last update time. |
| `completed_at` | TIMESTAMP | NULL | Completion time. |
| `expired_at` | TIMESTAMP | NULL | Expiration/no-show time. |
| `record_version` | INTEGER | NOT NULL DEFAULT 1 | Version for safe updates. |

**Constraint:** reservations for the same table must not overlap while in
blocking statuses such as pending or accepted. This is a business/concurrency
rule; a plain foreign key does not enforce time-range overlap. Calculate
`end_at` as `start_at + duration_minutes` rather than storing both it and the
duration as independent editable values.

#### `RESERVATION_CHECK_INS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `reservation_id` | UUID | PK, FK → `RESERVATIONS.reservation_id` | Reservation being checked in. |
| `session_id` | UUID | NOT NULL, UNIQUE, FK → `SESSIONS.session_id` | Session created by check-in. |
| `checked_in_at` | TIMESTAMP | NOT NULL | Check-in time. |

This relationship table avoids storing the reservation-to-session link on both
the reservation and session rows. A reservation/session can participate in at
most one check-in association.

### Sessions, products, order lines, and payments

#### `SESSIONS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `session_id` | UUID | PK | Session identifier. |
| `table_id` | UUID | FK → `BILLIARD_TABLES.table_id`, NOT NULL | Table in use. |
| `customer_id` | UUID | NULL, FK → `CUSTOMERS.customer_id` | Optional identified customer; NULL for an unrecorded walk-in. |
| `cashier_user_id` | UUID | FK → `USERS.user_id`, NOT NULL | Staff member who started/operates the session. |
| `rate_id` | UUID | FK → `RATES.rate_id`, NOT NULL | Rate type selected at session start. |
| `start_at` | TIMESTAMP | NOT NULL | Session start. |
| `planned_minutes` | INTEGER | NOT NULL, CHECK > 0 | Planned duration. |
| `closed_at` | TIMESTAMP | NULL | Actual session close time. |
| `status` | VARCHAR(20) | NOT NULL | `active`, `closed`, or `cancelled`. |
| `price_per_hour_snapshot` | DECIMAL(10,2) | NOT NULL, CHECK > 0 | Rate when this session started. |
| `billing_locked` | BOOLEAN | NOT NULL DEFAULT FALSE | Prevents bill edits while payment is being recorded. |
| `billing_locked_at` | TIMESTAMP | NULL | Time billing lock was acquired. |
| `created_at` | TIMESTAMP | NOT NULL | Creation time. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |
| `record_version` | INTEGER | NOT NULL DEFAULT 1 | Version for safe updates. |

**Constraints:** at most one active session per table. A session may be a
walk-in (no reservation) or originate from one reservation through
`RESERVATION_CHECK_INS`. The planned end time is calculated from
`start_at + planned_minutes`, rather than stored as a second independent
value. `price_per_hour_snapshot` is
intentional: changing the current rate later must not rewrite the price that
applied to an existing session.

#### `PRODUCT_CATEGORIES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `category_id` | SMALLINT | PK | Product category identifier. |
| `code` | VARCHAR(30) | NOT NULL, UNIQUE | Current values: `food`, `beverage`, `other`. |
| `name` | VARCHAR(50) | NOT NULL | Display name. |

#### `PRODUCTS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `product_id` | UUID | PK | Product identifier. |
| `name` | VARCHAR(120) | NOT NULL | Product display name. |
| `category_id` | SMALLINT | FK → `PRODUCT_CATEGORIES.category_id`, NOT NULL | Product category. |
| `current_price` | DECIMAL(10,2) | NOT NULL, CHECK > 0 | Current catalogue price. |
| `is_archived` | BOOLEAN | NOT NULL DEFAULT FALSE | Whether it is available for new orders. |
| `created_at` | TIMESTAMP | NOT NULL | Creation time. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |
| `archived_at` | TIMESTAMP | NULL | Archive time. |

**Constraint:** product names are unique case-insensitively. Enforce this with a
case-insensitive unique index/collation rather than treating a derived lowercase
name as a separate business attribute.

#### `SESSION_ORDER_LINES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `order_line_id` | UUID | PK | Order line identifier. |
| `session_id` | UUID | FK → `SESSIONS.session_id`, NOT NULL | Session bill containing this line. |
| `product_id` | UUID | FK → `PRODUCTS.product_id`, NOT NULL | Product ordered. |
| `quantity` | INTEGER | NOT NULL, CHECK between 1 and 99 | Ordered quantity. |
| `unit_price_snapshot` | DECIMAL(10,2) | NOT NULL, CHECK >= 0 | Product price when ordered. |
| `created_at` | TIMESTAMP | NOT NULL | Line creation time. |
| `updated_at` | TIMESTAMP | NOT NULL | Last quantity/update time. |

The line total is `quantity × unit_price_snapshot` and can be calculated rather
than stored. Keeping the unit price snapshot preserves the agreed price if the
catalogue price changes later.

#### `PAYMENT_METHODS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `payment_method_id` | SMALLINT | PK | Method identifier. |
| `code` | VARCHAR(20) | NOT NULL, UNIQUE | Current values: `cash`, `gcash`. |
| `name` | VARCHAR(50) | NOT NULL | Display name. |

#### `TRANSACTIONS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `transaction_id` | UUID | PK | Payment record identifier. |
| `reference` | VARCHAR(30) | NOT NULL, UNIQUE | Human-readable receipt/reference number. |
| `session_id` | UUID | FK → `SESSIONS.session_id`, NOT NULL, UNIQUE | Session settled by this transaction; current app allows one payment per session. |
| `cashier_user_id` | UUID | FK → `USERS.user_id`, NOT NULL | Staff member recording payment. |
| `payment_method_id` | SMALLINT | FK → `PAYMENT_METHODS.payment_method_id`, NOT NULL | Cash or GCash. |
| `amount_received` | DECIMAL(10,2) | NOT NULL, CHECK > 0 | Amount tendered. |
| `paid_at` | TIMESTAMP | NOT NULL | Settlement time. |
| `created_at` | TIMESTAMP | NOT NULL | Record creation time. |

The total due is the sum of its transaction lines; change is
`amount_received - total_due`. These values can be calculated for display rather
than stored as duplicate facts.

#### `TRANSACTION_LINES` (receipt snapshot)

| Column | Type | Constraints | Description |
|---|---|---|---|
| `transaction_line_id` | UUID | PK | Receipt line identifier. |
| `transaction_id` | UUID | FK → `TRANSACTIONS.transaction_id`, NOT NULL | Owning transaction. |
| `line_number` | INTEGER | NOT NULL | Line sequence on the receipt. |
| `product_id` | UUID | NULL, FK → `PRODUCTS.product_id` | Product reference; NULL identifies the session-charge line. |
| `description_snapshot` | VARCHAR(200) | NOT NULL | Description as shown on the receipt. |
| `quantity` | DECIMAL(10,2) | NOT NULL, CHECK > 0 | Billed quantity/duration. |
| `unit_price_snapshot` | DECIMAL(10,2) | NOT NULL, CHECK >= 0 | Unit price charged. |

The receipt lines are immutable historical snapshots. They are separate from
the current product catalogue and can reproduce the bill even if product
names/prices change. Calculate each line amount as
`quantity × unit_price_snapshot`. `UNIQUE (transaction_id, line_number)`
preserves line ordering.

### Settings and auditing

#### `ACTIVITY_LOGS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `activity_id` | UUID | PK | Audit event identifier. |
| `actor_user_id` | UUID | NULL, FK → `USERS.user_id` | User who performed the action; NULL for system activity. |
| `action` | VARCHAR(80) | NOT NULL | Stable action code, e.g. session start or integration update. |
| `entity_type` | VARCHAR(40) | NOT NULL | Type of target record. |
| `entity_id` | VARCHAR(80) | NULL | Target identifier. Generic target reference; not a conventional FK. |
| `occurred_at` | TIMESTAMP | NOT NULL | Event time. |

`entity_type` + `entity_id` is a polymorphic audit reference. It is intentionally
not presented as a foreign key because the target may belong to different
tables/collections.

#### `ACTIVITY_LOG_DETAILS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `activity_id` | UUID | PK part, FK → `ACTIVITY_LOGS.activity_id` | Parent audit event. |
| `detail_key` | VARCHAR(80) | PK part | Name of one metadata attribute. |
| `detail_value` | VARCHAR(1000) | NOT NULL | Atomic, non-secret value for that attribute. |

Use one row per scalar metadata value. Do not put passwords, raw tokens, or
integration secrets in audit details.

#### `INTEGRATIONS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `integration_id` | UUID | PK | Integration identifier. |
| `code` | VARCHAR(40) | NOT NULL, UNIQUE | For example `googleAuth`, `googleMaps`, `googleCalendar`, or `recaptcha`. |
| `name` | VARCHAR(100) | NOT NULL | Display name. |
| `is_enabled` | BOOLEAN | NOT NULL DEFAULT FALSE | Activation state. |
| `updated_at` | TIMESTAMP | NULL | Last update time. |
| `updated_by_user_id` | UUID | NULL, FK → `USERS.user_id` | User who last changed the integration. |

#### `INTEGRATION_CREDENTIALS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `integration_credential_id` | UUID | PK | Credential record identifier. |
| `integration_id` | UUID | FK → `INTEGRATIONS.integration_id`, NOT NULL | Owning integration. |
| `credential_name` | VARCHAR(60) | NOT NULL | Provider-specific field name, e.g. `clientId`. |
| `encrypted_value` | TEXT | NOT NULL | Encrypted credential; never return the plaintext secret in API responses. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |

**Constraint:** `UNIQUE (integration_id, credential_name)`.

#### `FEATURES`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `feature_id` | UUID | PK | Feature identifier. |
| `feature_key` | VARCHAR(100) | NOT NULL, UNIQUE | Stable feature key. |
| `name` | VARCHAR(120) | NOT NULL | Display label. |
| `description` | TEXT | NULL | Purpose of the feature. |

#### `ROLE_FEATURE_ACCESS`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `role_id` | UUID | PK part, FK → `ROLES.role_id` | Role receiving access. |
| `feature_id` | UUID | PK part, FK → `FEATURES.feature_id` | Feature being controlled. |
| `is_enabled` | BOOLEAN | NOT NULL DEFAULT TRUE | Whether the role can use the feature. |
| `updated_by_user_id` | UUID | NULL, FK → `USERS.user_id` | Super-admin who last changed it. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |

**Primary key:** `(role_id, feature_id)`. Only applicable role-feature pairs
should be inserted.

#### `LOGIN_PROTECTION_POLICY`

| Column | Type | Constraints | Description |
|---|---|---|---|
| `policy_id` | SMALLINT | PK, CHECK = 1 | Single policy row. |
| `max_attempts` | INTEGER | NOT NULL, CHECK between 1 and 100 | Failed attempts allowed. |
| `window_minutes` | INTEGER | NOT NULL, CHECK between 1 and 1440 | Limit time window. |
| `is_enabled` | BOOLEAN | NOT NULL | Whether login limiting is active. |
| `updated_by_user_id` | UUID | NULL, FK → `USERS.user_id` | User who last changed the policy. |
| `updated_at` | TIMESTAMP | NOT NULL | Last update time. |

## Operational collections (not core business entities)

The current MongoDB application also uses short-lived operational data:

| MongoDB collection | Purpose | Normalized logical representation |
|---|---|---|
| `reservationLocks` | Temporary lease used to serialize competing reservation operations. | `RESERVATION_LOCKS(resource_key PK, owner_token, acquired_at, expires_at)`; expire old rows automatically. |
| `reservationHolds` | Temporary guest-form hold, one active hold per table while the guest is active. | `RESERVATION_HOLDS(table_id PK/FK, owner_token, created_at, updated_at, expires_at)`; `table_id` references `BILLIARD_TABLES`. |
| `healthcheck` | Backend/database health probe record. | Operational heartbeat; not part of business data. |

These are coordination/health records, not long-lived reservation or billing
entities. While the reservation form is open after the guest starts filling
it, the browser sends a heartbeat every 15 seconds, including while idle. Each
successful heartbeat renews the hold's 60-second lease, up to a five-minute
maximum lifetime from its initial acquisition. Heartbeats cannot extend that
maximum; after five minutes, a new hold is required. If heartbeats stop, reads
treat the hold as expired when its lease ends and MongoDB's TTL index eventually
removes the document. Holds are also released on booking or page exit.

## Relationship and cardinality summary

| Relationship | Cardinality | Meaning |
|---|---|---|
| Role → User | 1 to many | A role can be assigned to many staff accounts. |
| User → Invitation | 1 to many | An admin may create multiple invitations. |
| Customer → Reservation | 1 to many | A customer can make multiple reservations. |
| Table → Reservation | 1 to many | A table can be reserved at different times. |
| Table → Session | 1 to many over time | A table has historical sessions; at most one may be active at once. |
| Reservation → Check-in → Session | 1 to 0 or 1 on each side | An accepted reservation may create one session; a session checks in at most one reservation. |
| Rate → Session | 1 to many | A rate type can be used by many sessions; each session records its charged rate snapshot. |
| Product category → Product | 1 to many | Each product has one category. |
| Session → Session order line | 1 to many | A session bill can contain multiple product lines. |
| Product → Session order line | 1 to many | A product may appear on many session bills. |
| Session → Transaction | 1 to 0 or 1 | A session is unpaid or has one recorded settlement under current rules. |
| Transaction → Transaction line | 1 to many | A receipt has one or more immutable line snapshots. |
| Activity log → Activity detail | 1 to many | Variable audit metadata is stored as atomic key/value rows. |
| Role ↔ Feature | many to many | Implemented through `ROLE_FEATURE_ACCESS`. |

## Important constraints and indexes

The normalized logical model should preserve these rules:

1. User email and username are each unique when supplied.
2. Role codes, table names, rate types, case-insensitive product names, invitation token
   hashes, reservation references, and transaction references are unique.
3. A table cannot have more than one active session.
4. A session can have at most one transaction; a transaction belongs to one
   session.
5. Session/order/transaction amounts must be non-negative and use fixed-point
   decimal types, not floating-point money.
6. Reservation time ranges on one table cannot overlap in blocking statuses.
   This needs application-level transaction/locking logic or a database feature
   capable of enforcing interval exclusion.
7. Expiring holds and locks should have expiry cleanup (TTL in MongoDB).
8. Operational list paths need indexes, such as session status/end time,
   reservation status/start time, transaction paid time/method, and activity
   event time.

The current indexes are created by the one-time setup script
`server/scripts/setupIndexes.js`; they are not created on every request.

## How this maps to the current MongoDB implementation

| Normalized logical entities | Current MongoDB storage |
|---|---|
| `ROLES` + `USERS` | Role is stored as a field in `users`; no separate roles collection. |
| `CUSTOMERS` + reservation contact fields | Guest name/email/contact are currently stored on each `reservations` document. |
| `BILLIARD_TABLES`, `RATES` | `tables`, `rates`. Table availability status is stored operationally. |
| `RESERVATIONS` | `reservations`; some time, customer, table display, and check-in details are in the same document. |
| `RESERVATION_CHECK_INS` | The reservation's `sessionId` and session's `reservationRef` currently represent this link. |
| `SESSIONS` | `sessions`; contains table/customer/cashier display snapshots and billing fields. |
| `SESSION_ORDER_LINES` | Embedded in `sessions.fnbOrders`, not a separate collection. |
| `PRODUCT_CATEGORIES`, `PRODUCTS` | Category is stored as a string on each `products` document; there is no separate category collection. |
| `TRANSACTIONS` | `transactions`; includes receipt/bill snapshots such as table/customer/cashier names, totals, and item details. |
| `TRANSACTION_LINES` | Item details are currently embedded in the transaction's `items` array. |
| `ACTIVITY_LOGS`, `ACTIVITY_LOG_DETAILS` | `activityLogs`; action metadata is stored in a flexible `meta` document. |
| `INTEGRATIONS`, `INTEGRATION_CREDENTIALS`, feature/policy settings | Stored as keyed documents in `settings`; credential values and masked hints are stored there, and configuration may also involve environment overrides. |
| `AUTHENTICATOR_DEVICES` | 2FA device state is currently stored within the user document, with encrypted secrets. |
| Operational holds/locks | `reservationHolds`, `reservationLocks`; short-lived operational documents. |

The MongoDB design uses some **intentional denormalization**: display names and
price/item snapshots make list views and historical receipts stable and reduce
joins. In a relational implementation, foreign keys would connect the normalized
entities, while immutable snapshots would still be retained for billing/audit
history.

## Short explanation for a presentation

> “This is the normalized logical schema for GameHub. Staff roles, users,
> customers, tables, rates, reservations, sessions, products, order lines, and
> payments are represented as separate entities connected by primary and
> foreign keys. Repeating order items are modeled as child rows, and settings
> such as role-feature access are modeled with relationship tables. The running
> application currently uses MongoDB collections, so some of these entities
> are embedded in documents and MongoDB does not enforce SQL foreign keys.”
