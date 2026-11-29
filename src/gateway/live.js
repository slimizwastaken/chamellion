import { TIERS } from "../tiers.js";
import {
  buildClefState,
  buildD3State,
  d3Questions,
  clefQuestions,
  extractNoul,
  extractChoice,
  requireAllTiers,
  argmax,
  estimateTokens,
} from "./systemone.js";

// Live gateway. NEVER exercised by the build agent; the reviewer runs live
// verification. Wire shapes are confirmed against Token Factory (see
// DECISIONS.md).
//
// Runtime judging calls AMD Token Factory directly:
//   - POST {TOKENFACTORY_BASE_URL}/v1/systemone  (d3-flash, Clef)
//   - POST {TOKENFACTORY_BASE_URL}/v1/chat/completions (MiniCPM)
// Offline pack generation uses OmniRoute.

function requireEnv(config, ...keys) {
  const missing = keys.filter((k) => !config[k]);
  if (missing.length) throw new Error(`live gateway missing config: ${missing.join(", ")}`);
}

// Per-call-site timeouts: judging must fit the adjudication budget, while
// offline generation may legitimately take minutes. There is no shared default.
async function postJson(url, apiKey, body, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("postJson requires an explicit positive timeoutMs");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`model endpoint ${url} returned ${res.status}: ${text.slice(0, 500)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function stripCodeFence(text) {
  let out = text;
  const leading = out.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/);
  if (leading) out = out.slice(leading[0].length);
  const trailing = out.match(/\r?\n?[ \t]*```[ \t]*$/);
  if (trailing) out = out.slice(0, out.length - trailing[0].length);
  return out.trim();
}

