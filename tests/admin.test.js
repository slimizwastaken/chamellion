import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, request, adminHeaders, seedPack } from "./helpers.js";

test("admin rejects missing auth", async () => {
  const { app } = makeApp();
  const res = await request(app, "GET", "/api/v1/admin/packs");
  assert.equal(res.statusCode, 401);
});

test("admin accepts a valid pack and lists it", async () => {
  const { app } = makeApp();
  const pack = seedPack();
  pack.pack_id = "uploaded-001";
  const posted = await request(app, "POST", "/api/v1/admin/packs", {
    body: pack,
    headers: adminHeaders(),
  });
  assert.equal(posted.statusCode, 201);
  assert.equal(posted.json().status, "verified");

  const list = await request(app, "GET", "/api/v1/admin/packs", { headers: adminHeaders() });
  assert.equal(list.statusCode, 200);
  assert.ok(list.json().packs.some((p) => p.pack_id === "uploaded-001"));
});

test("admin rejects a malformed pack with itemized errors and stores nothing", async () => {
  const { app, db } = makeApp();
  const before = Number(db.prepare("SELECT COUNT(*) AS c FROM packs").get().c);
  const pack = seedPack();
  pack.pack_id = "broken-001";
  pack.prompts.pop();
  delete pack.prompts[0].one_in_a_chamellion;
  pack.prompts[1].ladder = [];
  const res = await request(app, "POST", "/api/v1/admin/packs", {
    body: pack,
    headers: adminHeaders(),
  });
  assert.equal(res.statusCode, 422);
  assert.ok(Array.isArray(res.json().errors));
  assert.ok(res.json().errors.length >= 2);
  const after = Number(db.prepare("SELECT COUNT(*) AS c FROM packs").get().c);
  assert.equal(after, before);
});

test("unverified packs are stored but never served", async () => {
  const { app } = makeApp();
  const pack = seedPack();
  pack.pack_id = "draft-001";
  pack.status = "draft";
  const posted = await request(app, "POST", "/api/v1/admin/packs", {
    body: pack,
    headers: adminHeaders(),
  });
  assert.equal(posted.statusCode, 201);
  assert.equal(posted.json().status, "draft");

  const session = await request(app, "POST", "/api/v1/sessions", {
    body: { pack_id: "draft-001" },
  });
  assert.equal(session.statusCode, 503);
});
