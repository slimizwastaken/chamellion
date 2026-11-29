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
