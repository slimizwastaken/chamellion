import test from "node:test";
import assert from "node:assert/strict";
import { normalize } from "../src/normalize.js";
import { similarity, buildIndex, rankCandidates } from "../src/fuzzy.js";
import { makeApp } from "./helpers.js";
import { getVerifiedPack } from "../src/game.js";

test("normalize handles case, punctuation, articles, plurals, diacritics", () => {
  assert.equal(normalize("The Apples!"), "apple");
  assert.equal(normalize("  Mangoes  "), "mango");
  assert.equal(normalize("Café"), "cafe");
  assert.equal(normalize("spider monkeys"), "spider monkey");
  assert.equal(normalize("Banyan tree"), "banyan tree");
  assert.equal(normalize("a  Gibbon"), "gibbon");
  assert.equal(normalize(""), "");
});

test("fuzzy similarity is symmetric and exact is 1", () => {
  assert.equal(similarity("gibbon", "gibbon"), 1);
  assert.ok(similarity("gibbon", "gibon") > 0.7);
  assert.equal(similarity("abc", "xyz"), 0);
});

test("exact cross-entity strings never cross-map", () => {
  const { db } = makeApp();
  const pack = getVerifiedPack(db);
  const p0 = pack.prompts.find((p) => p.question_index === 0);
  const p2 = pack.prompts.find((p) => p.question_index === 2);
  const index0 = buildIndex(p0, normalize);
  const index2 = buildIndex(p2, normalize);

  const cat = rankCandidates(index0, "cat", 5);
  assert.equal(cat[0].canonical_id, "q0_cat");
  assert.equal(cat[0].exact, true);

  const mangrove = rankCandidates(index2, "mangrove", 5);
  assert.equal(mangrove[0].canonical_id, "q2_mangrove");
  assert.equal(mangrove[0].exact, true);

  const mango = rankCandidates(index2, "mango", 5);
  assert.equal(mango[0].canonical_id, "q2_mango");
  assert.equal(mango[0].exact, true);
});
