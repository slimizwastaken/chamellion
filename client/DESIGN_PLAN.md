# Chamellion client — design plan (Phase 1)

Status: plan only. No client code changed yet. Reviewed before build.

## The subject, audience, and job

Chamellion is a single-player word game. Each round asks for a creature, plant,
or tree; the answer is graded into one of six rarity tiers, and the player
climbs a tree by points × 10 metres across seven rounds. A perfect run is
7,000 m (`MAX_SCORE = 700`). The final screen gives a total height, a bearing
band, and The Roost — every prompt's answers grouped by tier with trivia.

- Audience: casual word-game players on phone and desktop, one short session.
- Primary job: make the rarity ladder legible and fun in one glance, so the
  player wants one more round.
- The memorable element: a chameleon that recolours to the verdict's tier and
  climbs the tree. Everything else stays quiet so that moment lands.

## Design principles (what makes this Chamellion, not a dashboard)

1. **The tree is the scoreboard.** Height *is* the score: the chameleon's
   position on the trunk is your progress, the top is a perfect 7,000 m. No
   separate score bar competes with it.
2. **Colour is taxonomy.** Six tier colours are the only saturated colours on
   the page. You learn the ladder by its colours.
3. **The chameleon is the verdict.** On a valid answer it climbs and shifts to
   the tier colour. The reveal is the chameleon's performance, not a toast.
4. **Field-guide voice.** A naturalist's serif for display, plain sans for UI,
   copy written like a leaflet about creatures — not SaaS chrome.
5. **One gradient, earned.** Only the *One in a Chamellion* chameleon is
   iridescent. Every other surface is flat, disciplined colour.
6. **Motion is the climb.** One orchestrated GSAP timeline per verdict;
   everything else is instant or a quiet fade.

## Palette

The base is a light canopy — sky through leaves, bark, and leaf — deliberately
neither cream-and-terracotta nor near-black-with-acid.

### Base (6 tokens)

| Token | Hex | Role |
|---|---|---|
| `--sky` | `#C6D9CE` | Page background: pale celadon, the sky through leaves |
| `--surface` | `#EDF3EA` | The "clearing" panel: sunlit leaf, a cool green-white (not cream) |
| `--ink` | `#3A2E26` | Primary text: warm bark brown |
| `--ink-soft` | `#6E5F51` | Secondary text, rules, trivia, hairline rules |
| `--leaf` | `#2E5B45` | Deep leaf green: primary buttons, tree trunk, strong structure |
| `--sun` | `#E3C877` | Dappled gold: timer fill, focus ring, the crown highlight |

Derived (not separate choices): `--line: color-mix(in oklab, var(--ink-soft) 30%, transparent)`.

### Tier colours (the design system)

| Tier | Token | Hex | Read |
|---|---|---|---|
| Groundhog | `--tier-groundhog` | `#7A5A40` | earthy bark brown |
| Peacock | `--tier-peacock` | `#16786B` | iridescent teal-green |
| Squirrel | `--tier-squirrel` | `#B05E27` | warm amber/rust |
| Sloth | `--tier-sloth` | `#5E7A34` | moss green |
| Tarsier | `--tier-tarsier` | `#5B4C96` | nocturnal violet |
| One in a Chamellion | `--tier-crown` | `linear-gradient(100deg,#16786B 0%,#5E7A34 35%,#B05E27 65%,#5B4C96 100%)` | the chameleon showing off — the one allowed gradient |

Contrast rule: tier colours are used as fills, bands, dots, and the chameleon's
body — not as small body text. Tier *names* are set in `--ink` next to a colour
swatch; a tier banner carries its colour as background with `--ink` or white
chosen per contrast.

## Type

Two system stacks, no webfonts (self-contained), clearly distinct:

- **Display — naturalist serif:** `"Iowan Old Style", "Palatino Linotype",
  Palatino, "Book Antiqua", "URW Palladio L", Georgia, serif`. Used for the
  wordmark, prompt text, tier names, the big height number, and the 3-2-1
  numerals.
- **Body — humanist sans:** `"Avenir Next", "Segoe UI", system-ui,
  -apple-system, "Helvetica Neue", Arial, sans-serif`. Used for rules, tips,
  trivia, timer, progress, inputs, buttons, labels.

Scale (rem): `xs .75 · sm .875 · base 1 · md 1.15 · lg 1.4 · xl 1.9 · 2xl 2.6 ·
display clamp(2.6rem, 6vw, 4.5rem)`. Line length capped at ~62ch for body,
~40ch for prompts. Left-aligned and ragged-right everywhere; only the tree
axis and the countdown/height numerals are centred.

