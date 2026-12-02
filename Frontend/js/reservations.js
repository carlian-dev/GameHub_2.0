// js/reservations.js - CU-004..CU-014 guest reservation flow on the tables page
// (reserve/index.html).
// One screen: the booking summary fills in live while the guest types, and the
// confirm button enables once every field is filled. The cashier accepts from
// the reservation queue, which sends the ACCEPTED email.
(function () {
  const form = document.getElementById("reserveForm");
  if (!form) return;

  const tableSel = document.getElementById("reserveTable");
  const dateIn = document.getElementById("reserveDate");
  const timeIn = document.getElementById("reserveTime");
  const durSel = document.getElementById("reserveDuration");
  const nameIn = document.getElementById("reserveName");
  const contactIn = document.getElementById("reserveContact");
  const emailIn = document.getElementById("reserveEmail");
  const submitBtn = document.getElementById("reserveSubmitBtn");
  const errorEl = document.getElementById("reserveError");
  const summaryEl = document.getElementById("reserveSummary");
  const summaryTitle = document.getElementById("reserveSummaryTitle");
  const sumDate = document.getElementById("sumDate");
  const sumTime = document.getElementById("sumTime");
  const sumDuration = document.getElementById("sumDuration");
  const sumName = document.getElementById("sumName");
  const sumContact = document.getElementById("sumContact");
  const sumEmail = document.getElementById("sumEmail");
  const resultEl = document.getElementById("reserveResult");
  const noticeEl = document.getElementById("reserveNotice");
  const recaptchaSlot = document.getElementById("recaptchaSlot");
  const cardEl = form.closest(".reserve-card");
  // Deep links arrive as ?table=<id>#reserve, so the guest can land with their
  // table already chosen. Table cards on this page call openReservation.
  const urlTable = new URLSearchParams(window.location.search).get("table");

  const CONTACT_RE = /^[0-9+\-\s()]{7,25}$/;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const TIME_ZONE = "Asia/Manila";
  const fields = [tableSel, dateIn, timeIn, durSel, nameIn, contactIn, emailIn];
  let submitting = false;
  let showErrors = false;
  let tablesReady = null;
  let pendingTable = null;
  let targetTimer = 0;
  // Soft hold on the chosen table while this guest fills the form. Other
  // screens see "Ongoing reservation" until it is released or expires.
  const HOLD_HEARTBEAT_MS = 15000;
  let hold = null; // { tableId, token }
  let holdTimer = 0;
  let holdRequest = null;
  // The hold starts on the first typed/edited field, not when a table is just
  // picked, so a guest who only browses never locks a table.
  let filling = false;

  function setError(msg) {
    if (!errorEl) return;
    errorEl.textContent = msg || "";
    errorEl.hidden = !msg;
  }

  function setNotice(msg) {
    if (!noticeEl) return;
    noticeEl.textContent = msg || "";
    noticeEl.hidden = !msg;
  }

  // Survives a reload so the abandoned hold can be released right away instead
  // of blocking the table until its lease expires.
  const HOLD_KEY = "gamehub.reserveHold";

  function rememberHold() {
    try {
      if (hold) {
        sessionStorage.setItem(
          HOLD_KEY,
          JSON.stringify({ tableId: hold.tableId, token: hold.token })
        );
      } else {
        sessionStorage.removeItem(HOLD_KEY);
      }
    } catch (_) {
      /* private mode: the lease still expires on its own */
    }
  }

  // Bumped whenever the hold is dropped or replaced, so a request that comes
  // back late cannot re-lock a table the guest already moved away from.
  let holdSeq = 0;

  function clearHold() {
    holdSeq += 1;
    window.clearInterval(holdTimer);
    holdTimer = 0;
    hold = null;
    rememberHold();
  }

  async function releaseHold() {
    const current = hold;
    clearHold();
    if (!current) return;
    try {
      await releaseReservationTable(current.tableId, current.token);
    } catch (_) {
      /* the lease expires on its own */
    }
  }

  // Take (or keep) the hold for the selected table. Returns false and clears
  // the selection when another guest is already reserving it.
  async function syncHold() {
    const tableId = tableSel.value;
    if (!tableId) {
      await releaseHold();
      return true;
    }
    if (hold && hold.tableId === tableId) return true;
    if (holdRequest && holdRequest.tableId === tableId) {
      return holdRequest.promise;
    }

    const seq = ++holdSeq;
    const previous = hold;
    window.clearInterval(holdTimer);
    holdTimer = 0;
    hold = null;
    rememberHold();

    let request;
    request = Promise.resolve().then(async () => {
      if (previous) {
        try {
          await releaseReservationTable(previous.tableId, previous.token);
        } catch (_) {
          /* the lease expires on its own */
        }
      }
      if (seq !== holdSeq || tableSel.value !== tableId || !filling) return false;

      try {
        const { hold: lease } = await holdReservationTable(tableId);
        if (seq !== holdSeq || tableSel.value !== tableId || !filling) {
          // The guest picked another table (or sent the booking) meanwhile.
          try {
            await releaseReservationTable(tableId, lease.token);
          } catch (_) {
            /* the lease expires on its own */
          }
          return false;
        }
        hold = {
          tableId,
          token: lease.token,
          lastHeartbeatAt: Date.now(),
          heartbeatPending: false,
        };
        rememberHold();
        window.clearInterval(holdTimer);
        holdTimer = window.setInterval(beatHold, HOLD_HEARTBEAT_MS);
        return true;
      } catch (e) {
        // A stale attempt (the guest already picked another table) stays quiet.
        if (seq !== holdSeq || tableSel.value !== tableId) return false;
        tableSel.value = "";
        setNotice("");
        setError(e.message);
        syncSummary();
        return false;
      }
    }).finally(() => {
      if (holdRequest && holdRequest.promise === request) holdRequest = null;
    });
    holdRequest = { tableId, promise: request };
    return request;
  }

  // Keep the hold aligned with the selected table: move it once the guest is
  // filling the form, drop it when they are only looking around.
  function holdForSelection() {
    if (!filling) return releaseHold();
    return syncHold();
  }

  function beginFilling(input) {
    if (input === tableSel) return;
    filling = true;
    syncHold();
  }

  async function beatHold() {
    const current = hold;
    if (
      !current ||
      current.heartbeatPending ||
      Date.now() - current.lastHeartbeatAt < 1000
    ) return;
    current.heartbeatPending = true;
    try {
      await holdReservationTable(current.tableId, current.token);
      current.lastHeartbeatAt = Date.now();
    } catch (e) {
      if (hold !== current) return;
      // The lease ran out and another guest took the table.
      clearHold();
      tableSel.value = "";
      setNotice("");
      setError(e.message);
      syncSummary();
      tablesReady = loadTables();
    } finally {
      current.heartbeatPending = false;
    }
  }

  function todayISO() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const get = (type) => parts.find((part) => part.type === type)?.value || "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  function parseStart() {
    if (!dateIn.value || !timeIn.value) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIn.value);
    const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeIn.value);
    if (!match || !timeMatch) return null;
    const [, year, month, day] = match;
    const [, hour, minute] = timeMatch;
    // Reservations are Asia/Manila wall-clock times, not browser-local times.
    // Manila is UTC+8 and does not observe daylight saving time.
    const d = new Date(Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour) - 8,
      Number(minute)
    ));
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtDay(d) {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: TIME_ZONE,
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(d);
  }

  function fmtClock(d) {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
    }).format(d);
  }

  function durationLabel(minutes) {
    const n = Number(minutes || 0);
    if (!n) return "—";
    const hours = Math.floor(n / 60);
    const rest = n % 60;
    if (hours && rest) return `${hours} hr ${rest} min`;
    if (hours) return `${hours} hour${hours === 1 ? "" : "s"}`;
    return `${rest} min`;
  }

  function fieldProblems() {
    const problems = [];
    if (!tableSel.value) problems.push([tableSel, "Choose a table."]);

    const start = parseStart();
    if (!start) {
      problems.push([dateIn, "Choose a valid date and time."]);
    } else if (start.getTime() < Date.now() - 60 * 1000) {
      problems.push([dateIn, "Choose a time in the future."]);
    }

    if (nameIn.value.trim().length < 2) {
      problems.push([nameIn, "Enter your name (2–60 characters)."]);
    }
    if (!CONTACT_RE.test(contactIn.value.trim())) {
      problems.push([contactIn, "Enter a valid contact number."]);
    }
    if (!EMAIL_RE.test(emailIn.value.trim())) {
      problems.push([emailIn, "Enter a valid email address."]);
    }
    return { problems, start };
  }

  function markField(input, bad) {
    input.setAttribute("aria-invalid", bad ? "true" : "false");
    const wrap = input.closest(".reserve-field");
    if (wrap) wrap.classList.toggle("is-invalid", bad);
  }

  function markAll(problems) {
    const bad = new Set(problems.map(([input]) => input));
    fields.forEach((input) => markField(input, bad.has(input)));
  }

  function syncSummary() {
    const { start } = fieldProblems();
    const tableText = tableSel.options[tableSel.selectedIndex]?.textContent || "";
    const duration = Number(durSel.value || 60);

    summaryTitle.textContent = tableText && tableSel.value ? tableText : "Choose a table";
    sumDate.textContent = start ? fmtDay(start) : "—";
    sumTime.textContent = start
      ? `${fmtClock(start)} – ${fmtClock(new Date(start.getTime() + duration * 60000))}`
      : "—";
    sumDuration.textContent = durationLabel(duration);
    sumName.textContent = nameIn.value.trim() || "—";
    sumContact.textContent = contactIn.value.trim() || "—";
    sumEmail.textContent = emailIn.value.trim() || "—";

    // Keep the button tappable whenever the fields are filled so invalid
    // formats/past times can explain themselves on submit instead of leaving
    // the guest with a silent disabled button.
    const complete = Boolean(
      tableSel.value &&
        dateIn.value &&
        timeIn.value &&
        nameIn.value.trim() &&
        contactIn.value.trim() &&
        emailIn.value.trim()
    );
    submitBtn.disabled = submitting || !complete;
  }

  async function loadTables() {
    tableSel.disabled = true;
    tableSel.innerHTML = "";
    const loading = document.createElement("option");
    loading.value = "";
    loading.textContent = "Loading tables…";
    tableSel.appendChild(loading);

    try {
      const { tables } = await listPublicTables(hold ? hold.token : "");
      tableSel.innerHTML = "";
      (tables || []).forEach((t) => {
        // Another guest is filling the form for this table right now.
        if (t.held && !t.mine) return;
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.name;
        tableSel.appendChild(opt);
      });
      if (!tableSel.options.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No tables available";
        tableSel.appendChild(opt);
        tableSel.disabled = true;
      } else {
        tableSel.disabled = false;
      }
    } catch (e) {
      tableSel.innerHTML = "";
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Couldn't load tables";
      tableSel.appendChild(opt);
      tableSel.disabled = true;
      setError(e.message);
    }
    syncSummary();
  }

  // Restore the editable form after a successful request (also used when a
  // different table is chosen from the live availability grid).
  function resetResult() {
    if (cardEl) cardEl.classList.remove("is-complete");
    resultEl.hidden = true;
    summaryEl.hidden = false;
    setError("");
    setNotice("");
    showErrors = false;
    fields.forEach((input) => markField(input, false));
    syncSummary();
  }

  // Apply a table chosen from the availability cards once the <select> has its
  // options. Returns false when the table is no longer in the open list.
  function applyPendingTable() {
    if (!pendingTable) return false;
    const { id, name } = pendingTable;
    pendingTable = null;
    const match = Array.from(tableSel.options).find(
      (opt) => String(opt.value) === String(id)
    );
    if (!match) {
      setNotice("");
      setError(`${name || "That table"} just became unavailable. Choose another open table.`);
      tableSel.focus({ preventScroll: true });
      syncSummary();
      return false;
    }
    tableSel.value = match.value;
    setError("");
    setNotice(`${match.textContent} selected — choose your date and time below.`);
    holdForSelection();
    syncSummary();
    return true;
  }

  /**
   * Called by js/tables-public.js when an available-table card is clicked.
   * Jumps to the booking card, preselects the table, and focuses the date.
   */
  function openReservation(tableId, tableName) {
    if (cardEl && cardEl.classList.contains("is-complete")) resetResult();
    pendingTable = { id: tableId, name: tableName };
    setError("");
    setNotice("");

    if (!cardEl) return;
    window.clearTimeout(targetTimer);
    cardEl.classList.add("is-targeted");
    targetTimer = window.setTimeout(
      () => cardEl.classList.remove("is-targeted"),
      1400
    );

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    cardEl.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, "", "#reserve");
    }

    const afterScroll = reduceMotion ? 0 : 420;
    const finish = () => {
      if (applyPendingTable()) {
        window.setTimeout(() => dateIn.focus({ preventScroll: true }), afterScroll);
      }
    };
    if (tablesReady) tablesReady.then(finish);
    else finish();
  }

  function buildResult(reservation) {
    resultEl.innerHTML = "";

    const icon = document.createElement("span");
    icon.className = "reserve-success-icon";
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>';

    const kicker = document.createElement("p");
    kicker.className = "reserve-success-kicker";
    kicker.textContent = "Request received";

    const title = document.createElement("h3");
    title.textContent = "We’ve got your table request.";

    const ref = document.createElement("p");
    ref.className = "reserve-success-ref";
    ref.append(document.createTextNode("Reference "));
    const refCode = document.createElement("strong");
    refCode.textContent = reservation.ref || "—";
    ref.appendChild(refCode);

    const note = document.createElement("p");
    note.className = "reserve-success-note";
    const email = reservation.customerEmail || "your email";
    note.append(
      document.createTextNode("An email will be sent to "),
      Object.assign(document.createElement("strong"), { textContent: email }),
      document.createTextNode(" as soon as the team accepts. Keep your reference handy.")
    );

    const dl = document.createElement("dl");
    dl.className = "reserve-success-list";
    const start = reservation.startTime ? new Date(reservation.startTime) : null;
    const end = reservation.endTime ? new Date(reservation.endTime) : null;
    [
      ["Table", reservation.tableName || "—"],
      ["Date", start ? fmtDay(start) : "—"],
      ["Time", start && end ? `${fmtClock(start)} – ${fmtClock(end)}` : "—"],
      ["Status", "Waiting for approval"],
    ].forEach(([label, value]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      row.append(dt, dd);
      dl.appendChild(row);
    });

    const again = document.createElement("button");
    again.type = "button";
    again.className = "reserve-again";
    again.textContent = "Book another table";
    again.addEventListener("click", () => {
      resetResult();
      tableSel.focus();
    });

    resultEl.append(icon, kicker, title, ref, dl, note, again);
    if (cardEl) cardEl.classList.add("is-complete");
    summaryEl.hidden = true;
    resultEl.hidden = false;
    resultEl.tabIndex = -1;
    resultEl.focus({ preventScroll: true });
  }

  async function submit(e) {
    e.preventDefault();
    if (submitting) return;

    showErrors = true;
    const { problems, start } = fieldProblems();
    markAll(problems);
    if (problems.length) {
      setError(problems[0][1]);
      problems[0][0].focus();
      return;
    }

    // reCAPTCHA is injected only when the admin enabled it; when off this
    // resolves immediately and no token is sent.
    const human = await GameHubRecaptcha.config();
    const recaptchaToken = human.enabled ? await GameHubRecaptcha.token() : "";
    if (human.enabled && !recaptchaToken) {
      setError("Please complete the reCAPTCHA check.");
      return;
    }

    setError("");
    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "Sending request…";

    try {
      filling = true;
      if (!(await syncHold())) return;
      const { reservation } = await createReservation({
        tableId: tableSel.value,
        customerName: nameIn.value.trim(),
        customerEmail: emailIn.value.trim(),
        contactNumber: contactIn.value.trim(),
        startTime: start.toISOString(),
        durationMinutes: Number(durSel.value || 60),
        recaptchaToken,
        // Tells the server this table hold is ours (and frees it on success).
        holdToken: hold ? hold.token : "",
      });
      // The booking now owns the slot; the server already released the hold.
      clearHold();
      filling = false;
      buildResult(reservation);
      setNotice("");
      form.reset();
      dateIn.value = todayISO();
      timeIn.value = "18:00";
      tablesReady = loadTables();
      await tablesReady;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      resultEl.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest" });
    } catch (err) {
      setError(err.message);
      // Slot taken (or someone else grabbed the table): stop holding it.
      if (err.status === 409) {
        await releaseHold();
        tablesReady = loadTables();
      }
    } finally {
      // Tokens are single-use: refresh the widget for the next request.
      GameHubRecaptcha.reset();
      submitting = false;
      submitBtn.textContent = "Confirm reservation";
      syncSummary();
    }
  }

  fields.forEach((input) => {
    input.addEventListener("blur", () => {
      if (showErrors) {
        const { problems } = fieldProblems();
        markAll(problems);
      }
    });
    input.addEventListener("input", () => {
      beginFilling(input);
      if (showErrors) {
        const { problems } = fieldProblems();
        markAll(problems);
      }
      syncSummary();
    });
    input.addEventListener("change", () => {
      beginFilling(input);
      if (showErrors) {
        const { problems } = fieldProblems();
        markAll(problems);
      }
      syncSummary();
    });
  });

  form.addEventListener("submit", submit);

  // Keep the "selected" notice in sync when the guest changes the dropdown by
  // hand (the programmatic preselect above updates it directly).
  tableSel.addEventListener("change", () => {
    if (noticeEl && !noticeEl.hidden) {
      const text = tableSel.options[tableSel.selectedIndex]?.textContent || "";
      setNotice(text ? `${text} selected — choose your date and time below.` : "");
    }
    holdForSelection();
  });

  // Back from a background tab: renew the hold right away (it may have lapsed).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && hold) beatHold();
  });

  // Closing the tab or navigating away: a beacon is the only request the
  // browser still sends reliably during unload (text/plain, no preflight).
  window.addEventListener("pagehide", () => {
    const current = hold;
    clearHold();
    if (!current) return;
    const body = JSON.stringify({
      tableId: current.tableId,
      token: current.token,
    });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(`${API_BASE_URL}/api/reservations/holds/release`, body);
      return;
    }
    fetch(`${API_BASE_URL}/api/reservations/holds/release`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body,
    }).catch(() => {});
  });

  // Restored from the back/forward cache: the beacon released the hold.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && filling) syncHold();
  });

  if (dateIn) {
    dateIn.value = todayISO();
    dateIn.min = todayISO();
  }
  if (timeIn) timeIn.value = "18:00";

  // A reload or closed tab abandons the form: release its hold immediately.
  (async () => {
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(HOLD_KEY) || "null");
      sessionStorage.removeItem(HOLD_KEY);
    } catch (_) {
      /* private mode */
    }
    if (!saved || !saved.tableId || !saved.token) return;
    try {
      await releaseReservationTable(saved.tableId, saved.token);
    } catch (_) {
      /* the lease expires on its own */
    }
  })();

  syncSummary();
  GameHubRecaptcha.render(recaptchaSlot);
  tablesReady = loadTables().then(() => {
    if (!urlTable) return;
    pendingTable = { id: urlTable, name: "" };
    applyPendingTable();
    if (window.history && window.history.replaceState) {
      // Drop the query string (a bare "#reserve" would keep it) and keep the anchor.
      window.history.replaceState(null, "", `${window.location.pathname}#reserve`);
    }
  });

  // Public hook used by the live availability cards (js/tables-public.js).
  // `holdToken` lets the grid show this guest's own held table as selected
  // instead of "Ongoing reservation".
  window.GameHubReserve = {
    open: openReservation,
    holdToken: () => (hold ? hold.token : ""),
  };
})();
