// Reservation service — customer (guest) reservations.
// CU-004..CU-014: select table/date/time, validate, prevent overlap,
// generate reference, view by ref + contact, cancel before start.
import crypto from "node:crypto";
import { HttpError } from "../utils/HttpError.js";
import { toObjectId } from "../models/bson.js";
import { createReservationLockManager } from "../utils/reservationLock.js";
import { createReservationHoldStore } from "../utils/reservationHold.js";

const NAME_RE = /^.{2,60}$/;
const CONTACT_RE = /^[0-9+\-\s()]{7,25}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DURATIONS = [60, 120, 180, 240, 300, 360, 480, 720, 1440];

// A guest keeps their slot until start + grace minutes. After that the booking
// is voided (no-show) and the table becomes bookable again by someone else.
export const RESERVATION_GRACE_MINUTES = 30;
const GRACE_MS = RESERVATION_GRACE_MINUTES * 60 * 1000;

function throwErr(status, msg) {
  const e = new HttpError(status, msg);
  throw e;
}

function shape(doc) {
  const startTime = doc.startTime instanceof Date ? doc.startTime : null;
  const graceEndsAt = startTime ? new Date(startTime.getTime() + GRACE_MS) : null;
  return {
    ref: doc.ref,
    tableId: String(doc.tableId),
    tableName: doc.tableName ?? "",
    customerName: doc.customerName ?? "",
    customerEmail: doc.customerEmail ?? "",
    contactNumber: doc.contactNumber ?? "",
    startTime: startTime ? startTime.toISOString() : null,
    endTime: doc.endTime instanceof Date ? doc.endTime.toISOString() : null,
    durationMinutes: doc.durationMinutes ?? 0,
    status: doc.status ?? "reserved",
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
    // Check-in link (session created from this booking).
    checkedInAt: doc.checkedInAt instanceof Date ? doc.checkedInAt.toISOString() : null,
    sessionId: doc.sessionId != null ? String(doc.sessionId) : null,
    sessionEndsAt:
      doc.sessionEndsAt instanceof Date ? doc.sessionEndsAt.toISOString() : null,
    completedAt:
      doc.completedAt instanceof Date ? doc.completedAt.toISOString() : null,
    expiredAt: doc.expiredAt instanceof Date ? doc.expiredAt.toISOString() : null,
    version: Number(doc.version || 1),
    // No-show window, so the cashier page can show the deadline and countdown.
    graceMinutes: RESERVATION_GRACE_MINUTES,
    graceEndsAt: graceEndsAt ? graceEndsAt.toISOString() : null,
    graceMinutesLeft: graceEndsAt
      ? Math.floor((graceEndsAt.getTime() - Date.now()) / 60000)
      : null,
    graceExpired: graceEndsAt ? graceEndsAt.getTime() <= Date.now() : false,
  };
}

function genRef(start) {
  const d = start instanceof Date ? start : new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += chars[crypto.randomInt(chars.length)];
  }
  return `RS-${y}${m}${day}-${suffix}`;
}

