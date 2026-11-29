import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { createGateway } from "../src/gateway/index.js";
import { createApp } from "../src/app.js";
import { seedPacks } from "../src/admin.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function makeApp(overrides = {}) {
  const config = loadConfig({
    MODEL_MODE: "mock",
    DATABASE_PATH: ":memory:",
    FIXTURES_DIR: join(ROOT, "fixtures"),
    SEED_PACKS_DIR: join(ROOT, "fixtures", "packs"),
    CLIENT_DIR: join(ROOT, "client"),
    ADMIN_TOKEN: "test-admin-token",
    COUNTDOWN_SECONDS: "0",
    ROUND_SECONDS: "25",
    ...overrides,
  });
  const db = openDb(":memory:");
  seedPacks(db, config, { error() {} });
  const gateway = createGateway(config);
  const app = createApp({ db, config, gateway, logger: { error() {} } });
  return { app, db, config, gateway, root: ROOT };
}

function makeReq(method, path, { body, headers } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = path;
  req.headers = headers || {};
  req.destroy = () => {};
  process.nextTick(() => {
    if (body !== undefined) {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      req.emit("data", Buffer.from(text));
    }
    req.emit("end");
  });
  return req;
}

function makeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: "",
    writeHead(code, headers) {
      res.statusCode = code;
      res.headers = headers || {};
    },
    end(data) {
      res.body = data === undefined ? "" : String(data);
    },
  };
  res.json = () => JSON.parse(res.body);
  return res;
}

export async function request(app, method, path, opts = {}) {
  const req = makeReq(method, path, opts);
  const res = makeRes();
  await app.handle(req, res);
  return res;
}

export function adminHeaders(token = "test-admin-token") {
  return { authorization: `Bearer ${token}` };
}

export function seedPack() {
  return JSON.parse(readFileSync(join(ROOT, "fixtures", "packs", "seed-pack.json"), "utf8"));
}
