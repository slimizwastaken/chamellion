import { normalize } from "./normalize.js";
import { rankCandidates } from "./fuzzy.js";
import { TIERS, isTier, lowerTier, pointsForTier } from "./tiers.js";
import { exemplarsForPrompt, referencesForPrompt } from "./pack.js";

function resolutionVersionFor(config, pack) {
  return `${config.resolutionVersion}:${pack.schema_version}:${pack.prompt_version}`;
}

export function judgeVersionFor(config, pack) {
  return `${config.judgeVersion}:${pack.prompt_version}`;
}

// All caches are prompt-keyed: a tier is a property of (prompt, answer), and the
// same surface string can legitimately mean different things under two prompts.

function getResolution(db, packId, questionIndex, norm, version) {
  return db
    .prepare(
      "SELECT canonical_id FROM resolution_cache WHERE pack_id = ? AND question_index = ? AND normalized_input = ? AND resolution_version = ?",
    )
    .get(packId, questionIndex, norm, version);
}

function putResolution(db, packId, questionIndex, norm, canonicalId, version, now) {
  db.prepare(
    `INSERT INTO resolution_cache (pack_id, question_index, normalized_input, canonical_id, resolution_version, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(pack_id, question_index, normalized_input, resolution_version) DO UPDATE SET canonical_id = excluded.canonical_id`,
  ).run(packId, questionIndex, norm, canonicalId, version, now);
}

function getOverride(db, packId, questionIndex, canonicalId) {
  return db
    .prepare(
      "SELECT valid, tier, reason FROM overrides WHERE pack_id = ? AND question_index = ? AND canonical_id = ?",
    )
    .get(packId, questionIndex, canonicalId);
}

function getJudgment(db, packId, questionIndex, canonicalId, judgeVersion) {
  return db
    .prepare(
      "SELECT valid, tier, probabilities_json, borderline FROM judgment_cache WHERE pack_id = ? AND question_index = ? AND canonical_id = ? AND judge_version = ?",
    )
    .get(packId, questionIndex, canonicalId, judgeVersion);
}

function putJudgment(db, packId, questionIndex, canonicalId, promptVersion, judgeVersion, judgment, now) {
  db.prepare(
    `INSERT INTO judgment_cache
       (pack_id, question_index, canonical_id, prompt_version, judge_version, valid, tier, probabilities_json, borderline, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pack_id, question_index, canonical_id, judge_version) DO UPDATE SET
       valid = excluded.valid,
       tier = excluded.tier,
       probabilities_json = excluded.probabilities_json,
       borderline = excluded.borderline`,
  ).run(
    packId,
    questionIndex,
    canonicalId,
    promptVersion,
    judgeVersion,
    judgment.valid ? 1 : 0,
    judgment.tier,
    JSON.stringify(judgment.probabilities),
    judgment.borderline ? 1 : 0,
    now,
  );
}

// Null-canonical verdicts are cached by raw normalized input so an identical
// (pack, prompt, answer) always gets the same verdict. No provisional canonical
// is minted from raw strings.
function getUnmatched(db, packId, questionIndex, norm, judgeVersion) {
  return db
    .prepare(
      "SELECT valid, tier, probabilities_json, borderline FROM unmatched_judgment_cache WHERE pack_id = ? AND question_index = ? AND normalized_input = ? AND judge_version = ?",
    )
    .get(packId, questionIndex, norm, judgeVersion);
}

function putUnmatched(db, packId, questionIndex, norm, judgeVersion, judgment, now) {
  db.prepare(
    `INSERT INTO unmatched_judgment_cache
       (pack_id, question_index, normalized_input, judge_version, valid, tier, probabilities_json, borderline, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pack_id, question_index, normalized_input, judge_version) DO UPDATE SET
       valid = excluded.valid,
       tier = excluded.tier,
       probabilities_json = excluded.probabilities_json,
       borderline = excluded.borderline`,
  ).run(
    packId,
    questionIndex,
    norm,
    judgeVersion,
    judgment.valid ? 1 : 0,
    judgment.tier,
    JSON.stringify(judgment.probabilities),
    judgment.borderline ? 1 : 0,
    now,
  );
}

function validateProbabilities(probabilities) {
  if (!probabilities || typeof probabilities !== "object") {
    throw new Error("clef returned no probability distribution");
  }
  for (const tier of TIERS) {
    const value = probabilities[tier];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`clef probability for ${tier} is invalid: ${value}`);
    }
  }
}

