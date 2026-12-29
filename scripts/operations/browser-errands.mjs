import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { browserAt, pause, refOf, TEST_OWNER } from "./browser-walk/browser-at.mjs";

const [limitsPath, sitesPath, socketPath, docker] = process.argv.slice(2);
const sites = JSON.parse(readFileSync(sitesPath, "utf8"));
const { exec, step, watchOnceOpen } = browserAt({
  socketPath,
  ownerId: TEST_OWNER,
  browser: JSON.parse(readFileSync(limitsPath, "utf8")),
  session: randomBytes(16).toString("hex"),
});
const STOP_AFTER_MS = 2_000;
const FINGER_MOVES = 15;
const FINGER_MOVE_MS = 16;
const FINGER_RESTS_MS = 500;
const FINGER_PUSHES = 3;
const FEEL_FOR_MS = 1_500;
const PICTURE_LINE = 6_000;
const LEFT_EDGE = 0.01;
const MIDDLE = 0.3;
const SWIPE_ACROSS = 0.6;

function expectPage(answer, { url, text }) {
  if (url && !new RegExp(url, "iu").test(answer.page?.url ?? ""))
    throw new Error(`page is ${answer.page?.url}, expected ${url}`);
  if (text && !new RegExp(text, "iu").test(answer.text ?? ""))
    throw new Error(`page ${answer.page?.url} does not say ${text}`);
  return answer;
}

function run(program, args) {
  return new Promise((resolve, reject) =>
    execFile(program, args, (error, stdout) => (error ? reject(error) : resolve(stdout))),
  );
}

async function putBrowserToSleep() {
  const owner = createHash("sha256")
    .update(`himawari-computer:${TEST_OWNER}`)
    .digest("hex")
    .slice(0, 24);
  const label = `label=io.himawari.computer=${owner}-browser`;
  const listed = await run(docker, ["ps", "--quiet", "--filter", label]);
  const containers = listed.split("\n").filter(Boolean);
  if (containers.length !== 1)
    throw new Error(`the test user has ${containers.length} running browsers`);
  await run(docker, ["stop", "--time", "10", containers[0]]);
}

async function byHand(ref, act) {
  const live = await watchOnceOpen();
  try {
    live.send({ type: "control", mode: "takeover", asks: true, ...(ref ? { spot: ref } : {}) });
    await live.until("the takeover", (view) => view.control === "takeover" && (!ref || view.spot));
    await act(live, live.view.spot);
    await pause(FINGER_RESTS_MS);
    live.send({ type: "control", mode: "view" });
    await live.until("the browser handed back", (view) => view.control === "view");
  } finally {
    live.drop();
  }
  return step({ action: "read" });
}

const middleOf = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });

async function drag(live, from, to) {
  live.send({ type: "press", phase: "down", ...from });
  for (let move = 1; move <= FINGER_MOVES; move += 1) {
    await pause(FINGER_MOVE_MS);
    const share = move / FINGER_MOVES;
    live.send({
      type: "press",
      phase: "move",
      x: from.x + (to.x - from.x) * share,
      y: from.y + (to.y - from.y) * share,
    });
  }
  live.send({ type: "press", phase: "up", ...to });
}

function numberIn(answer, pattern) {
  const found = new RegExp(pattern, "u").exec(answer.text ?? "");
  if (!found) throw new Error(`page ${answer.page?.url} shows no ${pattern}`);
  return Number(found[1]);
}

const felt = [];

function showPicture(name, { stepImage, screenshot }) {
  const picture = (stepImage ?? screenshot)?.data ?? "";
  for (let at = 0; at < picture.length; at += PICTURE_LINE)
    console.log(`OPS_ERRAND_PICTURE ${name} ${picture.slice(at, at + PICTURE_LINE)}`);
}

async function feel(what, live, act) {
  const startedAt = Date.now();
  await act();
  const endedAt = Date.now();
  await pause(FEEL_FOR_MS);
  const seen = live.view.framesAt.filter((at) => at > startedAt);
  const during = seen.filter((at) => at <= endedAt);
  const stops = [startedAt, ...during, endedAt];
  felt.push({
    what,
    firstMs: seen.length > 0 ? seen[0] - startedAt : null,
    behindMs: seen.length > 0 ? Math.max(0, seen[seen.length - 1] - endedAt) : null,
    longestStopMs: Math.max(...stops.slice(1).map((at, index) => at - stops[index])),
    pictures: seen.length,
  });
}

