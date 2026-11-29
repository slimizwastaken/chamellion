# Decisions

Choices made where `Chamellion_Architecture_Specification_v2.md` and the build
prompt were both silent, plus every behavior that needs live verification. The
spec and prompt win over anything here; this file records the gaps.

## Stack and structure

- **Node.js ESM, zero runtime dependencies.** `node:sqlite` for storage,
  `node:test` for tests, `node:http` for the server. No framework.
- **SQLite WAL + `PRAGMA foreign_keys = ON`.** Transactions wrap every
  multi-statement write (`src/db.js`).
- **Timestamps are UTC milliseconds** in the database, rendered as RFC3339 in
  API responses.

## Round timing

- **Countdown is modeled with an extra `answer_opens_at` column.** `opened_at`
  is when the 3-2-1 countdown starts; `answer_opens_at = opened_at + 3s`;
  `deadline_at = answer_opens_at + 25s`. The spec's minimum fields are all
  present; the extra column makes "countdown state" unambiguous.
- **Round status is stored as `open`/`locked`.** `countdown` and `expired` are
  derived from server timestamps on every read, so a client clock can never
  change them. `paused` is a submission response, not a round status — the
  round stays open for retry.
- **Session ids are UUIDv4** (unguessable per spec §5).

## Answer pipeline

- **A tier is a property of (prompt, answer), so every cache is prompt-keyed.**
  `resolution_cache`, `judgment_cache` and `overrides` all carry
  `question_index` in their primary keys. The same surface string can therefore
  resolve to different canonicals and tiers under different prompts (the
  "mercury the planet vs. mercury the element" case). `prompt_version` is also
  folded into `judge_version`, so judge/prompt version changes invalidate.
- **Resolution cache stores only successful canonicalizations**, as the spec
  says. Answers that reach MiniCPM and come back `null` are not given a
  provisional canonical; instead their verdict is cached in
  `unmatched_judgment_cache` keyed by `(pack_id, question_index,
  normalized_input, judge_version)`. Repeats still re-run d3 + MiniCPM (the
  resolution is not learned), but they skip Clef and always receive the same
  verdict, so identical inputs cannot flip. The starter probe's final `spider`
  probe shows `unmatched_cache` with `clef=0`.
- **d3 relevance is a gate.** If d3 says `relevant: false`, the answer is
  invalid immediately (no MiniCPM, no Clef). This saves a call and matches the
  "rescue trap" requirement.
- **MiniCPM confidence threshold reuses `D3_MIN_CONFIDENCE`.** The spec gives a
  threshold only for d3; MiniCPM's `confidence` is compared to the same value.
- **Borderline contested tiers** are the model's chosen tier and the
  highest-probability other tier. Borderline when the gap is below
  `BORDERLINE_MARGIN` or the chosen tier is below 0.5; the result rounds down to
  the lower of the two by published tier order.
- **Overrides take precedence over the judgment cache** but cannot change a
  canonicalization (spec C9). There is no admin endpoint for overrides; the
  table is populated directly by an operator (spec silent).
- **Answer validation limits:** `client_submission_id` ≤ 128 chars, answer
  ≤ 500 chars, both non-empty.

## Deadlines and failure

- **Invalid-after-deadline policy (spec C6):** if a submission received before
  the deadline is judged invalid after it, the round reopens with
  `new_deadline = verdict_time + max(remaining_at_submission, 5s)`. Marked
  `POLICY DECISION` in `src/game.js`. New submissions still obey server receipt
  time.
- **Paused submissions are not logged.** Retry with the same
  `client_submission_id` re-runs the pipeline; completed stages are served from
  the resolution/judgment caches, so model work is not paid twice.
- **The 7-second adjudication timeout wraps the whole pipeline.** A timeout or
  model error returns `status: "paused"` without scoring or locking.
- **Idempotency** is enforced by a unique `answer_log.client_submission_id`;
  replays return the stored verdict with `replayed: true`.

## Admin and packs

- **Admin POST upserts by `pack_id`** (201 on create, 200 on update). The spec
  does not define duplicate handling.
