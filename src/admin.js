import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { validatePack, packStamps } from "./pack.js";

export function checkAdminAuth(config, authHeader) {
  if (!config.adminToken) return { ok: false, status: 503, error: "admin_disabled" };
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  const provided = Buffer.from(authHeader.slice("Bearer ".length));
  const expected = Buffer.from(config.adminToken);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  return { ok: true };
}

export function storePack(db, pack, now = Date.now()) {
  const validation = validatePack(pack);
  if (!validation.ok) {
    return { ok: false, status: 422, errors: validation.errors };
  }
  const stamps = packStamps(pack);
  const existing = db.prepare("SELECT pack_id FROM packs WHERE pack_id = ?").get(pack.pack_id);
  db.prepare(
    `INSERT INTO packs
       (pack_id, schema_version, prompt_version, generator_model, generator_prompt_version,
        verifier_model, verifier_prompt_version, status, pack_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pack_id) DO UPDATE SET
       schema_version = excluded.schema_version,
       prompt_version = excluded.prompt_version,
       generator_model = excluded.generator_model,
       generator_prompt_version = excluded.generator_prompt_version,
       verifier_model = excluded.verifier_model,
       verifier_prompt_version = excluded.verifier_prompt_version,
       status = excluded.status,
       pack_json = excluded.pack_json`,
  ).run(
    pack.pack_id,
    stamps.schema_version,
    stamps.prompt_version,
    stamps.generator_model,
    stamps.generator_prompt_version,
    stamps.verifier_model,
    stamps.verifier_prompt_version,
    stamps.status,
    JSON.stringify(pack),
    now,
  );
  return { ok: true, status: existing ? 200 : 201, pack_id: pack.pack_id, pack_status: stamps.status };
}

export function listPacks(db) {
  return db
    .prepare(
      `SELECT pack_id, schema_version, prompt_version, generator_model, verifier_model, status, created_at
       FROM packs ORDER BY created_at ASC`,
    )
    .all()
    .map((row) => ({
      pack_id: row.pack_id,
      schema_version: row.schema_version,
      prompt_version: row.prompt_version,
      generator_model: row.generator_model,
      verifier_model: row.verifier_model,
      status: row.status,
      created_at: new Date(Number(row.created_at)).toISOString(),
    }));
}

// On first boot, load bundled seed packs so a fresh deployment is playable.
// Existing packs are never overwritten.
export function seedPacks(db, config, logger = console) {
  let files;
  try {
    files = readdirSync(config.seedPacksDir).filter((f) => f.endsWith(".json"));
  } catch {
    return { loaded: 0, skipped: 0, errors: [] };
  }
  let loaded = 0;
  let skipped = 0;
  const errors = [];
  for (const file of files) {
    try {
      const pack = JSON.parse(readFileSync(join(config.seedPacksDir, file), "utf8"));
      const exists = db.prepare("SELECT pack_id FROM packs WHERE pack_id = ?").get(pack.pack_id);
      if (exists) {
        skipped += 1;
        continue;
      }
      const result = storePack(db, pack);
      if (result.ok) {
        loaded += 1;
        logger.error(`[seed] loaded pack ${pack.pack_id} (${result.pack_status}) from ${file}`);
      } else {
        errors.push({ file, errors: result.errors });
      }
    } catch (err) {
      errors.push({ file, errors: [{ path: "", message: String(err.message || err) }] });
    }
  }
  return { loaded, skipped, errors };
}
