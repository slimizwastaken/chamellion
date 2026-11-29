import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, request } from "./helpers.js";

test("mock mode completes a game with networking disabled", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("network disabled");
  };
  try {
    const { app, gateway } = makeApp();
    assert.equal(gateway.mode, "mock");
    const session = (await request(app, "POST", "/api/v1/sessions", { body: {} })).json();
    const answer = await request(app, "POST", `/api/v1/rounds/${session.round.round_id}/answers`, {
      body: { client_submission_id: "offline-1", answer: "gibbon" },
    });
    assert.equal(answer.json().status, "valid");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
