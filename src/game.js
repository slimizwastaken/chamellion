import { randomUUID } from "node:crypto";
import { tx } from "./db.js";
import { judgeAnswer } from "./pipeline.js";
import { buildIndex } from "./fuzzy.js";
import { normalize } from "./normalize.js";
import { TIERS, bandForScore } from "./tiers.js";

const TOTAL_QUESTIONS = 7;
const MAX_SCORE = 700;

function iso(ms) {
  return new Date(ms).toISOString();
}

function getPack(db, packId) {
  const row = db.prepare("SELECT pack_json FROM packs WHERE pack_id = ?").get(packId);
  return row ? JSON.parse(row.pack_json) : null;
}

function getVerifiedPack(db, packId = null) {
  const row = packId
    ? db.prepare("SELECT pack_json FROM packs WHERE pack_id = ? AND status = 'verified'").get(packId)
    : db.prepare("SELECT pack_json FROM packs WHERE status = 'verified' ORDER BY created_at ASC LIMIT 1").get();
  return row ? JSON.parse(row.pack_json) : null;
}

export function roundState(row, now) {
  if (row.status === "locked") return "locked";
  if (now < row.answer_opens_at) return "countdown";
  if (now >= row.deadline_at) return "expired";
  return "open";
}

function createRound(db, sessionId, questionIndex, now, config) {
  const roundId = randomUUID();
  const openedAt = now;
  const answerOpensAt = now + config.countdownSeconds * 1000;
  const deadlineAt = answerOpensAt + config.roundSeconds * 1000;
  db.prepare(
    `INSERT INTO rounds (round_id, session_id, question_index, opened_at, answer_opens_at, deadline_at, status, answer_lock_id)
     VALUES (?, ?, ?, ?, ?, ?, 'open', NULL)`,
  ).run(roundId, sessionId, questionIndex, openedAt, answerOpensAt, deadlineAt);
  return db.prepare("SELECT * FROM rounds WHERE round_id = ?").get(roundId);
}

function publicRound(row, pack, now) {
  const prompt = pack.prompts.find((p) => p.question_index === row.question_index);
  const state = roundState(row, now);
  return {
    round_id: row.round_id,
    question_index: row.question_index,
    status: state,
    opened_at: iso(row.opened_at),
    answer_opens_at: iso(row.answer_opens_at),
    deadline_at: iso(row.deadline_at),
    remaining_ms: state === "open" ? Math.max(0, row.deadline_at - now) : 0,
    prompt: prompt
      ? {
          prompt_id: prompt.prompt_id,
          text: prompt.text,
          rules: prompt.rules,
          tips: prompt.tips,
          bracket_rules: prompt.bracket_rules,
        }
      : null,
  };
}

function buildRoost(db, pack, sessionId) {
  const counts = db
    .prepare(
      `SELECT r.question_index AS question_index, a.canonical_id AS canonical_id, COUNT(*) AS c
       FROM answer_log a
       JOIN rounds r ON a.round_id = r.round_id
       JOIN sessions s ON r.session_id = s.session_id
       WHERE s.pack_id = ? AND a.disposition = 'valid' AND a.canonical_id IS NOT NULL
       GROUP BY r.question_index, a.canonical_id`,
    )
    .all(pack.pack_id);
  const countMap = new Map(counts.map((r) => [`${r.question_index}:${r.canonical_id}`, Number(r.c)]));
  const mine = new Set(
    db
      .prepare(
        `SELECT r.question_index AS question_index, a.canonical_id AS canonical_id
         FROM answer_log a JOIN rounds r ON a.round_id = r.round_id
         WHERE r.session_id = ? AND a.disposition = 'valid' AND a.canonical_id IS NOT NULL`,
      )
      .all(sessionId)
      .map((r) => `${r.question_index}:${r.canonical_id}`),
  );

  // One Roost sheet per prompt: a tier is a property of (prompt, answer).
  const prompts = pack.prompts
    .slice()
    .sort((a, b) => a.question_index - b.question_index)
    .map((prompt) => {
      const byTier = Object.fromEntries(TIERS.map((t) => [t, []]));
      for (const entry of prompt.ladder) {
        if (!byTier[entry.tier]) continue;
        const key = `${prompt.question_index}:${entry.canonical_id}`;
        byTier[entry.tier].push({
          canonical_id: entry.canonical_id,
          canonical: entry.canonical,
          trivia: entry.trivia,
          count: countMap.get(key) || 0,
          you: mine.has(key),
        });
      }
      return {
        question_index: prompt.question_index,
        prompt_id: prompt.prompt_id,
        text: prompt.text,
        tiers: TIERS.map((tier) => ({ tier, entries: byTier[tier] })),
        one_in_a_chamellion: prompt.one_in_a_chamellion,
      };
    });
  return { prompts };
}

