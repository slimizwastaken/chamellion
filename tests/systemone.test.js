import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  buildClefState,
  d3Questions,
  clefQuestions,
  extractNoul,
  extractChoice,
  requireAllTiers,
} from "../src/gateway/systemone.js";
import { createLiveGateway } from "../src/gateway/live.js";
import { TIERS } from "../src/tiers.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const load = (name) => JSON.parse(readFileSync(join(ROOT, "fixtures", "models", name), "utf8"));

const LIVE_CONFIG = {
  tokenFactoryBaseUrl: "https://example.invalid/radeon/api",
  tokenFactoryApiKey: "test-key",
  d3Model: "d3-flash",
  clefModel: "Clef",
  miniCpmModel: "MiniCPM-V-4.7-35B-A3B",
  stateTokenLimit: 32768,
  judgingTimeoutMs: 1000,
  packgenTimeoutMs: 1000,
  logStateSizes: false,
};

function stubFetch(payload) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => payload });
  return () => {
    globalThis.fetch = original;
  };
}

test("d3Questions builds the verified object form with criteria", () => {
  const questions = d3Questions([
    { canonical_id: "g_gibbon", canonical: "gibbon" },
    { canonical_id: "g_sloth", canonical: "sloth" },
  ]);
  assert.equal(questions.relevant.type, "noul");
  assert.equal(typeof questions.relevant.instructions, "string");
  assert.equal(questions.choice.type, "choice");
  assert.deepEqual(questions.choice.criteria, {
    g_gibbon: "gibbon",
    g_sloth: "sloth",
    none_of_these: null,
  });
});

test("clefQuestions builds six tier criteria with null guidance", () => {
  const questions = clefQuestions();
  assert.equal(questions.valid.type, "noul");
  assert.equal(questions.tier.type, "choice");
  assert.deepEqual(Object.keys(questions.tier.criteria), TIERS);
  assert.ok(Object.values(questions.tier.criteria).every((v) => v === null));
});

const CLEF_PROMPT = {
  text: "Name a creature that climbs trees.",
  bracket_rules: "animals only",
  rules: ["one answer"],
  tips: ["think small"],
};
const CLEF_EXEMPLARS = {
  Groundhog: ["cow", "pig", "sheep"],
  Peacock: ["parrot", "peacock", "rooster"],
  Squirrel: ["gibbon", "squirrel", "monkey"],
  Sloth: ["sloth", "koala", "loris"],
  Tarsier: ["tarsier", "aye-aye", "margay"],
  "One in a Chamellion": ["binturong", "fossa", "kinkajou"],
};

test("buildClefState includes the resolved answer line", () => {
  const { state } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    tokenLimit: 32768,
    normalizedAnswer: "gibon",
    canonical: "gibbon",
    canonicalId: "t_gibbon",
  });
  assert.match(state, /Answer: gibbon \(canonical_id: t_gibbon; as answered: gibon\)/);
});

test("buildClefState includes the unresolved answer line", () => {
  const { state } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    tokenLimit: 32768,
    normalizedAnswer: "tiger",
  });
  assert.match(state, /^Answer: tiger$/m);
  assert.doesNotMatch(state, /canonical_id:/);
});

test("two different answers to the same prompt yield different Clef states", () => {
  const base = { prompt: CLEF_PROMPT, exemplars: CLEF_EXEMPLARS, tokenLimit: 32768 };
  const tiger = buildClefState({ ...base, normalizedAnswer: "tiger" }).state;
  const binturong = buildClefState({ ...base, normalizedAnswer: "binturong" }).state;
  assert.notEqual(tiger, binturong);
});

test("the answer line survives the tightest token budget (exemplars trimmed to 0)", () => {
  const { state, exemplars_per_tier } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    tokenLimit: 1,
    normalizedAnswer: "chaga",
  });
  assert.equal(exemplars_per_tier, 0);
  assert.match(state, /^Answer: chaga$/m);
  assert.doesNotMatch(state, /Tier exemplars:/);
});

const CLEF_REFS = {
  Groundhog: Array.from({ length: 10 }, (_, i) => `gh${i}`),
  Peacock: Array.from({ length: 10 }, (_, i) => `pk${i}`),
  Squirrel: Array.from({ length: 10 }, (_, i) => `sq${i}`),
  Sloth: Array.from({ length: 10 }, (_, i) => `sl${i}`),
  Tarsier: Array.from({ length: 10 }, (_, i) => `ta${i}`),
};

test("buildClefState includes the reference block with all five bands", () => {
  const { state } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    references: CLEF_REFS,
    tokenLimit: 32768,
    normalizedAnswer: "tiger",
  });
  assert.match(state, /Reference answers by tier \(calibration only\):/);
  for (const tier of ["Groundhog", "Peacock", "Squirrel", "Sloth", "Tarsier"]) {
    assert.match(state, new RegExp(`^${tier}: .*\\b${CLEF_REFS[tier][9]}\\b`, "m"));
  }
  const refSection = state.split("Reference answers by tier (calibration only):")[1];
  assert.doesNotMatch(refSection, /One in a Chamellion:/);
});

test("two answers to the same prompt differ only in the Answer line", () => {
  const base = {
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    references: CLEF_REFS,
    tokenLimit: 32768,
  };
  const a = buildClefState({ ...base, normalizedAnswer: "tiger" }).state;
  const b = buildClefState({ ...base, normalizedAnswer: "binturong" }).state;
  assert.notEqual(a, b);
  const strip = (s) => s.replace(/^Answer:.*$/m, "Answer: <x>");
  assert.equal(strip(a), strip(b));
});

