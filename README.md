# Chamellion v1

A single-player, generative clone of Krillion with a tree-climbing theme. The
server owns all timing, scoring, and adjudication. Rarity is judged from how
well an answer fits, never from how many players submitted it.

Stack: Node.js (ESM), built-in `node:sqlite`, built-in `node:test`. Zero runtime
dependencies. The model gateway has a deterministic `mock` implementation
(default, zero network I/O) and a `live` implementation that is never exercised
by the build agent.

## Run locally

```bash
node src/server.js
# open http://localhost:8080
```

The database is created on first boot and the bundled seed pack is loaded, so a
fresh checkout is immediately playable. Defaults: `MODEL_MODE=mock`,
`DATABASE_PATH=./data/chamelion.db`, `PORT=8080`.

## Tests

```bash
npm test
# or, to see every case:
node --test --test-isolation=none tests/*.test.js
```

The whole suite runs with networking disabled; mock mode performs zero network
I/O.

## Probe harness

Runs a probes file through the full answer pipeline and prints raw → normalized →
canonical (and which stage produced it) → verdict/tier/points → borderline →
model calls per model.

```bash
node tools/probe.js
node tools/probe.js --probes fixtures/probes/starter.json --mode mock
```

The starter file exercises a known answer, a typo, an ambiguous name, a
gibberish rescue trap, a bracket-rule violation, and a repeat (which costs zero
model calls).

## Offline pack tooling

```bash
node tools/packgen.js --out fixtures/packs/generated.json --pack-id generated-001
```

Generates a pack through the gateway one prompt per call (seven calls, each
retried once if it fails to parse or validate), assembles the pack, runs the
verifier, stamps generator/verifier/prompt/schema versions, validates the
schema, and writes the JSON. `--pack-id` is authoritative, and the pack is
stamped `draft` until verification sets the final status. In mock mode it
produces a valid sample pack from fixtures.

A pack owns seven prompts, and each prompt owns its own ladder (all six tiers),
three exemplars per tier, and a One in a Chamellion pick with rationale — a tier
is a property of (prompt, answer).

## Admin API

Only packs with status `verified` are servable.

```bash
# Upload a pack (validated; 422 with itemized errors on failure)
curl -X POST http://localhost:8080/api/v1/admin/packs \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "content-type: application/json" \
  --data-binary @fixtures/packs/seed-pack.json

# List packs
curl http://localhost:8080/api/v1/admin/packs -H "Authorization: Bearer $ADMIN_TOKEN"
```

## Docker

```bash
docker compose up --build
# http://localhost:8080
```

SQLite lives on the `chamelion-data` volume. All credentials come from the
environment; no secrets are committed.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `HOST` / `PORT` | `0.0.0.0` / `8080` | Bind address |
| `DATABASE_PATH` | `./data/chamelion.db` | SQLite file |
| `ADMIN_TOKEN` | _(unset → admin disabled)_ | Bearer token for admin endpoints |
| `MODEL_MODE` | `mock` | `mock` (zero network) or `live` |
| `TOKENFACTORY_BASE_URL` / `TOKENFACTORY_API_KEY` | `https://developer.amd.com.cn/radeon/api` / — | Runtime judging (live); the gateway appends `/v1/...` |
| `D3_MODEL` / `CLEF_MODEL` / `MINICPM_MODEL` | `d3-flash` / `Clef` / `MiniCPM-V-4.7-35B-A3B` | Case-sensitive model IDs |
| `OMNIROUTE_BASE_URL` / `OMNIROUTE_API_KEY` | — | Offline pack tooling (live) |
| `BORDERLINE_MARGIN` | `0.15` | Borderline gap threshold |
| `D3_MIN_CONFIDENCE` | `0.5` | Below this, d3's choice becomes none_of_these |
| `CLIMB_ON_VALID_ONLY` | `true` | Only valid answers climb |
| `AUTOCORRECT_CONFIRM` | `false` | Return a server-side suggestion on invalid |
| `ROUND_SECONDS` / `COUNTDOWN_SECONDS` | `25` / `3` | Round timing |
| `ADJUDICATION_TIMEOUT_MS` | `7000` | End-to-end judging timeout |
| `JUDGING_TIMEOUT_MS` | `7000` (follows adjudication) | Per System One / MiniCPM call |
| `PACKGEN_TIMEOUT_MS` | `300000` | Per generator/verifier call (offline) |
| `PACK_SCHEMA_VERSION` / `PROMPT_VERSION` | `2.0.0` / `2.0.0` | Stamped into packs |
| `SEED_PACKS_DIR` / `FIXTURES_DIR` / `CLIENT_DIR` | `./fixtures/packs` etc. | Paths |

## API surface

- `POST /api/v1/sessions` → session + first round (countdown state)
- `GET /api/v1/sessions/{id}` → authoritative state, remaining time, results when complete
- `POST /api/v1/rounds/{round_id}/answers` → `{client_submission_id, answer}`; idempotent
- `POST /api/v1/sessions/{id}/advance` → next round or final results
- `POST|GET /api/v1/admin/packs` → pack upload/list (Bearer auth)
- `GET /health`

See `DECISIONS.md` for every choice made where the spec and build prompt were
silent, and for behaviors that need live verification.
