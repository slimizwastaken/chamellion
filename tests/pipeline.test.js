import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, seedPack } from "./helpers.js";
import { getVerifiedPack } from "../src/game.js";
import { judgeAnswer, computeJudgment } from "../src/pipeline.js";
import { buildIndex } from "../src/fuzzy.js";
import { normalize } from "../src/normalize.js";
import { storePack, seedReferenceVerdicts } from "../src/admin.js";

function context(overrides = {}, questionIndex = 0) {
  const { db, config, gateway } = makeApp(overrides);
  const pack = getVerifiedPack(db);
  const prompt = pack.prompts.find((p) => p.question_index === questionIndex);
  const index = buildIndex(prompt, normalize);
  return { db, config, gateway, pack, prompt, index };
}

function judge(c, answer, roundId = "r1") {
  return judgeAnswer({
    db: c.db,
    config: c.config,
    gateway: c.gateway,
    pack: c.pack,
    prompt: c.prompt,
    rawAnswer: answer,
    roundId,
    index: c.index,
  });
}

test("known ladder answer is valid and scored", async () => {
  const c = context();
  const v = await judge(c, "gibbon");
  assert.equal(v.disposition, "valid");
  assert.equal(v.canonical_id, "q0_gibbon");
  assert.equal(v.tier, "Squirrel");
  assert.equal(v.points, 30);
  assert.equal(v.calls.d3_flash, 1);
  assert.equal(v.calls.clef, 1);
  assert.equal(v.calls.minicpm, 0);
});

test("repeat probe is a zero-call cache hit", async () => {
  const c = context();
  await judge(c, "gibbon", "r1");
  const again = await judge(c, "gibbon", "r2");
  assert.equal(again.disposition, "valid");
  assert.equal(again.resolution_source, "resolution_cache");
  assert.equal(again.judge_source, "judgment_cache");
  assert.deepEqual(again.calls, { d3_flash: 0, clef: 0, minicpm: 0 });
});

test("typo resolves through d3 and reuses the judgment cache", async () => {
  const c = context();
  await judge(c, "gibbon", "r1");
  const typo = await judge(c, "gibon", "r2");
  assert.equal(typo.canonical_id, "q0_gibbon");
  assert.equal(typo.tier, "Squirrel");
  assert.equal(typo.calls.d3_flash, 1);
  assert.equal(typo.calls.clef, 0);
});

test("mangrove never resolves to mango within its prompt", async () => {
  const c = context({}, 2);
  const v = await judge(c, "mangrove");
  assert.equal(v.canonical_id, "q2_mangrove");
  assert.notEqual(v.canonical_id, "q2_mango");
});

test("the same surface string resolves per prompt (prompt-keyed caches)", async () => {
  const c0 = context({}, 0);
  const c5 = context({}, 5);
  const under0 = await judge(c0, "cat");
  const under5 = await judge(c5, "cat");
  assert.equal(under0.canonical_id, "q0_cat");
  assert.equal(under5.canonical_id, "q5_cat");
  assert.notEqual(under0.tier, under5.tier);
});

test("borderline result rounds down and is flagged", async () => {
  const c = context();
  const v = await judge(c, "cat");
  assert.equal(v.disposition, "valid");
  assert.equal(v.borderline, true);
  assert.equal(v.tier, "Squirrel");
});

test("rescue trap is rejected by d3 without MiniCPM", async () => {
  const c = context();
  const v = await judge(c, "binturongx");
  assert.equal(v.disposition, "invalid");
  assert.equal(v.calls.minicpm, 0);
  assert.equal(v.calls.clef, 0);
});

test("relevant unmatched answer invokes MiniCPM", async () => {
  const c = context();
  const v = await judge(c, "spider");
  assert.equal(v.disposition, "invalid");
  assert.equal(v.calls.minicpm, 1);
  assert.equal(v.resolution_source, "minicpm_null");
});

test("null-canonical verdicts are cached and stable across repeats", async () => {
  const c = context();
  const first = await judge(c, "spider", "r1");
  const second = await judge(c, "spider", "r2");
  assert.equal(second.judge_source, "unmatched_cache");
  // The unmatched cache is now probed before the gate, so a repeat is free.
  assert.deepEqual(second.calls, { d3_flash: 0, clef: 0, minicpm: 0 });
  assert.equal(second.disposition, first.disposition);
  assert.equal(second.tier, first.tier);
});

test("manual override takes precedence over the judgment cache", async () => {
  const c = context();
  c.db
    .prepare(
      "INSERT INTO overrides (pack_id, question_index, canonical_id, valid, tier, reason, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
    )
    .run(c.pack.pack_id, 0, "q0_gibbon", "Sloth", "manual correction", Date.now());
  const v = await judge(c, "gibbon");
  assert.equal(v.judge_source, "override");
  assert.equal(v.tier, "Sloth");
  assert.equal(v.points, 60);
  assert.equal(v.calls.clef, 0);
});

test("judge version change invalidates the judgment cache", async () => {
  const c = context();
  await judge(c, "gibbon", "r1");
  c.config.judgeVersion = "judge-4";
  const v = await judge(c, "gibbon", "r2");
  assert.equal(v.calls.d3_flash, 0);
  assert.equal(v.calls.clef, 1);
});

// Force the d3 gate to vote "irrelevant" while keeping its real choice, to
// reproduce the deployed wobble (relevance false, choice still correct).
function forceIrrelevant(c) {
  const realD3 = c.gateway.d3Flash;
  c.gateway = {
    ...c.gateway,
    d3Flash: async (req) => ({ ...(await realD3(req)), relevant: false }),
  };
}

