/* js/loading.js - global loading bar (the 9-ball rail).
   Purpose in plain words: every API call passes through js/api.js, which calls
   GameHubLoading.begin() and closing .end(). The bar shows while requests are in
   flight, labels what is loading, and slides a striped 9-ball along the rail.
   Load this before api.js: it injects its own DOM + styles, so pages need no
   extra markup and no stylesheet link. Styling follows the Midnight Brass
   system (dark glass + brass/gold), works on the light public pages and the
   light/dark staff shell, and honours reduced motion / transparency / contrast.
   Requests shorter than SHOW_DELAY_MS never flash the bar. */
(function () {
  "use strict";
  if (window.GameHubLoading) return;

  // Wait before showing, so a fast local response does not flash the bar.
  const SHOW_DELAY_MS = 140;
  // Small pause after the last response before finishing, so chained calls
  // (e.g. /api/me then the page's list) continue one run instead of blinking.
  const EXIT_GRACE_MS = 180;
  const HIDE_FADE_MS = 240;
  const BALL_SIZE = 26;

  // ---- What is loading? (path -> phrase, first match wins) ----
  // Phrases are gerunds without the ellipsis; the label adds it.
  function statusFor(method, path) {
    const m = String(method || "GET").toUpperCase();
    const p = String(path || "").split("?")[0];
    if (/\/api\/(login|auth\/google)$/.test(p)) return "Signing you in";
    if (/\/api\/auth\/register$/.test(p)) return "Creating your account";
    if (/\/api\/logout$/.test(p)) return "Signing you out";
    if (/forgot-password$/.test(p)) return "Sending the reset link";
    if (/reset-password$/.test(p)) return "Resetting your password";
    if (/\/api\/me\/profile$/.test(p)) return "Saving your profile";
    if (/\/api\/me\/activity-logs/.test(p)) return "Loading your activity";
    if (/\/api\/me$/.test(p)) return "Checking your session";
    if (/^\/api\/reservations\/[^/]+\/cancel$/.test(p)) return "Cancelling your reservation";
    if (/^\/api\/reservations$/.test(p)) return m === "POST" ? "Booking your table" : "Loading reservations";
    if (/^\/api\/reservations\/[^/]+$/.test(p)) return "Checking your reservation";
    if (/\/sessions\/[^/]+\/bill$/.test(p)) return "Loading the bill";
    if (/\/sessions\/[^/]+\/orders/.test(p)) return "Updating the bill";
    if (/\/api\/tables\/availability$/.test(p)) return "Loading tables";
    if (/\/api\/rates$/.test(p)) return "Loading rates";
    if (/reports\/export/.test(p)) return "Preparing your CSV";
    if (/reports/.test(p)) return "Preparing the report";
    // [pattern, when loading, when saving]
    const phrase = [
      [/(cashier|admin)\/reservations|reservation/i, "Loading reservations", "Updating reservations"],
      [/invitations/, "Loading invitations", "Updating invitations"],
      [/(admin|cashier)\/cashiers|\/cashiers\//, "Loading staff", "Updating staff"],
      [/(admin|cashier)\/tables/, "Loading tables", "Updating tables"],
      [/(admin|cashier)\/products/, "Loading the menu", "Saving the menu"],
      [/(admin|cashier)\/sessions/, "Loading sessions", "Updating the session"],
      [/transactions/, "Loading transactions", "Updating the bill"],
      [/activity-logs/, "Loading activity", "Loading activity"],
      [/feature-access/, "Loading feature access", "Saving feature access"],
      [/settings\/integrations/, "Loading integrations", "Updating integrations"],
      [/login-protection/, "Loading login protection", "Saving login protection"],
      [/2fa/, "Loading your authenticator", "Updating your authenticator"],
      [/settings/, "Loading settings", "Saving settings"],
    ];
    for (const [re, loading, saving] of phrase) {
      if (re.test(p)) return m === "GET" ? loading : saving;
    }
    return m === "GET" ? "Loading" : "Saving";
  }

  // ---- Styles (injected once; no stylesheet edit needed) ----
  const style = document.createElement("style");
  style.id = "gh-loading-style";
  style.textContent = `
#gh-loading {
  position: fixed;
  inset: 0 0 auto;
  z-index: 2147483000;
  padding: 12px 14px 0;
  pointer-events: none;
  font-family: system-ui, -apple-system, "Segoe UI", Arial, sans-serif;
  opacity: 0;
  transform: translate3d(0, -8px, 0);
  transition: opacity 180ms ease, transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
}
#gh-loading[hidden] { display: none; }
#gh-loading.is-on { opacity: 1; transform: translate3d(0, 0, 0); }
.gh-loading-rail {
  position: relative;
  height: 3px;
  border-radius: 999px;
  background: rgba(8, 17, 31, 0.3);
  box-shadow: inset 0 0 0 1px rgba(247, 242, 230, 0.08),
              inset 0 1px 2px rgba(2, 6, 14, 0.45);
}
.gh-loading-fill {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(90deg, #9C7A20 0%, #E4C24A 45%, #FFE98F 100%);
  box-shadow: 0 0 12px rgba(242, 206, 63, 0.55), 0 0 2px rgba(255, 233, 143, 0.9);
  transform: scaleX(0);
  transform-origin: left center;
  will-change: transform;
}
.gh-loading-ball {
  position: absolute;
  top: 50%;
  left: 0;
  width: 26px;
  height: 26px;
  margin-top: -13px;
  scale: 0.4;
  opacity: 0;
  filter: drop-shadow(0 2px 3px rgba(2, 6, 14, 0.4));
  transition: scale 340ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 160ms ease;
  will-change: transform;
}
.gh-loading-ball svg { display: block; width: 100%; height: 100%; }
#gh-loading.is-on .gh-loading-ball { scale: 1; opacity: 1; }
.gh-loading-label {
  width: max-content;
  max-width: calc(100vw - 28px);
  margin: 14px auto 0;
  padding: 5px 12px 6px;
  border-radius: 999px;
  background: rgba(8, 17, 31, 0.72);
  border: 1px solid rgba(247, 242, 230, 0.16);
  color: #F7F2E6;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  backdrop-filter: blur(14px) saturate(170%);
  -webkit-backdrop-filter: blur(14px) saturate(170%);
  box-shadow: 0 8px 24px rgba(2, 6, 14, 0.3);
}
.gh-loading-label:empty { display: none; }
@media (prefers-reduced-motion: reduce) {
  #gh-loading { transition: opacity 160ms ease; transform: none; }
  .gh-loading-ball { transition: none; scale: 1; }
}
@media (prefers-reduced-transparency: reduce) {
  .gh-loading-label { background: #08111F; backdrop-filter: none; -webkit-backdrop-filter: none; }
}
@media (prefers-contrast: more) {
  .gh-loading-label { background: #08111F; border-color: #F7F2E6; }
  .gh-loading-rail { background: #08111F; box-shadow: none; }
}
`;
  document.head.appendChild(style);

  // ---- DOM (injected once, stays hidden until a request is slow enough) ----
  const wrap = document.createElement("div");
  wrap.id = "gh-loading";
  wrap.hidden = true;
  wrap.innerHTML = `
  <div class="gh-loading-rail" aria-hidden="true">
    <span class="gh-loading-fill"></span>
    <span class="gh-loading-ball">
      <svg viewBox="0 0 40 40" focusable="false" aria-hidden="true">
        <defs>
          <radialGradient id="gh9-body" cx="34%" cy="26%" r="80%">
            <stop offset="0" stop-color="#FFFDF4"/>
            <stop offset=".65" stop-color="#F7F2E6"/>
            <stop offset="1" stop-color="#CFC7B4"/>
          </radialGradient>
          <linearGradient id="gh9-band" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#FFE98F"/>
            <stop offset=".45" stop-color="#F2CE3F"/>
            <stop offset="1" stop-color="#C9A322"/>
          </linearGradient>
          <radialGradient id="gh9-gloss" cx="30%" cy="22%" r="60%">
            <stop offset="0" stop-color="rgba(255,255,255,.85)"/>
            <stop offset=".55" stop-color="rgba(255,255,255,.12)"/>
            <stop offset="1" stop-color="rgba(255,255,255,0)"/>
          </radialGradient>
          <clipPath id="gh9-clip"><circle cx="20" cy="20" r="18"/></clipPath>
        </defs>
        <circle cx="20" cy="20" r="18" fill="url(#gh9-body)"/>
        <g clip-path="url(#gh9-clip)">
          <rect x="0" y="6" width="40" height="28" fill="url(#gh9-band)"/>
          <circle cx="20" cy="20" r="8.6" fill="#FFFDF6"/>
          <text x="20" y="20.6" text-anchor="middle" dominant-baseline="middle" font-family="system-ui,-apple-system,'Segoe UI',Arial,sans-serif" font-size="11.5" font-weight="800" fill="#0B1526">9</text>
        </g>
        <circle cx="20" cy="20" r="18" fill="url(#gh9-gloss)" clip-path="url(#gh9-clip)"/>
        <circle cx="20" cy="20" r="17.4" fill="none" stroke="rgba(8,17,31,.22)" stroke-width="1.2"/>
      </svg>
    </span>
  </div>
  <p class="gh-loading-label" role="status" aria-live="polite"></p>`;
  document.body.appendChild(wrap);

  const rail = wrap.querySelector(".gh-loading-rail");
  const fill = wrap.querySelector(".gh-loading-fill");
  const ball = wrap.querySelector(".gh-loading-ball");
  const label = wrap.querySelector(".gh-loading-label");

  // ---- State ----
  let active = 0; // requests in flight
  let visible = false; // overlay is mounted and painting
  let exiting = false; // last request finished; finishing the run
  let progress = 0; // 0..1, presentation value
  let target = 0; // where the fill is heading
  let railWidth = 0;
  let queuedLabel = ""; // phrase chosen for this run
  let showTimer = 0;
  let exitTimer = 0;
  let hideTimer = 0;
  let frame = 0;
  let lastTs = 0;

  function measure() {
    railWidth = rail.clientWidth || 0;
  }

  function paint() {
    const travel = Math.max(0, railWidth - BALL_SIZE);
    const x = travel * progress;
    fill.style.transform = "scaleX(" + progress.toFixed(4) + ")";
    // The 9 stays upright so the ball is recognisable at a glance.
    ball.style.transform = "translate3d(" + x.toFixed(2) + "px,0,0)";
  }

  // Exponential approach per frame, framerate independent. The unfinished bar
  // eases toward 90%; completion eases faster to 100%.
  function tick(ts) {
    frame = 0;
    if (!visible) return;
    if (!lastTs) lastTs = ts;
    const dt = Math.min(64, Math.max(0, ts - lastTs));
    lastTs = ts;
    const rate = exiting ? 0.18 : 0.055;
    const k = 1 - Math.pow(1 - rate, dt / 16.67);
    progress += (target - progress) * k;
    if (exiting && target >= 1 && progress > 0.995) {
      progress = 1;
      paint();
      finish();
      return;
    }
    paint();
    frame = requestAnimationFrame(tick);
  }

  function startFrame() {
    if (!frame && visible) frame = requestAnimationFrame(tick);
  }

  function show() {
    showTimer = 0;
    if (active <= 0) return;
    visible = true;
    exiting = false;
    progress = 0;
    target = 0.9;
    lastTs = 0;
    wrap.hidden = false;
    label.textContent = "";
    measure();
    paint();
    // Flush the hidden -> shown state so the enter transition runs.
    void wrap.offsetWidth;
    wrap.classList.add("is-on");
    // Set the live-region text after the region is visible so screen readers
    // announce the status.
    label.textContent = queuedLabel ? queuedLabel + "\u2026" : "";
    startFrame();
  }

  function finish() {
    wrap.classList.remove("is-on");
    hideTimer = setTimeout(hide, HIDE_FADE_MS);
  }

  function hide() {
    hideTimer = 0;
    cancelExit();
    if (active > 0) return;
    visible = false;
    exiting = false;
    progress = 0;
    target = 0;
    queuedLabel = "";
    label.textContent = "";
    wrap.hidden = true;
    fill.style.transform = "scaleX(0)";
    ball.style.transform = "translate3d(0,0,0)";
  }

  function cancelHide() {
    if (!hideTimer) return false;
    clearTimeout(hideTimer);
    hideTimer = 0;
    return true;
  }

  function cancelExit() {
    if (!exitTimer) return;
    clearTimeout(exitTimer);
    exitTimer = 0;
  }

  function begin(method, path) {
    active += 1;
    cancelExit();
    const restarting = cancelHide();
    if (restarting) {
      // A new run began during the exit fade: rack the ball again rather than
      // leaving a full bar on screen.
      visible = true;
      exiting = false;
      progress = 0;
      target = 0.9;
      lastTs = 0;
      wrap.classList.add("is-on");
      startFrame();
    } else if (visible) {
      exiting = false;
      target = Math.max(progress, 0.9);
      startFrame();
    } else if (!showTimer) {
      queuedLabel = statusFor(method, path);
      showTimer = setTimeout(show, SHOW_DELAY_MS);
    }
    let ended = false;
    return {
      end: function () {
        if (ended) return;
        ended = true;
        active = Math.max(0, active - 1);
        if (active > 0) return;
        if (showTimer) {
          // Finished before the bar was even shown; stay invisible.
          clearTimeout(showTimer);
          showTimer = 0;
          queuedLabel = "";
          return;
        }
        if (!visible || exitTimer) return;
        exitTimer = setTimeout(exitRun, EXIT_GRACE_MS);
      },
    };
  }

  function exitRun() {
    exitTimer = 0;
    if (active > 0 || !visible) return;
    exiting = true;
    target = 1;
    startFrame();
  }

  window.addEventListener("resize", function () {
    if (!visible) return;
    measure();
    paint();
  });

  // One-off UI can reuse the same bar around its own non-fetch work:
  // var run = GameHubLoading.begin("POST", "/api/anything"); run.end();
  window.GameHubLoading = { begin: begin };
})();
