import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, request } from "./helpers.js";
import {
  createSession,
  submitAnswer,
  advance,
  getVerifiedPack,
  buildResults,
} from "../src/game.js";

function roundFor(db, sessionId) {
  return db
    .prepare("SELECT * FROM rounds WHERE session_id = ? ORDER BY question_index DESC LIMIT 1")
    .get(sessionId);
}

test("a full seven-question run reaches results with a bearing band", async () => {
  const { app, db } = makeApp();
  const pack = getVerifiedPack(db);
  const created = await request(app, "POST", "/api/v1/sessions", { body: {} });
  assert.equal(created.statusCode, 201);
  let session = created.json();
  assert.equal(session.state, "active");
  assert.equal(session.round.question_index, 0);

  let expectedScore = 0;
  for (let i = 0; i < 7; i += 1) {
    const prompt = pack.prompts.find((p) => p.question_index === i);
    const roundId = session.round.round_id;
    const answer = await request(app, "POST", `/api/v1/rounds/${roundId}/answers`, {
      body: { client_submission_id: `sub-${i}`, answer: prompt.ladder[0].canonical },
    });
    assert.equal(answer.json().status, "valid", `round ${i}`);
    expectedScore += answer.json().points;
    const advanced = await request(app, "POST", `/api/v1/sessions/${session.session_id}/advance`);
    assert.equal(advanced.statusCode, 200);
    session = advanced.json();
  }

  assert.equal(session.state, "complete");
  assert.equal(session.results.score, expectedScore);
  assert.equal(typeof session.results.band, "string");
  assert.ok(Array.isArray(session.results.roost.prompts));
  assert.equal(session.results.roost.prompts.length, 7);
});

test("duplicate submission ids do not duplicate logs or scores", async () => {
  const { app, db } = makeApp();
  const session = (await request(app, "POST", "/api/v1/sessions", { body: {} })).json();
  const roundId = session.round.round_id;
  const body = { client_submission_id: "same-id", answer: "gibbon" };

  const first = await request(app, "POST", `/api/v1/rounds/${roundId}/answers`, { body });
  const second = await request(app, "POST", `/api/v1/rounds/${roundId}/answers`, { body });
  assert.equal(first.json().status, "valid");
  assert.equal(second.json().status, "valid");
  assert.equal(second.json().replayed, true);
  const count = db.prepare("SELECT COUNT(*) AS c FROM answer_log").get();
  assert.equal(Number(count.c), 1);
});

test("invalid answers stay retryable and do not lock the round", async () => {
  const { app } = makeApp();
  const session = (await request(app, "POST", "/api/v1/sessions", { body: {} })).json();
  const roundId = session.round.round_id;

  const invalid = await request(app, "POST", `/api/v1/rounds/${roundId}/answers`, {
    body: { client_submission_id: "bad-1", answer: "spider" },
  });
  assert.equal(invalid.json().status, "invalid");
  assert.equal(invalid.json().points, 0);

  const valid = await request(app, "POST", `/api/v1/rounds/${roundId}/answers`, {
    body: { client_submission_id: "good-1", answer: "gibbon" },
  });
  assert.equal(valid.json().status, "valid");
});

test("borderline internals are never exposed to the player", async () => {
  const { app } = makeApp();
  const session = (await request(app, "POST", "/api/v1/sessions", { body: {} })).json();
  const res = await request(app, "POST", `/api/v1/rounds/${session.round.round_id}/answers`, {
    body: { client_submission_id: "borderline-1", answer: "cat" },
  });
  const body = res.json();
  assert.equal(body.status, "valid");
  assert.equal(body.tier, "Squirrel");
  assert.equal(Object.hasOwn(body, "borderline"), false);
  assert.equal(Object.hasOwn(body, "probabilities"), false);
});

test("late submissions are rejected by server receipt time", async () => {
  const { db, config, gateway } = makeApp();
  const session = createSession(db, config, { now: 1_000_000 });
  const round = roundFor(db, session.session_id);
  const result = await submitAnswer(
    db,
    config,
    gateway,
    round.round_id,
    { client_submission_id: "late-1", answer: "gibbon" },
    () => round.deadline_at + 1,
  );
  assert.equal(result.body.status, "closed");
});

test("invalid-after-deadline reopens with remaining time (floor 5s)", async () => {
  const { db, config, gateway } = makeApp();
  const session = createSession(db, config, { now: 1_000_000 });
  const round = roundFor(db, session.session_id);
  const receipt = round.deadline_at - 1000;
  const verdict = round.deadline_at + 2000;
  let calls = 0;
  const clock = () => {
    calls += 1;
    return calls === 1 ? receipt : verdict;
  };
  const result = await submitAnswer(
    db,
    config,
    gateway,
    round.round_id,
    { client_submission_id: "reopen-1", answer: "spider" },
    clock,
  );
  assert.equal(result.body.status, "invalid");
  const updated = db.prepare("SELECT deadline_at FROM rounds WHERE round_id = ?").get(round.round_id);
  assert.equal(Number(updated.deadline_at), verdict + 5000);
});

test("model failure pauses without scoring, then retries idempotently", async () => {
  const { db, config, gateway } = makeApp();
  const session = createSession(db, config, { now: 1_000_000 });
  const round = roundFor(db, session.session_id);
  const originalClef = gateway.clef;
  gateway.clef = async () => {
    throw new Error("model down");
  };

  const paused = await submitAnswer(
    db,
    config,
    gateway,
    round.round_id,
    { client_submission_id: "retry-1", answer: "gibbon" },
    () => round.answer_opens_at + 1000,
  );
  assert.equal(paused.body.status, "paused");
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM answer_log").get().c), 0);
  assert.equal(db.prepare("SELECT status FROM rounds WHERE round_id = ?").get(round.round_id).status, "open");

  gateway.clef = originalClef;
  const valid = await submitAnswer(
    db,
    config,
    gateway,
    round.round_id,
    { client_submission_id: "retry-1", answer: "gibbon" },
    () => round.answer_opens_at + 2000,
  );
  assert.equal(valid.body.status, "valid");
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM answer_log").get().c), 1);
});

test("advance refuses an unresolved round", async () => {
  const { db, config } = makeApp();
  const session = createSession(db, config, { now: 1_000_000 });
  const result = advance(db, config, session.session_id, 1_000_000 + 1000);
  assert.equal(result.httpStatus, 409);
});

test("Roost counts are display-only and never feed scoring", async () => {
  const { db, config, gateway } = makeApp();
  const pack = getVerifiedPack(db);
  const a = createSession(db, config, { now: 1_000_000 });
  const b = createSession(db, config, { now: 1_000_001 });
  for (const [session, id] of [
    [a, "a-1"],
    [b, "b-1"],
  ]) {
    const round = roundFor(db, session.session_id);
    await submitAnswer(
      db,
      config,
      gateway,
      round.round_id,
      { client_submission_id: id, answer: "gibbon" },
      () => round.answer_opens_at + 1000,
    );
  }
  const results = buildResults(db, pack, a.session_id);
  assert.equal(results.score, 30);
  const sheet = results.roost.prompts.find((p) => p.question_index === 0);
  const squirrel = sheet.tiers.find((t) => t.tier === "Squirrel");
  const gibbon = squirrel.entries.find((e) => e.canonical === "gibbon");
  assert.equal(gibbon.count, 2);
  assert.equal(gibbon.you, true);
});