- **`ADMIN_TOKEN` unset → admin endpoints return 503**, not 401, so a
  misconfigured deployment is obvious.
- **Seed packs are loaded on boot and never overwrite existing packs.**
- **The pack models ladder, exemplars and the crown pick per prompt.** Each of
  the seven prompts owns its own `ladder` (at least one entry per tier, aliases
  and trivia on every entry), its own three exemplars per tier, and its own
  `one_in_a_chamellion` pick referencing a ladder entry of that prompt. Pack
  validation also rejects any normalized canonical/alias string that belongs to
  two entities *within the same prompt*, so exact strings can never cross-map
  inside a prompt. The Roost renders one sheet per prompt.

## Model gateway

- **Mock mode is fixture-first and deterministic:** `fixtures/models/*.json`
  keyed by prompt-qualified `question_index:normalized` (or canonical id for
  Clef). Unmapped inputs fall back to an exact candidate match, otherwise "not
  relevant". Clef derives a verdict from the prompt's own ladder tier when no
  fixture overrides it. Zero network I/O.
- **State token estimate is `ceil(chars / 4)`.** Clef's state trims exemplars
  3 → 2 → 1 → 0 per tier until it fits; rules are never trimmed. Every live
  state size is logged.
- **`CLIMB_ON_VALID_ONLY=false`** makes the client climb optimistically on
  submit; the server verdict still decides scoring.
- **`AUTOCORRECT_CONFIRM=true`** returns a server-side `suggestion` on an
  invalid verdict (top fuzzy candidate, score ≥ 0.8, not an exact match). The
  alias index never ships to the client.

## Client

- **Session id in `localStorage`; pending submission in a 5-minute cookie**
  bound to round id + submission id, retried on load and on `online`.
- **No CORS**: the client is served same-origin by the game server.
- **Roost renders one sheet per prompt**, each showing that prompt's ladder
  entries grouped by tier with display-only counts, its crown pick, and the
  player's answers marked. Counts never influence tiering.

## Post-review fixes (Muse, 2026-11-28)

- **F1 fixed:** ladder, exemplars and the One in a Chamellion pick are now
  nested per prompt; `buildIndex`, `exemplarsForPrompt`, validation and the
  Roost are all per-prompt. Seed pack and packgen fixture regenerated in the new
  shape (`schema_version` / `prompt_version` 2.0.0).
- **F2 fixed:** `question_index` is in the primary key of `resolution_cache`,
  `judgment_cache` and `overrides`, and in every lookup/insert. A legacy-database
  migration drops the old caches and copies old overrides forward at
  `question_index = 0`.
- **F3 fixed:** null-canonical verdicts are cached in
  `unmatched_judgment_cache` keyed by `(pack_id, question_index,
  normalized_input, judge_version)`. No provisional canonicals are minted.
- **F4 deferred by instruction:** the tolerant probability extractor is
  unchanged until the real System One wire shape is confirmed live. Once it is,
  extraction must throw on missing/malformed fields and on a `choice`
  distribution that does not sum to ~1, so a wire mismatch becomes `paused`, not
  a fabricated verdict.
- **F5 noted:** the live probe set must include known-good obscure answers (the
  crown picks) so a misread `relevant` gate shows up as a wrong verdict on a
  known-valid input.

## Post-review fixes v2 (Muse live verification, 2026-11-28)

- **L1 fixed:** `d3Questions`/`clefQuestions` now emit the object form the
  endpoint accepts — keyed by question ID, `instructions` for wording, and a
  `criteria` map for choice options (candidate canonical IDs → canonical name,
  `none_of_these: null`; six tier names → `null`). Verified shape is recorded in
  `src/gateway/systemone.js`.
- **L2 + F4 fixed:** the tolerant extractor is gone. `extractNoul` reads
  `entry.noul` then `entry.probabilities.yes`; `extractChoice` reads
  `entry.probabilities` and requires a non-empty map summing to 0.99–1.01;
  `requireAllTiers` requires all six tiers. Missing/malformed fields throw, so
  the pipeline's existing error path yields `paused`, never a defaulted verdict.
  Live Clef validity now reads the `noul` probability (previously it read 0 and
  would have invalidated everything). The two real responses and a corrupted
  variant are fixtures under `fixtures/models/systemone-*.json`, unit-tested
  against the extractor and through the live gateway with a stubbed fetch.
