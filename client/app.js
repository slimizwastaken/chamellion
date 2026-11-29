/* Chamellion client — Vertical Canopy Journey.
   The server owns all timing and scoring; this renders the living altitude
   world, parallax, expressive chameleon, and idempotent retry queue. */

const el = (id) => document.getElementById(id);
const gsap = window.gsap || null;
const cham = el("chameleon");
const rail = el("tree-rail");
if (gsap && cham) gsap.set(cham, { xPercent: -50 });

const PENDING_COOKIE = "chamelion_pending";
const PENDING_TTL_MS = 5 * 60 * 1000;
const HEIGHT_KEY_PREFIX = "chamelion_height_";
const SUBMISSION_TIMEOUT_MS = 15000;
const RETRY_INTERVAL_MS = 2500;

// Tree geometry in SVG user units: 0 m at the base, 7,000 m at the top.
const TREE_BASE_Y = 720;
const TREE_TOP_Y = 120;
const TREE_SPAN = TREE_BASE_Y - TREE_TOP_Y;
const VIEWBOX_H = 760;
const MAX_HEIGHT = 7000;

const TIER_HEX = {
  Groundhog: "#7a5a40",
  Peacock: "#16786b",
  Squirrel: "#b05e27",
  Sloth: "#5e7a34",
  Tarsier: "#5b4c96",
};

const TIER_LEVEL = {
  Groundhog: 1,
  Peacock: 2,
  Squirrel: 3,
  Sloth: 4,
  Tarsier: 5,
  "One in a Chamellion": 6,
};

// Design-owned tier descriptors (not per-answer trivia; the API does not
// return the matched answer's trivia at reveal time).
const TIER_DESC = {
  Groundhog: "A solid, familiar find on the forest floor.",
  Peacock: "A bright answer with a little plumage.",
  Squirrel: "A nimble climber — well spotted.",
  Sloth: "A deep canopy cut most players miss.",
  Tarsier: "High-altitude, nocturnal-expert territory.",
  "One in a Chamellion": "Crown of the canopy — the rarest answer there is.",
};

const state = {
  sessionId: null,
  session: null,
  offsetMs: 0,
  interval: null,
  retryInterval: null,
  timerRaf: null,
  submitting: false,
  lockedLocally: false,
  height: 0,
  roundOpensAt: 0,
  roundDeadline: 0,
  lastCountdownText: null,
  listeningTween: null,
  eyeTween: null,
  urgentTween: null,
  isUrgent: false,
};

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function serverNow() {
  return Date.now() - state.offsetMs;
}

function setOffset(serverTime) {
  state.offsetMs = Date.now() - Date.parse(serverTime);
}

