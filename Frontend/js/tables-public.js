// js/tables-public.js - CU-002 live available-tables section.
// Pair: index.html #tables (and reserve/index.html) <->
// GET /api/tables/availability (no login).
// A card click preselects the booking form when it is on the page
// (window.GameHubReserve) or, on the landing page, hands off to the
// reservation page with ?table=<id> so the guest books in one step.
// Apple-design notes: keyed DOM (polls never flash existing cards), staggered
// critically-damped entrances on one path (rise+fade, no bounce — no gesture
// momentum here), skeleton on first load, press-down feedback via CSS,
// transform/opacity-only animation, reduced-motion respected.
(function () {
  const section = document.getElementById("tables");
  const countEl = document.getElementById("tablesCount");
  const gridEl = document.getElementById("tablesGrid");
  const updatedEl = document.getElementById("tablesUpdated");
  const errorEl = document.getElementById("tablesError");
  const liveEl = document.getElementById("liveLabel");
  if (!section || !countEl || !gridEl) return;

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const seen = new Map(); // id -> card element (stable across polls)
  let firstLoad = true;

  function setState(state, label) {
    section.dataset.state = state;
    if (liveEl) liveEl.textContent = label;
  }

  function fadeSwap(el, text) {
    if (reduceMotion || !el.animate) {
      el.textContent = text;
      return;
    }
    el.animate(
      [{ opacity: 0.25 }, { opacity: 1 }],
      { duration: 220, easing: "ease-out" }
    );
    el.textContent = text;
  }

  function skeleton() {
    gridEl.innerHTML = "";
    seen.clear();
    for (let i = 0; i < 6; i++) {
      const s = document.createElement("div");
      s.className = "table-card is-skeleton";
      s.setAttribute("aria-hidden", "true");
      const l = document.createElement("span");
      l.className = "skel-line";
      const p = document.createElement("span");
      p.className = "skel-pill";
      s.appendChild(l);
      s.appendChild(p);
      gridEl.appendChild(s);
    }
  }

  // Landing has no booking form: send the chosen table to the reservation page,
  // where js/reservations.js preselects it from the query string.
  function reserveUrl(tableId) {
    const base = section.dataset.reserveHref || "reserve/";
    return `${base}?table=${encodeURIComponent(tableId)}#reserve`;
  }

  // A table another guest is filling the form for right now is shown but not
  // selectable; the guest who owns the hold keeps their own card usable.
  function syncCard(card, t) {
    const held = !!t.held && !t.mine;
    const badge = card.querySelector(".table-badge");
    const sub = card.querySelector(".table-sub");
    const go = card.querySelector(".table-go span");
    badge.textContent = held
      ? "Ongoing reservation"
      : t.mine
        ? "Selected by you"
        : "Available";
    sub.textContent = held
      ? "Someone is reserving this table right now"
      : "Open now · tap to reserve";
    if (go) go.textContent = held ? "In progress" : "Reserve";
    card.classList.toggle("is-held", held);
    card.disabled = held;
    card.setAttribute(
      "aria-label",
      held ? `${t.name} — ongoing reservation` : `Reserve ${t.name} — available now`
    );
  }

  function buildCard(t, index) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "table-card";
    card.dataset.tableId = t.id;
    const top = document.createElement("div");
    top.className = "table-top";
    const dot = document.createElement("span");
    dot.className = "table-dot";
    dot.setAttribute("aria-hidden", "true");
    const badge = document.createElement("span");
    badge.className = "table-badge";
    badge.textContent = "Available";
    top.appendChild(dot);
    top.appendChild(badge);
    const name = document.createElement("strong");
    name.className = "table-name";
    name.textContent = t.name;
    const sub = document.createElement("span");
    sub.className = "table-sub";
    sub.textContent = "Open now · tap to reserve";
    // top-down pool-table illustration (aria-hidden: the badge already
    // states availability) + a labelled Reserve pill at the card foot
    const art = document.createElement("span");
    art.className = "table-art";
    art.setAttribute("aria-hidden", "true");
    art.innerHTML =
      '<svg viewBox="0 0 120 76" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x="2" y="2" width="116" height="72" rx="10" fill="#0B1626" />' +
      '<rect x="10" y="10" width="100" height="56" rx="5" fill="#0F4A3A" />' +
      '<rect x="10" y="10" width="100" height="56" rx="5" fill="none" stroke="#0A382C" stroke-width="2" />' +
      '<g fill="#D8B65C" opacity="0.85"><circle cx="38" cy="7" r="1.2" /><circle cx="60" cy="7" r="1.2" /><circle cx="82" cy="7" r="1.2" /><circle cx="38" cy="69" r="1.2" /><circle cx="60" cy="69" r="1.2" /><circle cx="82" cy="69" r="1.2" /><circle cx="6" cy="30" r="1.2" /><circle cx="6" cy="46" r="1.2" /><circle cx="114" cy="30" r="1.2" /><circle cx="114" cy="46" r="1.2" /></g>' +
      '<g fill="#050B14"><circle cx="12" cy="12" r="5.6" /><circle cx="108" cy="12" r="5.6" /><circle cx="12" cy="64" r="5.6" /><circle cx="108" cy="64" r="5.6" /><circle cx="60" cy="9" r="4.6" /><circle cx="60" cy="67" r="4.6" /></g>' +
      '<g><circle cx="43" cy="41" r="4.4" fill="#F7F2E6" /><circle cx="72" cy="31" r="4.4" fill="#D8B65C" /><circle cx="82" cy="45" r="4.4" fill="#B3261E" /></g>' +
      "</svg>";
    const go = document.createElement("span");
    go.className = "table-go";
    go.setAttribute("aria-hidden", "true");
    go.innerHTML =
      '<span>Reserve</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>';
    card.appendChild(top);
    card.appendChild(name);
    card.appendChild(sub);
    card.appendChild(art);
    card.appendChild(go);
    syncCard(card, t);
    card.addEventListener("click", () => {
      const label = card.querySelector(".table-name")?.textContent || t.name;
      if (window.GameHubReserve && typeof window.GameHubReserve.open === "function") {
        window.GameHubReserve.open(t.id, label);
      } else {
        window.location.href = reserveUrl(t.id);
      }
    });
    if (!reduceMotion) {
      card.style.animationDelay = `${Math.min(index * 45, 360)}ms`;
      card.classList.add("is-entering");
    }
    return card;
  }

  function paint(tables) {
    // First real data replaces the skeleton placeholders.
    gridEl.querySelectorAll(".is-skeleton").forEach((s) => s.remove());
    const ids = new Set(tables.map((t) => t.id));
    // Exit along the same path cards entered (sink + fade).
    for (const [id, el] of seen) {
      if (!ids.has(id)) {
        seen.delete(id);
        if (reduceMotion) {
          el.remove();
        } else {
          el.classList.add("is-leaving");
          window.setTimeout(() => el.remove(), 220);
        }
      }
    }
    if (tables.length === 0) {
      gridEl.innerHTML = "";
      seen.clear();
      const empty = document.createElement("div");
      empty.className = "tables-empty";
      const big = document.createElement("strong");
      big.textContent = "All tables are in play";
      const small = document.createElement("span");
      small.textContent = "Check back shortly — this updates every 10 seconds.";
      empty.appendChild(big);
      empty.appendChild(small);
      gridEl.appendChild(empty);
      fadeSwap(countEl, "Nothing open right now");
      return;
    }
    // Reorder stable nodes to server order without re-animating them.
    tables.forEach((t, i) => {
      let el = seen.get(t.id);
      if (!el) {
        el = buildCard(t, i);
        seen.set(t.id, el);
      } else {
        el.querySelector(".table-name").textContent = t.name;
        el.classList.remove("is-entering");
        syncCard(el, t);
      }
      gridEl.appendChild(el);
    });
    const openCount = tables.filter((t) => !t.held || t.mine).length;
    fadeSwap(
      countEl,
      openCount
        ? `${openCount} table${openCount === 1 ? "" : "s"} open now`
        : "Nothing open right now"
    );
  }

  async function load(quiet = false) {
    if (!quiet) {
      setState("checking", "Checking");
      if (firstLoad) {
        countEl.textContent = "Finding open tables…";
        skeleton();
      }
      errorEl.hidden = true;
    }
    try {
      // The hold token marks this guest's own held table as selectable.
      const token = window.GameHubReserve?.holdToken?.() || "";
      const { tables } = await listPublicTables(token);
      paint(tables || []);
      updatedEl.textContent =
        `Updated ${new Date().toLocaleTimeString()} · auto-refresh 10s`;
      errorEl.hidden = true;
      setState("live", "Live");
      firstLoad = false;
    } catch (e) {
      if (!quiet) {
        gridEl.innerHTML = "";
        seen.clear();
        countEl.textContent = "Live availability is unavailable right now.";
      } else {
        updatedEl.textContent = "Reconnecting…";
      }
      errorEl.textContent = `${e.message} `;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "tables-retry";
      retry.textContent = "Retry";
      retry.addEventListener("click", () => load());
      errorEl.appendChild(retry);
      errorEl.hidden = false;
      setState("offline", "Offline");
      firstLoad = false;
    }
  }

  load();
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    load(true);
  }, 10000);
})();