- **L3 fixed:** `CLEF_MODEL` defaults to `Clef` (case-sensitive). `.env.example`
  and the README document `TOKENFACTORY_BASE_URL=https://developer.amd.com.cn/radeon/api`
  (the gateway appends `/v1/systemone` and `/v1/chat/completions`).
- **L5 fixed:** `postJson` now requires an explicit per-call timeout. Judging
  calls use `JUDGING_TIMEOUT_MS` (defaults to the adjudication budget, 7000 ms);
  generator/verifier calls use `PACKGEN_TIMEOUT_MS` (default 300000 ms). No
  shared hardcoded default decides both.
- **L6 fixed:** `src/packgen.js` builds the generator and verifier prompts from
  `PACK_SCHEMA_SPEC` and `PACK_EXAMPLE_PROMPT`, both exported from `src/pack.js`
  next to the validator, so prompt and validator cannot drift. The generator
  prompt states the content contract (7 prompts; per-prompt ladder over all six
  tiers, three exemplars per tier, crown pick with rationale). Generator and
  verifier prompt versions bumped to `2.0.0`.
- **L7 fixed:** `PACK_SCHEMA_VERSION` and `PROMPT_VERSION` default to `2.0.0`,
  matching the seed pack and validator.
- **Credential scoping fixed:** Token Factory credentials are required at the
  first judging call, not in the live-gateway constructor, so offline packgen
  needs only OmniRoute credentials.

## Post-review fixes v3 (Muse live verification, 2026-11-29)

- **L9 fixed:** model JSON parsing now tolerates markdown fences. Routes cannot
  be trusted to honor `response_format: {type: "json_object"}` — GLM-5.3 wrapped
  the generated pack in a ```` ```json ```` fence even though the parameter was
  sent. The three bare `JSON.parse` sites in `src/gateway/live.js`
  (canonicalize, `generatePack`, `verifyPack`) now route through one exported
  helper, `parseModelJson`, which trims, strips a leading ```` ``` ````/
  ```` ```json ```` line and a trailing ```` ``` ```` line, falls back to the
  outermost `{ … }` span, then parses; if that still fails it rethrows the
  original parse error, so behavior is otherwise unchanged. A GLM-style fenced
  pack-response fixture (`fixtures/models/pack-fenced-glm.json`) is parsed
  through the live gateway with a stubbed fetch in `tests/model-json.test.js`.
- **Packgen stage logging:** `runPackgen` takes an optional `onStage` hook and
  reports `generation started/finished` and `verification started/finished`;
  `tools/packgen.js` prints one `[packgen] <stage>` line per stage so a long
  live run that aborts shows which stage died. The hook defaults to a no-op, so
  existing callers and tests are unaffected.

## Post-review fixes v4 (Muse live verification, 2026-11-29)

- **L8 fixed:** the pack is generated one prompt per call. `gateway.generatePack`
  is replaced by `gateway.generatePrompt`, which returns a single prompt object
  for a given `question_index` and theme. `runPackgen` issues seven generation
  calls, stamps the index and a fallback `prompt_id`, validates each prompt on
  its own (`validatePrompt`), and assembles the pack client-side before the
  existing single verification call. A failed prompt (parse or validation
  error) is regenerated alone — at most 2 attempts per prompt — without
  discarding the other six. Stage logging is now per prompt
  (`generation q3 started/finished`, plus a `retry after:` line).
