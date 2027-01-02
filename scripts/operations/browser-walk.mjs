import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { browserAt, TEST_OWNER } from "./browser-walk/browser-at.mjs";
import { answersWithAPage, popularSites, sitesOf } from "./browser-walk/questions.mjs";
import { doubted, walkRound } from "./browser-walk/round.mjs";
import { verdict, walker } from "./browser-walk/walk.mjs";

const NO_QUESTIONS = 70;
const GO_BACK = 3;

const [limitsPath, socketPath, lastPath, detailsPath, usePath] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const settings = read(new URL("./browser-walk/settings.json", import.meta.url));
const limits = read(limitsPath);
const last = existsSync(lastPath) ? read(lastPath) : { sites: [], passed: [] };
const passedBefore = new Set(last.passed);

async function drawPopular(already) {
  const popular = await popularSites(settings, already).catch((error) => {
    console.log(`OPS_WALK_POPULAR_UNAVAILABLE ${String(error?.message ?? error).slice(0, 200)}`);
    return [];
  });
  return popular.map((url) => ({ url, source: "popular" }));
}

async function questions() {
  if (!usePath) return last.sites;
  const used = sitesOf(read(usePath).uses, settings.usedSites);
  return [...used.map((url) => ({ url, source: "used" })), ...(await drawPopular(used))];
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
const timeIsUp = new Promise((resolve) => {
  setTimeout(() => resolve(null), settings.walkWithinMs).unref();
});

const { sites, visits } = await walkRound({
  asked,
  visit: walk.visit,
  draw: usePath ? drawPopular : async () => [],
  missesToBeSure: settings.missesToBeSure,
  timeIsUp,
  passedBefore,
  say({ ok, source, phase, heardMs, settledMs, pictureMs, touch, siteDown, empty, ...rest }, at) {
    console.log(
      `OPS_WALK ${source}-${at} ${ok ? "PASS" : "FAIL"} ${JSON.stringify({ phase, heardMs, settledMs, pictureMs, touch, siteDown, empty, again: "firstTry" in rest, passedBefore: rest.passedBefore })}`,
    );
  },
});
walk.leave();

const unasked = sites.slice(visits.length).map(({ url }) => url);
if (unasked.length > 0)
  console.log(
    `OPS_WALK_TIME_UP ${JSON.stringify({ ms: settings.walkWithinMs, unasked: unasked.length })}`,
  );
const result = verdict(visits);
writeFileSync(detailsPath, JSON.stringify({ at: new Date().toISOString(), result, visits }));
writeFileSync(
  lastPath,
  JSON.stringify({
    sites,
    ...(result.goBack ? doubted(visits, result) : {}),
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
