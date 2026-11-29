import { TIERS, REFERENCE_TIERS, isTier } from "./tiers.js";
import { normalize } from "./normalize.js";

const STATUSES = new Set(["verified", "draft", "rejected"]);

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isStringArray(v, { min = 0 } = {}) {
  return Array.isArray(v) && v.length >= min && v.every(isNonEmptyString);
}

function validatePromptLadder(prompt, base, push) {
  const tierCounts = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const exactOwners = new Map();
  if (!Array.isArray(prompt.ladder) || prompt.ladder.length === 0) {
    push(`${base}.ladder`, "ladder must be a non-empty array");
    return;
  }
  const seen = new Set();
  prompt.ladder.forEach((entry, j) => {
    const path = `${base}.ladder[${j}]`;
    if (!entry || typeof entry !== "object") {
      push(path, "ladder entry must be an object");
      return;
    }
    if (!isNonEmptyString(entry.canonical_id)) push(`${path}.canonical_id`, "canonical_id is required");
    else if (seen.has(entry.canonical_id)) push(`${path}.canonical_id`, "duplicate canonical_id within prompt");
    else seen.add(entry.canonical_id);
    if (!isNonEmptyString(entry.canonical)) push(`${path}.canonical`, "canonical is required");
    if (!isTier(entry.tier)) push(`${path}.tier`, `tier must be one of ${TIERS.join(", ")}`);
    else tierCounts[entry.tier] += 1;
    if (!isStringArray(entry.aliases, { min: 1 })) {
      push(`${path}.aliases`, "aliases must be a non-empty string array");
    }
    if (!isNonEmptyString(entry.trivia)) push(`${path}.trivia`, "trivia is required");

    // Within a prompt, an exact string must belong to exactly one entity, so an
    // exact match can never cross-map. Across prompts the same string may map to
    // different canonicals (the caches are now prompt-keyed).
    const forms = [entry.canonical, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
    for (const form of forms) {
      if (!isNonEmptyString(form)) continue;
      const norm = normalize(form);
      if (!norm) continue;
      const owner = exactOwners.get(norm);
      if (owner && owner !== entry.canonical_id) {
        push(`${path}.aliases`, `normalized string "${norm}" already belongs to ${owner} in this prompt`);
      } else {
        exactOwners.set(norm, entry.canonical_id);
      }
    }
  });
  for (const tier of TIERS) {
    if (tierCounts[tier] < 3) {
      push(
        `${base}.ladder`,
        `ladder must have at least 3 entries in tier ${tier} (got ${tierCounts[tier]})`,
      );
    }
  }
}

function validatePromptExemplars(prompt, base, push) {
  if (!prompt.exemplars || typeof prompt.exemplars !== "object") {
    push(`${base}.exemplars`, "exemplars object with three per tier is required");
    return;
  }
  // Exemplars must be copied from the prompt's own ladder: an exemplar is only
  // valid if it is the canonical of a ladder entry of the same tier. This is
  // deterministic, so it is enforced here rather than left to the verifier.
  const ladderByTier = new Map(TIERS.map((t) => [t, new Set()]));
  if (Array.isArray(prompt.ladder)) {
    for (const entry of prompt.ladder) {
      if (entry && isTier(entry.tier) && isNonEmptyString(entry.canonical)) {
        ladderByTier.get(entry.tier).add(normalize(entry.canonical));
      }
    }
  }
  for (const tier of TIERS) {
    const list = prompt.exemplars[tier];
    if (!Array.isArray(list) || list.length !== 3 || !list.every(isNonEmptyString)) {
      push(`${base}.exemplars.${tier}`, "exactly three non-empty exemplars are required");
      continue;
    }
    const allowed = ladderByTier.get(tier);
    list.forEach((exemplar, k) => {
      if (!allowed.has(normalize(exemplar))) {
        push(
          `${base}.exemplars.${tier}[${k}]`,
          `exemplar "${exemplar}" is not the canonical of a ladder entry of tier ${tier} in this prompt`,
        );
      }
    });
  }
}

function validatePromptPick(prompt, base, push) {
  const pick = prompt.one_in_a_chamellion;
  if (!pick || typeof pick !== "object") {
    push(`${base}.one_in_a_chamellion`, "one_in_a_chamellion pick is required");
    return;
  }
  if (!isNonEmptyString(pick.canonical_id)) push(`${base}.one_in_a_chamellion.canonical_id`, "canonical_id is required");
  if (!isNonEmptyString(pick.canonical)) push(`${base}.one_in_a_chamellion.canonical`, "canonical is required");
  if (!isNonEmptyString(pick.rationale)) push(`${base}.one_in_a_chamellion.rationale`, "rationale is required");
  if (isNonEmptyString(pick.canonical_id) && Array.isArray(prompt.ladder)) {
    const entry = prompt.ladder.find((e) => e && e.canonical_id === pick.canonical_id);
    if (!entry) {
      push(`${base}.one_in_a_chamellion.canonical_id`, "pick must reference a ladder entry in this prompt");
    } else if (entry.tier !== "One in a Chamellion") {
      push(`${base}.one_in_a_chamellion.canonical_id`, "pick must reference a One in a Chamellion ladder entry");
    }
  }
}

// Optional per-prompt reference dataset: canonical names banded by tier, used
// to calibrate Clef and to seed instant verdicts. Absent is valid (old packs).
function validatePromptReferences(prompt, base, push) {
  const refs = prompt.reference_answers;
  if (refs === undefined) return;
  const path = `${base}.reference_answers`;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) {
    push(path, "reference_answers must be an object keyed by the five non-crown tiers");
    return;
  }
  const expected = new Set(REFERENCE_TIERS);
  for (const key of Object.keys(refs)) {
    if (!expected.has(key)) {
      push(`${path}.${key}`, `unexpected reference band "${key}" (allowed: ${REFERENCE_TIERS.join(", ")})`);
    }
  }
  for (const tier of REFERENCE_TIERS) {
    if (!Object.hasOwn(refs, tier)) {
      push(`${path}.${tier}`, `missing reference band ${tier}`);
    }
  }

  // Ladder normalized forms -> tier, so a reference may not cross into another
  // tier's band. Same-tier overlap with a ladder canonical is expected.
  const ladderTier = new Map();
  if (Array.isArray(prompt.ladder)) {
    for (const entry of prompt.ladder) {
      if (!entry || !isTier(entry.tier)) continue;
      const forms = [entry.canonical, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
      for (const form of forms) {
        if (!isNonEmptyString(form)) continue;
        const norm = normalize(form);
        if (norm) ladderTier.set(norm, entry.tier);
      }
    }
  }

  const refOwner = new Map();
  for (const tier of REFERENCE_TIERS) {
    const list = refs[tier];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length < 4 || list.length > 10 || !list.every(isNonEmptyString)) {
      push(`${path}.${tier}`, "reference band must be an array of 4 to 10 non-empty strings");
      continue;
    }
    list.forEach((name, k) => {
      const norm = normalize(name);
      if (!norm) return;
      const ladderBand = ladderTier.get(norm);
      if (ladderBand && ladderBand !== tier) {
        push(
          `${path}.${tier}[${k}]`,
          `reference "${name}" collides with a ladder entry of tier ${ladderBand}`,
        );
      }
      const owner = refOwner.get(norm);
      if (owner && owner !== tier) {
        push(`${path}.${tier}[${k}]`, `reference "${name}" already appears in the ${owner} band`);
      } else {
        refOwner.set(norm, tier);
      }
    });
  }
}

