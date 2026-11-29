import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TIERS } from "../tiers.js";

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

const ZERO_PROBS = Object.fromEntries(TIERS.map((t) => [t, 0]));

// Deterministic verdict derived from the prompt's own ladder tier.
function derivedJudgment(tier) {
  const probabilities = {};
  for (const t of TIERS) probabilities[t] = t === tier ? 0.85 : 0.03;
  return { valid: true, tier, probabilities };
}

// Deterministic, fixture-driven gateway. Performs ZERO network I/O.
export function createMockGateway(config) {
  const dir = join(config.fixturesDir, "models");
  const d3Fixtures = readJson(join(dir, "d3.json"), {});
  const clefFixtures = readJson(join(dir, "clef.json"), {});
  const minicpmFixtures = readJson(join(dir, "minicpm.json"), {});
  const verifierFixtures = readJson(join(dir, "verifier.json"), {});

  const counts = { d3_flash: 0, clef: 0, minicpm: 0, generator: 0, verifier: 0 };
  const log = [];

  function d3Flash(req) {
    counts.d3_flash += 1;
    const norm = req.normalized_answer;
    const qi = req.prompt ? req.prompt.question_index : undefined;
    const qualified = qi !== undefined ? `${qi}:${norm}` : null;
    const fixture = qualified && Object.hasOwn(d3Fixtures, qualified)
      ? d3Fixtures[qualified]
      : Object.hasOwn(d3Fixtures, norm)
        ? d3Fixtures[norm]
        : null;
    if (fixture) {
      const out = { ...fixture };
      // A fixture that names a candidate not on this prompt's ballot is treated
      // as none_of_these rather than resolving to a foreign entity.
      const ids = new Set((req.candidates || []).map((c) => c.canonical_id));
      if (out.candidate_id && !ids.has(out.candidate_id)) {
        out.candidate_id = null;
        out.choice = "none_of_these";
      }
      return out;
    }
    // Deterministic fallback: an exact candidate string resolves to itself;
    // anything else is treated as not relevant. Fuzzy never adjudicates.
    const exact = (req.candidates || []).find((c) => c.exact);
    if (exact) {
      return {
        relevant: true,
        candidate_id: exact.canonical_id,
        choice: exact.canonical_id,
        confidence: 0.99,
      };
    }
    return { relevant: false, candidate_id: null, choice: "none_of_these", confidence: 0.9 };
  }

  function miniCPM(req) {
    counts.minicpm += 1;
    const norm = req.normalized_answer;
    if (Object.hasOwn(minicpmFixtures, norm)) return { ...minicpmFixtures[norm] };
    return { canonical_id: null, confidence: 0.1 };
  }

  function clef(req) {
    counts.clef += 1;
    const key = req.canonical_id && Object.hasOwn(clefFixtures, req.canonical_id)
      ? req.canonical_id
      : req.normalized_answer && Object.hasOwn(clefFixtures, req.normalized_answer)
        ? req.normalized_answer
        : null;
    if (key) {
      const f = clefFixtures[key];
      return {
        valid: Boolean(f.valid),
        tier: f.tier ?? null,
        probabilities: { ...ZERO_PROBS, ...(f.probabilities || {}) },
      };
    }
    if (req.canonical_id && req.prompt && Array.isArray(req.prompt.ladder)) {
      const entry = req.prompt.ladder.find((e) => e.canonical_id === req.canonical_id);
      if (entry) return derivedJudgment(entry.tier);
    }
    return { valid: false, tier: null, probabilities: { ...ZERO_PROBS } };
  }

  // One prompt object per call, keyed by question_index (L8). The mock returns
  // the matching prompt from the bundled seed pack so the offline loop is
  // schema-valid.
  function generatePrompt(req) {
    counts.generator += 1;
    const seed = readJson(join(config.fixturesDir, "packs", "seed-pack.json"), null);
    if (!seed) throw new Error("mock generator fixture missing: fixtures/packs/seed-pack.json");
    const prompt = seed.prompts.find((p) => p.question_index === req.question_index);
    if (!prompt) {
      throw new Error(`mock generator has no prompt for question_index ${req.question_index}`);
    }
    return JSON.parse(JSON.stringify(prompt));
  }

  function verifyPack(req) {
    counts.verifier += 1;
    if (verifierFixtures && verifierFixtures.forceFail) {
      return { ok: false, errors: ["mock verifier forced failure"], notes: [] };
    }
    return { ok: true, errors: [], notes: ["mock verification passed"] };
  }

  return {
    mode: "mock",
    counts,
    log,
    d3Flash,
    miniCPM,
    clef,
    generatePrompt,
    verifyPack,
    snapshotCounts() {
      return { ...counts };
    },
    resetCounts() {
      for (const k of Object.keys(counts)) counts[k] = 0;
    },
  };
}
