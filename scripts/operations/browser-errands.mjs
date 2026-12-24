import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { browserAt, refOf, TEST_OWNER } from "./browser-walk/browser-at.mjs";

const [limitsPath, sitesPath, socketPath, docker] = process.argv.slice(2);
const sites = JSON.parse(readFileSync(sitesPath, "utf8"));
const { exec, step, watchOnceOpen } = browserAt({
  socketPath,
  ownerId: TEST_OWNER,
  browser: JSON.parse(readFileSync(limitsPath, "utf8")),
  session: randomBytes(16).toString("hex"),
});
const STOP_AFTER_MS = 2_000;
const PICTURE_LINE = 6_000;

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
    for (const [at, [field, text]] of sites.train.fields.entries())
      last = await step({
        action: "type",
        ref: refOf(last, field),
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
      live.send({ type: "text", text: shown.name });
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
  try {
    const page = await errand();
    console.log(
      `OPS_ERRAND ${name} PASS ${JSON.stringify({ seconds: seconds(), url: page.page?.url, title: page.page?.title })}`,
    );
    const picture = page.stepImage?.data ?? "";
    for (let at = 0; at < picture.length; at += PICTURE_LINE)
      console.log(`OPS_ERRAND_PICTURE ${name} ${picture.slice(at, at + PICTURE_LINE)}`);
  } catch (error) {
    failed += 1;
    console.log(
      `OPS_ERRAND ${name} FAIL ${JSON.stringify({ seconds: seconds(), why: String(error?.message ?? error).slice(0, 400) })}`,
    );
  }
}
console.log(`OPS_ERRANDS_RESULT failed=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
