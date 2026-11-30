// One-time index creation for the migration test database only.
// Guards against gamehub_2_0. Creates the indexes the API relies on:
//   users.email partial unique, users.username partial unique,
//   tables.name unique, rates.type unique, invitations.tokenHash unique,
//   settings.key unique, transactions.ref unique, transactions.sessionId unique,
//   transactions {paidAt, method} compound,
//   products unique nameKey + {archived, category, name} menu read,
//   sessions {tableId:1} unique partial {status:"active"} (optional, duplicate-checked),
//   sessions {status:1, endTime:1} for the auto-end sweeper,
//   reservations {status:1, startTime:1} for the no-show sweep,
//   activityLogs {at:-1} for the admin activity viewer.
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(serverRoot, ".env") });

import { validateEnv, env, assertTestDb } from "../src/config/env.js";

validateEnv();
assertTestDb(env.MONGODB_DB);

const OPTIONAL_SESSION_INDEX = {
  name: "uniq_active_session_per_table",
  keys: { tableId: 1 },
  options: {
    unique: true,
    partialFilterExpression: { status: "active" },
  },
};

async function main() {
  const client = new MongoClient(env.MONGODB_URI);
  await client.connect();
  const db = client.db(env.MONGODB_DB);
  try {
    // Required indexes.
    await db.collection("users").createIndex(
      { email: 1 },
      { unique: true, partialFilterExpression: { email: { $exists: true } }, name: "uniq_email" }
    );
    await db.collection("users").createIndex(
      { username: 1 },
      { unique: true, partialFilterExpression: { username: { $exists: true } }, name: "uniq_username" }
    );
    await db.collection("tables").createIndex({ name: 1 }, { unique: true, name: "uniq_table_name" });
    await db.collection("rates").createIndex({ type: 1 }, { unique: true, name: "uniq_rate_type" });
    await db.collection("invitations").createIndex(
      { tokenHash: 1 },
      { unique: true, name: "uniq_invitation_token" }
    );
    await db.collection("settings").createIndex({ key: 1 }, { unique: true, name: "uniq_settings_key" });
    await db.collection("transactions").createIndex({ ref: 1 }, { unique: true, name: "uniq_transaction_ref" });
    await db.collection("transactions").createIndex(
      { sessionId: 1 },
      { unique: true, name: "uniq_transaction_session" }
    );
    await db.collection("transactions").createIndex(
      { paidAt: 1, method: 1 },
      { name: "idx_transactions_paidAt_method" }
    );
    await db.collection("products").createIndex(
      { nameKey: 1 },
      { unique: true, name: "uniq_product_nameKey" }
    );
    await db.collection("products").createIndex(
      { archived: 1, category: 1, name: 1 },
      { name: "idx_products_menu" }
    );
    await db.collection("sessions").createIndex(
      { status: 1, endTime: 1 },
      { name: "idx_sessions_status_endTime" }
    );
    // No-show sweep: pending/accepted reservations older than the grace window.
    await db.collection("reservations").createIndex(
      { status: 1, startTime: 1 },
      { name: "idx_reservations_status_startTime" }
    );
    await db.collection("activityLogs").createIndex(
      { at: -1 },
      { name: "idx_activity_at" }
    );
    await db.collection("reservationLocks").createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "idx_reservation_locks_ttl" }
    );
    // Form holds (server/src/utils/reservationHold.js). Reads also compare
    // expiresAt; this index only stops expired leases piling up.
    await db.collection("reservationHolds").createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "idx_reservation_holds_ttl" }
    );

    // Optional active-session index: only create if no duplicates already exist.
    const sessions = db.collection("sessions");
    const existing = await sessions
      .aggregate([
        { $match: { status: "active", tableId: { $exists: true } } },
        { $group: { _id: "$tableId", count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();
    if (existing.length > 0) {
      // eslint-disable-next-line no-console
      console.error(
        `[setupIndexes] REFUSING optional index ${OPTIONAL_SESSION_INDEX.name}: duplicate active sessions per table found`,
        existing
      );
      process.exit(1);
    }
    await sessions.createIndex(OPTIONAL_SESSION_INDEX.keys, OPTIONAL_SESSION_INDEX.options);
    // eslint-disable-next-line no-console
    console.log(`[setupIndexes] indexes ensured in ${env.MONGODB_DB}`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[setupIndexes] failed:", err && err.message ? err.message : err);
  process.exit(1);
});
