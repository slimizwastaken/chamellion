// Central configuration. Everything operator-tunable comes from the environment.
// No secrets are ever hard-coded here.

function bool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const v = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}

function num(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env = process.env) {
  const modelMode = (env.MODEL_MODE || "mock").trim().toLowerCase();
  if (!["mock", "live"].includes(modelMode)) {
    throw new Error(`MODEL_MODE must be "mock" or "live", got "${modelMode}"`);
  }
  const adjudicationTimeoutMs = num(env.ADJUDICATION_TIMEOUT_MS, 7000);

  return {
    // Server
    host: env.HOST || "0.0.0.0",
    port: num(env.PORT, 8080),
    databasePath: env.DATABASE_PATH || "./data/chamelion.db",
    adminToken: env.ADMIN_TOKEN || "",
    requestBodyLimitBytes: num(env.REQUEST_BODY_LIMIT_BYTES, 1024 * 1024),

    // Game timing (server-authoritative)
    roundSeconds: num(env.ROUND_SECONDS, 25),
    countdownSeconds: num(env.COUNTDOWN_SECONDS, 3),
    adjudicationTimeoutMs,
    // Per-call-site timeouts. Judging must fit the adjudication budget; offline
    // generation may legitimately take minutes.
    judgingTimeoutMs: num(env.JUDGING_TIMEOUT_MS, adjudicationTimeoutMs),
    packgenTimeoutMs: num(env.PACKGEN_TIMEOUT_MS, 300000),
    invalidAfterDeadlineFloorMs: num(env.INVALID_AFTER_DEADLINE_FLOOR_MS, 5000),

    // Model routing
    modelMode,
    tokenFactoryBaseUrl: env.TOKENFACTORY_BASE_URL || "",
    tokenFactoryApiKey: env.TOKENFACTORY_API_KEY || "",
    // Offline pack tooling only (never used by the deployed server)
    omniRouteBaseUrl: env.OMNIROUTE_BASE_URL || "",
    omniRouteApiKey: env.OMNIROUTE_API_KEY || "",
    generatorModel: env.GENERATOR_MODEL || "gpt-6.1-terra",
    generatorThinking: env.GENERATOR_THINKING || "low",
    verifierModel: env.VERIFIER_MODEL || "deepseek-v4.1-flash",
    d3Model: env.D3_MODEL || "d3-flash",
    clefModel: env.CLEF_MODEL || "Clef",
    miniCpmModel: env.MINICPM_MODEL || "MiniCPM-V-4.7-35B-A3B",

    // Judging thresholds / flags
    borderlineMargin: num(env.BORDERLINE_MARGIN, 0.15),
    d3MinConfidence: num(env.D3_MIN_CONFIDENCE, 0.5),
    climbOnValidOnly: bool(env.CLIMB_ON_VALID_ONLY, true),
    autocorrectConfirm: bool(env.AUTOCORRECT_CONFIRM, false),
    stateTokenLimit: num(env.STATE_TOKEN_LIMIT, 32768),

    // Fixtures / seed
    fixturesDir: env.FIXTURES_DIR || "./fixtures",
    seedPacksDir: env.SEED_PACKS_DIR || "./fixtures/packs",
    clientDir: env.CLIENT_DIR || "./client",

    // Versions stamped into packs / cache keys
    schemaVersion: env.PACK_SCHEMA_VERSION || "2.0.0",
    promptVersion: env.PROMPT_VERSION || "2.0.0",
    generatorPromptVersion: env.GENERATOR_PROMPT_VERSION || "gen-prompt-3.0.0",
    verifierPromptVersion: env.VERIFIER_PROMPT_VERSION || "ver-prompt-2.0.0",
    resolutionVersion: env.RESOLUTION_VERSION || "res-1",
    judgeVersion: env.JUDGE_VERSION || "judge-1",

    // Logging
    logStateSizes: bool(env.LOG_STATE_SIZES, true),
  };
}