test("references are fully trimmed before exemplars drop below three", () => {
  // Size of the state with references omitted and exemplars at 3.
  const noRefs = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    tokenLimit: 1e9,
    normalizedAnswer: "tiger",
  });
  const trimmed = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    references: CLEF_REFS,
    tokenLimit: noRefs.state_tokens,
    normalizedAnswer: "tiger",
  });
  assert.equal(trimmed.references_per_tier, 0);
  assert.equal(trimmed.exemplars_per_tier, 3);
  assert.doesNotMatch(trimmed.state, /Reference answers by tier/);
  assert.match(trimmed.state, /Tier exemplars:/);
});

test("the tightest budget keeps the answer and drops both references and exemplars", () => {
  const { state, references_per_tier, exemplars_per_tier } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    references: CLEF_REFS,
    tokenLimit: 1,
    normalizedAnswer: "chaga",
  });
  assert.equal(references_per_tier, 0);
  assert.equal(exemplars_per_tier, 0);
  assert.match(state, /^Answer: chaga$/m);
  assert.doesNotMatch(state, /Reference answers by tier/);
  assert.doesNotMatch(state, /Tier exemplars:/);
});

test("a prompt with no references produces exactly the pre-change state", () => {
  const { state } = buildClefState({
    prompt: CLEF_PROMPT,
    exemplars: CLEF_EXEMPLARS,
    tokenLimit: 32768,
    normalizedAnswer: "tiger",
  });
  const rulesBlock = [
    `Prompt: ${CLEF_PROMPT.text}`,
    `Bracket rules: ${CLEF_PROMPT.bracket_rules}`,
    `Rules: ${CLEF_PROMPT.rules.join(" ")}`,
    `Tips: ${CLEF_PROMPT.tips.join(" ")}`,
  ].join("\n");
  const exemplarBlock = Object.keys(CLEF_EXEMPLARS)
    .map((tier) => `${tier}: ${CLEF_EXEMPLARS[tier].slice(0, 3).join(", ")}`)
    .join("\n");
  const expected = `${rulesBlock}\nAnswer: tiger\n\nTier exemplars:\n${exemplarBlock}`;
  assert.equal(state, expected);
});

test("extractor reads the real d3-flash response", () => {
  const response = load("systemone-d3-response.json");
  assert.equal(extractNoul(response, "relevant"), 0.9812);
  const choice = extractChoice(response, "choice");
  assert.equal(choice.g_gibbon, 0.985);
  assert.equal(choice.none_of_these, 0.0069);
});

test("extractor reads Clef's noul-only validity and full tier distribution", () => {
  const response = load("systemone-clef-response.json");
  assert.equal(extractNoul(response, "valid"), 0.9764);
  const tiers = requireAllTiers(extractChoice(response, "tier"));
  const sum = Object.values(tiers).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.01);
  assert.equal(tiers.Squirrel, 0.8483);
});

test("malformed System One responses throw instead of defaulting", () => {
  assert.throws(() => extractNoul({}, "relevant"));
  assert.throws(() => extractNoul({ answers: { relevant: { type: "noul" } } }, "relevant"));
  assert.throws(() => extractChoice({ answers: { choice: { type: "choice" } } }, "choice"));
  const corrupt = load("systemone-corrupt.json");
  assert.throws(() => extractChoice(corrupt, "tier"));
  // A distribution that sums to 1 but omits tiers still fails the tier check.
  assert.throws(() => requireAllTiers({ Groundhog: 0.5, Peacock: 0.5 }));
});

test("live gateway constructor does not require Token Factory credentials", () => {
  const gateway = createLiveGateway(
    { ...LIVE_CONFIG, tokenFactoryBaseUrl: "", tokenFactoryApiKey: "" },
    { error() {} },
  );
  assert.equal(gateway.mode, "live");
});

test("live d3Flash maps the verified response", async () => {
  const gateway = createLiveGateway(LIVE_CONFIG, { error() {} });
  const restore = stubFetch(load("systemone-d3-response.json"));
  try {
    const result = await gateway.d3Flash({
      prompt: { text: "Name a creature that climbs trees.", bracket_rules: "animals only" },
      normalized_answer: "gibbon",
      candidates: [
        { canonical_id: "g_gibbon", canonical: "gibbon" },
        { canonical_id: "g_sloth", canonical: "sloth" },
      ],
    });
    assert.equal(result.relevant, true);
    assert.equal(result.candidate_id, "g_gibbon");
    assert.equal(result.choice, "g_gibbon");
    assert.ok(result.confidence > 0.9);
  } finally {
    restore();
  }
});

test("live clef reads validity from noul and the tier distribution", async () => {
  const gateway = createLiveGateway(LIVE_CONFIG, { error() {} });
  const restore = stubFetch(load("systemone-clef-response.json"));
  try {
    const result = await gateway.clef({
      prompt: { text: "Name a creature that climbs trees.", bracket_rules: "animals only", rules: [], tips: [] },
      exemplars: { Groundhog: ["a", "b", "c"] },
      canonical_id: "g_gibbon",
      normalized_answer: "gibbon",
    });
    assert.equal(result.valid, true);
    assert.equal(result.tier, "Squirrel");
    assert.equal(result.probabilities.Squirrel, 0.8483);
  } finally {
    restore();
  }
});

test("live clef surfaces a malformed response as an error (paused path)", async () => {
  const gateway = createLiveGateway(LIVE_CONFIG, { error() {} });
  const restore = stubFetch({ answers: { valid: { type: "noul" }, tier: { type: "choice" } } });
  try {
    await assert.rejects(() =>
      gateway.clef({
        prompt: { text: "p", bracket_rules: "b", rules: [], tips: [] },
        exemplars: { Groundhog: ["a", "b", "c"] },
        canonical_id: null,
        normalized_answer: "z",
      }),
    );
  } finally {
    restore();
  }
});