export function reservationService({
  reservationModel,
  tableModel,
  db,
  calendarService,
  mailer,
  recaptchaService = null,
  sessionService = null,
}) {
  const activityLogs = db && typeof db.collection === "function" ? db.collection("activityLogs") : null;
  const internalLockManager = createReservationLockManager({ db });
  const holdStore = createReservationHoldStore({ db });

  function isPastGrace(doc, now = new Date()) {
    const startMs = doc && doc.startTime instanceof Date ? doc.startTime.getTime() : NaN;
    return Number.isFinite(startMs) && now.getTime() > startMs + GRACE_MS;
  }

  function graceMessage() {
    return (
      `reservation expired — the guest did not arrive within ${RESERVATION_GRACE_MINUTES} ` +
      "minutes, so the table slot was released for other reservations"
    );
  }

  // The guest's slot has begun, so the approval window is over: a 2:00 AM
  // booking cannot be accepted at 2:01 AM. Rejecting stays possible.
  function hasStarted(doc, now = new Date()) {
    const startMs = doc && doc.startTime instanceof Date ? doc.startTime.getTime() : NaN;
    return Number.isFinite(startMs) && now.getTime() >= startMs;
  }

  function startedMessage() {
    return (
      "cannot accept — this reservation's start time has already passed; " +
      "requests must be accepted before the guest's start time"
    );
  }

  async function logExpired(entries, now) {
    if (!activityLogs || !entries.length) return;
    const rows = entries.map((doc) => ({
      actorId: null,
      action: "reservation_expire",
      target: doc.ref,
      at: now,
      meta: { tableName: doc.tableName ?? "", previousStatus: doc.status ?? "" },
    }));
    try {
      if (typeof activityLogs.insertMany === "function") await activityLogs.insertMany(rows);
      else for (const row of rows) await activityLogs.insertOne(row);
    } catch (_) { /* audit best-effort */ }
  }

  // Void no-shows so their slot stops blocking new bookings. This runs on the
  // paths that read or claim reservations, so a table frees up even when no
  // cashier has the reservation queue open.
  async function expireNoShows(now = new Date()) {
    if (!reservationModel || typeof reservationModel.expireNoShows !== "function") return [];
    try {
      const voided = await reservationModel.expireNoShows(
        new Date(now.getTime() - GRACE_MS),
        now
      );
      const rows = Array.isArray(voided) ? voided : [];
      await logExpired(rows, now);
      return rows;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[gamehub] reservation expiry sweep failed:", e && e.message ? e.message : e);
      return [];
    }
  }

  async function voidReservation(doc, now) {
    await reservationModel.update(doc._id, {
      status: "expired",
      expiredAt: now,
      updatedAt: now,
    });
    await logExpired([doc], now);
  }

  // Use model locking if provided; fall back to internal lock manager.
  function withLock(resource, fn, options) {
    if (reservationModel && typeof reservationModel.withLock === "function") {
      return reservationModel.withLock(resource, fn, options);
    }
    return internalLockManager.withLock(resource, fn, options);
  }

  // Best-effort Google Calendar sync: a calendar outage must never fail a
  // booking, so failures are logged and the reservation stays unchanged.
  async function attachCalendarEvent(doc) {
    if (!calendarService || !calendarService.enabled) return doc;
    try {
      const eventId = await calendarService.createReservationEvent(doc);
      if (!eventId) return doc;
      await reservationModel.update(doc._id, {
        calendarEventId: eventId,
        updatedAt: new Date(),
      });
      return (await reservationModel.findByRef(doc.ref)) || doc;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[gamehub] calendar event create failed:", e && e.message ? e.message : e);
      return doc;
    }
  }

  async function removeCalendarEvent(doc) {
    if (!calendarService || !calendarService.enabled || !doc.calendarEventId) return;
    try {
      await calendarService.deleteReservationEvent(doc.calendarEventId);
      await reservationModel.update(doc._id, { calendarEventId: null });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[gamehub] calendar event delete failed:", e && e.message ? e.message : e);
    }
  }

  // Best-effort "ACCEPTED" email: a mail outage must never fail the decision.
  // The UI receives `notified` so it can tell the cashier what happened.
  async function notifyAccepted(doc) {
    if (!doc || !doc.customerEmail) return false;
    if (!mailer || !mailer.sendReservationAccepted) {
      // eslint-disable-next-line no-console
      console.warn("[gamehub] reservation email skipped: MAIL_USER/MAIL_PASS not configured");
      return false;
    }
    try {
      const sent = await mailer.sendReservationAccepted(doc);
      return sent !== false;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[gamehub] reservation email failed:", e && e.message ? e.message : e);
      return false;
    }
  }

  async function createReservation(input, remoteIp = "") {
    // Bot protection (no-op unless the admin enabled reCAPTCHA).
    if (recaptchaService && typeof recaptchaService.verify === "function") {
      await recaptchaService.verify(input?.recaptchaToken, remoteIp);
    }

    const tableId = String(input?.tableId || "").trim();
    if (!/^[0-9a-fA-F]{24}$/.test(tableId)) throwErr(422, "invalid table id");

    const customerName = String(input?.customerName || "").trim();
    if (!NAME_RE.test(customerName)) throwErr(422, "customer name is required (2-60 chars)");

    const contactNumber = String(input?.contactNumber || "").trim();
    if (!CONTACT_RE.test(contactNumber)) throwErr(422, "contact number is required");

    const customerEmail = String(input?.customerEmail || "").trim().toLowerCase();
    if (customerEmail.length > 254 || !EMAIL_RE.test(customerEmail)) {
      throwErr(422, "valid email is required");
    }

    const startRaw = input?.startTime;
    const start = startRaw instanceof Date ? startRaw : new Date(startRaw);
    if (isNaN(start.getTime())) throwErr(422, "invalid reservation date/time");
    const now = new Date();
    if (start.getTime() < now.getTime() - 60 * 1000) throwErr(422, "reservation time must be in the future");

    let duration = Number(input?.durationMinutes);
    if (!Number.isFinite(duration) || duration <= 0) duration = 60;
    if (!DURATIONS.includes(duration)) {
      // allow any multiple of 60 up to 1440
      if (duration % 60 !== 0 || duration < 60 || duration > 1440) {
        throwErr(422, "duration must be 60-1440 minutes in 60-minute steps");
      }
    }
    const end = new Date(start.getTime() + duration * 60 * 1000);
    // The form hold this guest took while typing (see holdTable below).
    const holdToken = String(input?.holdToken || "").trim();

    // Release slots that no-shows are still holding before checking overlaps.
    await expireNoShows();

    // Pessimistic lock on the requested table to prevent double-booking races.
    return await withLock(`table:${tableId}`, async () => {
      const table = await tableModel.findById(tableId);
      if (!table) throwErr(404, "table not found");
      if (table.archived) throwErr(422, "table is archived");
      if (table.status === "maintenance") throwErr(422, "table is under maintenance");

      // Someone else is still filling the form for this table.
      const holder = await holdStore.active(tableId);
      if (holder && holder.owner !== holdToken) {
        throwErr(409, "this table is being reserved right now");
      }

      const overlaps = await reservationModel.findOverlapping(tableId, start, end);
      if (overlaps && overlaps.length > 0) {
        throwErr(409, "selected table/time is unavailable");
      }

      // generate unique ref with retries
      let ref = null;
      for (let i = 0; i < 5; i++) {
        const candidate = genRef(start);
        const existing = await reservationModel.findByRef(candidate);
        if (!existing) { ref = candidate; break; }
      }
      if (!ref) throwErr(500, "could not generate reservation reference");

      const oid = toObjectId(tableId);
      const now2 = new Date();
      const id = await reservationModel.create({
        ref,
        tableId: oid || tableId,
        tableName: table.name ?? "",
        customerName,
        customerEmail,
        contactNumber,
        startTime: start,
        endTime: end,
        durationMinutes: duration,
        status: "reserved",
        createdAt: now2,
        updatedAt: now2,
      });

      const doc = await reservationModel.findById(id);
      if (activityLogs) {
        try {
          await activityLogs.insertOne({
            actorId: null,
            action: "reservation_create",
            target: ref,
            at: now2,
          });
        } catch (_) { /* audit best-effort */ }
      }

      // The booking now owns the slot; free the form hold for everyone else.
      await holdStore.release(tableId, holdToken);

      return { ok: true, reservation: shape(doc) };
    });
  }

  // Soft hold taken when a guest picks a table on the reservation form. It only
  // blocks other guests' screens ("Ongoing reservation") and the booking check
  // above; it expires on its own if the tab closes without releasing it.
  async function holdTable(tableId, token) {
    const id = String(tableId || "").trim();
    if (!/^[0-9a-fA-F]{24}$/.test(id)) throwErr(422, "invalid table id");

    const table = await tableModel.findById(id);
    if (!table) throwErr(404, "table not found");
    if (table.archived) throwErr(422, "table is archived");
    if (table.status !== "available") throwErr(409, "table is not available right now");

    return { ok: true, hold: await holdStore.acquire(id, token) };
  }

  async function releaseHold(tableId, token) {
    await holdStore.release(tableId, token);
    return { ok: true };
  }

  async function getByRef(ref, contactNumber) {
    const r = String(ref || "").trim();
    if (!r) throwErr(422, "reservation reference is required");
    const contact = String(contactNumber || "").trim();
    if (!contact) throwErr(422, "contact number is required");

    const doc = await reservationModel.findByRef(r);
    if (!doc) throwErr(404, "reservation not found");
    if (String(doc.contactNumber).trim().toLowerCase() !== contact.toLowerCase()) {
      throwErr(404, "reservation not found");
    }
    return { ok: true, reservation: shape(doc) };
  }

  async function cancel(ref, contactNumber) {
    const r = String(ref || "").trim();
    if (!r) throwErr(422, "reservation reference is required");
    const contact = String(contactNumber || "").trim();
    if (!contact) throwErr(422, "contact number is required");

    // Pessimistic lock on the reservation to serialize cancellations/status changes.
    return await withLock(`reservation:${r}`, async () => {
      const doc = await reservationModel.findByRef(r);
      if (!doc) throwErr(404, "reservation not found");
      if (String(doc.contactNumber).trim().toLowerCase() !== contact.toLowerCase()) {
        throwErr(404, "reservation not found");
      }
      if (doc.status === "cancelled") throwErr(409, "reservation already cancelled");
      if (doc.status === "checked-in") throwErr(409, "reservation is already checked in");
      if (doc.status === "completed") throwErr(409, "reservation already completed");
      if (doc.startTime instanceof Date && doc.startTime.getTime() <= Date.now()) {
        throwErr(422, "cannot cancel after reservation time");
      }

      const now = new Date();
      await reservationModel.update(doc._id, {
        status: "cancelled",
        cancelledAt: now,
        updatedAt: now,
      });
      await removeCalendarEvent(doc);
      const fresh = await reservationModel.findByRef(r);
      return { ok: true, reservation: shape(fresh) };
    });
  }

  // Cashier decision on a pending request. Accepting keeps the slot blocked;
  // rejecting releases it, because only reserved/accepted reservations block
  // overlaps (see reservationModel.findOverlapping).
  async function decide(ref, nextStatus, actorId, action) {
    const r = String(ref || "").trim();
    if (!r) throwErr(422, "reservation reference is required");

    // Pessimistic lock on the reservation to serialize cashier decisions.
    return await withLock(`reservation:${r}`, async () => {
      const doc = await reservationModel.findByRef(r);
      if (!doc) throwErr(404, "reservation not found");
      if (doc.status === nextStatus) throwErr(409, `reservation already ${nextStatus}`);
      if (doc.status !== "reserved") throwErr(409, `reservation is ${doc.status}`);

      const now = new Date();
      // The no-show window has passed: void it instead of approving a slot nobody kept.
      if (nextStatus === "accepted" && isPastGrace(doc, now)) {
        await voidReservation(doc, now);
        throwErr(422, graceMessage());
      }
      // Approve before the guest's start time: once the clock reaches it the
      // request can no longer be accepted (the grace sweep still voids it as a
      // no-show if nobody acts). Nothing is written on this refusal.
      if (nextStatus === "accepted" && hasStarted(doc, now)) {
        throwErr(422, startedMessage());
      }

      const set = { status: nextStatus, updatedAt: now };
      if (nextStatus === "accepted") set.acceptedAt = now;
      else set.rejectedAt = now;
      await reservationModel.update(doc._id, set);

      if (activityLogs) {
        try {
          await activityLogs.insertOne({ actorId: actorId || null, action, target: r, at: now });
        } catch (_) { /* audit best-effort */ }
      }

      let fresh = await reservationModel.findByRef(r);
      if (nextStatus === "accepted") {
        fresh = await attachCalendarEvent(fresh);
        const notified = await notifyAccepted(fresh);
        return { ok: true, reservation: shape(fresh), notified };
      }
      return { ok: true, reservation: shape(fresh) };
    });
  }

  async function accept(ref, actorId) {
    return decide(ref, "accepted", actorId, "reservation_accept");
  }

  async function reject(ref, actorId) {
    return decide(ref, "rejected", actorId, "reservation_reject");
  }

  // Cashier check-in (CA-008/CA-015): an accepted reservation opens a real
  // session, which is what marks the table occupied (session.service.start).
  // The accepted -> checked-in transition is claimed first under lock so a
  // double click can never open two sessions; a failed start releases the claim again.
  async function checkIn(ref, actor) {
    const r = String(ref || "").trim();
    if (!r) throwErr(422, "reservation reference is required");
    if (!sessionService || typeof sessionService.start !== "function") {
      throwErr(500, "session service is unavailable");
    }

    // Pessimistic lock on the reservation to serialize check-in transitions.
    return await withLock(`reservation:${r}`, async () => {
      const doc = await reservationModel.findByRef(r);
      if (!doc) throwErr(404, "reservation not found");
      if (doc.status === "checked-in") throwErr(409, "reservation is already checked in");
      if (doc.status === "completed") throwErr(409, "reservation already completed");
      if (doc.status !== "accepted") throwErr(409, `reservation is ${doc.status}`);
      if (doc.endTime instanceof Date && doc.endTime.getTime() <= Date.now()) {
        throwErr(422, "reservation time has already ended");
      }
      // Grace window gone: the guest is a no-show, so free the slot and refuse.
      if (isPastGrace(doc)) {
        await voidReservation(doc, new Date());
        throwErr(422, graceMessage());
      }

      // Legacy rows may have no durationMinutes; derive it from the slot.
      let duration = Number(doc.durationMinutes);
      if (!Number.isFinite(duration) || duration <= 0) {
        const startMs = doc.startTime instanceof Date ? doc.startTime.getTime() : NaN;
        const endMs = doc.endTime instanceof Date ? doc.endTime.getTime() : NaN;
        duration =
          Number.isFinite(startMs) && Number.isFinite(endMs)
            ? Math.round((endMs - startMs) / 60000)
            : 60;
      }
      duration = Math.min(1440, Math.max(60, Math.round(duration)));

      const now = new Date();
      const claimed = await reservationModel.claim(doc._id, "accepted", {
        status: "checked-in",
        checkedInAt: now,
        checkedInBy: actor && actor.id ? String(actor.id) : null,
        updatedAt: now,
      });
      if (!claimed) throwErr(409, "reservation is already checked in");

      let started;
      try {
        started = await sessionService.start(
          {
            tableId: String(doc.tableId),
            customerName: doc.customerName,
            durationMinutes: duration,
            reservationRef: r,
          },
          actor || {}
        );
      } catch (e) {
        // The table could not be occupied (already in use, under maintenance,
        // archived, ...). Restore the request so the cashier can retry/reject.
        await reservationModel.update(doc._id, {
          status: "accepted",
          checkedInAt: null,
          checkedInBy: null,
          sessionId: null,
          sessionEndsAt: null,
          updatedAt: new Date(),
        });
        throw e;
      }

      const session = started && started.session ? started.session : null;
      try {
        await reservationModel.update(doc._id, {
          sessionId: session ? session.id : null,
          sessionEndsAt:
            session && session.endTime ? new Date(session.endTime) : null,
          updatedAt: new Date(),
        });
      } catch (e) {
        // The session is already live; never roll it back for a link failure.
        // eslint-disable-next-line no-console
        console.warn(
          "[gamehub] reservation session link failed:",
          e && e.message ? e.message : e
        );
      }

      if (activityLogs) {
        try {
          await activityLogs.insertOne({
            actorId: actor && actor.id ? actor.id : null,
            action: "reservation_check_in",
            target: r,
            at: now,
            meta: {
              sessionId: session ? session.id : null,
              tableName: doc.tableName ?? "",
            },
          });
        } catch (_) { /* audit best-effort */ }
      }

      const fresh = await reservationModel.findByRef(r);
      return { ok: true, reservation: shape(fresh), session };
    });
  }

  async function listAll() {
    // Keep the queue truthful: void no-shows before the cashier reads it.
    await expireNoShows();
    const docs = await reservationModel.list({ status: { $ne: "archived" } });
    return { ok: true, reservations: (docs || []).map(shape) };
  }

  return {
    createReservation,
    holdTable,
    releaseHold,
    getByRef,
    cancel,
    accept,
    reject,
    checkIn,
    listAll,
  };
}
