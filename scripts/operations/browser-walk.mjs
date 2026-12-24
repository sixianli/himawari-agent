import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { browserAt, TEST_OWNER } from "./browser-walk/browser-at.mjs";
import { answersWithAPage, popularSites, sitesOf } from "./browser-walk/questions.mjs";
import { verdict, walker } from "./browser-walk/walk.mjs";

const NO_QUESTIONS = 70;
const GO_BACK = 3;

const [limitsPath, socketPath, lastPath, detailsPath, usePath] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const settings = read(new URL("./browser-walk/settings.json", import.meta.url));
const limits = read(limitsPath);
const last = existsSync(lastPath) ? read(lastPath) : { sites: [], passed: [] };
const passedBefore = new Set(last.passed);

async function questions() {
  if (!usePath) return last.sites;
  const used = sitesOf(read(usePath).uses, settings.usedSites);
  const popular = await popularSites(settings, used).catch((error) => {
    console.log(`OPS_WALK_POPULAR_UNAVAILABLE ${String(error?.message ?? error).slice(0, 200)}`);
    return [];
  });
  return [
    ...used.map((url) => ({ url, source: "used" })),
    ...popular.map((url) => ({ url, source: "popular" })),
  ];
}

const asked = await questions();
if (asked.length === 0) {
  console.log("OPS_WALK_NO_QUESTIONS neither a site the owner used nor a popular one");
  process.exit(NO_QUESTIONS);
}

const browser = browserAt({
  socketPath,
  ownerId: TEST_OWNER,
  browser: limits,
  session: randomBytes(16).toString("hex"),
});
const walk = walker({ browser, limits, control: (url) => answersWithAPage(url, settings) });
const visits = [];
const timeIsUp = new Promise((resolve) => {
  setTimeout(() => resolve(null), settings.walkWithinMs).unref();
});

async function twiceAtMost(url) {
  const visit = await walk.visit(url);
  return visit.ok ? visit : { ...(await walk.visit(url)), firstTry: visit.why };
}

for (const [at, { url, source }] of asked.entries()) {
  const visit = await Promise.race([twiceAtMost(url), timeIsUp]);
  if (!visit) break;
  if (visit.empty && source === "popular") visit.ok = true;
  const result = { ...visit, source, passedBefore: passedBefore.has(url) };
  visits.push(result);
  const { ok, phase, heardMs, settledMs, pictureMs, touch, siteDown, empty } = result;
  console.log(
    `OPS_WALK ${source}-${at + 1} ${ok ? "PASS" : "FAIL"} ${JSON.stringify({ phase, heardMs, settledMs, pictureMs, touch, siteDown, empty, again: "firstTry" in result, passedBefore: result.passedBefore })}`,
  );
}
walk.leave();

const unasked = asked.slice(visits.length).map(({ url }) => url);
if (unasked.length > 0)
  console.log(
    `OPS_WALK_TIME_UP ${JSON.stringify({ ms: settings.walkWithinMs, unasked: unasked.length })}`,
  );
const result = verdict(visits);
writeFileSync(detailsPath, JSON.stringify({ at: new Date().toISOString(), result, visits }));
writeFileSync(
  lastPath,
  JSON.stringify({
    sites: asked,
    passed: result.goBack
      ? last.passed
      : [
          ...visits.filter(({ ok }) => ok).map(({ url }) => url),
          ...unasked.filter((url) => passedBefore.has(url)),
        ],
  }),
);
console.log(`OPS_WALK_RESULT ${JSON.stringify(result)}`);
process.exit(result.goBack ? GO_BACK : result.failed > 0 || unasked.length > 0 ? 1 : 0);
