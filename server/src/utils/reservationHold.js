// Soft table holds for the guest reservation form.
//
// The pessimistic lock in reservationLock.js only covers one HTTP request.
// This store covers the time a guest spends filling the form: the holder
// refreshes a short lease, everyone else sees the table as "Ongoing
// reservation", and the lease expires on its own if the tab dies.
//
// One document per table (`_id` = table id) so acquiring a hold is a single
// atomic write; the TTL index in scripts/setupIndexes.js is only cleanup, the
// reads always compare expiresAt themselves.
import crypto from "node:crypto";
import { HttpError } from "./HttpError.js";

export const HOLD_TTL_MS = 120 * 1000;

// Fallback when no MongoDB handle is available (unit tests). Module-scoped so
// every service in one process shares the same holds.
const memoryHolds = new Map(); // tableId -> { owner, expiresAt: ms }

function shapeHold(tableId, owner, expiresAt) {
  return {
    tableId,
    token: owner,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export function createReservationHoldStore({ db, ttlMs = HOLD_TTL_MS } = {}) {
  const coll =
    db && typeof db.collection === "function"
      ? db.collection("reservationHolds")
      : null;
  const mongo =
    !!coll &&
    typeof coll.findOne === "function" &&
    typeof coll.find === "function" &&
    typeof coll.findOneAndUpdate === "function" &&
    typeof coll.insertOne === "function" &&
    typeof coll.deleteOne === "function";

  /** Take (or extend) the hold on `tableId`. Throws 409 when someone else holds it. */
  async function acquire(tableId, token) {
    const id = String(tableId || "").trim();
    if (!id) throw new HttpError(422, "table id is required");
    const owner = String(token || "").trim() || crypto.randomUUID();
    const now = Date.now();
    const expiresAt = new Date(now + ttlMs);

    if (!mongo) {
      const held = memoryHolds.get(id);
      if (held && held.owner !== owner && held.expiresAt > now) {
        throw new HttpError(409, "this table is being reserved right now");
      }
      memoryHolds.set(id, { owner, expiresAt: expiresAt.getTime() });
      return shapeHold(id, owner, expiresAt);
    }

    const nowDate = new Date(now);
    // Extend our own lease, or take over one that already expired.
    const updated = await coll.findOneAndUpdate(
      { _id: id, $or: [{ owner }, { expiresAt: { $lte: nowDate } }] },
      { $set: { owner, expiresAt, updatedAt: nowDate } },
      { returnDocument: "after" }
    );
    if (updated) return shapeHold(id, owner, expiresAt);

    try {
      await coll.insertOne({
        _id: id,
        owner,
        expiresAt,
        createdAt: nowDate,
        updatedAt: nowDate,
      });
      return shapeHold(id, owner, expiresAt);
    } catch (e) {
      if (!e || e.code !== 11000) throw e;
      // Lost the insert race. Retry the takeover once: the winner's lease may
      // already be expired by the time this request runs.
      const stolen = await coll.findOneAndUpdate(
        { _id: id, expiresAt: { $lte: nowDate } },
        { $set: { owner, expiresAt, updatedAt: nowDate } },
        { returnDocument: "after" }
      );
      if (stolen) return shapeHold(id, owner, expiresAt);
      throw new HttpError(409, "this table is being reserved right now");
    }
  }

  /** Release a hold. Cleanup only: never throws, so it cannot fail a booking. */
  async function release(tableId, token) {
    const id = String(tableId || "").trim();
    const owner = String(token || "").trim();
    if (!id || !owner) return;
    if (!mongo) {
      const held = memoryHolds.get(id);
      if (held && held.owner === owner) memoryHolds.delete(id);
      return;
    }
    try {
      await coll.deleteOne({ _id: id, owner });
    } catch (_) {
      /* the lease expires on its own */
    }
  }

  /** Drop whatever hold exists on a table (staff started a real session). */
  async function releaseAny(tableId) {
    const id = String(tableId || "").trim();
    if (!id) return;
    if (!mongo) {
      memoryHolds.delete(id);
      return;
    }
    try {
      await coll.deleteOne({ _id: id });
    } catch (_) {
      /* the lease expires on its own */
    }
  }

  /** Active hold on one table, or null. */
  async function active(tableId) {
    const id = String(tableId || "").trim();
    if (!id) return null;
    if (!mongo) {
      const held = memoryHolds.get(id);
      if (!held || held.expiresAt <= Date.now()) return null;
      return { owner: held.owner, expiresAt: new Date(held.expiresAt) };
    }
    const doc = await coll.findOne({ _id: id, expiresAt: { $gt: new Date() } });
    return doc ? { owner: doc.owner, expiresAt: doc.expiresAt } : null;
  }

  /** Every active hold, keyed by table id. Used by the availability list. */
  async function activeAll() {
    const now = Date.now();
    if (!mongo) {
      const map = new Map();
      for (const [id, held] of memoryHolds) {
        if (held.expiresAt > now) map.set(id, held);
        else memoryHolds.delete(id);
      }
      return map;
    }
    const docs = await coll.find({ expiresAt: { $gt: new Date(now) } }).toArray();
    return new Map(docs.map((d) => [String(d._id), d]));
  }

  return { acquire, release, releaseAny, active, activeAll };
}
