// Helpers for Token Factory's System One decision endpoint. d3-flash and Clef
// are decision models: a request carries a `state` text plus typed questions,
// and the response is a probability per answer -- never generated text.
//
// Wire shape confirmed live against Token Factory:
//   questions: { [id]: { type: "noul", instructions } |
//                     { type: "choice", instructions, criteria: { [option]: guidance|null } } }
//   answers:   { [id]: { type: "noul", noul: number, probabilities?: { yes, no } } |
//                       { type: "choice", choice: string, probabilities: { [option]: number } } }

import { TIERS, REFERENCE_TIERS } from "../tiers.js";

export function estimateTokens(text) {
  // Cheap, deterministic upper-ish estimate: ~4 characters per token.
  return Math.ceil(String(text).length / 4);
}

// Build Clef's state. The prompt rules and the answer line are never trimmed.
// Under the token budget, the reference dataset degrades first (per band
// 10 -> 6 -> 3 -> omitted), then exemplars (3 -> 2 -> 1 -> 0). Clef must see
// the answer it is judging -- without the answer line validity and tier
// collapse to per-prompt constants. With no references the state is identical
// to the pre-reference builder.
export function buildClefState({
  prompt,
  exemplars,
  references,
  tokenLimit,
  log,
  normalizedAnswer,
  canonical,
  canonicalId,
}) {
  const rulesBlock = [
    `Prompt: ${prompt.text}`,
    `Bracket rules: ${prompt.bracket_rules}`,
    `Rules: ${(prompt.rules || []).join(" ")}`,
    `Tips: ${(prompt.tips || []).join(" ")}`,
  ].join("\n");

  const asAnswered = normalizedAnswer == null ? "" : String(normalizedAnswer);
  const answerLine =
    canonical && canonicalId
      ? `Answer: ${canonical} (canonical_id: ${canonicalId}; as answered: ${asAnswered})`
      : `Answer: ${asAnswered}`;

  const tiers = Object.keys(exemplars || {});
  const hasReferences = references && typeof references === "object" && !Array.isArray(references);

  const buildState = (refKeep, exKeep) => {
    let state = `${rulesBlock}\n${answerLine}`;
    if (exKeep > 0) {
      const exemplarBlock = tiers
        .map((tier) => `${tier}: ${(exemplars[tier] || []).slice(0, exKeep).join(", ")}`)
        .join("\n");
      state += `\n\nTier exemplars:\n${exemplarBlock}`;
    }
    if (hasReferences && refKeep > 0) {
      const referenceBlock = REFERENCE_TIERS
        .map((tier) => `${tier}: ${(references[tier] || []).slice(0, refKeep).join(", ")}`)
        .join("\n");
      state += `\n\nReference answers by tier (calibration only):\n${referenceBlock}`;
    }
    return state;
  };

  // References degrade first, all the way out, before exemplars drop below 3.
  const levels = hasReferences
    ? [[10, 3], [6, 3], [3, 3], [0, 3], [0, 2], [0, 1], [0, 0]]
    : [[0, 3], [0, 2], [0, 1], [0, 0]];

  for (let i = 0; i < levels.length; i += 1) {
    const [refKeep, exKeep] = levels[i];
    const state = buildState(refKeep, exKeep);
    const tokens = estimateTokens(state);
    if (tokens <= tokenLimit || i === levels.length - 1) {
      if (log) {
        log({
          stage: "clef",
          state_tokens: tokens,
          exemplars_per_tier: exKeep,
          references_per_tier: refKeep,
          token_limit: tokenLimit,
        });
      }
      return {
        state,
        exemplars_per_tier: exKeep,
        references_per_tier: refKeep,
        state_tokens: tokens,
      };
    }
  }
  // Unreachable, but keeps the contract explicit.
  const fallback = `${rulesBlock}\n${answerLine}`;
  return {
    state: fallback,
    exemplars_per_tier: 0,
    references_per_tier: 0,
    state_tokens: estimateTokens(fallback),
  };
}