function showError(message) {
  const node = el("error");
  node.textContent = message;
  node.hidden = !message;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `request_failed_${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function postWithTimeout(path, payload, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return api(path, {
    method: "POST",
    body: JSON.stringify(payload),
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/* ---------- Altitude Atmosphere & Parallax ---------- */

function zoneForHeight(height) {
  if (height < 1000) return "Forest Floor";
  if (height < 2500) return "Understory";
  if (height < 4500) return "Bright Canopy";
  if (height < 6000) return "Emergent Layer";
  return "Open Sky";
}

function applyAtmosphere(height, animate) {
  const t = Math.max(0, Math.min(1, (Number(height) || 0) / MAX_HEIGHT));
  const zoneBadge = el("zone-badge");
  if (zoneBadge) zoneBadge.textContent = zoneForHeight(height);

  // Crossfade 5 ecological sky layers based on normalized altitude t (0..1)
  const stops = [0, 0.22, 0.48, 0.74, 1.0];
  const selectors = [".sky-floor", ".sky-understory", ".sky-canopy", ".sky-emergent", ".sky-open"];
  const weights = stops.map((s) => {
    const dist = Math.abs(t - s);
    return Math.max(0, 1 - dist / 0.28);
  });

  const far = el("parallax-far");
  const mid = el("parallax-mid");
  const dur = animate && !prefersReducedMotion() ? 1.15 : 0;

  selectors.forEach((sel, idx) => {
    const node = document.querySelector(sel);
    if (!node) return;
    const opacity = idx === 0 ? 1 : Math.min(1, weights[idx]);
    if (gsap && dur > 0) gsap.to(node, { opacity, duration: dur, ease: "power2.inOut" });
    else node.style.opacity = String(opacity);
  });

  if (far) {
    if (gsap && dur > 0) gsap.to(far, { yPercent: t * 18, duration: dur, ease: "power2.inOut" });
    else if (gsap) gsap.set(far, { yPercent: t * 18 });
  }
  if (mid) {
    if (gsap && dur > 0) gsap.to(mid, { yPercent: t * 32, duration: dur, ease: "power2.inOut" });
    else if (gsap) gsap.set(mid, { yPercent: t * 32 });
  }
}

function initAmbientMotes() {
  const container = el("ambient-motes");
  if (!container || !gsap || prefersReducedMotion()) return;
  container.innerHTML = "";
  for (let i = 0; i < 16; i++) {
    const mote = document.createElement("span");
    mote.className = "ambient-mote";
    const size = 3 + Math.random() * 4;
    mote.style.width = `${size}px`;
    mote.style.height = `${size}px`;
    mote.style.left = `${Math.random() * 100}%`;
    mote.style.top = `${Math.random() * 100}%`;
    container.appendChild(mote);

    gsap.to(mote, {
      y: -40 - Math.random() * 60,
      x: (Math.random() - 0.5) * 40,
      opacity: 0.15 + Math.random() * 0.45,
      duration: 5 + Math.random() * 6,
      repeat: -1,
      yoyo: true,
      ease: "sine.inOut",
      delay: Math.random() * 3,
    });
  }
}

/* ---------- Climb & Expressive Chameleon ---------- */

function heightToY(height) {
  const clamped = Math.max(0, Math.min(MAX_HEIGHT, Number(height) || 0));
  const railPx = rail ? rail.clientHeight : 0;
  const baseGapPx = ((VIEWBOX_H - TREE_BASE_Y) / VIEWBOX_H) * railPx;
  const usablePx = (TREE_SPAN / VIEWBOX_H) * railPx;
  return -baseGapPx - (clamped / MAX_HEIGHT) * usablePx;
}

function setAltitudePill(height) {
  const pill = el("altitude-pill");
  if (pill) pill.textContent = `${Math.round(height).toLocaleString()} m`;
}

function applyClimb(height, animate) {
  if (!cham) return;
  const targetY = heightToY(height);
  setAltitudePill(height);
  applyAtmosphere(height, animate);
  if (gsap && animate && !prefersReducedMotion()) {
    gsap.to(cham, { y: targetY, duration: 1.05, ease: "power2.inOut", overwrite: "auto" });
  } else if (gsap) {
    gsap.set(cham, { y: targetY });
  } else {
    cham.style.transform = `translate(-50%, ${targetY}px)`;
  }
}

function setChameleonTier(tier, animate) {
  if (!cham) return;
  if (tier === "One in a Chamellion") {
    if (gsap) gsap.set(cham, { color: "#5b4c96" });
    cham.classList.add("is-crown");
    return;
  }
  cham.classList.remove("is-crown");
  const hex = TIER_HEX[tier] || "#2e5b45";
  if (gsap && animate && !prefersReducedMotion()) {
    gsap.to(cham, { color: hex, duration: 0.6, ease: "power2.out" });
  } else if (gsap) {
    gsap.set(cham, { color: hex });
  } else {
    cham.style.color = hex;
  }
}

function startListening() {
  if (!cham || !gsap || prefersReducedMotion()) return;
  stopListening();
  const head = cham.querySelector(".cham-head");
  const pupil = cham.querySelector(".cham-pupil");
  const tail = cham.querySelector(".cham-tail");

  state.listeningTween = gsap.to(head || cham, {
    rotation: -8,
    duration: 0.75,
    ease: "sine.inOut",
    yoyo: true,
    repeat: -1,
    transformOrigin: "34px -60px",
  });
  if (pupil) {
    state.eyeTween = gsap.to(pupil, {
      x: -2.2,
      y: -1.8,
      duration: 0.9,
      ease: "sine.inOut",
      yoyo: true,
      repeat: -1,
    });
  }
  if (tail) {
    gsap.to(tail, { rotation: 6, duration: 1.1, ease: "sine.inOut", yoyo: true, repeat: -1, transformOrigin: "-48px -40px" });
  }
}

function stopListening() {
  if (state.listeningTween) {
    state.listeningTween.kill();
    state.listeningTween = null;
  }
  if (state.eyeTween) {
    state.eyeTween.kill();
    state.eyeTween = null;
  }
  if (cham && gsap) {
    const head = cham.querySelector(".cham-head");
    const pupil = cham.querySelector(".cham-pupil");
    const tail = cham.querySelector(".cham-tail");
    gsap.set(cham, { rotation: 0 });
    if (head) gsap.set(head, { rotation: 0 });
    if (pupil) gsap.set(pupil, { x: 0, y: 0 });
    if (tail) gsap.killTweensOf(tail);
  }
}

function animateShrug() {
  if (!cham || !gsap || prefersReducedMotion()) return;
  const rig = cham.querySelector(".cham-rig");
  if (!rig) return;
  gsap.fromTo(
    rig,
    { rotation: 0, y: 0 },
    { rotation: -5, y: 3, duration: 0.16, yoyo: true, repeat: 3, ease: "sine.inOut", clearProps: "rotation,y" },
  );
}

function setUrgency(urgent) {
  if (state.isUrgent === urgent) return;
  state.isUrgent = urgent;
  const world = el("world-bg");
  if (world) world.classList.toggle("is-urgent", urgent);
  if (!cham || !gsap || prefersReducedMotion()) return;

  const rig = cham.querySelector(".cham-rig");
  if (!rig) return;
  if (state.urgentTween) {
    state.urgentTween.kill();
    state.urgentTween = null;
  }
  if (urgent) {
    state.urgentTween = gsap.to(rig, {
      y: -2.5,
      rotation: 3,
      duration: 0.28,
      yoyo: true,
      repeat: -1,
      ease: "sine.inOut",
      transformOrigin: "50% 100%",
    });
  } else {
    gsap.set(rig, { y: 0, rotation: 0 });
  }
}

function loadHeight() {
  const key = state.sessionId ? HEIGHT_KEY_PREFIX + state.sessionId : null;
  const stored = key ? Number(localStorage.getItem(key)) : 0;
  state.height = Number.isFinite(stored) && stored > 0 ? stored : 0;
}

function saveHeight() {
  if (state.sessionId) localStorage.setItem(HEIGHT_KEY_PREFIX + state.sessionId, String(state.height));
}

/* ---------- Tiered Celebration Effects ---------- */

function spawnClimbDelta(gained, targetY, isCrown) {
  const layer = el("celebration-layer");
  if (!layer) return;
  const badge = document.createElement("div");
  badge.className = "climb-delta" + (isCrown ? " is-crown" : "");
  badge.textContent = `+${gained.toLocaleString()} m`;
  layer.appendChild(badge);

  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(
      badge,
      { y: targetY - 24, autoAlpha: 0, scale: 0.75 },
      {
        y: targetY - 72,
        autoAlpha: 1,
        scale: 1,
        duration: 0.45,
        ease: "back.out(1.6)",
        onComplete: () => {
          gsap.to(badge, {
            y: targetY - 102,
            autoAlpha: 0,
            duration: 0.55,
            delay: 0.6,
            ease: "power2.in",
            onComplete: () => badge.remove(),
          });
        },
      },
    );
  } else {
    badge.style.transform = `translate(-50%, ${targetY - 56}px)`;
    setTimeout(() => badge.remove(), 1400);
  }
}

function spawnMotes(targetY, count, spread) {
  const layer = el("celebration-layer");
  if (!layer || !gsap || prefersReducedMotion()) return;
  const colors = ["#E3C877", "#16786B", "#5E7A34", "#B05E27", "#5B4C96", "#F4F7F0"];
  for (let i = 0; i < count; i++) {
    const mote = document.createElement("span");
    mote.className = "spark-mote";
    mote.style.background = colors[i % colors.length];
    layer.appendChild(mote);

    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
    const dist = 34 + Math.random() * spread;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - 30;
    const size = 5 + Math.random() * 6;
    mote.style.width = `${size}px`;
    mote.style.height = `${size}px`;

    gsap.fromTo(
      mote,
      { x: 0, y: targetY - 34, scale: 0.3, autoAlpha: 1 },
      {
        x: dx,
        y: targetY - 34 + dy,
        scale: 1,
        autoAlpha: 0,
        duration: 0.9 + Math.random() * 0.5,
        ease: "power3.out",
        onComplete: () => mote.remove(),
      },
    );
  }
}

function triggerCrownFlash() {
  const flash = el("crown-flash");
  if (!flash || !gsap || prefersReducedMotion()) return;
  gsap.fromTo(
    flash,
    { opacity: 0, scale: 0.92 },
    {
      opacity: 0.9,
      scale: 1.05,
      duration: 0.35,
      ease: "power2.out",
      onComplete: () => {
        gsap.to(flash, { opacity: 0, duration: 1.0, ease: "power2.inOut" });
      },
    },
  );
}

function pulseAura(color, strong) {
  const aura = cham ? cham.querySelector(".cham-aura") : null;
  if (!aura || !gsap || prefersReducedMotion()) return;
  aura.setAttribute("stroke", color);
  gsap.fromTo(
    aura,
    { attr: { r: 34 }, opacity: strong ? 0.95 : 0.7 },
    { attr: { r: strong ? 82 : 62 }, opacity: 0, duration: strong ? 0.95 : 0.65, ease: "power2.out" },
  );
}

function rustleCanopy() {
  const foliage = document.querySelector(".tree .foliage");
  if (!foliage || !gsap || prefersReducedMotion()) return;
  gsap.fromTo(
    foliage,
    { rotation: -1.6, transformOrigin: "50% 60%" },
    { rotation: 1.6, duration: 0.22, yoyo: true, repeat: 3, ease: "sine.inOut", clearProps: "rotation" },
  );
}

/* ---------- Pending-answer cookie queue ---------- */

function readPending() {
  const match = document.cookie.match(new RegExp(`(?:^|; )${PENDING_COOKIE}=([^;]*)`));
  if (!match) return null;
  try {
    return JSON.parse(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

function writePending(pending) {
  document.cookie = `${PENDING_COOKIE}=${encodeURIComponent(JSON.stringify(pending))}; max-age=300; path=/; samesite=strict`;
}

function clearPending() {
  document.cookie = `${PENDING_COOKIE}=; max-age=0; path=/; samesite=strict`;
}

function showConnection(message) {
  const node = el("connection");
  node.textContent = message;
  node.hidden = !message;
}

/* ---------- Screen switching ---------- */

function renderRoundDots(currentIndex, total) {
  const container = el("round-dots");
  if (!container) return;
  container.innerHTML = "";
  if (currentIndex === null || currentIndex === undefined || !total) return;
  for (let i = 0; i < total; i++) {
    const dot = document.createElement("span");
    dot.className = "round-dot";
    if (i < currentIndex) dot.classList.add("is-done");
    else if (i === currentIndex) dot.classList.add("is-current");
    container.appendChild(dot);
  }
}

function showStart() {
  showError("");
  stopTimerLoop();
  setUrgency(false);
  el("app").classList.add("is-playing");
  el("scene").hidden = false;
  el("results").hidden = true;
  el("start-panel").hidden = false;
  el("play-panel").hidden = true;
  el("countdown").hidden = true;
  el("progress").textContent = "";
  renderRoundDots(null, 0);
  state.height = 0;
  applyClimb(0, false);
  setChameleonTier(null, false);
  stopListening();
}

function showGame() {
  showError("");
  el("app").classList.add("is-playing");
  el("scene").hidden = false;
  el("results").hidden = true;
  el("start-panel").hidden = true;
  el("play-panel").hidden = false;
}

function resetRoundUI() {
  stopTimerLoop();
  setUrgency(false);
  el("countdown").hidden = true;
  el("judging").hidden = true;
  el("verdict").hidden = true;
  el("feedback").hidden = true;
  el("feedback").className = "feedback";
  el("feedback").textContent = "";
  el("connection").hidden = true;
  el("next").hidden = true;
  el("timer").hidden = true;
  el("answer-form").hidden = false;
  el("answer").disabled = false;
  el("submit").disabled = false;
  el("answer").value = "";
  state.lastCountdownText = null;
  stopListening();
}

/* ---------- Rendering a round ---------- */

function render() {
  const session = state.session;
  if (!session) return;
  if (session.state === "complete") {
    renderResults(session.results);
    return;
  }
  renderRound(session.round);
}

function buildMeta(prompt) {
  if (!prompt) return "";
  const rules = prompt.rules || [];
  const tips = prompt.tips || [];
  return [
    ...rules.map((r) => `<p class="rule">${escapeHtml(r)}</p>`),
    ...tips.map((t) => `<p class="tip">Tip: ${escapeHtml(t)}</p>`),
  ].join("");
}

function renderRound(round) {
  showGame();
  resetRoundUI();
  applyClimb(state.height, false);

  el("progress").textContent = `Question ${round.question_index + 1} of ${state.session.total_questions}`;
  renderRoundDots(round.question_index, state.session.total_questions);
  el("prompt").textContent = round.prompt ? round.prompt.text : "";
  el("meta").innerHTML = buildMeta(round.prompt);

  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(
      [el("prompt"), el("meta")],
      { autoAlpha: 0, y: 10 },
      { autoAlpha: 1, y: 0, duration: 0.34, stagger: 0.06, ease: "power2.out" },
    );
  }

  state.lockedLocally = round.status === "locked";
  const now = serverNow();
  const opensAt = Date.parse(round.answer_opens_at);
  const deadline = Date.parse(round.deadline_at);
  state.roundOpensAt = opensAt;
  state.roundDeadline = deadline;

  if (round.status === "locked" || state.lockedLocally) {
    el("answer-form").hidden = true;
    el("next").hidden = false;
    return;
  }

  if (now < opensAt) {
    el("answer").disabled = true;
    el("submit").disabled = true;
    showCountdown(opensAt, now);
    return;
  }

  if (now >= deadline) {
    el("answer-form").hidden = true;
    el("next").hidden = false;
    setFeedback("invalid", "Time's up for this question — onward to the next bough.");
    return;
  }

  el("timer").hidden = false;
  updateTimer(deadline, opensAt, now);
  startTimerLoop();
  el("answer").focus();
}

function setFeedback(kind, message) {
  const node = el("feedback");
  node.hidden = false;
  node.className = `feedback ${kind}`;
  node.textContent = message;
  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(node, { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: 0.25, ease: "power2.out" });
  }
}

/* ---------- Countdown + smooth 60fps timer ---------- */

function setCountdownText(text) {
  const node = el("countdown");
  const textNode = el("countdown-text");
  const ringNode = node.querySelector(".countdown-ring");
  node.hidden = false;
  if (state.lastCountdownText === text) return;
  state.lastCountdownText = text;
  if (textNode) textNode.textContent = text;
  else node.textContent = text;

  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(
      textNode || node,
      { scale: 0.65, autoAlpha: 0.25 },
      { scale: 1, autoAlpha: 1, duration: 0.32, ease: "back.out(1.7)" },
    );
    if (ringNode) {
      gsap.fromTo(
        ringNode,
        { scale: 0.8, autoAlpha: 0.85 },
        { scale: 1.08, autoAlpha: 0.35, duration: 0.75, ease: "power2.out" },
      );
    }
  }
}

function showCountdown(opensAt, now) {
  const remaining = Math.ceil((opensAt - now) / 1000);
  setCountdownText(remaining > 0 ? String(remaining) : "Go!");
}

function updateCountdown(opensAt, now) {
  const remaining = Math.ceil((opensAt - now) / 1000);
  setCountdownText(remaining > 0 ? String(remaining) : "Go!");
}

function updateTimer(deadline, opensAt, now) {
  const span = Math.max(1, deadline - opensAt);
  const remaining = Math.max(0, deadline - now);
  const fraction = Math.max(0, Math.min(1, remaining / span));
  el("timer-fill").style.transform = `scaleX(${fraction})`;
  const seconds = Math.ceil(remaining / 1000);
  el("timer-label").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
  el("timer").classList.toggle("is-warm", remaining <= 12000 && remaining > 5500);
  const urgent = remaining <= 5500 && remaining > 0;
  el("timer").classList.toggle("is-urgent", urgent);
  setUrgency(urgent);
}

function startTimerLoop() {
  if (state.timerRaf) return;
  const frame = () => {
    state.timerRaf = null;
    const session = state.session;
    if (!session || session.state === "complete" || !session.round) return;
    if (state.submitting || state.lockedLocally || session.round.status === "locked") return;
    const now = serverNow();
    const opensAt = Date.parse(session.round.answer_opens_at);
    const deadline = Date.parse(session.round.deadline_at);
    if (now >= opensAt && now < deadline && !el("timer").hidden) {
      updateTimer(deadline, opensAt, now);
      state.timerRaf = requestAnimationFrame(frame);
    }
  };
  state.timerRaf = requestAnimationFrame(frame);
}

function stopTimerLoop() {
  if (state.timerRaf) {
    cancelAnimationFrame(state.timerRaf);
    state.timerRaf = null;
  }
}

function tick() {
  const session = state.session;
  if (!session || session.state === "complete" || !session.round) return;
  if (state.submitting) return;
  const round = session.round;
  if (round.status === "locked" || state.lockedLocally) return;

  const now = serverNow();
  const opensAt = Date.parse(round.answer_opens_at);
  const deadline = Date.parse(round.deadline_at);

  if (now < opensAt) {
    updateCountdown(opensAt, now);
    return;
  }

  if (!el("countdown").hidden) {
    el("countdown").hidden = true;
    el("answer").disabled = false;
    el("submit").disabled = false;
    el("answer").focus();
  }

  if (now >= deadline) {
    stopTimerLoop();
    setUrgency(false);
    if (!el("answer-form").hidden) {
      el("answer-form").hidden = true;
      el("timer").hidden = true;
      el("next").hidden = false;
      setFeedback("invalid", "Time's up for this question — onward to the next bough.");
    }
    return;
  }

  el("timer").hidden = false;
  updateTimer(deadline, opensAt, now);
  startTimerLoop();
}

/* ---------- Judging + Tiered Verdict Reveal ---------- */

function showJudging() {
  stopTimerLoop();
  setUrgency(false);
  el("answer-form").hidden = true;
  el("timer").hidden = true;
  el("verdict").hidden = true;
  el("feedback").hidden = true;
  el("next").hidden = true;
  el("judging").hidden = false;
  startListening();
}

function hideJudging() {
  el("judging").hidden = true;
  stopListening();
}

function setVerdictBanner(tier) {
  const banner = el("verdict");
  banner.dataset.tier = tier || "";
  if (tier && tier !== "One in a Chamellion" && TIER_HEX[tier]) {
    banner.style.setProperty("--banner", TIER_HEX[tier]);
  } else {
    banner.style.removeProperty("--banner");
  }
}

function revealValid(response) {
  clearPending();
  state.lockedLocally = true;
  hideJudging();
  stopTimerLoop();
  setUrgency(false);

  const tier = response.tier;
  const points = Number(response.points) || 0;
  const gained = points * 10;
  const prevHeight = state.height;
  state.height += gained;
  saveHeight();

  el("verdict-tier").textContent = tier || "";
  el("verdict-points").textContent = `+${points} pts · +${gained.toLocaleString()} m`;
  el("verdict-desc").textContent = TIER_DESC[tier] || "";
  setVerdictBanner(tier);
  el("verdict").hidden = false;
  el("next").hidden = false;

  const targetY = heightToY(state.height);
  const parts = [el("verdict-tier"), el("verdict-points"), el("verdict-desc")];
  const isCrown = tier === "One in a Chamellion";
  const level = TIER_LEVEL[tier] || 1;
  const hex = TIER_HEX[tier] || "#2e5b45";

  // Shift the entire world's atmosphere & parallax with the climb
  applyAtmosphere(state.height, true);

  if (!gsap) {
    applyClimb(state.height, false);
    setChameleonTier(tier, false);
    spawnClimbDelta(gained, targetY, isCrown);
    return;
  }

  const mm = gsap.matchMedia();
  mm.add("(prefers-reduced-motion: reduce)", () => {
    gsap.set(cham, { y: targetY });
    setAltitudePill(state.height);
    if (isCrown) cham.classList.add("is-crown");
    else gsap.set(cham, { color: hex });
    gsap.set(parts, { autoAlpha: 1, y: 0 });
    gsap.set(el("verdict"), { autoAlpha: 1, y: 0, scale: 1 });
  });

  mm.add("(prefers-reduced-motion: no-preference)", () => {
    const counter = { val: prevHeight };
    const climbDuration = isCrown ? 1.3 : level >= 4 ? 1.15 : 0.95;
    const tl = gsap.timeline();

    // 1. Anticipatory hop + climb + altitude ticker
    tl.to(cham, {
      y: targetY,
      duration: climbDuration,
      ease: isCrown ? "power3.inOut" : "power2.inOut",
    });
    tl.to(
      counter,
      {
        val: state.height,
        duration: climbDuration,
        ease: "power2.inOut",
        onUpdate: () => setAltitudePill(counter.val),
      },
      "<",
    );

    // 2. Color morph mid-climb
    if (isCrown) {
      tl.call(() => cham.classList.add("is-crown"), null, "<0.35");
    } else {
      tl.to(cham, { color: hex, duration: 0.6, ease: "power2.out" }, "<0.2");
    }

    // 3. Tier-scaled celebration on arrival
    tl.call(() => {
      spawnClimbDelta(gained, targetY, isCrown);
      if (isCrown) {
        triggerCrownFlash();
        pulseAura("#E3C877", true);
        spawnMotes(targetY, 22, 90);
        rustleCanopy();
      } else if (level >= 5) {
        pulseAura(hex, true);
        spawnMotes(targetY, 10, 62);
        rustleCanopy();
      } else if (level >= 3) {
        pulseAura(hex, false);
        rustleCanopy();
      }
    }, null, "-=0.12");

    // 4. Verdict card entrance
    tl.fromTo(
      el("verdict"),
      { autoAlpha: 0, y: 14, scale: isCrown ? 0.93 : 0.98 },
      { autoAlpha: 1, y: 0, scale: 1, duration: isCrown ? 0.5 : 0.36, ease: isCrown ? "back.out(1.4)" : "power2.out" },
      "-=0.25",
    );
    tl.fromTo(
      parts,
      { autoAlpha: 0, y: 8 },
      { autoAlpha: 1, y: 0, duration: 0.32, stagger: 0.08, ease: "power2.out" },
      "-=0.2",
    );
  });
}

function addSuggestionButton(suggestion) {
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "next";
  confirm.textContent = `Did you mean "${suggestion}"?`;
  confirm.addEventListener("click", () => {
    confirm.remove();
    el("answer").value = suggestion;
    submitAnswer(suggestion, crypto.randomUUID());
  });
  el("feedback").appendChild(confirm);
}

function handleAnswer(response, answerText, submissionId) {
  hideJudging();
  showConnection("");
  if (response.deadline_at && state.session && state.session.round) {
    state.session.round.deadline_at = response.deadline_at;
  }
  const flags = state.session.flags || {};

  if (response.status === "valid") {
    revealValid(response);
    return;
  }

  if (response.status === "invalid") {
    clearPending();
    if (!flags.climb_on_valid_only) applyClimb(state.height, true);
    animateShrug();
    setFeedback("invalid", "Not quite — keep climbing! Try another answer.");

    const now = serverNow();
    const deadline = Date.parse(state.session.round.deadline_at);
    if (now >= deadline) {
      el("answer-form").hidden = true;
      el("timer").hidden = true;
      el("next").hidden = false;
    } else {
      el("answer-form").hidden = false;
      el("timer").hidden = false;
      el("submit").disabled = false;
      updateTimer(deadline, state.roundOpensAt, now);
      startTimerLoop();
      if (gsap && !prefersReducedMotion()) {
        gsap.fromTo(
          el("answer-form"),
          { x: -5 },
          { x: 0, duration: 0.32, ease: "elastic.out(1.2, 0.4)" },
        );
      }
    }

    if (response.suggestion && flags.autocorrect_confirm) addSuggestionButton(response.suggestion);
    el("answer").value = "";
    el("answer").focus();
    return;
  }

  if (response.status === "paused") {
    writePending({
      round_id: state.session.round.round_id,
      submission_id: submissionId,
      answer: answerText,
      expires_at: Date.now() + PENDING_TTL_MS,
    });
    showConnection("We saved your answer and will retry shortly.");
    el("answer-form").hidden = false;
    el("timer").hidden = false;
    el("submit").disabled = false;
    startTimerLoop();
    return;
  }

  // closed
  setFeedback("invalid", response.message || "This round is closed.");
  refreshSession().catch(() => {});
}

async function submitAnswer(answerText, submissionId) {
  if (state.submitting) return;
  const round = state.session.round;
  state.submitting = true;
  showJudging();
  showConnection("");
  if (state.session.flags && !state.session.flags.climb_on_valid_only) {
    applyClimb(state.height + 120, true);
  }
  try {
    const response = await postWithTimeout(
      `/api/v1/rounds/${round.round_id}/answers`,
      { client_submission_id: submissionId, answer: answerText },
      SUBMISSION_TIMEOUT_MS,
    );
    handleAnswer(response, answerText, submissionId);
  } catch {
    writePending({
      round_id: round.round_id,
      submission_id: submissionId,
      answer: answerText,
      expires_at: Date.now() + PENDING_TTL_MS,
    });
    showConnection("Connection lost. Your answer was saved and will retry automatically.");
    hideJudging();
    if (state.session.flags && !state.session.flags.climb_on_valid_only) applyClimb(state.height, true);
    el("answer-form").hidden = false;
    el("timer").hidden = false;
    el("submit").disabled = false;
    startTimerLoop();
  } finally {
    state.submitting = false;
  }
}

async function retryPending() {
  if (state.submitting) return;
  const pending = readPending();
  if (!pending) return;
  if (Date.now() > pending.expires_at) {
    clearPending();
    return;
  }
  if (!state.session || !state.session.round || state.session.round.round_id !== pending.round_id) {
    clearPending();
    return;
  }
  if (state.session.round.status === "locked" || state.lockedLocally) {
    clearPending();
    return;
  }
  showConnection("Retrying your saved answer…");
  state.submitting = true;
  showJudging();
  try {
    const response = await postWithTimeout(
      `/api/v1/rounds/${pending.round_id}/answers`,
      { client_submission_id: pending.submission_id, answer: pending.answer },
      SUBMISSION_TIMEOUT_MS,
    );
    handleAnswer(response, pending.answer, pending.submission_id);
  } catch {
    hideJudging();
    showConnection("Still offline. Your answer is saved and will retry.");
    const now = serverNow();
    const deadline = Date.parse(state.session.round.deadline_at);
    if (now < deadline) {
      el("answer-form").hidden = false;
      el("timer").hidden = false;
      el("submit").disabled = false;
      startTimerLoop();
    } else {
      el("next").hidden = false;
    }
  } finally {
    state.submitting = false;
  }
}

function maybeAutoRetry() {
  if (state.submitting) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const pending = readPending();
  if (!pending) return;
  if (!state.session || state.session.state === "complete" || !state.session.round) return;
  if (state.session.round.round_id !== pending.round_id) {
    clearPending();
    return;
  }
  retryPending();
}

/* ---------- Session + advance ---------- */

function adoptSession(session, sessionId) {
  state.session = session;
  state.sessionId = sessionId;
  setOffset(session.server_time);
  loadHeight();
}

async function resumeSession() {
  const stored = localStorage.getItem("chamelion_session");
  if (!stored) return false;
  try {
    const session = await api(`/api/v1/sessions/${stored}`);
    adoptSession(session, stored);
    return true;
  } catch {
    localStorage.removeItem("chamelion_session");
    return false;
  }
}

async function refreshSession() {
  const session = await api(`/api/v1/sessions/${state.sessionId}`);
  state.session = session;
  setOffset(session.server_time);
  render();
}

async function startNewGame() {
  localStorage.removeItem("chamelion_session");
  clearPending();
  const session = await api("/api/v1/sessions", { method: "POST", body: "{}" });
  adoptSession(session, session.session_id);
  localStorage.setItem("chamelion_session", session.session_id);
  state.height = 0;
  saveHeight();
  render();
  await retryPending();
  startTicking();
}

async function nextQuestion() {
  try {
    const session = await api(`/api/v1/sessions/${state.sessionId}/advance`, { method: "POST" });
    state.session = session;
    setOffset(session.server_time);
    render();
  } catch {
    await refreshSession().catch(() => {});
  }
}

function startTicking() {
  if (!state.interval) state.interval = setInterval(tick, 250);
  if (!state.retryInterval) state.retryInterval = setInterval(maybeAutoRetry, RETRY_INTERVAL_MS);
}

/* ---------- Results + The Roost ---------- */

function tierVar(tier) {
  if (tier === "One in a Chamellion") return "var(--tier-crown)";
  const map = {
    Groundhog: "var(--tier-groundhog)",
    Peacock: "var(--tier-peacock)",
    Squirrel: "var(--tier-squirrel)",
    Sloth: "var(--tier-sloth)",
    Tarsier: "var(--tier-tarsier)",
  };
  return map[tier] || "var(--leaf)";
}

function renderRoost(roost) {
  const root = el("roost");
  root.innerHTML = "";
  for (const sheet of roost.prompts) {
    const block = document.createElement("section");
    block.className = "roost-prompt";

    const heading = document.createElement("h3");
    heading.className = "roost-q";
    heading.textContent = sheet.text;
    block.appendChild(heading);

    for (const group of sheet.tiers) {
      if (!group.entries || group.entries.length === 0) continue;
      const tierBlock = document.createElement("div");
      tierBlock.className = "roost-tier";
      tierBlock.style.setProperty("--tier", tierVar(group.tier));

      const label = document.createElement("div");
      label.className = "roost-tier-label";
      const dot = document.createElement("span");
      dot.className = "tier-dot";
      label.appendChild(dot);
      const name = document.createElement("span");
      name.textContent = group.tier;
      label.appendChild(name);
      tierBlock.appendChild(label);

      const list = document.createElement("ul");
      list.className = "roost-entries";
      for (const entry of group.entries) {
        const li = document.createElement("li");
        li.className = "roost-entry" + (entry.you ? " is-you" : "");

        const main = document.createElement("div");
        main.className = "roost-entry-main";
        const canonical = document.createElement("span");
        canonical.className = "roost-canonical";
        canonical.textContent = entry.canonical;
        if (entry.you) {
          canonical.appendChild(document.createTextNode(" "));
          const tag = document.createElement("span");
          tag.className = "you-tag";
          tag.textContent = "you";
          canonical.appendChild(tag);
        }
        main.appendChild(canonical);
        if (entry.trivia) {
          const trivia = document.createElement("span");
          trivia.className = "roost-trivia";
          trivia.textContent = entry.trivia;
          main.appendChild(trivia);
        }
        li.appendChild(main);

        const count = document.createElement("span");
        count.className = "roost-count";
        count.textContent = String(entry.count);
        li.appendChild(count);

        list.appendChild(li);
      }
      tierBlock.appendChild(list);
      block.appendChild(tierBlock);
    }

    if (sheet.one_in_a_chamellion) {
      const crown = document.createElement("p");
      crown.className = "roost-crown";
      crown.textContent = `Crown specimen: ${sheet.one_in_a_chamellion.canonical} — ${sheet.one_in_a_chamellion.rationale}`;
      block.appendChild(crown);
    }

    root.appendChild(block);
  }
}

function renderResults(results) {
  stopTimerLoop();
  setUrgency(false);
  el("app").classList.remove("is-playing");
  el("scene").hidden = true;
  el("results").hidden = false;
  el("progress").textContent = "";
  renderRoundDots(null, 0);
  stopListening();

  const metres = (Number(results.score) || 0) * 10;
  const maxMetres = (Number(results.max_score) || 700) * 10;
  const pct = Math.max(0, Math.min(100, (metres / Math.max(1, maxMetres)) * 100));

  applyAtmosphere(metres, true);

  const heightEl = el("height");
  const meterFill = el("result-meter-fill");
  const resultSub = el("result-sub");
  if (resultSub) {
    resultSub.textContent = `${results.score} of ${results.max_score || 700} points · Reached ${zoneForHeight(metres)} (${Math.round(pct)}% of the climb)`;
  }

  const band = el("band");
  band.classList.remove("is-crown");
  band.style.color = "";
  band.textContent = `You reached ${results.band}`;
  if (results.band === "One in a Chamellion") {
    band.classList.add("is-crown");
    if (meterFill) meterFill.style.background = "var(--tier-crown)";
  } else if (TIER_HEX[results.band]) {
    band.style.color = TIER_HEX[results.band];
    if (meterFill) meterFill.style.background = TIER_HEX[results.band];
  } else if (meterFill) {
    meterFill.style.background = "var(--leaf)";
  }

  renderRoost(results.roost);

  if (gsap && !prefersReducedMotion()) {
    const counter = { val: 0 };
    gsap.to(counter, {
      val: metres,
      duration: 0.95,
      ease: "power2.out",
      onUpdate: () => {
        heightEl.textContent = `${Math.round(counter.val).toLocaleString()} m`;
      },
    });
    if (meterFill) {
      requestAnimationFrame(() => {
        meterFill.style.width = `${pct}%`;
      });
    }
    gsap.fromTo(
      document.querySelectorAll(".roost-prompt"),
      { autoAlpha: 0, y: 14 },
      { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.07, ease: "power2.out", delay: 0.15 },
    );
  } else {
    heightEl.textContent = `${metres.toLocaleString()} m`;
    if (meterFill) meterFill.style.width = `${pct}%`;
  }
}

/* ---------- Wiring ---------- */

function bind() {
  el("answer-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const answer = el("answer").value.trim();
    if (!answer) return;
    submitAnswer(answer, crypto.randomUUID());
  });
  el("next").addEventListener("click", nextQuestion);
  el("play").addEventListener("click", () => startNewGame().catch(() => showError("Could not start a game. Is the server running?")));
  el("again").addEventListener("click", () => startNewGame().catch(() => showError("Could not start a game. Is the server running?")));
  if (el("again-top")) {
    el("again-top").addEventListener("click", () => startNewGame().catch(() => showError("Could not start a game. Is the server running?")));
  }
  window.addEventListener("online", () => retryPending());
  window.addEventListener("resize", () => {
    if (!el("scene").hidden) applyClimb(state.height, false);
  });
}

async function main() {
  initAmbientMotes();
  bind();
  try {
    const resumed = await resumeSession();
    if (resumed) {
      render();
      await retryPending();
      startTicking();
    } else {
      showStart();
    }
  } catch {
    showError("Could not start a game. Is the server running?");
  }
}

main();
