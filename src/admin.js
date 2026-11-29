import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { validatePack, packStamps } from "./pack.js";
import { normalize } from "./normalize.js";
import { REFERENCE_TIERS } from "./tiers.js";
import { judgeVersionFor } from "./pipeline.js";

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

// Seed a prompt's reference answers into the unmatched-verdict cache as
// author judgments (valid, band tier, single-tier distribution). INSERT-or-
// ignore: a verdict live judging already wrote is never overwritten.
export function seedPackReferences(db, config, pack, now = Date.now()) {
  if (!Array.isArray(pack.prompts)) return 0;
  const judgeVersion = judgeVersionFor(config, pack);
  const insert = db.prepare(
    `INSERT INTO unmatched_judgment_cache
       (pack_id, question_index, normalized_input, judge_version, valid, tier, probabilities_json, borderline, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pack_id, question_index, normalized_input, judge_version) DO NOTHING`,
  );
  let seeded = 0;
  for (const prompt of pack.prompts) {
    const refs = prompt && prompt.reference_answers;
    if (!refs || typeof refs !== "object") continue;
    for (const tier of REFERENCE_TIERS) {
      const names = Array.isArray(refs[tier]) ? refs[tier] : [];
      for (const name of names) {
        const norm = normalize(name);
        if (!norm) continue;
        const info = insert.run(
          pack.pack_id,
          prompt.question_index,
          norm,
          judgeVersion,
          1,
          tier,
          JSON.stringify({ [tier]: 1 }),
          0,
          now,
        );
        if (info.changes) seeded += 1;
      }
    }
  }
  return seeded;
}

// Idempotent boot pass: re-seed every verified pack already in the DB so a
// judgeVersion bump re-seeds under the new version instead of losing the cache.
export function seedReferenceVerdicts(db, config, now = Date.now()) {
  const rows = db.prepare("SELECT pack_json FROM packs WHERE status = 'verified'").all();
  let seeded = 0;
  for (const row of rows) {
    try {
      seeded += seedPackReferences(db, config, JSON.parse(row.pack_json), now);
    } catch {
      // A corrupt row must not abort boot seeding for the rest.
    }
  }
  return seeded;
}

export function storePack(db, pack, config = null, now = Date.now()) {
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
  if (config) seedPackReferences(db, config, pack, now);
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
      const result = storePack(db, pack, config);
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
  seedReferenceVerdicts(db, config);
  return { loaded, skipped, errors };
}
