import { noteAsk, notingAsks } from "./exam-asks.mjs";

export class EvalBudgetExceeded extends Error {
  constructor(spentUsd, estimateUsd, capUsd) {
    super(
      `EVAL_BUDGET_WOULD_EXCEED 已花 ${spentUsd.toFixed(4)} 美元，下一次最多再花 ${estimateUsd.toFixed(4)} 美元，会超过上限 ${capUsd} 美元，所以不发`,
    );
    this.name = "EvalBudgetExceeded";
    this.spentUsd = spentUsd;
    this.estimateUsd = estimateUsd;
    this.capUsd = capUsd;
  }
}

export class EvalCapTooTight extends Error {
  constructor({ spentUsd, done, total, projectedUsd, capUsd }) {
    super(
      `EVAL_CAP_TOO_TIGHT 做完 ${done}/${total} 题次花了 ${spentUsd.toFixed(4)} 美元，照这样做完全部并给最后一次请求留足预留要 ${projectedUsd.toFixed(4)} 美元，上限只有 ${capUsd} 美元，所以现在就停；把上限提到 ${(Math.ceil(projectedUsd * 100) / 100).toFixed(2)} 美元以上再跑`,
    );
    this.name = "EvalCapTooTight";
    this.projectedUsd = projectedUsd;
    this.capUsd = capUsd;
  }
}

const SAFETY = 1.25;

function perToken(price, name) {
  const value = price[name];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error(`EVAL_BUDGET_PRICE_INVALID ${name}`);
  return value / 1_000_000;
}

export function createEvalBudget({ capUsd, price }) {
  if (!(typeof capUsd === "number" && Number.isFinite(capUsd) && capUsd > 0))
    throw new Error("EVAL_BUDGET_CAP_REQUIRED");
  const ratesOf = (value) => ({
    input: perToken(value, "input"),
    output: perToken(value, "output"),
    cacheRead: perToken(value, "cacheRead"),
    cacheWrite: perToken(value, "cacheWrite"),
  });
  const defaultRates = ratesOf(price);
  let spentUsd = 0;
  let bytesPerToken = 1;
  let lowestObserved = Number.POSITIVE_INFINITY;
  let reserved = 0;
  let lastEstimateUsd = 0;

  const estimateUsd = ({ requestBytes, maxOutputTokens, price: own, extraUsd = 0 }) => {
    const rates = own ? ratesOf(own) : defaultRates;
    if (!(Number.isInteger(requestBytes) && requestBytes >= 0))
      throw new Error("EVAL_BUDGET_REQUEST_BYTES_REQUIRED");
    if (!(Number.isInteger(maxOutputTokens) && maxOutputTokens > 0))
      throw new Error("EVAL_BUDGET_MAX_OUTPUT_REQUIRED");
    return (
      Math.ceil(requestBytes / bytesPerToken) * Math.max(rates.input, rates.cacheWrite) +
      maxOutputTokens * rates.output +
      extraUsd
    );
  };

  const costOf = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0 }, rates) =>
    input * rates.input +
    output * rates.output +
    cacheRead * rates.cacheRead +
    cacheWrite * rates.cacheWrite;

  return {
    get capUsd() {
      return capUsd;
    },
    get spentUsd() {
      return spentUsd;
    },
    estimateUsd,
    admit(request) {
      const estimate = estimateUsd(request);
      if (spentUsd + reserved + estimate > capUsd)
        throw new EvalBudgetExceeded(spentUsd + reserved, estimate, capUsd);
      reserved += estimate;
      lastEstimateUsd = estimate;
      let settled = false;
      return {
        estimateUsd: estimate,
        settle(usage) {
          if (settled) throw new Error("EVAL_BUDGET_ALREADY_SETTLED");
          settled = true;
          reserved -= estimate;
          if (usage === undefined) {
            spentUsd += estimate;
            return estimate;
          }
          const cost = costOf(usage, request.price ? ratesOf(request.price) : defaultRates);
          spentUsd += cost;
          const inputTokens = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
          if (inputTokens > 0 && request.requestBytes > 0) {
            const observed = request.requestBytes / inputTokens / SAFETY;
            lowestObserved = Math.min(lowestObserved, observed);
            bytesPerToken = Math.max(1, lowestObserved);
          }
          return cost;
        },
      };
    },
    finishedRuns(done, total) {
      if (!(Number.isInteger(done) && Number.isInteger(total) && done > 0 && done <= total))
        throw new Error("EVAL_BUDGET_PROGRESS_INVALID");
      if (done > Math.max(1, Math.floor(total / 2)) || done === total) return;
      const projectedUsd = (spentUsd / done) * total + lastEstimateUsd;
      if (projectedUsd > capUsd)
        throw new EvalCapTooTight({ spentUsd, done, total, projectedUsd, capUsd });
    },
    spendFixed(usd) {
      if (!(typeof usd === "number" && Number.isFinite(usd) && usd >= 0))
        throw new Error("EVAL_BUDGET_FIXED_COST_INVALID");
      if (spentUsd + reserved + usd > capUsd)
        throw new EvalBudgetExceeded(spentUsd + reserved, usd, capUsd);
      spentUsd += usd;
    },
  };
}