test("an exact ladder match survives a false relevance veto and reaches Clef", async () => {
  const c = context();
  forceIrrelevant(c);
  const v = await judge(c, "gibbon");
  assert.equal(v.disposition, "valid");
  assert.equal(v.canonical_id, "q0_gibbon");
  assert.equal(v.tier, "Squirrel");
  assert.equal(v.judge_source, "clef");
  assert.equal(v.calls.d3_flash, 1);
  assert.equal(v.calls.clef, 1);
});

test("a false relevance veto with no exact match still fails at the gate", async () => {
  const c = context();
  forceIrrelevant(c);
  const v = await judge(c, "submarine");
  assert.equal(v.disposition, "invalid");
  assert.equal(v.resolution_source, "d3_flash");
  assert.equal(v.judge_source, "none");
  assert.equal(v.calls.d3_flash, 1);
  assert.equal(v.calls.clef, 0);
  assert.equal(v.calls.minicpm, 0);
});

test("computeJudgment rounds down to the lower contested tier", () => {
  const config = { borderlineMargin: 0.15 };
  const judgment = computeJudgment(
    {
      valid: true,
      tier: "Sloth",
      probabilities: {
        Groundhog: 0.01,
        Peacock: 0.02,
        Squirrel: 0.4,
        Sloth: 0.5,
        Tarsier: 0.06,
        "One in a Chamellion": 0.01,
      },
    },
    config,
  );
  assert.equal(judgment.borderline, true);
  assert.equal(judgment.tier, "Squirrel");
});

// A pack whose q0 carries a reference dataset with off-ladder names.
function refsPack() {
  const pack = seedPack();
  pack.pack_id = "refs-001";
  pack.status = "verified";
  const prompt = pack.prompts.find((p) => p.question_index === 0);
  prompt.reference_answers = {
    Groundhog: ["refgh1", "refgh2", "refgh3", "refgh4"],
    Peacock: ["refpk1", "refpk2", "refpk3", "refpk4"],
    Squirrel: ["refsq1", "refsq2", "refsq3", "refsq4"],
    Sloth: ["refsl1", "refsl2", "refsl3", "refsl4"],
    Tarsier: ["refta1", "refta2", "refta3", "refta4"],
  };
  return { pack, prompt };
}

function judgeRefs(db, config, gateway, pack, prompt, answer, roundId = "r1") {
  return judgeAnswer({
    db,
    config,
    gateway,
    pack,
    prompt,
    rawAnswer: answer,
    roundId,
    index: buildIndex(prompt, normalize),
  });
}

test("storing a pack with a reference dataset seeds one verdict per reference name", () => {
  const { db, config } = makeApp();
  const { pack } = refsPack();
  const stored = storePack(db, pack, config);
  assert.equal(stored.ok, true, JSON.stringify(stored.errors));
  const count = Number(
    db
      .prepare("SELECT COUNT(*) AS c FROM unmatched_judgment_cache WHERE pack_id = ? AND question_index = 0")
      .get("refs-001").c,
  );
  assert.equal(count, 20);
});

test("a reference-only answer returns its exact band with zero model calls", async () => {
  const { db, config, gateway } = makeApp();
  const { pack, prompt } = refsPack();
  storePack(db, pack, config);
  const v = await judgeRefs(db, config, gateway, pack, prompt, "refgh1");
  assert.equal(v.disposition, "valid");
  assert.equal(v.tier, "Groundhog");
  assert.equal(v.points, 10);
  assert.equal(v.judge_source, "unmatched_cache");
  assert.deepEqual(v.calls, { d3_flash: 0, clef: 0, minicpm: 0 });
});

test("a reference answer is served even when d3 would vote irrelevant", async () => {
  const { db, config, gateway } = makeApp();
  const { pack, prompt } = refsPack();
  storePack(db, pack, config);
  gateway.d3Flash = async () => ({ relevant: false, candidate_id: null, choice: "none_of_these", confidence: 0.9 });
  const v = await judgeRefs(db, config, gateway, pack, prompt, "refta1");
  assert.equal(v.disposition, "valid");
  assert.equal(v.tier, "Tarsier");
  assert.equal(v.calls.d3_flash, 0);
});

test("a reference name that is also a ladder canonical still resolves through the ladder path", async () => {
  const { db, config, gateway } = makeApp();
  const { pack, prompt } = refsPack();
  const groundhog = prompt.ladder.find((e) => e.tier === "Groundhog");
  prompt.reference_answers.Groundhog[0] = groundhog.canonical;
  storePack(db, pack, config);
  const v = await judgeRefs(db, config, gateway, pack, prompt, groundhog.canonical);
  assert.equal(v.canonical_id, groundhog.canonical_id);
  assert.notEqual(v.judge_source, "unmatched_cache");
});

test("re-seeding never overwrites a live-judged cache row", () => {
  const { db, config } = makeApp();
  const { pack } = refsPack();
  storePack(db, pack, config);
  db.prepare(
    "UPDATE unmatched_judgment_cache SET tier = 'Sloth' WHERE pack_id = ? AND question_index = 0 AND normalized_input = 'refgh1'",
  ).run("refs-001");
  seedReferenceVerdicts(db, config);
  const row = db
    .prepare(
      "SELECT tier FROM unmatched_judgment_cache WHERE pack_id = ? AND question_index = 0 AND normalized_input = 'refgh1'",
    )
    .get("refs-001");
  assert.equal(row.tier, "Sloth");
});

test("a judge version bump re-seeds references under the new version", () => {
  const { db, config } = makeApp();
  const { pack } = refsPack();
  storePack(db, pack, config);
  config.judgeVersion = "judge-9";
  seedReferenceVerdicts(db, config);
  const count = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS c FROM unmatched_judgment_cache WHERE pack_id = ? AND question_index = 0 AND judge_version LIKE 'judge-9%'",
      )
      .get("refs-001").c,
  );
  assert.equal(count, 20);
});
