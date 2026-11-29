import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { validatePack, validatePrompt, PACK_SCHEMA_SPEC, PACK_EXAMPLE_PROMPT } from "./pack.js";

// Default themes, one per question_index. The generator is asked for a single
// prompt object per call (see L8), so each call carries its own theme.
export const DEFAULT_THEMES = [
  "creatures that climb trees",
  "plants or fungi that live on or in trees",
  "trees you could climb",
  "animals you would be surprised to see up a tree",
  "fruits you could pick from a tree",
  "animals that use trees to escape predators",
  "living things you would find in a rainforest canopy",
];

// Build the generator/verifier prompts. Both embed the same structural spec
// exported by the pack module, so prompt and validator cannot drift.
export function buildPackgenPrompts() {
  const example = JSON.stringify(PACK_EXAMPLE_PROMPT, null, 2);

  const generatorSystemPrompt = [
    "You generate ONE Chamellion prompt object at a time. Reply with strict JSON only, no prose, no markdown fences.",
    "Each prompt object must have: text, bracket_rules, rules, tips, a ladder covering all six tiers with canonical, canonical_id, aliases and a one-line trivia per entry, exemplars with exactly three ladder answers per tier, and one_in_a_chamellion referencing one of that prompt's ladder entries with a rationale.",
    "The ladder MUST contain at least 3 entries in EVERY tier (18 or more entries total).",
    "After writing the ladder, choose the exemplars by copying canonical names from the ladder you just wrote: exactly 3 per tier, each copied from that tier's ladder entries. Never put a name in exemplars that is not in the ladder.",
    "Also emit reference_answers: an object with exactly the five non-crown tiers (Groundhog, Peacock, Squirrel, Sloth, Tarsier). Each value is an array of 10 canonical names in descending familiarity order (10 is the target). Names may be off-ladder, but a name must not sit in a different tier than the ladder entry it matches, and no name may appear in two bands.",
    "Output must be valid JSON. Inside string values (trivia, rationale, tips), do not use double-quote characters — use single quotes instead. No trailing commas. No comments.",
    "PACK SCHEMA:",
    PACK_SCHEMA_SPEC,
    "EXAMPLE PROMPT OBJECT (one prompt; the pack has seven of these):",
    example,
  ].join("\n\n");

  const verifierSystemPrompt = [
    "You verify a Chamellion pack. Report schema violations as specific, itemized errors, one per violation, naming the exact path (for example prompts[2].ladder). Reply with strict JSON {ok: boolean, errors: string[], notes: string[]}.",
    "Check reference_answers when present: exactly the five non-crown bands, 4 to 10 names each (10 is the target), no name in two bands, and no name contradicting the ladder's tier for any shared name.",
    "PACK SCHEMA:",
    PACK_SCHEMA_SPEC,
  ].join("\n\n");

  return { generatorSystemPrompt, verifierSystemPrompt, buildPromptUserPrompt };
}

// The per-call user prompt: one prompt object for a given question_index/theme.
export function buildPromptUserPrompt(questionIndex, theme) {
  return [
    `Generate ONE prompt object for question_index ${questionIndex} of 7.`,
    `Theme: ${theme}.`,
    "Every ladder entry must be a living organism or a part of one (fruit, leaf, flower).",
    "The ladder MUST contain at least 3 entries in EVERY tier (18 or more entries total).",
    "After writing the ladder, choose the exemplars by copying canonical names from the ladder you just wrote: exactly 3 per tier, each copied from that tier's ladder entries. Never put a name in exemplars that is not in the ladder.",
    "Also emit reference_answers: an object with exactly the five non-crown tiers (Groundhog, Peacock, Squirrel, Sloth, Tarsier), each an array of 10 canonical names in descending familiarity order (10 is the target). Names may be off-ladder; a name must not contradict the ladder's tier for any shared name, and no name may appear in two bands.",
    "Output must be valid JSON. Inside string values (trivia, rationale, tips), do not use double-quote characters — use single quotes instead. No trailing commas. No comments.",
    "Return only that single prompt JSON object.",
  ].join(" ");
}

// Generate one prompt object per question_index (retrying a failed prompt on
// its own), assemble the pack client-side, then verify the assembled pack.
// Returns the pack and validation result so callers and tests can inspect it.
//
// `onStage` is an optional progress hook so long live runs can report which
// stage they are in (and which stage died if one aborts). Defaults to a no-op.
export async function runPackgen({
  config,
  gateway,
  out,
  packId,
  write = true,
  onStage = () => {},
  themes = DEFAULT_THEMES,
  maxAttempts = 2,
}) {
  const prompts = buildPackgenPrompts();

  const assembled = [];
  for (let questionIndex = 0; questionIndex < 7; questionIndex += 1) {
    const theme = themes[questionIndex] || DEFAULT_THEMES[questionIndex] || `tree-climbing theme ${questionIndex}`;
    onStage(`generation q${questionIndex} started`);

    let promptObject = null;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const candidate = await gateway.generatePrompt({
          pack_id: packId,
          question_index: questionIndex,
          theme,
          system_prompt: prompts.generatorSystemPrompt,
          user_prompt: prompts.buildPromptUserPrompt(questionIndex, theme),
          schema_version: config.schemaVersion,
          prompt_version: config.promptVersion,
          generator_prompt_version: config.generatorPromptVersion,
        });
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
          throw new Error("generator did not return a JSON object");
        }
        // Stamp the index and a fallback id so a single prompt can be validated
        // on its own; the generator's own prompt_id is kept when present.
        candidate.question_index = questionIndex;
        if (typeof candidate.prompt_id !== "string" || !candidate.prompt_id.trim()) {
          candidate.prompt_id = `q${questionIndex}`;
        }
        const check = validatePrompt(candidate, `prompts[${questionIndex}]`);
        if (!check.ok) {
          const detail = check.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
          throw new Error(`prompt q${questionIndex} failed validation: ${detail}`);
        }
        promptObject = candidate;
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          onStage(`generation q${questionIndex} retry after: ${err.message}`);
        }
      }
    }
    if (!promptObject) {
      onStage(`generation q${questionIndex} failed`);
      throw lastError;
    }
    onStage(`generation q${questionIndex} finished`);
    assembled.push(promptObject);
  }

  // Assemble the pack. --pack-id is authoritative; status starts as draft and
  // is set to the final value only after verification.
  const generated = {
    pack_id: packId,
    schema_version: config.schemaVersion,
    prompt_version: config.promptVersion,
    generator: {
      model: config.generatorModel,
      prompt_version: config.generatorPromptVersion,
      thinking: config.generatorThinking,
    },
    verifier: {
      model: config.verifierModel,
      prompt_version: config.verifierPromptVersion,
    },
    status: "draft",
    created_at: new Date().toISOString(),
    prompts: assembled.sort((a, b) => a.question_index - b.question_index),
  };

  onStage("verification started");
  const verification = await gateway.verifyPack({
    pack: generated,
    system_prompt: prompts.verifierSystemPrompt,
    user_prompt: JSON.stringify(generated),
  });
  onStage("verification finished");
  generated.status = verification.ok ? "verified" : "rejected";

  const validation = validatePack(generated);
  if (validation.ok && write) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(generated, null, 2)}\n`);
  }

  return { pack: generated, verification, validation, prompts, out };
}
