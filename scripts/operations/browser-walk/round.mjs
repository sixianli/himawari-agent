import { touchIsUnproven } from "./walk.mjs";

async function twiceAtMost(visit, url) {
  const first = await visit(url);
  return first.ok ? first : { ...(await visit(url)), firstTry: first.why };
}

const theSiteItself = ({ empty, why }) => empty || why === "failed hung_up";

export async function walkRound({
  asked,
  visit,
  draw,
  missesToBeSure,
  timeIsUp,
  passedBefore,
  say,
}) {
  const sites = [...asked];
  const visits = [];
  while (true) {
    if (visits.length === sites.length) {
      if (!touchIsUnproven(visits, missesToBeSure)) break;
      const more = await Promise.race([draw(sites.map(({ url }) => url)), timeIsUp]);
      if (!more?.length) break;
      sites.push(...more);
    }
    const { url, source } = sites[visits.length];
    const seen = await Promise.race([twiceAtMost(visit, url), timeIsUp]);
    if (!seen) break;
    const result = { ...seen, source, passedBefore: passedBefore.has(url) };
    if (source === "popular" && theSiteItself(seen)) result.ok = true;
    visits.push(result);
    say(result, visits.length);
  }
  return { sites, visits };
}

const address = ({ url }) => url;
const opens = ({ ok, siteDown, empty }) => ok && !siteDown && !empty;

export function doubted(visits, { broken }) {
  return {
    broken,
    worse: visits.filter(({ ok, passedBefore }) => !ok && (passedBefore || broken)).map(address),
    opened: visits.filter(opens).map(address),
  };
}

export const BESIDE = { opens: 0, sameTrouble: 1, opensNothing: 3, notComparable: 70 };

export function besideQuestions(whose, last) {
  const doubts = (whose === "before" ? last.worse : last.openedBefore) ?? [];
  const [control] = last.opened ?? [];
  return { doubts, control: doubts.length > 0 ? (control ?? null) : null };
}

export function besideVerdict({ whose, last, doubts, control, visits }) {
  const opened = new Set(visits.filter(opens).map(address));
  const asked = doubts.length + (control === null ? 0 : 1);
  if (doubts.length === 0 || visits.length < asked || (control !== null && !opened.has(control)))
    return { answer: "notComparable", last };
  const better = doubts.filter((url) => opened.has(url));
  if (whose === "now")
    return { answer: better.length === doubts.length ? "opens" : "sameTrouble", last };
  if (better.length === 0 && (last.broken || control === null))
    return { answer: "opensNothing", last };
  const theirOwn = new Set(doubts.filter((url) => !opened.has(url)));
  return {
    answer: better.length > 0 ? "opens" : "sameTrouble",
    last: {
      ...last,
      openedBefore: better,
      passed: last.passed.filter((url) => !theirOwn.has(url)),
    },
  };
}
