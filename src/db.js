import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS packs (
  pack_id TEXT PRIMARY KEY,
  schema_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  generator_model TEXT NOT NULL,
  generator_prompt_version TEXT NOT NULL,
  verifier_model TEXT NOT NULL,
  verifier_prompt_version TEXT NOT NULL,
  status TEXT NOT NULL,
  pack_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES packs(pack_id),
  question_index INTEGER NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rounds (
  round_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  question_index INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  answer_opens_at INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  answer_lock_id TEXT,
  UNIQUE(session_id, question_index)
);

CREATE TABLE IF NOT EXISTS resolution_cache (
  pack_id TEXT NOT NULL,
  question_index INTEGER NOT NULL,
  normalized_input TEXT NOT NULL,
  canonical_id TEXT NOT NULL,
  resolution_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (pack_id, question_index, normalized_input, resolution_version)
);

CREATE TABLE IF NOT EXISTS judgment_cache (
  pack_id TEXT NOT NULL,
  question_index INTEGER NOT NULL,
  canonical_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  valid INTEGER NOT NULL,
  tier TEXT,
  probabilities_json TEXT NOT NULL,
  borderline INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (pack_id, question_index, canonical_id, judge_version)
);

CREATE TABLE IF NOT EXISTS overrides (
  pack_id TEXT NOT NULL,
  question_index INTEGER NOT NULL,
  canonical_id TEXT NOT NULL,
  valid INTEGER NOT NULL,
  tier TEXT,
  reason TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (pack_id, question_index, canonical_id)
);

-- Verdicts for answers that never resolve to a canonical (MiniCPM returned
-- null). Keyed by the raw normalized input so identical strings get identical
-- verdicts instead of re-rolling the models on every repeat.
CREATE TABLE IF NOT EXISTS unmatched_judgment_cache (
  pack_id TEXT NOT NULL,
  question_index INTEGER NOT NULL,
  normalized_input TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  valid INTEGER NOT NULL,
  tier TEXT,
  probabilities_json TEXT NOT NULL,
  borderline INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (pack_id, question_index, normalized_input, judge_version)
);

CREATE TABLE IF NOT EXISTS answer_log (
  answer_id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES rounds(round_id),
  client_submission_id TEXT NOT NULL UNIQUE,
  raw_text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  canonical_id TEXT,
  disposition TEXT NOT NULL,
  tier TEXT,
  points INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  adjudication_source TEXT,
  model_metadata TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_answer_log_round ON answer_log(round_id);
CREATE INDEX IF NOT EXISTS idx_rounds_session ON rounds(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_pack ON sessions(pack_id);
`;

export function openDb(path) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  migrateLegacy(db);
  db.exec(SCHEMA);
  finishLegacyMigration(db);
  return db;
}

function tableExists(db, name) {
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function hasColumn(db, table, column) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column);
}

// Pre-F2 databases keyed caches by pack only. Caches are safe to drop; overrides
// are operator data, so they are copied forward with question_index 0.
function migrateLegacy(db) {
  if (tableExists(db, "resolution_cache") && !hasColumn(db, "resolution_cache", "question_index")) {
    db.exec("DROP TABLE resolution_cache");
  }
  if (tableExists(db, "judgment_cache") && !hasColumn(db, "judgment_cache", "question_index")) {
    db.exec("DROP TABLE judgment_cache");
  }
  if (tableExists(db, "overrides") && !hasColumn(db, "overrides", "question_index")) {
    db.exec("ALTER TABLE overrides RENAME TO overrides_legacy");
  }
}

function finishLegacyMigration(db) {
  if (!tableExists(db, "overrides_legacy")) return;
  db.exec(
    `INSERT OR IGNORE INTO overrides
       (pack_id, question_index, canonical_id, valid, tier, reason, updated_at)
     SELECT pack_id, 0, canonical_id, valid, tier, reason, updated_at FROM overrides_legacy`,
  );
  db.exec("DROP TABLE overrides_legacy");
}

// Run `fn` inside a single transaction. Rolls back on any throw.
export function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}