function outermostObjectSpan(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

// Routes cannot be trusted to honor response_format: json_object. Some models
// (e.g. GLM) wrap JSON in a markdown fence, so parse tolerantly: trim, strip a
// ```/```json fence, then fall back to the outermost { ... } span. If nothing
// parses, throw the original parse error.
export function parseModelJson(content) {
  const text = String(content ?? "").trim();
  if (!text) throw new SyntaxError("model returned empty content");
  const unfenced = stripCodeFence(text);
  try {
    return JSON.parse(unfenced);
  } catch (err) {
    const span = outermostObjectSpan(unfenced);
    if (span && span !== unfenced) {
      return JSON.parse(span);
    }
    throw err;
  }
}

export function createLiveGateway(config, logger = console) {
  const counts = { d3_flash: 0, clef: 0, minicpm: 0, generator: 0, verifier: 0 };
  const log = [];

  // Token Factory credentials are only needed for judging. Offline packgen must
  // work with only OmniRoute credentials.
  function ensureTokenFactory() {
    requireEnv(config, "tokenFactoryBaseUrl", "tokenFactoryApiKey");
  }

  function logState(entry) {
    log.push({ ...entry, at: Date.now() });
    if (config.logStateSizes) logger.error(`[systemone] ${JSON.stringify(entry)}`);
  }

  async function systemOne(state, questions, stage) {
    ensureTokenFactory();
    const tokens = estimateTokens(state);
    logState({ stage, state_tokens: tokens, token_limit: config.stateTokenLimit });
    if (tokens > config.stateTokenLimit) {
      throw new Error(`${stage} state exceeds token limit (${tokens} > ${config.stateTokenLimit})`);
    }
    const url = `${config.tokenFactoryBaseUrl.replace(/\/$/, "")}/v1/systemone`;
    return postJson(
      url,
      config.tokenFactoryApiKey,
      {
        model: stage === "d3" ? config.d3Model : config.clefModel,
        state,
        questions,
      },
      config.judgingTimeoutMs,
    );
  }

  async function d3Flash(req) {
    ensureTokenFactory();
    counts.d3_flash += 1;
    const state = buildD3State(req);
    const questions = d3Questions(req.candidates);
    const response = await systemOne(state, questions, "d3");

    const relevance = extractNoul(response, "relevant");
    const relevant = relevance >= 0.5;
    const choiceProbs = extractChoice(response, "choice");
    const { key: choice, value: confidence } = argmax(choiceProbs, "none_of_these");
    const candidateId = choice === "none_of_these" ? null : choice;
    return { relevant, candidate_id: candidateId, choice, confidence };
  }

  async function clef(req) {
    ensureTokenFactory();
    counts.clef += 1;
    const { state } = buildClefState({
      prompt: req.prompt,
      exemplars: req.exemplars,
      references: req.reference_answers,
      tokenLimit: config.stateTokenLimit,
      log: logState,
      normalizedAnswer: req.normalized_answer,
      canonical: req.canonical,
      canonicalId: req.canonical_id,
    });
    const response = await systemOne(state, clefQuestions(), "clef");

    // Clef's noul answer carries the probability only under `noul`.
    const validity = extractNoul(response, "valid");
    const valid = validity >= 0.5;
    const raw = requireAllTiers(extractChoice(response, "tier"));
    const probabilities = Object.fromEntries(TIERS.map((t) => [t, raw[t]]));
    const { key: topTier } = argmax(probabilities, null);
    return {
      valid,
      tier: valid ? topTier : null,
      probabilities,
    };
  }

  async function miniCPM(req) {
    ensureTokenFactory();
    counts.minicpm += 1;
    const url = `${config.tokenFactoryBaseUrl.replace(/\/$/, "")}/v1/chat/completions`;
    const candidates = (req.candidates || [])
      .map((c) => `${c.canonical_id} = ${c.canonical}`)
      .join("\n");
    const response = await postJson(
      url,
      config.tokenFactoryApiKey,
      {
        model: config.miniCpmModel,
        messages: [
          {
            role: "system",
            content:
              "You map a player's answer to a canonical answer id. You may fix surface spelling but never change entity identity. Reply with strict JSON {\"canonical_id\": string|null, \"confidence\": number}. If uncertain, return null.",
          },
          {
            role: "user",
            content: `Prompt: ${req.prompt.text}\nAnswer: ${req.normalized_answer}\nCandidates:\n${candidates}`,
          },
        ],
        response_format: { type: "json_object" },
      },
      config.judgingTimeoutMs,
    );
    const content = response?.choices?.[0]?.message?.content ?? "{}";
    let parsed;
    try {
      parsed = parseModelJson(content);
    } catch {
      parsed = { canonical_id: null, confidence: 0 };
    }
    return {
      canonical_id: typeof parsed.canonical_id === "string" ? parsed.canonical_id : null,
      confidence: Number(parsed.confidence) || 0,
    };
  }

  // One prompt object per call (L8). The generator is asked for a single prompt
  // for a given question_index/theme; the pack is assembled by the caller.
  async function generatePrompt(req) {
    counts.generator += 1;
    requireEnv(config, "omniRouteBaseUrl", "omniRouteApiKey");
    const url = `${config.omniRouteBaseUrl.replace(/\/$/, "")}/v1/chat/completions`;
    const response = await postJson(
      url,
      config.omniRouteApiKey,
      {
        model: config.generatorModel,
        thinking: config.generatorThinking,
        messages: [
          { role: "system", content: req.system_prompt },
          { role: "user", content: req.user_prompt },
        ],
        response_format: { type: "json_object" },
      },
      config.packgenTimeoutMs,
    );
    const content = response?.choices?.[0]?.message?.content ?? "{}";
    return parseModelJson(content);
  }

  async function verifyPack(req) {
    counts.verifier += 1;
    requireEnv(config, "omniRouteBaseUrl", "omniRouteApiKey");
    const url = `${config.omniRouteBaseUrl.replace(/\/$/, "")}/v1/chat/completions`;
    const response = await postJson(
      url,
      config.omniRouteApiKey,
      {
        model: config.verifierModel,
        messages: [
          { role: "system", content: req.system_prompt },
          { role: "user", content: req.user_prompt },
        ],
        response_format: { type: "json_object" },
      },
      config.packgenTimeoutMs,
    );
    const content = response?.choices?.[0]?.message?.content ?? "{}";
    return parseModelJson(content);
  }

  return {
    mode: "live",
    counts,
    log,
    d3Flash,
    miniCPM,
    clef,
    generatePrompt,
    verifyPack,
    snapshotCounts() {
      return { ...counts };
    },
    resetCounts() {
      for (const k of Object.keys(counts)) counts[k] = 0;
    },
  };
}
