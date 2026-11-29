import { readFile } from "node:fs/promises";
import { join, normalize as normalizePath } from "node:path";
import { createSession, sessionState, submitAnswer, advance } from "./game.js";
import { checkAdminAuth, storePack, listPacks } from "./admin.js";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("payload_too_large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req, limit) {
  const text = await readBody(req, limit);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid_json"), { statusCode: 400 });
  }
}

export function createApp({ db, config, gateway, logger = console }) {
  async function serveStatic(res, pathname) {
    const rel = pathname === "/" ? "/index.html" : pathname;
    const safe = normalizePath(rel).replace(/^(\.\.[/\\])+/, "");
    const filePath = join(config.clientDir, safe);
    if (!filePath.startsWith(normalizePath(config.clientDir))) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    try {
      const data = await readFile(filePath);
      const ext = filePath.slice(filePath.lastIndexOf("."));
      res.writeHead(200, { "content-type": CONTENT_TYPES[ext] || "application/octet-stream" });
      res.end(data);
    } catch {
      sendJson(res, 404, { error: "not_found" });
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const pathname = url.pathname;
    const method = req.method;

    try {
      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, mode: gateway.mode });
        return;
      }

      if (method === "POST" && pathname === "/api/v1/sessions") {
        const body = await readJson(req, config.requestBodyLimitBytes);
        const state = createSession(db, config, { packId: body.pack_id || null });
        sendJson(res, 201, state);
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)$/);
      if (method === "GET" && sessionMatch) {
        const state = sessionState(db, config, sessionMatch[1]);
        if (!state) {
          sendJson(res, 404, { error: "session_not_found" });
          return;
        }
        sendJson(res, 200, state);
        return;
      }

      const advanceMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/advance$/);
      if (method === "POST" && advanceMatch) {
        const result = advance(db, config, advanceMatch[1]);
        sendJson(res, result.httpStatus, result.body);
        return;
      }

      const answerMatch = pathname.match(/^\/api\/v1\/rounds\/([^/]+)\/answers$/);
      if (method === "POST" && answerMatch) {
        const body = await readJson(req, config.requestBodyLimitBytes);
        const result = await submitAnswer(db, config, gateway, answerMatch[1], body);
        sendJson(res, result.httpStatus, result.body);
        return;
      }

      if (pathname === "/api/v1/admin/packs") {
        const auth = checkAdminAuth(config, req.headers.authorization);
        if (!auth.ok) {
          sendJson(res, auth.status, { error: auth.error });
          return;
        }
        if (method === "GET") {
          sendJson(res, 200, { packs: listPacks(db) });
          return;
        }
        if (method === "POST") {
          const pack = await readJson(req, config.requestBodyLimitBytes);
          const result = storePack(db, pack, config);
          if (!result.ok) {
            sendJson(res, result.status, { error: "invalid_pack", errors: result.errors });
            return;
          }
          sendJson(res, result.status, { pack_id: result.pack_id, status: result.pack_status });
          return;
        }
      }

      if (method === "GET" && !pathname.startsWith("/api/")) {
        await serveStatic(res, pathname);
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) logger.error("[app] request failed", err);
      sendJson(res, status, { error: err.message || "internal_error" });
    }
  }

  return { handle };
}