export function buildD3State({ prompt, normalizedAnswer, candidates }) {
  const candidateLines = candidates
    .map((c, i) => `${i + 1}. ${c.canonical_id} = ${c.canonical}`)
    .join("\n");
  return [
    `Prompt: ${prompt.text}`,
    `Bracket rules: ${prompt.bracket_rules}`,
    `Answer: ${normalizedAnswer}`,
    `Candidates:\n${candidateLines}`,
  ].join("\n");
}

// Questions are an object keyed by question ID. Choice options are a `criteria`
// map of option name -> guidance text or null.
export function d3Questions(candidates) {
  const criteria = {};
  for (const candidate of candidates) {
    criteria[candidate.canonical_id] = candidate.canonical;
  }
  criteria.none_of_these = null;
  return {
    relevant: {
      type: "noul",
      instructions: "Is the answer a specific real thing that could satisfy the prompt?",
    },
    choice: {
      type: "choice",
      instructions: "Which candidate does the answer refer to, or none_of_these?",
      criteria,
    },
  };
}

export function clefQuestions() {
  const criteria = {};
  for (const tier of TIERS) criteria[tier] = null;
  return {
    valid: {
      type: "noul",
      instructions: "Is the answer valid under the prompt's bracket rules?",
    },
    tier: {
      type: "choice",
      instructions: "Which tier does the answer belong to?",
      criteria,
    },
  };
}

function answerEntry(response, questionId) {
  if (!response || typeof response !== "object" || !response.answers || typeof response.answers !== "object") {
    throw new Error("system one response is missing the answers object");
  }
  const entry = response.answers[questionId];
  if (!entry || typeof entry !== "object") {
    throw new Error(`system one response is missing answer "${questionId}"`);
  }
  return entry;
}

// Strict noul extraction: read `entry.noul`, falling back to
// `entry.probabilities.yes`. Anything else throws so the pipeline pauses rather
// than defaulting a verdict.
export function extractNoul(response, questionId) {
  const entry = answerEntry(response, questionId);
  const value =
    typeof entry.noul === "number"
      ? entry.noul
      : entry.probabilities && typeof entry.probabilities.yes === "number"
        ? entry.probabilities.yes
        : undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`system one noul "${questionId}" has no valid probability`);
  }
  return value;
}

// Strict choice extraction: read `entry.probabilities`, require a non-empty map
// of probabilities in [0, 1] that sums to ~1. Anything else throws.
export function extractChoice(response, questionId) {
  const entry = answerEntry(response, questionId);
  const probabilities = entry.probabilities;
  if (!probabilities || typeof probabilities !== "object" || Array.isArray(probabilities)) {
    throw new Error(`system one choice "${questionId}" is missing a probabilities map`);
  }
  const out = {};
  let sum = 0;
  for (const [option, value] of Object.entries(probabilities)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`system one choice "${questionId}" has an invalid probability for "${option}"`);
    }
    out[option] = value;
    sum += value;
  }
  if (Object.keys(out).length === 0) {
    throw new Error(`system one choice "${questionId}" has an empty probabilities map`);
  }
  if (sum < 0.99 || sum > 1.01) {
    throw new Error(`system one choice "${questionId}" probabilities sum to ${sum.toFixed(4)}, not ~1`);
  }
  return out;
}

// Clef's tier distribution must name all six tiers explicitly.
export function requireAllTiers(probabilities) {
  for (const tier of TIERS) {
    if (typeof probabilities[tier] !== "number") {
      throw new Error(`system one tier distribution is missing "${tier}"`);
    }
  }
  return probabilities;
}

export function argmax(map, fallback = null) {
  let bestKey = fallback;
  let bestVal = -Infinity;
  for (const [k, v] of Object.entries(map || {})) {
    if (typeof v === "number" && v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  return { key: bestKey, value: bestVal === -Infinity ? 0 : bestVal };
}