function buildResults(db, pack, sessionId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(a.points), 0) AS score
       FROM answer_log a JOIN rounds r ON a.round_id = r.round_id
       WHERE r.session_id = ? AND a.disposition = 'valid'`,
    )
    .get(sessionId);
  const score = Number(row.score) || 0;
  return {
    score,
    max_score: MAX_SCORE,
    band: bandForScore(score),
    roost: buildRoost(db, pack, sessionId),
  };
}

export function sessionState(db, config, sessionId, now = Date.now()) {
  const session = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId);
  if (!session) return null;
  const pack = getPack(db, session.pack_id);
  const roundRow = db
    .prepare("SELECT * FROM rounds WHERE session_id = ? AND question_index = ?")
    .get(sessionId, session.question_index);
  const state = {
    session_id: session.session_id,
    pack_id: session.pack_id,
    state: session.state,
    question_index: session.question_index,
    total_questions: TOTAL_QUESTIONS,
    server_time: iso(now),
    round: roundRow ? publicRound(roundRow, pack, now) : null,
    flags: {
      climb_on_valid_only: config.climbOnValidOnly,
      autocorrect_confirm: config.autocorrectConfirm,
    },
  };
  if (session.state === "complete") {
    state.results = buildResults(db, pack, sessionId);
  }
  return state;
}

export function createSession(db, config, { now = Date.now(), packId = null } = {}) {
  const pack = getVerifiedPack(db, packId);
  if (!pack) {
    const err = new Error("no verified pack available");
    err.statusCode = 503;
    throw err;
  }
  const sessionId = randomUUID();
  tx(db, () => {
    db.prepare(
      `INSERT INTO sessions (session_id, pack_id, question_index, state, created_at, updated_at)
       VALUES (?, ?, 0, 'active', ?, ?)`,
    ).run(sessionId, pack.pack_id, now, now);
    createRound(db, sessionId, 0, now, config);
  });
  return sessionState(db, config, sessionId, now);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("adjudication_timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function answerResponse({ status, tier = null, points = 0, message, now, deadlineAt, extra = {} }) {
  return {
    status,
    tier,
    points,
    message,
    server_time: iso(now),
    deadline_at: iso(deadlineAt),
    ...extra,
  };
}

function insertAnswerLog(db, row) {
  db.prepare(
    `INSERT INTO answer_log
       (answer_id, round_id, client_submission_id, raw_text, normalized_text, canonical_id,
        disposition, tier, points, received_at, adjudication_source, model_metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.answer_id,
    row.round_id,
    row.client_submission_id,
    row.raw_text,
    row.normalized_text,
    row.canonical_id,
    row.disposition,
    row.tier,
    row.points,
    row.received_at,
    row.adjudication_source,
    JSON.stringify(row.model_metadata),
    row.created_at,
  );
}

function replayResponse(existing, round, now) {
  const valid = existing.disposition === "valid";
  return answerResponse({
    status: existing.disposition,
    tier: existing.tier,
    points: existing.points,
    message: valid ? "Climb!" : "Not quite!",
    now,
    deadlineAt: round.deadline_at,
    extra: { replayed: true },
  });
}