## Layout concept

The tree is the page spine, not a card widget. Desktop is a two-column
"scene": the tree on the left (~38%), the sunlit clearing on the right (~62%).
Mobile keeps the tree as a slim left rail (~68px) so the climb stays visible
without eating the answer clock; the clearing fills the rest. Nothing overlays
the input.

```
desktop                                  mobile
┌───────────────────────────────┐        ┌───────────────────┐
│ Chamellion      Question 3/7  │        │ Chamellion   3/7  │
├──────────────┬────────────────┤        ├────┬──────────────┤
│   TREE       │   CLEARING     │        │tree│  clearing    │
│  chameleon   │  prompt/timer  │        │rail│  prompt      │
│  7k…1k       │  input/verdict │        │ 🦎 │  input       │
└──────────────┴────────────────┘        └────┴──────────────┘
```

### 1. Start

```
┌───────────────────────────────────────────────┐
│ Chamellion                                     │
├───────────────┬───────────────────────────────┤
│      (canopy) │  Name creatures, plants and    │
│        │ 7k   │  trees. The rarer the answer,  │
│        │      │  the higher you climb.         │
│        │ 5k   │                               │
│        │      │  Seven questions. One climb.   │
│        │ 3k   │                               │
│        │ 1k   │  ┌─────────────────────────┐   │
│      🦎(base) │  │          Play           │   │
│               │  └─────────────────────────┘   │
└───────────────┴───────────────────────────────┘
```

### 2. Question (with 3-2-1 countdown)

```
┌───────────────────────────────────────────────┐
│ Chamellion                     Question 3 of 7 │
├───────────────┬───────────────────────────────┤
│        │ 7k   │ ▓▓▓▓▓▓▓▓▓▓▓▓░░░░░   0:12 left │  sunbeam bar drains
│        │      │                               │
│        │ 5k   │ Name a creature that          │  serif, xl
│        │      │ climbs trees.                 │
│        │ 3k   │                               │
│        │      │ One specific creature per     │  rules, sans sm
│        │ 1k   │ answer. Tip: think beyond     │
│      🦎       │ monkeys.                      │
│               │ ┌───────────────────┐ ┌─────┐ │
│               │ │ Type your answer  │ │Answer│ │
│               │ └───────────────────┘ └─────┘ │
└───────────────┴───────────────────────────────┘
   countdown overlay (pointer-events:none):  big serif "3" → "2" → "1" → "Go!"
```

### 3. Judging (diegetic throbber)

```
┌───────────────────────────────────────────────┐
│ Chamellion                     Question 3 of 7 │
├───────────────┬───────────────────────────────┤
│        │ 7k   │ Name a creature that climbs   │
│        │      │ trees.                        │
│        │ 5k   │                               │
│        │      │   ( 🦎 listening — a slow     │  chameleon tilts/pulses
│        │ 3k   │     tilt of the head )        │
│        │ 1k   │   Judging your answer…        │  honest, quiet
│      🦎       │   [answer locked while judging]│
└───────────────┴───────────────────────────────┘
```

### 4. Verdict / reveal

```
valid
┌───────────────┬───────────────────────────────┐
│        │ 7k   │ ┌───────────────────────────┐ │
│        │      │ │  Squirrel                 │ │  banner in tier colour
│        │ 5k   │ │  +30 points · 300 m       │ │
│        │      │ └───────────────────────────┘ │
│        │ 3k   │  Gibbons brachiate through    │  trivia (see gap note)
│   🦎→(climb)  │  the canopy…                  │
│        │ 1k   │  ┌─────────────────────────┐  │
│               │  │          Next           │  │
│               │  └─────────────────────────┘  │
└───────────────┴───────────────────────────────┘

invalid
│        │      │ ┌───────────────────────────┐ │
│        │      │ │  Not quite!               │ │  quiet, no tier colour
│        │      │ │  0:09 left                │ │  remaining time kept
│        │      │ └───────────────────────────┘ │
│        │      │ ┌───────────────────┐ ┌─────┐ │  input re-enabled if time
│        │      │ │ Try another answer│ │Answer│ │
```

### 5. Paused (connection)

```
┌───────────────┬───────────────────────────────┐
│        │ 7k   │ Name a creature that climbs   │
│        │      │ trees.                        │
│        │ 5k   │ ┌───────────────────────────┐ │
│        │ 3k   │ │ Connection lost.          │ │  plain voice, calm
│        │ 1k   │ │ We saved your answer and  │ │
│      🦎(dim)  │ │ will retry shortly.       │ │
│               │ └───────────────────────────┘ │
│               │  [retry auto; input usable]   │
└───────────────┴───────────────────────────────┘
```