// Per-prompt structural checks. Used both by validatePack (with pack-level
// uniqueness handled separately) and by the packgen flow, which validates each
// generated prompt on its own before assembling the pack.
function checkPrompt(prompt, base, push) {
  if (!prompt || typeof prompt !== "object" || Array.isArray(prompt)) {
    push(base, "prompt must be an object");
    return;
  }
  if (!isNonEmptyString(prompt.prompt_id)) push(`${base}.prompt_id`, "prompt_id is required");
  if (!Number.isInteger(prompt.question_index) || prompt.question_index < 0 || prompt.question_index > 6) {
    push(`${base}.question_index`, "question_index must be an integer 0..6");
  }
  if (!isNonEmptyString(prompt.text)) push(`${base}.text`, "prompt text is required");
  if (!isStringArray(prompt.rules, { min: 1 })) push(`${base}.rules`, "rules must be a non-empty string array");
  if (!isStringArray(prompt.tips)) push(`${base}.tips`, "tips must be a string array");
  if (!isNonEmptyString(prompt.bracket_rules)) push(`${base}.bracket_rules`, "bracket_rules is required");

  validatePromptLadder(prompt, base, push);
  validatePromptExemplars(prompt, base, push);
  validatePromptPick(prompt, base, push);
  validatePromptReferences(prompt, base, push);
}

// Validate a single prompt object in isolation. Returns itemized errors.
export function validatePrompt(prompt, base = "prompt") {
  const errors = [];
  checkPrompt(prompt, base, (path, message) => errors.push({ path, message }));
  return { ok: errors.length === 0, errors };
}