export async function submitAnswer(db, config, gateway, roundId, body, clock = () => Date.now()) {
  if (!body || typeof body !== "object") {
    return { httpStatus: 400, body: { error: "invalid_body" } };
  }
  const submissionId = body.client_submission_id;
  const answer = body.answer;
  if (typeof submissionId !== "string" || submissionId.length === 0 || submissionId.length > 128) {
    return { httpStatus: 400, body: { error: "invalid_client_submission_id" } };
  }
  if (typeof answer !== "string" || answer.trim().length === 0 || answer.length > 500) {
    return { httpStatus: 400, body: { error: "invalid_answer" } };
  }

  const round = db.prepare("SELECT * FROM rounds WHERE round_id = ?").get(roundId);
  if (!round) return { httpStatus: 404, body: { error: "round_not_found" } };
  const session = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(round.session_id);
  if (!session) return { httpStatus: 404, body: { error: "session_not_found" } };

  const receivedAt = clock();

  // Idempotency: a repeated submission id returns the stored verdict.
  const existing = db
    .prepare("SELECT * FROM answer_log WHERE client_submission_id = ?")
    .get(submissionId);
  if (existing) {
    return { httpStatus: 200, body: replayResponse(existing, round, receivedAt) };
  }

  if (session.question_index !== round.question_index) {
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "closed",
        message: "This round is no longer accepting answers.",
        now: receivedAt,
        deadlineAt: round.deadline_at,
      }),
    };
  }
  if (round.status === "locked") {
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "closed",
        message: "This round is already answered.",
        now: receivedAt,
        deadlineAt: round.deadline_at,
      }),
    };
  }
  if (receivedAt < round.answer_opens_at) {
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "closed",
        message: "The round has not opened yet.",
        now: receivedAt,
        deadlineAt: round.deadline_at,
      }),
    };
  }
  if (receivedAt > round.deadline_at) {
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "closed",
        message: "Time is up for this round.",
        now: receivedAt,
        deadlineAt: round.deadline_at,
      }),
    };
  }

  const pack = getPack(db, session.pack_id);
  const prompt = pack.prompts.find((p) => p.question_index === round.question_index);
  const index = buildIndex(prompt, normalize);

  let verdict;
  try {
    verdict = await withTimeout(
      judgeAnswer({
        db,
        config,
        gateway,
        pack,
        prompt,
        rawAnswer: answer,
        roundId,
        index,
        now: receivedAt,
      }),
      config.adjudicationTimeoutMs,
    );
  } catch (err) {
    // Infrastructure failure: pause without scoring or locking. The client
    // keeps the submission and retries with the same id.
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "paused",
        message: "We saved your answer and will retry when the connection is back.",
        now: clock(),
        deadlineAt: round.deadline_at,
        extra: { client_submission_id: submissionId, reason: "adjudication_unavailable" },
      }),
    };
  }

  const answerId = randomUUID();
  const normalizedText = normalize(answer);

  if (verdict.disposition === "valid") {
    const locked = tx(db, () => {
      const res = db
        .prepare(
          "UPDATE rounds SET status = 'locked', answer_lock_id = ? WHERE round_id = ? AND status = 'open' AND answer_lock_id IS NULL",
        )
        .run(answerId, roundId);
      if (res.changes === 0) return false;
      insertAnswerLog(db, {
        answer_id: answerId,
        round_id: roundId,
        client_submission_id: submissionId,
        raw_text: answer,
        normalized_text: normalizedText,
        canonical_id: verdict.canonical_id,
        disposition: "valid",
        tier: verdict.tier,
        points: verdict.points,
        received_at: receivedAt,
        adjudication_source: `${verdict.resolution_source}>${verdict.judge_source}`,
        model_metadata: { calls: verdict.calls, borderline: verdict.borderline },
        created_at: clock(),
      });
      db.prepare("UPDATE sessions SET updated_at = ? WHERE session_id = ?").run(clock(), session.session_id);
      return true;
    });
    if (!locked) {
      return {
        httpStatus: 200,
        body: answerResponse({
          status: "closed",
          message: "This round is already answered.",
          now: clock(),
          deadlineAt: round.deadline_at,
        }),
      };
    }
    return {
      httpStatus: 200,
      body: answerResponse({
        status: "valid",
        tier: verdict.tier,
        points: verdict.points,
        message: "Climb!",
        now: clock(),
        deadlineAt: round.deadline_at,
        extra: { climb: true },
      }),
    };
  }

  // Invalid verdict: log it (idempotent for this submission id), then apply
  // the invalid-after-deadline policy.
  const verdictNow = clock();
  try {
    insertAnswerLog(db, {
      answer_id: answerId,
      round_id: roundId,
      client_submission_id: submissionId,
      raw_text: answer,
      normalized_text: normalizedText,
      canonical_id: verdict.canonical_id,
      disposition: "invalid",
      tier: null,
      points: 0,
      received_at: receivedAt,
      adjudication_source: `${verdict.resolution_source}>${verdict.judge_source}`,
      model_metadata: { calls: verdict.calls, borderline: verdict.borderline },
      created_at: verdictNow,
    });
  } catch (err) {
    // A concurrent retry with the same id won the insert; replay its verdict.
    const raced = db
      .prepare("SELECT * FROM answer_log WHERE client_submission_id = ?")
      .get(submissionId);
    if (raced) return { httpStatus: 200, body: replayResponse(raced, round, verdictNow) };
    throw err;
  }

  let deadlineAt = round.deadline_at;
  // POLICY DECISION [C6]: a submission received before the deadline that is
  // judged invalid after the deadline reopens the round with the time that
  // remained at submission (floor 5s). New submissions still obey server
  // receipt time.
  if (verdictNow > round.deadline_at) {
    const remainingAtSubmission = round.deadline_at - receivedAt;
    const reopenMs = Math.max(remainingAtSubmission, config.invalidAfterDeadlineFloorMs);
    deadlineAt = verdictNow + reopenMs;
    db.prepare("UPDATE rounds SET deadline_at = ? WHERE round_id = ?").run(deadlineAt, roundId);
  }

  return {
    httpStatus: 200,
    body: answerResponse({
      status: "invalid",
      message: "Not quite!",
      now: verdictNow,
      deadlineAt,
      extra: verdict.suggestion ? { suggestion: verdict.suggestion } : {},
    }),
  };
}

