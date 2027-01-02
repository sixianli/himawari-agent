import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { browserAt } from "./browser-walk/browser-at.mjs";
import { answersWithAPage } from "./browser-walk/questions.mjs";
import { BESIDE, besideQuestions, besideVerdict, walkRound } from "./browser-walk/round.mjs";
import { walker } from "./browser-walk/walk.mjs";

const [whose, limitsPath, socketPath, lastPath, detailsPath] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const settings = read(new URL("./browser-walk/settings.json", import.meta.url));
const limits = read(limitsPath);
const last = read(lastPath);
const { doubts, control } = besideQuestions(whose, last);

const walk = walker({
  browser: browserAt({
    socketPath,
    ownerId: "ops-probe-beside",
    browser: limits,
    session: randomBytes(16).toString("hex"),
  }),
  limits,
  control: (url) => answersWithAPage(url, settings),
});
const timeIsUp = new Promise((resolve) => {
  setTimeout(() => resolve(null), settings.walkWithinMs).unref();
});
const { visits } = await walkRound({
  asked: [
    ...doubts.map((url) => ({ url, source: "doubted" })),
    ...(control === null ? [] : [{ url: control, source: "control" }]),
  ],
  visit: walk.visit,
  draw: async () => [],
  missesToBeSure: 0,
  timeIsUp,
  passedBefore: new Set(last.passed),
  say: ({ ok, source, phase, touch, siteDown, empty }, number) =>
    console.log(
      `OPS_WALK_BESIDE ${whose} ${source}-${number} ${ok ? "PASS" : "FAIL"} ${JSON.stringify({ phase, touch, siteDown, empty })}`,
    ),
});
walk.leave();

const verdict = besideVerdict({ whose, last, doubts, control, visits });
writeFileSync(
  detailsPath,
  JSON.stringify({ at: new Date().toISOString(), whose, answer: verdict.answer, visits }),
);
writeFileSync(lastPath, JSON.stringify(verdict.last));
console.log(`OPS_WALK_BESIDE_RESULT ${JSON.stringify({ whose, answer: verdict.answer })}`);
process.exit(BESIDE[verdict.answer]);
