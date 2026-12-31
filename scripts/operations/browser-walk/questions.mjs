import { randomInt } from "node:crypto";

const LOOKED_ONLY = new Set(["open", "read", "screenshot", "back"]);
const BLOCKED = new Set(["0.0.0.0", "::"]);

export function homeOf(address) {
  try {
    const { protocol, origin } = new URL(address);
    return protocol === "https:" || protocol === "http:" ? `${origin}/` : null;
  } catch {
    return null;
  }
}

export function sitesOf(uses, most) {
  const homes = uses.flatMap(({ steps, endedAt }) => {
    const opened = steps.filter(({ action }) => action === "open").map(({ url }) => url);
    return [...opened, ...(opened.length > 0 ? [] : [endedAt])].map(homeOf).filter(Boolean);
  });
  return [...new Set(homes)].slice(0, most);
}

export function sentencesOf(uses, most, pick = randomInt) {
  const again = new Map();
  for (const use of uses) {
    const actions = use.steps.map(({ action }) => action);
    if (actions.includes("open") && actions.every((action) => LOOKED_ONLY.has(action)))
      if (!again.has(use.said)) again.set(use.said, use);
  }
  const [newest, ...others] = again.values();
  const chosen = newest ? [newest] : [];
  while (chosen.length < most && others.length > 0)
    chosen.push(...others.splice(pick(others.length), 1));
  return chosen;
}

export async function answersWithAPage(url, { answerWithinMs, fetch: ask = fetch }) {
  try {
    const answer = await ask(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(answerWithinMs),
      headers: { accept: "text/html" },
    });
    const page = /^text\/html/iu.test(answer.headers.get("content-type") ?? "");
    return answer.ok && page && /<title[^>]*>\s*[^<\s]/iu.test(await answer.text());
  } catch {
    return false;
  }
}

async function safeForAFamily(host, { familyFilter, answerWithinMs, fetch: ask = fetch }) {
  const question = new URL(familyFilter);
  question.searchParams.set("name", host);
  question.searchParams.set("type", "A");
  const answer = await ask(question, {
    signal: AbortSignal.timeout(answerWithinMs),
    headers: { accept: "application/dns-json" },
  });
  const { Answer: records = [] } = await answer.json();
  return records.length > 0 && !records.some(({ data }) => BLOCKED.has(data));
}

async function textOfTheList(url, { listTries = 1, answerWithinMs, fetch: ask = fetch }) {
  for (let tried = 1; ; tried += 1) {
    try {
      const answer = await ask(url, { signal: AbortSignal.timeout(answerWithinMs) });
      return await answer.text();
    } catch (error) {
      if (tried >= listTries) throw error;
    }
  }
}

export async function popularSites(settings, already = []) {
  const { popularList, popularAmongTop, popularSites: most } = settings;
  const { list_id: list } = JSON.parse(await textOfTheList(popularList, settings));
  const ranked = new URL(`/download/${list}/${popularAmongTop}`, popularList);
  const hosts = (await textOfTheList(ranked, settings))
    .split("\n")
    .map((line) => line.trim().split(",")[1])
    .filter(Boolean);
  if (hosts.length === 0) throw new Error("the list of popular sites is empty");
  const found = [];
  while (found.length < most && hosts.length > 0) {
    const [host] = hosts.splice(randomInt(hosts.length), 1);
    const url = `https://${host}/`;
    if (already.includes(url)) continue;
    if (!(await safeForAFamily(host, settings).catch(() => false))) continue;
    if (await answersWithAPage(url, settings)) found.push(url);
  }
  return found;
}
