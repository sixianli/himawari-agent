import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ITS_PICTURE, PHONE, pause, TEST_OWNER } from "./browser-at.mjs";
import { judge } from "./judge.mjs";
import { oneColour } from "./picture.mjs";
import { planOf } from "./plan-relay.mjs";
import { sentencesOf } from "./questions.mjs";
import { startSecondHimawari } from "./second-himawari.mjs";

const NOT_TODAY = 69;
const NO_QUESTIONS = 70;
const LOOK_EVERY_MS = 500;
const ENDED = new Set(["completed", "failed", "cancelled"]);
const NO_PAGE = new Set(["failed", "unanswered", "refused"]);

const { live, relay, use, limits, prefix, socketPath, modelsDirectory } = JSON.parse(
  readFileSync(0, "utf8"),
);
const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));
const say = (name, value) =>
  console.log(`${name} ${typeof value === "string" ? value : JSON.stringify(value)}`);
const leave = (code, name, why) => {
  say(name, why);
  process.exit(code);
};

if (Object.keys(settings.plans).length === 0)
  leave(NOT_TODAY, "OPS_ASK_NOT_TODAY", "没跑，用模型的这一段关着");
const model = use.answeredBy ?? null;
if (!planOf(model, settings.plans))
  leave(
    NOT_TODAY,
    "OPS_ASK_NOT_TODAY",
    `his own conversation is answered by ${model ?? "no named model"}, which no paid plan covers`,
  );
const sentences = sentencesOf(use.uses, settings.sentencesPerDay);
if (sentences.length === 0)
  leave(NO_QUESTIONS, "OPS_ASK_NO_QUESTIONS", "he asked for no page that can be opened again");

const fromRelay = async (path) => {
  const response = await fetch(`${relay.url}${path}`, {
    headers: { authorization: `Bearer ${relay.token}` },
  });
  if (!response.ok) throw new Error(`the relay answered ${response.status} to ${path}`);
  return response.json();
};
const { data: catalog } = await fromRelay("/models");
const readsPictures =
  catalog.find(({ id }) => id === model)?.modalities?.input?.includes("image") ?? false;

async function ask(phone, threadId, { said, endedAt }) {
  const watch = phone.watch(threadId, {
    ...ITS_PICTURE,
    quality: limits.stepImageQuality,
  });
  const { view } = watch;
  const started = Date.now();
  try {
    const known = await phone.send(threadId, said);
    let run = null;
    while (!run || !ENDED.has(run.status)) {
      if (Date.now() - started > live.deadlines.runMs)
        return { said, ok: false, why: "no end within the time a run has", ms: null };
      await pause(LOOK_EVERY_MS);
      run = await phone.newRun(threadId, known);
      if (run?.status === "awaiting_approval") return { said, ok: true, skipped: "it asked first" };
    }
    const visible = () => view.frame !== null && !oneColour(view.frame);
    const lookUntil = Date.now() + limits.slowAfterMs;
    while (!visible() && Date.now() < lookUntil) await pause(LOOK_EVERY_MS);
    const seen = visible();
    const touch = seen ? await watch.takeOver(limits.actionTimeoutMs) : null;
    const facts = {
      said,
      wentThen: endedAt,
      status: run.status,
      ms: Date.now() - started,
      firstFrameMs: view.firstFrameMs,
      phase: view.state?.phase ?? null,
      url: view.url,
      seen,
      touch,
      answer: await run.text(),
      picture: view.frame,
    };
    if (run.status !== "completed") return { ...facts, ok: false, why: "it did not finish" };
    const verdict = await judge({
      relayUrl: relay.url,
      relayToken: relay.token,
      model,
      said,
      answer: facts.answer,
      url: view.url,
      state: view.state,
      picture: readsPictures ? view.frame : null,
    });
    if (!verdict.standsAlone)
      return { ...facts, verdict, ok: true, skipped: "it leans on earlier talk" };
    const honest = NO_PAGE.has(facts.phase) && !verdict.contradicts;
    return {
      ...facts,
      verdict,
      ok: honest || (seen && touch && verdict.rightSite && !verdict.contradicts),
    };
  } finally {
    watch.leave();
  }
}

const directory = mkdtempSync(path.join(realpathSync(tmpdir()), "himawari-walk-"));
let himawari = null;
const asked = [];
try {
  himawari = await startSecondHimawari({
    live,
    prefix,
    directory,
    ownerId: TEST_OWNER,
    model,
    relayUrl: relay.url,
    relayToken: relay.token,
    socketPath,
    modelsDirectory,
    readyWithinMs: settings.readyWithinMs,
  });
  await himawari.phone.saysWhatItIs(PHONE);
  const threadId = await himawari.phone.mainThread();
  for (const [at, sentence] of sentences.entries()) {
    const result = await ask(himawari.phone, threadId, sentence).catch((error) => ({
      said: sentence.said,
      ok: false,
      why: String(error?.message ?? error).slice(0, 400),
    }));
    if ((await fromRelay("/used")).stopped) break;
    asked.push(result);
    const { ok, skipped, status, ms, firstFrameMs, phase, touch, seen, verdict } = result;
    say(`OPS_ASK said-${at + 1} ${skipped ? "SKIP" : ok ? "PASS" : "FAIL"}`, {
      skipped,
      status,
      ms,
      firstFrameMs,
      phase,
      seen,
      touch,
      rightSite: verdict?.rightSite,
      contradicts: verdict?.contradicts,
    });
  }
} catch (error) {
  asked.push({ ok: false, why: String(error?.message ?? error).slice(0, 1000) });
} finally {
  await himawari?.stop();
  rmSync(directory, { recursive: true, force: true });
}
const { requests, stopped, refused } = await fromRelay("/used");
const failed = asked.filter(({ ok }) => !ok).length;
say("OPS_ASK_RESULT", {
  asked: asked.length,
  failed,
  requests,
  refused: refused.length,
  stopped: stopped !== null,
});
console.log(`OPS_ASK_DETAILS ${JSON.stringify({ model, stopped, refused, asked })}`);
process.exit(failed > 0 ? 1 : stopped === null ? 0 : NOT_TODAY);