export function advance(db, config, sessionId, now = Date.now()) {
  const session = db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId);
  if (!session) return { httpStatus: 404, body: { error: "session_not_found" } };
  if (session.state === "complete") {
    return { httpStatus: 200, body: sessionState(db, config, sessionId, now) };
  }
  const round = db
    .prepare("SELECT * FROM rounds WHERE session_id = ? AND question_index = ?")
    .get(sessionId, session.question_index);
  const state = round ? roundState(round, now) : "expired";
  if (round && round.status !== "locked" && state !== "expired") {
    return { httpStatus: 409, body: { error: "round_not_resolved" } };
  }
  if (session.question_index >= TOTAL_QUESTIONS - 1) {
    db.prepare("UPDATE sessions SET state = 'complete', updated_at = ? WHERE session_id = ?").run(now, sessionId);
    return { httpStatus: 200, body: sessionState(db, config, sessionId, now) };
  }
  const nextIndex = session.question_index + 1;
  tx(db, () => {
    db.prepare("UPDATE sessions SET question_index = ?, updated_at = ? WHERE session_id = ?").run(
      nextIndex,
      now,
      sessionId,
    );
    createRound(db, sessionId, nextIndex, now, config);
  });
  return { httpStatus: 200, body: sessionState(db, config, sessionId, now) };
}

export { getPack, getVerifiedPack, buildResults, TOTAL_QUESTIONS, MAX_SCORE };
