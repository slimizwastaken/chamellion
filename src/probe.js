import { readFileSync } from "node:fs";
import { openDb } from "./db.js";
import { createGateway } from "./gateway/index.js";
import { seedPacks } from "./admin.js";
import { getVerifiedPack } from "./game.js";
import { judgeAnswer } from "./pipeline.js";
import { buildIndex } from "./fuzzy.js";
import { normalize } from "./normalize.js";

function pad(text, width) {
  const s = String(text ?? "");
  return s.length >= width ? s.slice(0, width) : s + " ".repeat(width - s.length);
}

function callsText(calls) {
  return `d3=${calls.d3_flash} clef=${calls.clef} mini=${calls.minicpm}`;
}

const COLUMNS = [
  ["raw", "raw", 18],
  ["norm", "normalized", 18],
  ["canonical", "canonical (stage)", 34],
  ["verdict", "verdict", 8],
  ["tier", "tier", 20],
  ["points", "points", 6],
  ["borderline", "borderline", 10],
  ["calls", "calls", 30],
];

// Run a probes file through the full answer pipeline. Returns the rendered
// table plus structured totals so both the CLI and tests can use it.
export async function runProbes(config, probesPath) {
  const db = openDb(":memory:");
  const seeded = seedPacks(db, config, { error() {} });
  if (seeded.loaded === 0) throw new Error("no seed packs loaded; cannot probe");
  const gateway = createGateway(config);
  const probes = JSON.parse(readFileSync(probesPath, "utf8"));

  const rows = [];
  const totals = { d3_flash: 0, clef: 0, minicpm: 0 };
  let cacheHits = 0;

  for (let i = 0; i < probes.length; i += 1) {
    const probe = probes[i];
    const pack = getVerifiedPack(db, probe.pack_id);
    if (!pack) {
      rows.push({ raw: probe.answer, norm: "", canonical: `(no verified pack ${probe.pack_id})`, verdict: "error", tier: "", points: "", borderline: "", calls: "" });
      continue;
    }
    const prompt = pack.prompts.find((p) => p.question_index === probe.question_index);
    if (!prompt) {
      rows.push({ raw: probe.answer, norm: "", canonical: `(no prompt ${probe.question_index})`, verdict: "error", tier: "", points: "", borderline: "", calls: "" });
      continue;
    }
    try {
      const verdict = await judgeAnswer({
        db,
        config,
        gateway,
        pack,
        prompt,
        rawAnswer: probe.answer,
        roundId: `probe-${i + 1}`,
        index: buildIndex(prompt, normalize),
      });
      const hit = verdict.calls.d3_flash + verdict.calls.clef + verdict.calls.minicpm === 0;
      if (hit) cacheHits += 1;
      totals.d3_flash += verdict.calls.d3_flash;
      totals.clef += verdict.calls.clef;
      totals.minicpm += verdict.calls.minicpm;
      const stage = `${verdict.resolution_source}>${verdict.judge_source}`;
      rows.push({
        raw: probe.answer,
        norm: normalize(probe.answer),
        canonical: verdict.canonical ? `${verdict.canonical} (${stage})` : `— (${stage})`,
        verdict: verdict.disposition,
        tier: verdict.tier || "—",
        points: verdict.disposition === "valid" ? verdict.points : 0,
        borderline: verdict.borderline ? "yes" : "no",
        calls: callsText(verdict.calls) + (hit ? " [cache]" : ""),
      });
    } catch (err) {
      rows.push({ raw: probe.answer, norm: normalize(probe.answer), canonical: `(error: ${err.message})`, verdict: "paused", tier: "", points: "", borderline: "", calls: "" });
    }
  }

  const lines = [];
  lines.push(COLUMNS.map(([, label, w]) => pad(label, w)).join(" | "));
  lines.push(COLUMNS.map(([, , w]) => "-".repeat(w)).join("-+-"));
  for (const row of rows) {
    lines.push(COLUMNS.map(([key, , w]) => pad(row[key], w)).join(" | "));
  }
  lines.push("");
  lines.push(
    `mode=${gateway.mode}  probes=${probes.length}  cache_hits=${cacheHits}  ` +
      `model_calls: d3=${totals.d3_flash} clef=${totals.clef} minicpm=${totals.minicpm}`,
  );

  return { text: lines.join("\n"), rows, totals, cacheHits, mode: gateway.mode };
}
