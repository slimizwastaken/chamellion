// Tier vocabulary, points, and final bearing bands. These names and thresholds
// are locked by the spec and must be preserved in UI and pack data.

export const TIERS = [
  "Groundhog",
  "Peacock",
  "Squirrel",
  "Sloth",
  "Tarsier",
  "One in a Chamellion",
];

// The five non-crown bands. Reference datasets calibrate these; the crown tier
// is anchored by the crown pick and crown ladder entries, so it has no band.
export const REFERENCE_TIERS = TIERS.filter((t) => t !== "One in a Chamellion");

export const TIER_POINTS = {
  Groundhog: 10,
  Peacock: 15,
  Squirrel: 30,
  Sloth: 60,
  Tarsier: 85,
  "One in a Chamellion": 100,
};

export const TIER_ORDER = Object.fromEntries(TIERS.map((t, i) => [t, i]));

// Published final bands. Note Peacock is a scoring tier but is not a final band.
export const BANDS = [
  { band: "Groundhog", min: 0, max: 150 },
  { band: "Squirrel", min: 151, max: 250 },
  { band: "Sloth", min: 251, max: 350 },
  { band: "Tarsier", min: 351, max: 449 },
  { band: "One in a Chamellion", min: 450, max: Infinity },
];

export function bandForScore(score) {
  const s = Number(score) || 0;
  for (const b of BANDS) {
    if (s >= b.min && s <= b.max) return b.band;
  }
  return "Groundhog";
}

export function isTier(value) {
  return typeof value === "string" && Object.hasOwn(TIER_ORDER, value);
}

// "Round down" always means the lower tier in the published ascending order.
export function lowerTier(a, b) {
  if (!isTier(a)) return isTier(b) ? b : null;
  if (!isTier(b)) return a;
  return TIER_ORDER[a] <= TIER_ORDER[b] ? a : b;
}

export function pointsForTier(tier) {
  return isTier(tier) ? TIER_POINTS[tier] : 0;
}
