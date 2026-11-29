// Deterministic text normalization: case, diacritics, punctuation, leading
// articles, and simple plurals. No model call, no randomness.

const LEADING_ARTICLES = new Set(["a", "an", "the"]);

export function stripDiacritics(text) {
  return text.normalize("NFKD").replace(/\p{M}+/gu, "");
}

function singularize(word) {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return word.slice(0, -3) + "y";
  if (word.endsWith("oes")) return word.slice(0, -2);
  if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ss")) return word;
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

export function normalize(raw) {
  if (typeof raw !== "string") return "";
  let text = stripDiacritics(raw).toLowerCase();
  text = text.replace(/['’]/g, "");
  text = text.replace(/[^a-z0-9]+/g, " ").trim();
  if (!text) return "";
  const words = text.split(/\s+/).filter(Boolean);
  while (words.length > 1 && LEADING_ARTICLES.has(words[0])) words.shift();
  return words.map(singularize).join(" ");
}
