export const NETWORK_WAITS_MS = [2000, 5000, 10_000];
export const LIMIT_WAIT_VARIABLE = "GITHUB_LIMIT_WAIT_MINUTES";
const LIMIT_ROUNDS = 3;
const RESET_MARGIN_MS = 1000;
const UNTIMED_LIMIT_WAIT_MS = 60_000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const configuredLimitWait = () => (Number(process.env[LIMIT_WAIT_VARIABLE]) || 0) * 60_000;

export function limitedUntil(response, reason, now) {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const retryAfter = response.headers.get("retry-after");
  if (/^\d+$/u.test(retryAfter ?? "")) return now + Number(retryAfter) * 1000 + RESET_MARGIN_MS;
  const reset = response.headers.get("x-ratelimit-reset");
  if (response.headers.get("x-ratelimit-remaining") === "0" && /^\d+$/u.test(reset ?? ""))
    return Number(reset) * 1000 + RESET_MARGIN_MS;
  return /rate limit/iu.test(reason) ? now + UNTIMED_LIMIT_WAIT_MS : undefined;
}

function allowance(response) {
  const limit = response.headers.get("x-ratelimit-limit");
  return limit === null ? "" : ` used=${response.headers.get("x-ratelimit-used")}/${limit}`;
}

async function reasonOf(response) {
  const text = await response.text().catch(() => "");
  try {
    return String(JSON.parse(text).message ?? "").slice(0, 200);
  } catch {
    return "";
  }
}

async function ask(url, { token, fetcher, text }) {
  let response;
  try {
    response = await fetcher(url, {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (response.ok) return { response, body: await (text ? response.text() : response.json()) };
  } catch (error) {
    return { problem: `error=${error.cause?.code ?? error.message}`, detail: "", passing: true };
  }
  const reason = await reasonOf(response);
  return {
    response,
    problem: `status=${response.status}`,
    detail: `${allowance(response)}${reason ? ` ${reason}` : ""}`,
    passing: response.status >= 500,
    until: limitedUntil(response, reason, Date.now()),
  };
}

export function githubReader({
  api,
  tokens,
  code,
  networkWaits = NETWORK_WAITS_MS,
  longestLimitWait = configuredLimitWait(),
  fetcher = fetch,
  announce = false,
  log = (line) => process.stderr.write(`${line}\n`),
}) {
  const given = tokens.filter(Boolean);
  const identities = given.length > 0 ? given : [""];
  const patience = Date.now() + longestLimitWait;

  const askEach = async (route, text) => {
    const resets = [];
    let answer;
    for (const [index, token] of identities.entries()) {
      answer = await ask(`${api}${route}`, { token, fetcher, text });
      const { response, problem, detail, until } = answer;
      if (response?.ok && announce)
        log(`${code}_ALLOWANCE identity=${index + 1}${allowance(response)}`);
      if (until !== undefined) resets.push(until);
      const turnedAway = until !== undefined || response?.status === 401;
      if (!turnedAway) return answer;
      log(`${code}_TURNED_AWAY identity=${index + 1} ${problem}${detail}`);
    }
    return resets.length > 0 ? { ...answer, until: Math.min(...resets) } : answer;
  };

  return async (route, { text = false } = {}) => {
    let limited = 0;
    let dropped = 0;
    for (let attempt = 1; ; attempt += 1) {
      const { body, problem, detail, passing, until } = await askEach(route, text);
      if (problem === undefined) return body;
      const failure = `${code}_UNAVAILABLE ${route} ${problem} attempts=${attempt}${detail}`;
      if (until !== undefined) {
        const reset = new Date(until).toISOString();
        limited += 1;
        if (until > patience || limited > LIMIT_ROUNDS)
          throw new Error(`${failure} resets=${reset}`);
        const wait = Math.max(until - Date.now(), 0);
        log(`${code}_LIMIT_WAIT ${Math.ceil(wait / 1000)}s until ${reset}`);
        await pause(wait);
      } else {
        if (!passing || dropped >= networkWaits.length) throw new Error(failure);
        await pause(networkWaits[dropped]);
        dropped += 1;
      }
    }
  };
}