// Borderline is computed here, never declared by the model. It rounds down to
// the lower of the two contested tiers.
export function computeJudgment(clef, config) {
  validateProbabilities(clef.probabilities);
  const probabilities = Object.fromEntries(TIERS.map((t) => [t, clef.probabilities[t]]));
  if (!clef.valid || !isTier(clef.tier)) {
    return { valid: false, tier: null, borderline: false, probabilities };
  }
  const others = TIERS.filter((t) => t !== clef.tier).sort((a, b) => probabilities[b] - probabilities[a]);
  const second = others[0];
  const gap = probabilities[clef.tier] - probabilities[second];
  const borderline = gap < config.borderlineMargin || probabilities[clef.tier] < 0.5;
  const tier = borderline ? lowerTier(clef.tier, second) : clef.tier;
  return { valid: true, tier, borderline, probabilities };
}

function result(disposition, fields) {
  return {
    disposition,
    canonical_id: null,
    canonical: null,
    tier: null,
    points: 0,
    borderline: false,
    resolution_source: "none",
    judge_source: "none",
    probabilities: null,
    suggestion: null,
    ...fields,
  };
}

// Run the full answer pipeline. Throws only on infrastructure failure (model
// error, timeout, malformed model output); callers convert that to a paused
// state. An invalid verdict is a normal result, not an exception.
export async function judgeAnswer({ db, config, gateway, pack, prompt, rawAnswer, roundId, index, now = Date.now() }) {
  const calls = { d3_flash: 0, clef: 0, minicpm: 0 };
  const before = gateway.snapshotCounts();
  const track = () => {
    const after = gateway.snapshotCounts();
    calls.d3_flash = after.d3_flash - before.d3_flash;
    calls.clef = after.clef - before.clef;
    calls.minicpm = after.minicpm - before.minicpm;
  };

  const questionIndex = prompt.question_index;
  const norm = normalize(rawAnswer);
  const resolutionVersion = resolutionVersionFor(config, pack);
  const judgeVersion = judgeVersionFor(config, pack);

  let canonicalId = null;
  let canonical = null;
  let resolutionSource = "none";
  const knownCanonical = (id) => Boolean(id) && prompt.ladder.some((e) => e.canonical_id === id);

  // 1. Resolution cache.
  const cached = norm ? getResolution(db, pack.pack_id, questionIndex, norm, resolutionVersion) : null;
  if (cached) {
    if (knownCanonical(cached.canonical_id)) {
      canonicalId = cached.canonical_id;
      resolutionSource = "resolution_cache";
    } else {
      resolutionSource = "stale_resolution";
    }
  } else if (norm) {
    // 1b. Reference-seeded (and previously judged) unmatched verdicts are
    //     probed BEFORE the d3 gate: a reference answer must never be vetoed
    //     as irrelevant. Ladder exacts keep the ladder path (resolution cache
    //     / d3 / judgment), so overrides and canonical ids still apply.
    const isLadderExact = index.entities.some((entity) => entity.forms.includes(norm));
    if (!isLadderExact) {
      const seeded = getUnmatched(db, pack.pack_id, questionIndex, norm, judgeVersion);
      if (seeded) {
        track();
        const valid = Boolean(seeded.valid);
        const tier = valid && isTier(seeded.tier) ? seeded.tier : null;
        return result(valid ? "valid" : "invalid", {
          resolution_source: "unmatched_cache",
          judge_source: "unmatched_cache",
          tier,
          points: pointsForTier(tier),
          borderline: Boolean(seeded.borderline),
          probabilities: JSON.parse(seeded.probabilities_json),
          calls,
          message: valid ? "Climb!" : "Not quite!",
        });
      }
    }

    // 2. Fuzzy proposes the five-candidate ballot; d3-flash disposes.
    const candidates = rankCandidates(index, norm, 5);
    const d3 = await gateway.d3Flash({
      request_id: `${roundId}:d3`,
      pack_id: pack.pack_id,
      round_id: roundId,
      question_index: questionIndex,
      schema_version: pack.schema_version,
      normalized_answer: norm,
      prompt,
      candidates,
    });
    if (!d3.relevant) {
      // The relevance gate filters off-topic answers before the pricier
      // stages; it must never overrule the pack. An answer that exactly
      // matches a ladder entry is definitionally relevant, so a false
      // relevance vote on an exact-match ballot falls through to the normal
      // flow (d3 choice / MiniCPM / Clef) instead of returning invalid.
      const exactMatch = (candidates || []).find((c) => c.exact);
      if (!exactMatch) {
        track();
        return result("invalid", {
          resolution_source: "d3_flash",
          judge_source: "none",
          calls,
          message: "Not quite!",
        });
      }
    }
    const confidentChoice =
      d3.choice &&
      d3.choice !== "none_of_these" &&
      d3.candidate_id &&
      Number(d3.confidence) >= config.d3MinConfidence;
    if (confidentChoice) {
      canonicalId = d3.candidate_id;
      resolutionSource = "d3_flash";
    } else {
      // 3. Relevant but unmatched: MiniCPM may fix surface spelling only.
      const mapped = await gateway.miniCPM({
        request_id: `${roundId}:minicpm`,
        pack_id: pack.pack_id,
        round_id: roundId,
        question_index: questionIndex,
        schema_version: pack.schema_version,
        normalized_answer: norm,
        prompt,
        candidates,
      });
      if (mapped.canonical_id && Number(mapped.confidence) >= config.d3MinConfidence) {
        canonicalId = mapped.canonical_id;
        resolutionSource = "minicpm";
      } else {
        resolutionSource = "minicpm_null";
      }
    }
    // A model may name a candidate that is not on this prompt's ladder (wire
    // drift or a stale fixture). Never let a foreign id into the caches.
    if (canonicalId && !knownCanonical(canonicalId)) {
      canonicalId = null;
      resolutionSource = "unmatched_candidate";
    }
    if (canonicalId) {
      putResolution(db, pack.pack_id, questionIndex, norm, canonicalId, resolutionVersion, now);
    }
  }

  const entry = canonicalId ? prompt.ladder.find((e) => e.canonical_id === canonicalId) : null;
  if (entry) canonical = entry.canonical;

  // 4. Manual override takes precedence over the judgment cache.
  if (canonicalId) {
    const override = getOverride(db, pack.pack_id, questionIndex, canonicalId);
    if (override) {
      track();
      const valid = Boolean(override.valid);
      const tier = valid && isTier(override.tier) ? override.tier : null;
      return result(valid ? "valid" : "invalid", {
        canonical_id: canonicalId,
        canonical,
        tier,
        points: pointsForTier(tier),
        resolution_source: resolutionSource,
        judge_source: "override",
        calls,
        message: valid ? "Climb!" : "Not quite!",
      });
    }
  }

  // 5. Judgment cache (canonical answers) or unmatched-verdict cache (raw
  //    answers that never resolved to a canonical).
  let judgment = null;
  let judgeSource = "none";
  if (canonicalId) {
    const cachedJudgment = getJudgment(db, pack.pack_id, questionIndex, canonicalId, judgeVersion);
    if (cachedJudgment) {
      judgment = {
        valid: Boolean(cachedJudgment.valid),
        tier: cachedJudgment.tier,
        borderline: Boolean(cachedJudgment.borderline),
        probabilities: JSON.parse(cachedJudgment.probabilities_json),
      };
      judgeSource = "judgment_cache";
    }
  } else if (norm) {
    const cachedUnmatched = getUnmatched(db, pack.pack_id, questionIndex, norm, judgeVersion);
    if (cachedUnmatched) {
      judgment = {
        valid: Boolean(cachedUnmatched.valid),
        tier: cachedUnmatched.tier,
        borderline: Boolean(cachedUnmatched.borderline),
        probabilities: JSON.parse(cachedUnmatched.probabilities_json),
      };
      judgeSource = "unmatched_cache";
    }
  }

  // 6. Clef judges prompt-specific validity and tier.
  if (!judgment) {
    const clef = await gateway.clef({
      request_id: `${roundId}:clef`,
      pack_id: pack.pack_id,
      round_id: roundId,
      question_index: questionIndex,
      schema_version: pack.schema_version,
      canonical_id: canonicalId,
      canonical,
      normalized_answer: norm,
      prompt,
      exemplars: exemplarsForPrompt(pack, prompt),
      reference_answers: referencesForPrompt(pack, prompt),
    });
    judgment = computeJudgment(clef, config);
    judgeSource = "clef";
    if (canonicalId) {
      putJudgment(db, pack.pack_id, questionIndex, canonicalId, pack.prompt_version, judgeVersion, judgment, now);
    } else if (norm) {
      putUnmatched(db, pack.pack_id, questionIndex, norm, judgeVersion, judgment, now);
    }
  }

  track();

  if (!judgment.valid) {
    let suggestion = null;
    if (config.autocorrectConfirm && norm) {
      // Computed server-side, after submission. The alias index never ships.
      const top = rankCandidates(index, norm, 1)[0];
      if (top && !top.exact && top.score >= 0.8) suggestion = top.canonical;
    }
    return result("invalid", {
      canonical_id: canonicalId,
      canonical,
      resolution_source: resolutionSource,
      judge_source: judgeSource,
      probabilities: judgment.probabilities,
      borderline: judgment.borderline,
      suggestion,
      calls,
      message: "Not quite!",
    });
  }

  return result("valid", {
    canonical_id: canonicalId,
    canonical,
    tier: judgment.tier,
    points: pointsForTier(judgment.tier),
    borderline: judgment.borderline,
    resolution_source: resolutionSource,
    judge_source: judgeSource,
    probabilities: judgment.probabilities,
    calls,
    message: "Climb!",
  });
}
