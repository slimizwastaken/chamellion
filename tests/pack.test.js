import test from "node:test";
import assert from "node:assert/strict";
import { validatePack } from "../src/pack.js";
import { seedPack } from "./helpers.js";

test("seed pack is schema-valid", () => {
  const result = validatePack(seedPack());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("missing prompt is itemized", () => {
  const pack = seedPack();
  pack.prompts.pop();
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.path === "prompts"));
  assert.ok(result.errors.some((e) => e.message.includes("missing prompt")));
});

test("duplicate alias across entities is rejected", () => {
  const pack = seedPack();
  const prompt = pack.prompts.find((p) => p.question_index === 2);
  const mangrove = prompt.ladder.find((e) => e.canonical_id === "q2_mangrove");
  mangrove.aliases.push("mango");
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.message.includes("already belongs to")));
});

test("missing per-prompt one-in-a-chamellion pick is rejected", () => {
  const pack = seedPack();
  delete pack.prompts[0].one_in_a_chamellion;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.path === "prompts[0].one_in_a_chamellion"));
});

test("missing tier coverage in a prompt is rejected", () => {
  const pack = seedPack();
  pack.prompts[0].ladder = pack.prompts[0].ladder.filter((e) => e.tier !== "Tarsier");
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.message.includes("at least 3 entries in tier Tarsier")));
});

test("a tier with fewer than three ladder entries is rejected", () => {
  const pack = seedPack();
  const prompt = pack.prompts[0];
  const groundhogs = prompt.ladder.filter((e) => e.tier === "Groundhog");
  // Drop one Groundhog entry so the tier has only two.
  prompt.ladder = prompt.ladder.filter((e) => e !== groundhogs[0]);
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) => e.path === "prompts[0].ladder" && e.message.includes("at least 3 entries in tier Groundhog"),
    ),
  );
});

test("an exemplar that is not a same-tier ladder canonical is rejected", () => {
  const pack = seedPack();
  pack.prompts[0].exemplars.Groundhog[0] = "not-in-the-ladder";
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) =>
        e.path === "prompts[0].exemplars.Groundhog[0]" &&
        e.message.includes("not the canonical of a ladder entry of tier Groundhog"),
    ),
  );
});

test("crown pick must reference its own prompt's ladder", () => {
  const pack = seedPack();
  pack.prompts[0].one_in_a_chamellion.canonical_id = "q2_wollemi_pine";
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.message.includes("in this prompt")));
});

function referenceDataset() {
  return {
    Groundhog: ["refgh1", "refgh2", "refgh3", "refgh4"],
    Peacock: ["refpk1", "refpk2", "refpk3", "refpk4"],
    Squirrel: ["refsq1", "refsq2", "refsq3", "refsq4"],
    Sloth: ["refsl1", "refsl2", "refsl3", "refsl4"],
    Tarsier: ["refta1", "refta2", "refta3", "refta4"],
  };
}

test("a well-formed reference dataset is accepted", () => {
  const pack = seedPack();
  pack.prompts[0].reference_answers = referenceDataset();
  const result = validatePack(pack);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("a prompt with no reference dataset is still valid", () => {
  const pack = seedPack();
  for (const prompt of pack.prompts) delete prompt.reference_answers;
  const result = validatePack(pack);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("a missing reference band is rejected", () => {
  const pack = seedPack();
  const refs = referenceDataset();
  delete refs.Tarsier;
  pack.prompts[0].reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.path === "prompts[0].reference_answers.Tarsier"));
});

test("a reference band with only three names is rejected", () => {
  const pack = seedPack();
  const refs = referenceDataset();
  refs.Groundhog = refs.Groundhog.slice(0, 3);
  pack.prompts[0].reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.path === "prompts[0].reference_answers.Groundhog"));
});

test("a reference band with eleven names is rejected", () => {
  const pack = seedPack();
  const refs = referenceDataset();
  refs.Peacock = [...refs.Peacock, "refpk5", "refpk6", "refpk7", "refpk8", "refpk9", "refpk10", "refpk11"];
  pack.prompts[0].reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.path === "prompts[0].reference_answers.Peacock"));
});

test("a reference colliding with a ladder entry of another tier is rejected", () => {
  const pack = seedPack();
  const prompt = pack.prompts[0];
  const groundhog = prompt.ladder.find((e) => e.tier === "Groundhog");
  const refs = referenceDataset();
  refs.Peacock[0] = groundhog.canonical;
  prompt.reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) =>
        e.path === "prompts[0].reference_answers.Peacock[0]" &&
        e.message.includes("collides with a ladder entry of tier Groundhog"),
    ),
  );
});

test("a reference name appearing in two bands is rejected", () => {
  const pack = seedPack();
  const refs = referenceDataset();
  refs.Peacock[0] = refs.Groundhog[0];
  pack.prompts[0].reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) => e.path === "prompts[0].reference_answers.Peacock[0]" && e.message.includes("already appears in the Groundhog band"),
    ),
  );
});

test("a reference overlapping a same-tier ladder canonical is accepted", () => {
  const pack = seedPack();
  const prompt = pack.prompts[0];
  const groundhog = prompt.ladder.find((e) => e.tier === "Groundhog");
  const refs = referenceDataset();
  refs.Groundhog[0] = groundhog.canonical;
  prompt.reference_answers = refs;
  const result = validatePack(pack);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});
