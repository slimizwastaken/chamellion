import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, seedPack } from "./helpers.js";
import { buildPackgenPrompts, runPackgen } from "../src/packgen.js";

function seedPromptsByIndex() {
  const map = new Map();
  for (const prompt of seedPack().prompts) map.set(prompt.question_index, prompt);
  return map;
}

test("packgen prompts embed the shared pack schema and L11 rules", () => {
  const prompts = buildPackgenPrompts();
  for (const text of [prompts.generatorSystemPrompt, prompts.verifierSystemPrompt]) {
    assert.match(text, /PACK SCHEMA/);
    assert.match(text, /one_in_a_chamellion/);
    assert.match(text, /exemplars/);
    assert.match(text, /ladder/);
    assert.match(text, /One in a Chamellion/);
  }
  assert.match(prompts.generatorSystemPrompt, /EXAMPLE PROMPT OBJECT/);
  assert.match(prompts.generatorSystemPrompt, /at least 3 entries in EVERY tier/);
  assert.match(prompts.generatorSystemPrompt, /copying canonical names from the ladder/);
  assert.match(prompts.generatorSystemPrompt, /do not use double-quote characters/);
});

test("mock packgen emits a schema-valid verified pack and sends the spec", async () => {
  const { config, gateway } = makeApp();
  const generationCalls = [];
  const verifyCalls = [];
  const generate = gateway.generatePrompt.bind(gateway);
  const verify = gateway.verifyPack.bind(gateway);
  gateway.generatePrompt = async (req) => {
    generationCalls.push(req);
    return generate(req);
  };
  gateway.verifyPack = async (req) => {
    verifyCalls.push(req);
    return verify(req);
  };

  const result = await runPackgen({
    config,
    gateway,
    out: "/tmp/chamelion-packgen-test.json",
    packId: "packgen-test",
    write: false,
  });

  // One generation call per prompt (7), then one verification call.
  assert.equal(generationCalls.length, 7);
  assert.deepEqual(
    generationCalls.map((r) => r.question_index),
    [0, 1, 2, 3, 4, 5, 6],
  );
  for (const req of generationCalls) assert.match(req.system_prompt, /PACK SCHEMA/);
  assert.equal(verifyCalls.length, 1);
  assert.match(verifyCalls[0].system_prompt, /PACK SCHEMA/);

  // --pack-id is authoritative; the pack is assembled in question_index order.
  assert.equal(result.pack.pack_id, "packgen-test");
  assert.deepEqual(
    result.pack.prompts.map((p) => p.question_index),
    [0, 1, 2, 3, 4, 5, 6],
  );
  assert.equal(result.validation.ok, true, JSON.stringify(result.validation.errors));
  assert.equal(result.pack.status, "verified");
  assert.equal(result.pack.schema_version, "2.0.0");
  assert.equal(result.pack.prompt_version, "2.0.0");
  assert.equal(result.pack.generator.prompt_version, "gen-prompt-3.0.0");
});

test("the generator output is stamped draft before verification sets the final status", async () => {
  const { config, gateway } = makeApp();
  let statusAtVerify = null;
  const verify = gateway.verifyPack.bind(gateway);
  gateway.verifyPack = async (req) => {
    statusAtVerify = req.pack.status;
    return verify(req);
  };

  const result = await runPackgen({
    config,
    gateway,
    out: "/tmp/chamelion-packgen-draft.json",
    packId: "draft-test",
    write: false,
  });

  assert.equal(statusAtVerify, "draft");
  assert.equal(result.pack.status, "verified");
});

test("a prompt whose first response is malformed is retried once, keeping the other six", async () => {
  const { config, gateway } = makeApp();
  const byIndex = seedPromptsByIndex();
  const attempts = new Map();
  const stages = [];
  gateway.generatePrompt = async (req) => {
    const n = (attempts.get(req.question_index) || 0) + 1;
    attempts.set(req.question_index, n);
    if (req.question_index === 3 && n === 1) {
      throw new SyntaxError("Unexpected token '`'");
    }
    return JSON.parse(JSON.stringify(byIndex.get(req.question_index)));
  };

  const result = await runPackgen({
    config,
    gateway,
    out: "/tmp/chamelion-packgen-retry.json",
    packId: "retry-test",
    write: false,
    onStage: (s) => stages.push(s),
  });

  assert.equal(attempts.get(3), 2, "q3 retried exactly once");
  for (const qi of [0, 1, 2, 4, 5, 6]) assert.equal(attempts.get(qi), 1);
  assert.equal(result.validation.ok, true, JSON.stringify(result.validation.errors));
  assert.equal(result.pack.prompts.length, 7);
  assert.ok(stages.some((s) => s.includes("generation q3 retry after:")));
});

test("a prompt that fails both attempts aborts the run", async () => {
  const { config, gateway } = makeApp();
  const byIndex = seedPromptsByIndex();
  gateway.generatePrompt = async (req) => {
    if (req.question_index === 5) throw new SyntaxError("still bad");
    return JSON.parse(JSON.stringify(byIndex.get(req.question_index)));
  };

  await assert.rejects(
    runPackgen({ config, gateway, out: "/tmp/x.json", packId: "x", write: false }),
    /still bad/,
  );
});
