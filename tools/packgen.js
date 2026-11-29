#!/usr/bin/env node
// Offline pack tooling CLI: generate a pack through the gateway, run the
// verifier, then emit a schema-valid pack JSON stamped with generator/
// verifier/prompt/schema versions.
//
//   node tools/packgen.js [--out fixtures/packs/generated.json] [--pack-id id] [--mode mock|live]

import { loadConfig } from "../src/config.js";
import { createGateway } from "../src/gateway/index.js";
import { runPackgen } from "../src/packgen.js";

function parseArgs(argv) {
  const args = { out: "fixtures/packs/generated.json", packId: "generated-001", mode: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--pack-id") args.packId = argv[++i];
    else if (argv[i] === "--mode") args.mode = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = { ...process.env };
  if (args.mode) env.MODEL_MODE = args.mode;
  const config = loadConfig(env);
  const gateway = createGateway(config);

  const result = await runPackgen({
    config,
    gateway,
    out: args.out,
    packId: args.packId,
    onStage: (stage) => console.log(`[packgen] ${stage}`),
  });

  console.log(`mode=${gateway.mode}`);
  console.log(`verifier.ok=${result.verification.ok} status=${result.pack.status}`);
  for (const note of result.verification.notes || []) console.log(`  note: ${note}`);
  if (!result.validation.ok) {
    console.error("Generated pack failed schema validation:");
    for (const e of result.validation.errors) console.error(`  ${e.path}: ${e.message}`);
    process.exit(1);
  }
  console.log(`wrote ${args.out} (pack_id=${result.pack.pack_id})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
