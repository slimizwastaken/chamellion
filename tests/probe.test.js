import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config.js";
import { runProbes } from "../src/probe.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test("probe harness runs end to end in mock mode", async () => {
  const config = loadConfig({
    MODEL_MODE: "mock",
    FIXTURES_DIR: join(ROOT, "fixtures"),
    SEED_PACKS_DIR: join(ROOT, "fixtures", "packs"),
  });
  const result = await runProbes(config, join(ROOT, "fixtures", "probes", "starter.json"));
  assert.equal(result.mode, "mock");
  // Two zero-call repeats: the gibbon ladder answer and the spider unmatched
  // answer (the unmatched cache is probed before the gate).
  assert.equal(result.cacheHits, 2);
  assert.equal(result.totals.minicpm, 2);
  assert.match(result.text, /\[cache\]/);
  // The rescue trap is rejected without MiniCPM.
  const trap = result.rows.find((r) => r.raw === "binturongx");
  assert.match(trap.calls, /mini=0/);
  // Cross-entity: mangrove resolves to itself, never to mango.
  const mangrove = result.rows.find((r) => r.raw === "mangrove");
  assert.match(mangrove.canonical, /^mangrove/);
  assert.doesNotMatch(mangrove.canonical, /mango \(/);
  // F3: the repeated unmatched answer is served from the verdict cache.
  const spiders = result.rows.filter((r) => r.raw === "spider");
  assert.equal(spiders.length, 2);
  assert.match(spiders[1].canonical, /unmatched_cache/);
  assert.match(spiders[1].calls, /clef=0/);
});
