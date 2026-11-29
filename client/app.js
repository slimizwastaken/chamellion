/* Chamellion client. The server owns all timing and scoring; this renders the
   canopy, the climb, and the verdict, and preserves the retry queue. */

const el = (id) => document.getElementById(id);
const gsap = window.gsap || null;
const cham = el("chameleon");
const rail = el("tree-rail");
if (gsap && cham) gsap.set(cham, { xPercent: -50 });

const PENDING_COOKIE = "chamelion_pending";
const PENDING_TTL_MS = 5 * 60 * 1000;
const HEIGHT_KEY_PREFIX = "chamelion_height_";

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

// Design-owned tier descriptors (not per-answer trivia; the API does not
// return the matched answer's trivia at reveal time).
const TIER_DESC = {
  Groundhog: "A solid, familiar answer.",
  Peacock: "A good answer with a little flair.",
  Squirrel: "A sharp, well-known climber.",
  Sloth: "A deep cut — most players miss it.",
  Tarsier: "Expert territory.",
  "One in a Chamellion": "The rarest answer there is.",
};

const state = {
  sessionId: null,
  session: null,
  offsetMs: 0,
  interval: null,
  submitting: false,
  lockedLocally: false,
  height: 0,
  roundOpensAt: 0,
  roundDeadline: 0,
  lastCountdownText: null,
  listeningTween: null,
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

/* ---------- Climb (height <-> tree position) ---------- */

function heightToY(height) {
  const clamped = Math.max(0, Math.min(MAX_HEIGHT, Number(height) || 0));
  // The tree SVG is stretched to the rail's full height (preserveAspectRatio
  // "none"), so the climb maps linearly onto the rail's pixel height: the 0 m
  // datum sits TREE_BASE_Y/VIEWBOX_H down from the top, the crown at
  // TREE_TOP_Y/VIEWBOX_H. The chameleon is anchored bottom-centre, so we also
  // lift it by the gap between the rail's bottom edge and the 0 m line.
  const railPx = rail ? rail.clientHeight : 0;
  const baseGapPx = ((VIEWBOX_H - TREE_BASE_Y) / VIEWBOX_H) * railPx;
  const usablePx = (TREE_SPAN / VIEWBOX_H) * railPx;
  return -baseGapPx - (clamped / MAX_HEIGHT) * usablePx;
}

function applyClimb(height, animate) {
  if (!cham) return;
  const targetY = heightToY(height);
  if (gsap && animate) {
    gsap.to(cham, { y: targetY, duration: 1.1, ease: "power2.inOut", overwrite: "auto" });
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
  if (gsap && animate) {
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
  state.listeningTween = gsap.to(cham, {
    rotation: -5,
    duration: 0.9,
    ease: "sine.inOut",
    yoyo: true,
    repeat: -1,
    transformOrigin: "50% 100%",
  });
}

function stopListening() {
  if (state.listeningTween) {
    state.listeningTween.kill();
    state.listeningTween = null;
  }
  if (cham && gsap) gsap.set(cham, { rotation: 0 });
}

function loadHeight() {
  const key = state.sessionId ? HEIGHT_KEY_PREFIX + state.sessionId : null;
  const stored = key ? Number(localStorage.getItem(key)) : 0;
  state.height = Number.isFinite(stored) && stored > 0 ? stored : 0;
}

function saveHeight() {
  if (state.sessionId) localStorage.setItem(HEIGHT_KEY_PREFIX + state.sessionId, String(state.height));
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

function showStart() {
  showError("");
  el("app").classList.add("is-playing");
  el("scene").hidden = false;
  el("results").hidden = true;
  el("start-panel").hidden = false;
  el("play-panel").hidden = true;
  el("countdown").hidden = true;
  el("progress").textContent = "";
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
  el("prompt").textContent = round.prompt ? round.prompt.text : "";
  el("meta").innerHTML = buildMeta(round.prompt);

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
    setFeedback("invalid", "Time's up for this question.");
    return;
  }

  el("timer").hidden = false;
  updateTimer(deadline, opensAt, now);
  el("answer").focus();
}

function setFeedback(kind, message) {
  const node = el("feedback");
  node.hidden = false;
  node.className = `feedback ${kind}`;
  node.textContent = message;
}

/* ---------- Countdown + timer ---------- */

function setCountdownText(text) {
  const node = el("countdown");
  node.hidden = false;
  if (state.lastCountdownText === text) return;
  state.lastCountdownText = text;
  node.textContent = text;
  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(node, { scale: 0.7, autoAlpha: 0.4 }, { scale: 1, autoAlpha: 0.9, duration: 0.3, ease: "back.out(1.6)" });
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
  el("timer").classList.toggle("is-urgent", remaining <= 6000);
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
    if (!el("answer-form").hidden) {
      el("answer-form").hidden = true;
      el("timer").hidden = true;
      el("next").hidden = false;
      setFeedback("invalid", "Time's up for this question.");
    }
    return;
  }

  el("timer").hidden = false;
  updateTimer(deadline, opensAt, now);
}

/* ---------- Judging + verdict ---------- */

function showJudging() {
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

  const tier = response.tier;
  const points = Number(response.points) || 0;
  const gained = points * 10;
  state.height += gained;
  saveHeight();

  el("verdict-tier").textContent = tier || "";
  el("verdict-points").textContent = `+${points} points · ${gained} m`;
  el("verdict-desc").textContent = TIER_DESC[tier] || "";
  setVerdictBanner(tier);
  el("verdict").hidden = false;
  el("next").hidden = false;

  const targetY = heightToY(state.height);
  const parts = [el("verdict-tier"), el("verdict-points"), el("verdict-desc")];
  const isCrown = tier === "One in a Chamellion";
  const hex = TIER_HEX[tier];

  if (!gsap) {
    applyClimb(state.height, false);
    setChameleonTier(tier, false);
    return;
  }

  const mm = gsap.matchMedia();
  mm.add("(prefers-reduced-motion: reduce)", () => {
    gsap.set(cham, { y: targetY });
    if (isCrown) cham.classList.add("is-crown");
    else gsap.set(cham, { color: hex });
    gsap.set(parts, { autoAlpha: 1, y: 0 });
  });
  mm.add("(prefers-reduced-motion: no-preference)", () => {
    const tl = gsap.timeline();
    tl.to(cham, { y: targetY, duration: 1.1, ease: "power2.inOut" });
    if (isCrown) {
      tl.call(() => cham.classList.add("is-crown"));
    } else {
      tl.to(cham, { color: hex, duration: 0.6, ease: "power2.out" }, "<0.15");
    }
    tl.from(parts, { autoAlpha: 0, y: 12, duration: 0.4, stagger: 0.12, ease: "power2.out" }, "-=0.4");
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
    setFeedback("invalid", "Not quite!");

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
  // When CLIMB_ON_VALID_ONLY is off, nudge the chameleon optimistically while
  // judging happens behind the wait; the server still decides scoring.
  if (state.session.flags && !state.session.flags.climb_on_valid_only) {
    applyClimb(state.height + 120, true);
  }
  try {
    const response = await postWithTimeout(
      `/api/v1/rounds/${round.round_id}/answers`,
      { client_submission_id: submissionId, answer: answerText },
      7000,
    );
    handleAnswer(response, answerText, submissionId);
  } catch {
    writePending({
      round_id: round.round_id,
      submission_id: submissionId,
      answer: answerText,
      expires_at: Date.now() + PENDING_TTL_MS,
    });
    showConnection("Connection lost. Your answer was saved and will retry.");
    hideJudging();
    if (state.session.flags && !state.session.flags.climb_on_valid_only) applyClimb(state.height, true);
    el("answer-form").hidden = false;
    el("timer").hidden = false;
    el("submit").disabled = false;
  } finally {
    state.submitting = false;
  }
}

async function retryPending() {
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
  showConnection("Retrying your saved answer…");
  state.submitting = true;
  showJudging();
  try {
    const response = await postWithTimeout(
      `/api/v1/rounds/${pending.round_id}/answers`,
      { client_submission_id: pending.submission_id, answer: pending.answer },
      7000,
    );
    handleAnswer(response, pending.answer, pending.submission_id);
  } catch {
    hideJudging();
    showConnection("Still offline. Your answer is saved.");
  } finally {
    state.submitting = false;
  }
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
  if (state.interval) return;
  state.interval = setInterval(tick, 250);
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
      crown.textContent = `Crown answer: ${sheet.one_in_a_chamellion.canonical} — ${sheet.one_in_a_chamellion.rationale}`;
      block.appendChild(crown);
    }

    root.appendChild(block);
  }
}

function renderResults(results) {
  el("app").classList.remove("is-playing");
  el("scene").hidden = true;
  el("results").hidden = false;
  el("progress").textContent = "";
  stopListening();

  const metres = (Number(results.score) || 0) * 10;
  el("height").textContent = `${metres.toLocaleString()} m`;

  const band = el("band");
  band.classList.remove("is-crown");
  band.style.color = "";
  band.textContent = `You reached ${results.band}`;
  if (results.band === "One in a Chamellion") {
    band.classList.add("is-crown");
  } else if (TIER_HEX[results.band]) {
    band.style.color = TIER_HEX[results.band];
  }

  renderRoost(results.roost);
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
  window.addEventListener("online", () => retryPending());
  window.addEventListener("resize", () => {
    if (!el("scene").hidden) applyClimb(state.height, false);
  });
}

async function main() {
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
