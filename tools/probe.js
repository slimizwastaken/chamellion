#!/usr/bin/env node
// Probe harness: runs a probes file through the FULL answer pipeline and prints
// a table of what happened, including model-call counts per model.
//
//   node tools/probe.js [--probes fixtures/probes/starter.json] [--mode mock|live]

import { loadConfig } from "../src/config.js";
import { runProbes } from "../src/probe.js";

function parseArgs(argv) {
  const args = { probes: "fixtures/probes/starter.json", mode: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--probes") args.probes = argv[++i];
    else if (argv[i] === "--mode") args.mode = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = { ...process.env };
  if (args.mode) env.MODEL_MODE = args.mode;
  const config = loadConfig(env);
  const result = await runProbes(config, args.probes);
  console.log(result.text);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