// Validate a pack JSON against the pack schema. A tier is a property of
// (prompt, answer), so ladder, exemplars and the crown pick live per prompt.
// Returns itemized errors; an empty list means structurally valid.
export function validatePack(pack) {
  const errors = [];
  const push = (path, message) => errors.push({ path, message });

  if (!pack || typeof pack !== "object" || Array.isArray(pack)) {
    return { ok: false, errors: [{ path: "", message: "pack must be a JSON object" }] };
  }

  if (!isNonEmptyString(pack.pack_id)) push("pack_id", "pack_id must be a non-empty string");
  if (!isNonEmptyString(pack.schema_version)) push("schema_version", "schema_version is required");
  if (!isNonEmptyString(pack.prompt_version)) push("prompt_version", "prompt_version is required");

  for (const key of ["generator", "verifier"]) {
    const stamp = pack[key];
    if (!stamp || typeof stamp !== "object") {
      push(key, `${key} version stamps are required`);
      continue;
    }
    if (!isNonEmptyString(stamp.model)) push(`${key}.model`, `${key}.model is required`);
    if (!isNonEmptyString(stamp.prompt_version)) {
      push(`${key}.prompt_version`, `${key}.prompt_version is required`);
    }
  }

  if (!STATUSES.has(pack.status)) {
    push("status", `status must be one of ${[...STATUSES].join(", ")}`);
  }

  if (!Array.isArray(pack.prompts)) {
    push("prompts", "prompts must be an array of seven prompt objects");
  } else {
    if (pack.prompts.length !== 7) {
      push("prompts", `expected exactly 7 prompts, got ${pack.prompts.length}`);
    }
    const seenIds = new Set();
    const seenIdx = new Set();
    pack.prompts.forEach((prompt, i) => {
      const base = `prompts[${i}]`;
      checkPrompt(prompt, base, push);
      if (!prompt || typeof prompt !== "object" || Array.isArray(prompt)) return;
      if (isNonEmptyString(prompt.prompt_id)) {
        if (seenIds.has(prompt.prompt_id)) push(`${base}.prompt_id`, "duplicate prompt_id");
        else seenIds.add(prompt.prompt_id);
      }
      if (Number.isInteger(prompt.question_index) && prompt.question_index >= 0 && prompt.question_index <= 6) {
        if (seenIdx.has(prompt.question_index)) push(`${base}.question_index`, "duplicate question_index");
        else seenIdx.add(prompt.question_index);
      }
    });
    for (let i = 0; i < 7; i += 1) {
      if (!seenIdx.has(i)) push("prompts", `missing prompt for question_index ${i}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function packStamps(pack) {
  return {
    schema_version: pack.schema_version,
    prompt_version: pack.prompt_version,
    generator_model: pack.generator.model,
    generator_prompt_version: pack.generator.prompt_version,
    verifier_model: pack.verifier.model,
    verifier_prompt_version: pack.verifier.prompt_version,
    status: pack.status,
  };
}

export function exemplarsForPrompt(pack, prompt) {
  return prompt && prompt.exemplars ? prompt.exemplars : {};
}

export function referencesForPrompt(pack, prompt) {
  return prompt && prompt.reference_answers ? prompt.reference_answers : null;
}

// Compact structural spec used by the offline packgen prompts. Kept next to the
// validator so the two cannot drift.
export const PACK_SCHEMA_SPEC = `Chamellion pack JSON.

Top level:
- pack_id: string
- schema_version: string
- prompt_version: string
- generator: { model: string, prompt_version: string }
- verifier: { model: string, prompt_version: string }
- status: "verified" | "draft" | "rejected"
- prompts: array of EXACTLY 7 prompt objects, with question_index 0..6 each appearing exactly once

Each prompt object:
- prompt_id: string (unique across the pack)
- question_index: integer 0..6
- text: string (the question shown to the player)
- rules: non-empty array of strings
- tips: array of strings
- bracket_rules: string
- exemplars: object with exactly these six keys: ${TIERS.join(", ")}; each value is an array of EXACTLY 3 strings, and each string MUST be the canonical of a ladder entry of that same tier in this prompt
- ladder: array with AT LEAST 3 entries in EVERY tier (18 or more entries total); each entry is:
    - canonical_id: string, unique within this prompt
    - canonical: string
    - tier: one of ${TIERS.join(", ")}
    - aliases: non-empty array of strings
    - trivia: one-line string
- one_in_a_chamellion: { canonical_id: string referencing a ladder entry of THIS prompt whose tier is "One in a Chamellion", canonical: string, rationale: string }
- reference_answers (optional but expected for new packs): object with exactly the five non-crown tier keys ${REFERENCE_TIERS.join(", ")}; each value is an array of 4 to 10 canonical names in descending familiarity order (10 is the target). Names may be off-ladder, but a name must not sit in a different tier than the ladder entry it matches, and no name may appear in two bands.

Rules: within one prompt, no normalized canonical or alias string may belong to two different entries.`;

// One complete, validator-shaped prompt object to anchor the generator.
export const PACK_EXAMPLE_PROMPT = {
  prompt_id: "q0-example",
  question_index: 0,
  text: "Name a creature that climbs trees.",
  rules: ["One specific creature per answer."],
  tips: ["Think beyond monkeys."],
  bracket_rules: "The answer must be a living organism or a part of one.",
  exemplars: {
    Groundhog: ["cat", "bird", "squirrel"],
    Peacock: ["monkey", "raccoon", "opossum"],
    Squirrel: ["gibbon", "sloth", "lemur"],
    Sloth: ["tarsier", "spider monkey", "margay"],
    Tarsier: ["clouded leopard", "kinkajou", "fossa"],
    "One in a Chamellion": ["binturong", "aye-aye", "loris"],
  },
  ladder: [
    { canonical_id: "ex_cat", canonical: "cat", tier: "Groundhog", aliases: ["cats"], trivia: "Cats climb trees." },
    { canonical_id: "ex_bird", canonical: "bird", tier: "Groundhog", aliases: ["birds"], trivia: "Birds perch and nest in trees." },
    { canonical_id: "ex_squirrel", canonical: "squirrel", tier: "Groundhog", aliases: ["squirrels"], trivia: "Squirrels scamper up trunks." },
    { canonical_id: "ex_monkey", canonical: "monkey", tier: "Peacock", aliases: ["monkeys"], trivia: "Monkeys live in trees." },
    { canonical_id: "ex_raccoon", canonical: "raccoon", tier: "Peacock", aliases: ["raccoons"], trivia: "Raccoons climb to raid nests." },
    { canonical_id: "ex_opossum", canonical: "opossum", tier: "Peacock", aliases: ["opossums"], trivia: "Opossums hang by their tails." },
    { canonical_id: "ex_gibbon", canonical: "gibbon", tier: "Squirrel", aliases: ["gibbons"], trivia: "Gibbons swing through trees." },
    { canonical_id: "ex_sloth", canonical: "sloth", tier: "Squirrel", aliases: ["sloths"], trivia: "Sloths hang beneath branches." },
    { canonical_id: "ex_lemur", canonical: "lemur", tier: "Squirrel", aliases: ["lemurs"], trivia: "Lemurs leap between trees." },
    { canonical_id: "ex_tarsier", canonical: "tarsier", tier: "Sloth", aliases: ["tarsiers"], trivia: "Tarsiers have huge eyes." },
    { canonical_id: "ex_spider_monkey", canonical: "spider monkey", tier: "Sloth", aliases: ["spider monkeys"], trivia: "Spider monkeys hang by prehensile tails." },
    { canonical_id: "ex_margay", canonical: "margay", tier: "Tarsier", aliases: ["margays"], trivia: "Margays hang from branches." },
    { canonical_id: "ex_clouded_leopard", canonical: "clouded leopard", tier: "Tarsier", aliases: ["clouded leopards"], trivia: "Clouded leopards climb down head-first." },
    { canonical_id: "ex_kinkajou", canonical: "kinkajou", tier: "Tarsier", aliases: ["kinkajous"], trivia: "Kinkajous are canopy specialists." },
    { canonical_id: "ex_fossa", canonical: "fossa", tier: "Tarsier", aliases: ["fossas"], trivia: "The fossa hunts in the trees." },
    { canonical_id: "ex_binturong", canonical: "binturong", tier: "One in a Chamellion", aliases: ["binturongs"], trivia: "Binturongs smell like popcorn." },
    { canonical_id: "ex_aye_aye", canonical: "aye-aye", tier: "One in a Chamellion", aliases: ["aye-ayes"], trivia: "The aye-aye taps branches for grubs." },
    { canonical_id: "ex_loris", canonical: "loris", tier: "One in a Chamellion", aliases: ["lorises"], trivia: "Slow lorises creep along branches." },
  ],
  one_in_a_chamellion: {
    canonical_id: "ex_binturong",
    canonical: "binturong",
    rationale: "Rare but real tree-dwelling mammal.",
  },
  reference_answers: {
    Groundhog: ["dog", "horse", "cow", "pig", "chicken", "duck", "goat", "sheep", "rabbit", "mouse"],
    Peacock: ["parrot", "owl", "crow", "raven", "magpie", "woodpecker", "kingfisher", "hummingbird", "toucan", "rooster"],
    Squirrel: ["chipmunk", "marten", "weasel", "ferret", "mongoose", "civet", "genet", "linsang", "ocelot", "jaguarundi"],
    Sloth: ["tamandua", "anteater", "pangolin", "armadillo", "porcupine", "hedgehog", "beaver", "otter", "badger", "skunk"],
    Tarsier: ["slow loris", "potto", "galago", "indri", "sifaka", "macaque", "colobus", "langur", "marmoset", "tamarin"],
  },
};