- **L10 fixed:** `validatePack` now enforces ladder size and the exemplar rule
  deterministically, before any verifier call. It rejects a prompt whose ladder
  has fewer than 3 entries in any tier (so the "three exemplars copied from the
  ladder" rule is satisfiable), and rejects any exemplar that is not the
  canonical of a ladder entry of the same tier in the same prompt. Both
  rejections are unit-tested in `tests/pack.test.js`. The bundled seed pack was
  expanded to 3 entries per tier (18 per prompt) with exemplars rebuilt from the
  ladder, so it still validates.
- **L11 fixed:** the generator prompt in `src/packgen.js` states the size
  requirement as structure ("The ladder MUST contain at least 3 entries in EVERY
  tier (18 or more entries total)"), rewrites the exemplar rule as a procedure
  (copy canonical names from the ladder just written), and adds JSON-discipline
  lines (single quotes inside strings, no trailing commas, no comments).
  `PACK_EXAMPLE_PROMPT` in `src/pack.js` now demonstrates the target shape — a
  ladder with 3 entries per tier and exemplars copied from it. The generator
  prompt version defaults to `gen-prompt-3.0.0`.
- **L12 fixed:** with per-prompt generation, a JSON parse failure re-issues that
  prompt's call once (same prompt text) before surfacing the error; the retry is
  logged in the stage output. This is the same 2-attempt budget as L8's
  validation retry.
- **Nits fixed:** `--pack-id` is authoritative — the assembled pack is stamped
  with the CLI's `pack_id`, overriding anything the generator returned. The
  generator output is stamped `status: "draft"`; the tool sets the final
  `verified`/`rejected` status only after verification. A test asserts the pack
  is `draft` at the moment it is handed to the verifier.

## Needs live verification

Confirmed live by Muse (now implemented, not re-exercised here): the System One
request/response shape, `noul` probability semantics, the case-sensitive model
IDs and base URL, and the MiniCPM chat contract.

Still to be exercised live by the reviewer:

1. **OmniRoute generator/verifier contract** for offline pack tooling, and
   whether the schema-bearing prompts produce a pack the validator accepts on
   the first try.
2. **Token estimate accuracy** (`chars/4`) against the 32,768-token limit.
3. **d3 five-candidate ballot quality**: fuzzy ranking is a proposal only; live
   runs must confirm d3 disposes correctly on near-miss entities.
4. **Live probe set** must include known-good obscure answers (the crown picks)
   so a misread `relevant` gate shows up as a wrong verdict on a known-valid
   input.

## Client rebuild (Phase 2, 2026-11-29)

Scope: `client/` only (plus this entry). Server, HTTP API, game semantics, and
pack format are untouched; `npm test` stays green (57/57). No live model calls.

### Token system as built

All plan tokens exist as CSS custom properties in `client/styles.css`:

- Base: `--sky #c6d9ce`, `--surface #edf3ea`, `--ink #3a2e26`,
  `--ink-soft #5f5145`, `--leaf #2e5b45`, `--sun #e3c877`, `--line`.
- Tiers: `--tier-groundhog #7a5a40`, `--tier-peacock #16786b`,
  `--tier-squirrel #b05e27`, `--tier-sloth #5e7a34`, `--tier-tarsier #5b4c96`,
  `--tier-crown` (the one gradient: teal→moss→rust→violet).
- Type: `--font-display` (naturalist serif stack), `--font-body` (humanist sans
  stack), and `--text-xs … --text-display`.
- Shape/space: `--radius`, `--space-1 … --space-8`.

Two tokens were added/adjusted after measuring contrast during the build:
- **`--alert #8a3f16` added.** The Squirrel rust (`--tier-squirrel`) is 4.16:1
  on `--surface` — fine as a fill, short of 4.5:1 as small text. `--alert`
  (6.64:1 on surface, 5.07:1 on sky) carries "Not quite!", the connection
  notice, the error line, and the urgent timer label. Rust stays a tier colour.
- **`--ink-soft` darkened `#6e5f51 → #5f5145`.** The original muted brown was
  4.16:1 on `--sky` (failing for the Roost's small trivia/counts). The darker
  value is 5.17:1 on sky and 6.77:1 on surface.

### Review change 1 — timer bar

Resolved with a **`--leaf` fill** on a track edged in translucent `--ink`; the
draining bar is dark on pale green-white and reads peripherally. Under 6 s the
label switches to `--alert` bold (numerals stay tabular). `--sun` is reserved
for the focus ring and the crown highlight, as instructed.

### Review change 2 — one chameleon

There is a single inline-SVG chameleon, drawn inside the tree SVG so its
position shares the tree's coordinate space. The judging "listening" tilt is a
GSAP yoyo rotation on that same element (gated by reduced motion); the clearing
during judging shows only the prompt and the quiet "Judging your answer…" line
(form and timer are hidden while waiting). No second mascot exists.

### Tier banner text pairings (measured)

Every banner uses **white** text; the tier fill is the background. WCAG contrast
of white on each fill:

| Tier | Fill | White contrast |
|---|---|---|
| Groundhog | `#7a5a40` | 6.24 |
| Peacock | `#16786b` | 5.34 |
| Squirrel | `#b05e27` | 4.69 |
| Sloth | `#5e7a34` | 4.87 |
| Tarsier | `#5b4c96` | 7.19 |
| One in a Chamellion | gradient | min 4.69 across stops |

All clear 4.5:1 (well above the 3:1 large-text floor); Squirrel is the marginal
one at 4.69 and still passes. The results band uses the same tier colours as
large display serif on `--sky` (lowest 3.18:1 for Squirrel, above the 3:1
large-text floor); the crown band uses gradient text.

### Height mapping

Height is `score × 10 m`, linear from 0 at the tree base (SVG y=720) to 7,000 m
at the top (y=120); the chameleon's resting position is a linear function of
height. Only the *motion* between positions is eased (`power2.inOut`); the
position mapping itself is never eased. Markers are at the approved odd
thousands (1k/3k/5k/7k); their numeric labels are hidden under 720 px for
legibility while the tick marks remain.

### Correction round — scene fits the viewport (2026-11-29)

The first build let the tree SVG fall back to its intrinsic 220:760 ratio,
which made the rail ~933 px tall on a 1280×900 desktop (page scrolled, the
chameleon sat below the fold) and collapsed to a stump on a 390×844 phone.
Fixed so the play scene owns the viewport:

- `.app.is-playing` sets `height: 100dvh; overflow: hidden`, applied on the
  Start and in-play screens and dropped on Results, so The Roost scrolls as
  before. The scene is a `flex: 1` child, so the rail gets a definite height.
- The tree SVG is `position: absolute; inset: 0` with
  `preserveAspectRatio="none"`, stretching to the rail's full height at every
  window size.
- The chameleon is a separate overlay SVG (not inside the stretched tree, so it
  is never distorted), anchored bottom-centre and moved by a linear **pixel**
  mapping: the 0 m datum is `720/760` of the rail height from the top, the
  crown `120/760`. `heightToY` recomputes against `rail.clientHeight`, and a
  `resize` listener re-applies the position so the mapping holds after a
  viewport change. The mapping stays linear; only the motion is eased.

### Self-critique: kept vs changed while building

Kept from the plan: the light sage canopy (not cream, not near-black), the tree
as the page spine rather than a card, sentence-case progress (no all-caps
eyebrows or monospace labels), ink tier names beside a colour swatch, the single
crown gradient, and the field-guide serif.

Changed during the build:
- Added `--alert` and darkened `--ink-soft` after measuring contrast (above).
- Dropped the old per-tick "Question N · Ns" progress string; seconds now live
  in the timer label so `aria-live` progress is not spammed every 250 ms.
- Added an explicit **Start screen**: the first load (no stored session) shows
  the chameleon at the base with Play; a stored active session still
  auto-resumes. This is the one behavioral change, made to satisfy the "start →
  Roost" flow in the brief.
- The connection notice now clears when a verdict arrives (previously a
  successful retry could leave "Connection lost…" on screen).

### API gaps (noted, not filled)

1. **Reveal trivia.** The valid-answer response returns `status`, `tier`,
   `points`, `message`, `deadline_at`, `climb` — not the matched answer's
   `trivia`. The reveal shows the tier banner, points/metres, and a
   design-owned tier descriptor (`TIER_DESC`); the real per-answer trivia is in
   The Roost. If the server later adds `trivia`, the reveal can show it with no
   layout change.
2. **Per-round raw/invalid answers at results.** `results.roost` lists ladder
   entries with a `you` flag for valid answers only; it carries no raw typed
   text and no invalid dispositions. The Roost highlights the player's valid
   answer and shows the crown pick, but cannot show what was typed on an
   invalid round. No endpoint was invented.

### Other build notes

- **GSAP vendored:** `client/vendor/gsap.min.js` (3.15.0), no CDN. Loaded before
  `app.js`; if `window.gsap` is absent every animation degrades to a plain DOM
  fallback and the game stays fully playable (verified).
- **Motion:** the reveal is one `gsap.matchMedia()` timeline (climb +
  colour shift + banner/points/descriptor fade-rise); under
  `prefers-reduced-motion` it collapses to an instant reposition + fade.
  Animation never gates progression — input, advancing, and the clock run on
  session state, never tween callbacks.
- **Resume display height:** the in-play climb height is persisted per session
  in `localStorage` (display only) so a reload mid-game restores the chameleon
  position; the server remains authoritative for the final score.
- **Verification here:** a jsdom harness routed `fetch` to the in-process server
  and played start → Roost (7 rounds, 7 "you" entries, 7 crown notes), plus the
  no-GSAP fallback, paused→cookie→online retry, invalid-with-time-remaining
  (both flag settings), and the 3-2-1 → input handoff — all with no console
  errors. The real browser/listen smoke runs externally (sockets are blocked in
  this sandbox).

## Production fix — Clef sees the answer (Muse live verification, 2026-11-29)

**Bug.** Clef decides validity and tier, but the state built for it contained
only the prompt (text, bracket rules, rules, tips) and the tier exemplars — no
answer. `buildClefState` did not even accept one, and `live.js` `clef(req)` and
`pipeline.js` dropped the answer before the call. Consequence on the deployed
app: validity and tier were per-prompt constants. "tiger" for *Name a creature
that climbs trees* judged Groundhog/+10; every ladder answer on the plant/fungus
prompt judged invalid; "binturong" (a crown exemplar) judged Peacock. d3-flash
and MiniCPM were unaffected — they already receive the answer. The mock gateway
keys fixtures off `req` and never reads the state string, so the unit suite
could not see it.

**Fix.**
- `buildClefState` now takes `normalizedAnswer`, `canonical`, `canonicalId` and
  emits an `Answer:` line after the rules block and before the exemplars:
  resolved `Answer: <canonical> (canonical_id: <id>; as answered: <raw>)`, else
  `Answer: <raw>`. The answer line is part of the never-trimmed block; exemplar
  trimming (3→2→1→0 per tier) is unchanged, and at `keep = 0` the state is
  rules + answer line with no exemplar section.
- `live.js` `clef(req)` forwards `req.normalized_answer`, `req.canonical_id`,
  `req.canonical` into `buildClefState`.
- `pipeline.js` adds `canonical` (already in scope in `judgeAnswer`) to the
  `gateway.clef({...})` request.
- `judgeVersion` default bumped `judge-1` → `judge-2`. Verdicts cached under the
  answer-blind judge are poisoned (per-prompt constants stored per canonical and
  per raw answer), so the bump orphans both judgment caches. `resolutionVersion`
  is unchanged — resolution was never blind.

**Tests.** `buildClefState` regression tests: resolved and unresolved answer-line
forms, two different answers to the same prompt produce different states, and
the answer line survives the tightest token budget (exemplars trimmed to 0).
No thresholds, pack format, client, or API changed.

## Production fix — d3 gate never vetoes an exact ladder match (2026-11-29)

**Bug.** Deployed logs showed plant/fungus-prompt answers dying at the
d3-flash gate with a lone `d3` line and no Clef call — including verbatim
ladder entries (chaga, mistletoe, ghost orchid; orchid, Rafflesia, moss).
Replaying the same requests locally gave relevance ≈ 0.96–0.98, so the
`relevant < 0.5` outcome did not reproduce from request content, but the
design flaw was real: a relevance wobble could veto an answer that exactly
matches a ladder entry, and an exact match is definitionally relevant.

**Fix.** In `src/pipeline.js`, when `d3.relevant` is false, the gate now
checks the fuzzy ballot (`candidates`, already computed) for an exact match
(`exact: true` from `rankCandidates`). If one exists it falls through to the
normal flow (d3 choice / MiniCPM / Clef) instead of returning invalid. With
no exact match the gate behaves exactly as before: invalid,
`resolution_source: "d3_flash"`, no further calls. Thresholds, choice
handling, caching, and the Clef answer-in-state fix are untouched.

**Tests.** Mock d3 forced to `relevant: false` with an exact-match ballot →
the answer resolves to that canonical and the verdict comes from Clef; the
same veto with no exact match → still invalid at the gate, zero Clef and
MiniCPM calls. Together with the Clef fix this restores the q1 acceptance
cases (chaga/moss → valid).

## Production fix — reference dataset for Clef (judge-3, 2026-11-29)

**Why.** Clef calibrated from only 3 exemplars per tier and tiered
under-confidently in live play. Packs may now carry a per-prompt
`reference_answers` dataset: canonical names banded by the five non-crown
tiers, 10 per band for Groundhog/Peacock/Squirrel/Sloth/Tarsier (fewer only
where a domain honestly cannot fill the band; the Jupiter prompt has 4
Groundhog references). A reference name need not be a ladder entry, so
off-ladder answers are judged against a real familiarity distribution. The
dataset does double duty: it calibrates Clef, and every reference is seeded
into the verdict cache so a player who gives one gets an instant,
deterministic author-band verdict.

**Validation (`src/pack.js`).** When present, `reference_answers` must be an
object with exactly the five non-crown tier keys, each an array of 4–10
non-empty strings. Within a prompt a normalized reference may not collide with
a ladder entry of a different tier, nor appear in two bands; same-tier overlap
with a ladder canonical is allowed. Absent is valid, so seed-001 and live-001
are unchanged.

**Calibration (`buildClefState`).** The state gains a
`Reference answers by tier (calibration only):` block after the exemplars.
Under the token budget, references degrade first (per band 10 → 6 → 3 →
omitted), then exemplars (3 → 2 → 1 → 0); the `Answer:` line is never trimmed.
With no references the produced state is byte-identical to judge-2. References
are calibration only: they never enter d3's ballot and are not resolution
candidates.

**Cache semantics (`src/admin.js`, `src/pipeline.js`).** On store (admin
upload and the seed loader) and on an idempotent boot pass over every verified
pack, each reference name is inserted into the existing
`unmatched_judgment_cache` as an author judgment — `valid = true`, `tier` =
its band, `borderline = false`, `probabilities_json = {"<band>": 1}` — keyed by
`(pack_id, question_index, normalized name, judgeVersionFor(config, pack))`,
INSERT-or-ignore so a live-judged row is never overwritten. The pipeline probes
that cache right after the resolution-cache step and before the d3 gate, so a
reference answer can never be vetoed as irrelevant. Ladder exacts are excluded
from the early probe and keep the ladder path (resolution cache / d3 /
judgment), so canonical ids and overrides still apply. Manual overrides key on
`canonical_id` and therefore do not apply to reference-only answers — an
accepted limitation: their band comes from the pack author. Matching is
exact-after-normalization; surface variants fall through to the normal pipeline
where the dataset still calibrates Clef.

**Version.** `judgeVersion` default bumped `judge-2` → `judge-3`; judge-2
verdicts were computed without references. `resolutionVersion` is untouched.

**Tests.** Validator accept/reject cases (missing band, 3-name, 11-name,
cross-tier collision, duplicate band, same-tier overlap, absent field); state
builder (reference block, answer-only difference, references trimmed before
exemplars drop below 3, tightest budget keeps the answer, no-dataset state
byte-identical); cache seeding (one row per reference, zero-call reference
verdict, d3-irrelevant reference still valid, ladder-canonical keeps the ladder
path, re-seed never overwrites, judge bump re-seeds). The `pack-muse-001.json`
fixture validates and seeds 344 rows.
