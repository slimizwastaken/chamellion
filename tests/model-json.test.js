import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseModelJson, createLiveGateway } from "../src/gateway/live.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const load = (name) => JSON.parse(readFileSync(join(ROOT, "fixtures", "models", name), "utf8"));

const LIVE_CONFIG = {
  tokenFactoryBaseUrl: "https://example.invalid/radeon/api",
  tokenFactoryApiKey: "test-key",
  d3Model: "d3-flash",
  clefModel: "Clef",
  miniCpmModel: "MiniCPM-V-4.7-35B-A3B",
  omniRouteBaseUrl: "https://router.invalid",
  omniRouteApiKey: "router-key",
  generatorModel: "glm-5.3",
  generatorThinking: "low",
  verifierModel: "deepseek-v4.1-flash",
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

test("parseModelJson accepts plain JSON", () => {
  assert.deepEqual(parseModelJson('{"a":1}'), { a: 1 });
});

test("parseModelJson strips ```json and bare ``` fences", () => {
  assert.deepEqual(parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseModelJson('```\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseModelJson('  ```json\n{"a":1}\n```  '), { a: 1 });
});

test("parseModelJson falls back to the outermost object span", () => {
  assert.deepEqual(parseModelJson('Here is the pack:\n{"a":1}\nDone.'), { a: 1 });
});

test("parseModelJson throws on unparseable content", () => {
  assert.throws(() => parseModelJson("not json at all"));
  assert.throws(() => parseModelJson(""));
});

test("live generatePrompt tolerates a markdown-fenced GLM response", async () => {
  const gateway = createLiveGateway(LIVE_CONFIG, { error() {} });
  const restore = stubFetch(load("pack-fenced-glm.json"));
  try {
    const prompt = await gateway.generatePrompt({
      question_index: 0,
      theme: "creatures that climb trees",
      system_prompt: "s",
      user_prompt: "u",
    });
    assert.equal(prompt.prompt_id, "q0-glm");
    assert.equal(prompt.question_index, 0);
  } finally {
    restore();
  }
});