### 6. Results + The Roost

```
┌───────────────────────────────────────────────┐
│ Chamellion                                     │
├───────────────────────────────────────────────┤
│  3,240 m                                       │  big serif height
│  You reached Tarsier                           │  band, tier colour
│                                                │
│  The Roost                                     │
│  Name a creature that climbs trees.            │  serif prompt
│    ● Squirrel                                  │  colour dot + ink name
│        gibbon                    (you)   2     │  you highlighted
│          Gibbons brachiate through the canopy. │  trivia
│        sloth                             1     │
│    ● One in a Chamellion                       │
│        binturong                         0     │
│    Crown: binturong — rare but real…           │  pick + rationale
│    … six more prompts …                        │
│  ┌─────────────────────────┐                   │
│  │       Play again        │                   │
│  └─────────────────────────┘                   │
└───────────────────────────────────────────────┘
```

## Motion (GSAP, vendored)

- `client/vendor/gsap.min.js` (single minified file, no CDN), loaded before
  `app.js`. `app.js` checks `window.gsap`; if absent, every animation is a
  plain DOM fallback and the game is fully playable.
- One timeline per valid verdict: chameleon `y` climbs by points × 10 m with
  `power2.inOut`, body colour shifts to the tier colour, then the tier banner,
  points/metres, and trivia fade+rise in sequence. Transform + opacity only.
- `gsap.matchMedia()` with `(prefers-reduced-motion: reduce)`: the climb
  becomes an instant reposition plus a short fade; every state stays readable.
- Animation never gates progression: enabling the input, advancing, and the
  server clock are driven by session state, not by tween callbacks. Overlays
  (countdown, throbber, paused notice) are `pointer-events: none`.

## Self-critique: what read as generic, and what changed

First pass, then the revisions:

1. **Dark forest-green background with a bright green accent** — that is the
   near-black-with-acid cliché, and literally the current client
   (`#0e1a12` / `#7bd88f`). Changed to a *light* sage canopy with bark ink;
   saturation is reserved for the six tiers.
2. **The tree as a rounded card widget on the right** — SaaS-card kit. Changed
   to the tree as the page spine with no card chrome and organic silhouette.
3. **"QUESTION 03 / 07" in all caps with a monospace timer** — template chrome
   (all-caps labels, monospace small data, middle-dot meta). Changed to
   sentence-case progress and a proportional timer with a draining sunbeam bar.
4. **Tier names as coloured text chips** — contrast risk plus card-kit feel.
   Changed to ink names beside a colour swatch; colour is carried by the
   chameleon, the banner fill, and the climb marker.
5. **Gradient washes on panels** — cliché #4. Removed; the only gradient is the
   crown chameleon, because the brief says it is the chameleon showing off.
6. **Serif + cream + terracotta** — cliché #1. Avoided cream (`--surface` is a
   cool green-white) and kept rust as *one tier*, not the global accent.
7. **A big number + small label + gradient accent** as the start hero — the
   default treatment. Changed the start to the chameleon at the tree base with
   a plain one-line invitation; the height number only becomes the hero at
   results, where it is the actual outcome.

## API gaps noted, not filled

The client uses only fields the API already returns. Two design intents need
data that is not currently returned; I am noting them rather than inventing
endpoints (to be recorded in `DECISIONS.md` during build):

1. **Reveal trivia.** The valid-answer response returns `status`, `tier`,
   `points`, `message`, `deadline_at`, `climb` — but not the matched answer's
   `trivia`. The reveal will show the tier banner, points/metres, and a short
   design-owned tier descriptor; the real per-answer trivia appears in The
   Roost at results. If the server later adds `trivia` to the answer response,
   the reveal can show it with no layout change.
2. **Per-round raw/invalid answers at results.** `results.roost` lists ladder
   entries with a `you` flag for *valid* answers only; it does not include the
   raw text the player typed or invalid dispositions. The Roost can highlight
   the player's valid answer and show the crown pick, but cannot display "you
   typed X" for a round that was invalid. No new endpoint is added.

## Token names (kept as CSS custom properties for a retune round)

`--sky --surface --ink --ink-soft --leaf --sun --line`
`--tier-groundhog --tier-peacock --tier-squirrel --tier-sloth --tier-tarsier --tier-crown`
`--font-display --font-body`
`--text-xs --text-sm --text-base --text-md --text-lg --text-xl --text-2xl --text-display`
`--radius --space-1..--space-8`