function usageObjects(value, found) {
  if (Array.isArray(value)) {
    for (const item of value) usageObjects(item, found);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "usage" && inner !== null && typeof inner === "object") found.push(inner);
    else usageObjects(inner, found);
  }
}

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function usageFromResponseText(text) {
  const documents = [];
  const whole = text.trim();
  if (whole.startsWith("{")) documents.push(whole);
  else
    for (const line of text.split("\n")) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (data.startsWith("{")) documents.push(data);
    }
  const found = [];
  for (const document of documents) {
    try {
      usageObjects(JSON.parse(document), found);
    } catch {}
  }
  if (found.length === 0) return undefined;
  const most = (pick) => Math.max(0, ...found.map((usage) => count(pick(usage))));
  const anthropicInput = most((usage) => usage.input_tokens);
  const cacheWrite = most((usage) => usage.cache_creation_input_tokens);
  const anthropicRead = most((usage) => usage.cache_read_input_tokens);
  const prompt = most((usage) => usage.prompt_tokens);
  const openAiRead = most((usage) => usage.prompt_tokens_details?.cached_tokens);
  const output = Math.max(
    most((usage) => usage.output_tokens),
    most((usage) => usage.completion_tokens),
  );
  if (prompt > 0)
    return {
      input: Math.max(0, prompt - openAiRead),
      cacheRead: openAiRead,
      cacheWrite: 0,
      output,
    };
  return { input: anthropicInput, cacheRead: anthropicRead, cacheWrite, output };
}

export async function budgetedFetch(budget, url, init, options = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const body = typeof init.body === "string" ? init.body : "";
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("EVAL_BUDGET_JSON_BODY_REQUIRED");
  }
  if (notingAsks()) return noteAsk(String(url), body);
  const admission = budget.admit({
    requestBytes: Buffer.byteLength(body),
    maxOutputTokens: options.maxOutputTokens ?? parsed.max_tokens ?? parsed.max_completion_tokens,
    ...(options.price ? { price: options.price } : {}),
  });
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    admission.settle({});
    throw error;
  }
  const text = await response.text().catch(() => "");
  admission.settle(response.ok ? usageFromResponseText(text) : {});
  return new Response(text, { status: response.status, headers: response.headers });
}

export function perMillion(perTokenPrice) {
  return {
    input: perTokenPrice.input * 1_000_000,
    output: perTokenPrice.output * 1_000_000,
    cacheRead: perTokenPrice.cacheRead * 1_000_000,
    cacheWrite: (perTokenPrice.cacheWrite ?? perTokenPrice.input) * 1_000_000,
  };
}

export function unlessOverBudget(error) {
  if (error instanceof EvalBudgetExceeded) throw error;
  return error;
}