async function pushUp(live) {
  for (let push = 0; push < FINGER_PUSHES; push += 1) {
    await feel("scroll", live, () => drag(live, { x: 0.5, y: 0.8 }, { x: 0.5, y: 0.2 }));
    await pause(FINGER_RESTS_MS);
  }
}

const errands = {
  async search_and_open_a_result() {
    const home = await step({ action: "open", url: sites.search.url });
    const found = await step({
      action: "type",
      ref: refOf(home, sites.search.box),
      text: sites.search.words,
      submit: true,
    });
    expectPage(found, { text: sites.search.words });
    const read = await step({ action: "click", ref: refOf(found, sites.search.result) });
    if (read.page.url === found.page.url) throw new Error(`still on ${found.page.url}`);
    return read;
  },
  async fill_in_and_send_a_form() {
    const form = await step({ action: "open", url: sites.form.url });
    let last = form;
    for (const [field, text] of sites.form.fields)
      last = await step({ action: "type", ref: refOf(last, field), text });
    const sent = await step({ action: "click", ref: refOf(last, sites.form.send) });
    return expectPage(sent, sites.form.sent);
  },
  async open_a_link_in_a_new_tab() {
    const page = await step({ action: "open", url: sites.tab.url });
    const opened = await step({ action: "click", ref: refOf(page, sites.tab.link) });
    return expectPage(opened, sites.tab.opened);
  },
  async answer_a_question_the_page_pops_up() {
    const page = await step({ action: "open", url: sites.popUp.url });
    const asked = await step({ action: "click", ref: refOf(page, sites.popUp.button) });
    if (!asked.popUp) throw new Error("the page asked nothing, or the browser answered by itself");
    return expectPage(await step({ action: "click", ref: "d1" }), sites.popUp.answered);
  },
  async bring_back_a_pdf() {
    const opened = await step({ action: "open", url: sites.file.url });
    const [file] = opened.downloads ?? [];
    if (!file?.id) throw new Error(`no file came: ${JSON.stringify(opened.downloads ?? null)}`);
    const { data } = await step({ action: "download", id: file.id, offset: 0, length: file.bytes });
    if (!Buffer.from(data, "base64").subarray(0, 5).equals(Buffer.from("%PDF-")))
      throw new Error(`${file.name} is not a PDF`);
    return opened;
  },
  async hand_a_file_to_a_page() {
    const page = await step({ action: "open", url: sites.upload.url });
    const id = randomBytes(16).toString("hex");
    const data = Buffer.from(sites.upload.words).toString("base64");
    await step({ action: "upload", id, name: sites.upload.name, offset: 0, data });
    const chosen = await step({
      action: "click",
      ref: refOf(page, sites.upload.choose),
      upload: id,
    });
    expectPage(chosen, { text: `chosen "${sites.upload.name}"` });
    const sent = await step({ action: "click", ref: refOf(chosen, sites.upload.send) });
    return expectPage(sent, sites.upload.sent);
  },
  async look_up_a_train() {
    let last = await step({ action: "open", url: sites.train.url });
    for (const [at, [field, text, which]] of sites.train.fields.entries())
      last = await step({
        action: "type",
        ref: refOf(last, field, which),
        text,
        submit: at === sites.train.fields.length - 1,
      });
    return expectPage(last, sites.train.found);
  },
  async sign_in_by_taking_over() {
    const page = await step({ action: "open", url: sites.signIn.url });
    const shown = new RegExp(sites.signIn.shown, "u").exec(page.text ?? "")?.groups;
    if (!shown) throw new Error(`page ${page.page.url} no longer shows its public test account`);
    const live = await watchOnceOpen();
    try {
      live.send({ type: "control", mode: "takeover", spot: refOf(page, sites.signIn.account) });
      await live.until("the takeover", (view) => view.control === "takeover" && view.spot);
      const { x, y, width, height } = live.view.spot;
      const refused = await exec({ action: "read" });
      if (refused.failure !== "BROWSER_USER_IN_CONTROL")
        throw new Error(`Himawari could act during the takeover: ${refused.failure ?? "ok"}`);
      const handedBack = step({ action: "hand_back" });
      live.send({ type: "tap", x: x + width / 2, y: y + height / 2 });
      await feel("type", live, async () => live.send({ type: "text", text: shown.name }));
      live.send({ type: "key", key: "Tab" });
      live.send({ type: "text", text: shown.word });
      live.send({ type: "key", key: "Enter" });
      await live.until("the signed-in page", (view) =>
        new RegExp(sites.signIn.done.url, "iu").test(view.url ?? ""),
      );
      live.send({ type: "control", mode: "view" });
      const back = await handedBack;
      if (back.inControl) throw new Error("the takeover never ended");
    } finally {
      live.drop();
    }
    return expectPage(await step({ action: "read" }), sites.signIn.done);
  },
  async drag_a_small_slider_by_hand() {
    const { url, handle, value, across, least } = sites.slider;
    const page = await step({ action: "open", url });
    const before = numberIn(page, value);
    const after = await byHand(refOf(page, handle), (live, spot) => {
      const from = middleOf(spot);
      return feel("drag", live, () => drag(live, from, { ...from, x: from.x + across }));
    });
    const moved = numberIn(after, value) - before;
    if (moved < least) throw new Error(`the slider moved ${moved}, expected at least ${least}`);
    return after;
  },
  async tick_a_small_box_by_hand() {
    const page = await step({ action: "open", url: sites.tick.url });
    const after = await byHand(refOf(page, sites.tick.box), async (live, spot) =>
      feel("tap", live, async () => live.send({ type: "tap", ...middleOf(spot) })),
    );
    return expectPage(after, { text: sites.tick.ticked });
  },
  async push_a_long_article_up_by_hand() {
    expectPage(await step({ action: "open", url: sites.article.url }), sites.article);
    const after = await byHand(null, pushUp);
    if (felt.some(({ pictures }) => pictures === 0))
      throw new Error("pushing the article up showed nothing new");
    return after;
  },
  async push_a_long_page_up_by_hand() {
    const page = await step({ action: "open", url: sites.long.url });
    const after = await byHand(null, pushUp);
    if (after.text.length <= page.text.length)
      throw new Error("pushing the page up brought nothing more to read");
    return after;
  },
  async swipe_back_from_the_left_edge_by_hand() {
    const first = await step({ action: "open", url: sites.tick.url });
    const second = await step({ action: "open", url: sites.tab.url });
    if (first.page.url === second.page.url) throw new Error(`still on ${first.page.url}`);
    const swipeFrom = (x) =>
      byHand(null, (live) => drag(live, { x, y: 0.5 }, { x: x + SWIPE_ACROSS, y: 0.5 }));
    const stayed = await swipeFrom(MIDDLE);
    if (stayed.page.url !== second.page.url)
      throw new Error(`a swipe in the middle left for ${stayed.page.url}`);
    const back = await swipeFrom(LEFT_EDGE);
    if (back.page.url !== first.page.url)
      throw new Error(`a swipe from the left edge stayed on ${back.page.url}`);
    return back;
  },
  async stop_a_stuck_page_then_open_another() {
    const stopped = await exec(
      { action: "open", url: sites.stuck.url },
      { stopAfterMs: STOP_AFTER_MS },
    );
    if (!stopped.stopped) throw new Error("the page was not slow enough to stop");
    return expectPage(await step({ action: "open", url: sites.plain.url }), sites.plain);
  },
  async picture_comes_back_after_the_app_was_away() {
    const before = await watchOnceOpen();
    before.drop();
    const live = await watchOnceOpen();
    try {
      const opened = await step({ action: "open", url: sites.tab.url });
      await live.until("the page Himawari opened", (view) =>
        String(view.url ?? "").startsWith(new URL(sites.tab.url).origin),
      );
      return opened;
    } finally {
      live.drop();
    }
  },
  async use_it_again_after_the_computer_went_to_sleep() {
    await putBrowserToSleep();
    const [opened, watched] = await Promise.allSettled([
      step({ action: "open", url: sites.plain.url }),
      watchOnceOpen(),
    ]);
    watched.value?.drop();
    for (const { reason } of [opened, watched]) if (reason) throw reason;
    return expectPage(opened.value, sites.plain);
  },
};

let failed = 0;
for (const [name, errand] of Object.entries(errands)) {
  const started = Date.now();
  const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
  felt.length = 0;
  try {
    const page = await errand();
    console.log(
      `OPS_ERRAND ${name} PASS ${JSON.stringify({ seconds: seconds(), url: page.page?.url, title: page.page?.title })}`,
    );
    showPicture(name, page);
  } catch (error) {
    failed += 1;
    console.log(
      `OPS_ERRAND ${name} FAIL ${JSON.stringify({ seconds: seconds(), why: String(error?.message ?? error).slice(0, 400) })}`,
    );
    showPicture(name, await step({ action: "screenshot" }).catch(() => ({})));
  }
  if (felt.length > 0) console.log(`OPS_ERRAND_FEEL ${name} ${JSON.stringify(felt)}`);
}
console.log(`OPS_ERRANDS_RESULT failed=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
