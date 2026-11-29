// Fuzzy similarity is used ONLY to propose candidate cache keys and the five
// d3-flash ballot slots. It never adjudicates correctness.

function bigrams(text) {
  const s = ` ${text} `;
  const out = new Map();
  for (let i = 0; i < s.length - 1; i += 1) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) || 0) + 1);
  }
  return out;
}

// Sorensen-Dice coefficient over character bigrams, in [0, 1].
export function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const n of ga.values()) totalA += n;
  for (const n of gb.values()) totalB += n;
  for (const [g, n] of ga) {
    if (gb.has(g)) overlap += Math.min(n, gb.get(g));
  }
  return (2 * overlap) / (totalA + totalB);
}

// Build a searchable index from one prompt's ladder. A tier is a property of
// (prompt, answer), so the index is always per-prompt. Each entity keeps its
// canonical and alias normalized forms; exact strings belong to exactly one
// entity within the prompt (enforced by pack validation).
export function buildIndex(prompt, normalizeFn) {
  const ladder = prompt && Array.isArray(prompt.ladder) ? prompt.ladder : [];
  const entities = ladder.map((entry) => {
    const forms = new Set();
    forms.add(normalizeFn(entry.canonical));
    for (const alias of entry.aliases || []) forms.add(normalizeFn(alias));
    return {
      canonical_id: entry.canonical_id,
      canonical: entry.canonical,
      tier: entry.tier,
      forms: [...forms].filter(Boolean),
    };
  });
  return { entities };
}

// Rank distinct entities by best similarity across their forms. Returns at most
// `limit` candidates, deduplicated by canonical_id, exact matches first.
export function rankCandidates(index, normalized, limit = 5) {
  const scored = index.entities.map((entity) => {
    let best = 0;
    let exact = false;
    for (const form of entity.forms) {
      if (form === normalized) {
        exact = true;
        best = 1;
      } else {
        const s = similarity(normalized, form);
        if (s > best) best = s;
      }
    }
    return { entity, score: best, exact };
  });
  scored.sort((x, y) => {
    if (y.score !== x.score) return y.score - x.score;
    return x.entity.canonical_id.localeCompare(y.entity.canonical_id);
  });
  return scored.slice(0, limit).map((s) => ({
    canonical_id: s.entity.canonical_id,
    canonical: s.entity.canonical,
    tier: s.entity.tier,
    score: Number(s.score.toFixed(4)),
    exact: s.exact,
  }));
}
