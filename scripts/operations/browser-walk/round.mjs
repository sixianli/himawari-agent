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
