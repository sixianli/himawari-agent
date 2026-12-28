import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ProductPathDevice } from "../fixtures/product-path-device-client.ts";
import {
  MAC_AWAY_SAID,
  MAC_BACK_SAID,
  MAC_NOT_USED_SAID,
  MAC_OPENED_BY_OWNER_SAID,
  MAC_WAITS_SAID,
  NOBODY_WATCHES_TOKENS_PER_SECOND,
  ON_MAC_SAID,
  REFUSING_REQUEST,
  REFUSING_SITE,
  SEATS_FOUND,
} from "../ios-e2e/answers.ts";
import { type E2eBackend, startE2eBackend } from "../ios-e2e/backend.ts";

const RUN_MS = 240_000;
const QUIET_MS = 3_000;
const ENDED = ["completed", "failed", "cancelled"];

interface MacCard {
  readonly state: "connected" | "away";
  readonly site: string;
}

type Pending = Awaited<ReturnType<ProductPathDevice["approvals"]>>[number];

let backend: E2eBackend;
let phone: ProductPathDevice;
let threadId: string;
let asked = 0;

const macOf = (approval: Pending) =>
  (approval.display as unknown as { macChrome?: MacCard } | null)?.macChrome;

const taskOf = (approval: Pending) =>
  (approval.display as unknown as { card?: { rows: readonly { value: string }[] } } | null)?.card
    ?.rows[0]?.value;

async function control(route: string): Promise<void> {
  const reply = await fetch(`${backend.controlOrigin}/${route}`, { method: "POST" });
  expect(reply.status, await reply.text()).toBe(200);
}

async function said(): Promise<readonly { runId: string | null; role: string; text: string }[]> {
  const detail = await phone.thread(threadId);
  const texts = await phone.texts(detail.messages.map(({ contentRef }) => contentRef));
  return detail.messages.map(({ runId, role, contentRef }) => ({
    runId,
    role,
    text: texts[contentRef] ?? "",
  }));
}

async function until<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await delay(150);
  }
  throw new Error(`MAC_SWITCH_TEST_${label}`);
}

async function ask(about: string): Promise<string> {
  asked += 1;
  const text = `${REFUSING_REQUEST} ${asked} ${about}`;
  await phone.send(threadId, text);
  return text;
}

const card = (task: string) =>
  until(
    async () => (await phone.approvals()).find((approval) => taskOf(approval) === task),
    `NO_CARD ${task}`,
  );

const answer = (task: string, words: string) =>
  until(
    async () =>
      (await said()).find(
        ({ role, text }) => role === "agent" && text.includes(task) && text.includes(words),
      ),
    `NO_ANSWER ${words} ${task}`,
  );

async function endedRun(task: string): Promise<string> {
  return until(async () => {
    const detail = await phone.thread(threadId);
    const owner = (await said()).find(({ role, text }) => role === "owner" && text === task);
    const run = detail.runs.find(({ runId }) => runId === owner?.runId);
    return run && ENDED.includes(run.status) ? run.status : undefined;
  }, `NOT_ENDED ${task}`);
}

async function answersAbout(task: string): Promise<number> {
  return (await said()).filter(({ role, text }) => role === "agent" && text.includes(task)).length;
}

const pendingAbout = async (task: string) =>
  (await phone.approvals()).filter((approval) => taskOf(approval) === task);

const respond = (approval: Pending, decision: "approved" | "denied" | "owner_opens") =>
  phone.command(
    "approval.respond",
    {
      approvalRequestId: approval.approvalRequestId,
      expectedRevision: approval.revision,
      decision,
      semanticSnapshotHash: approval.semanticSnapshotHash,
      editedPayloadRef: null,
      recentAuthenticationRef: "device",
    },
    approval.finalRisk,
  );

beforeAll(async () => {
  backend = await startE2eBackend({ answerTokensPerSecond: NOBODY_WATCHES_TOKENS_PER_SECOND });
  phone = await ProductPathDevice.connect({
    origin: backend.origin,
    frontPort: Number(new URL(backend.origin).port),
    certificateAuthority: backend.caPath,
  });
  const code = await fetch(`${backend.controlOrigin}/setup-code`, { method: "POST" });
  await phone.signIn(((await code.json()) as { code: string }).code, "E2E iPhone", "iphone");
  threadId = (await phone.mainThread()).thread.threadId;
}, 180_000);

afterAll(() => backend?.close(), 60_000);

it(
  "[ADR-0381] while the Mac is away the refused site leaves one card, and once the Mac connects Himawari finishes by itself without asking again",
  async () => {
    const task = await ask("等 Mac");
    const waiting = await card(task);
    expect(macOf(waiting)).toMatchObject({ state: "away", site: REFUSING_SITE });
    expect(await endedRun(task)).toBe("completed");
    await answer(task, MAC_AWAY_SAID);
    await respond(waiting, "approved");
    await answer(task, MAC_WAITS_SAID);
    expect(await answersAbout(task)).toBe(2);
    await control("mac-chrome/connect");
    await answer(task, `${MAC_BACK_SAID}${SEATS_FOUND}`);
    expect(await phone.approvals()).toEqual([]);
    await delay(QUIET_MS);
    expect(await answersAbout(task)).toBe(3);
  },
  RUN_MS,
);

it(
  "[ADR-0381] yes to one time opens the site on the Mac now and asks again next time; always stops the asking until it is taken back",
  async () => {
    const once = await ask("只这一次");
    const first = await card(once);
    expect(macOf(first)).toMatchObject({ state: "connected", site: REFUSING_SITE });
    await respond(first, "approved");
    await answer(once, `${ON_MAC_SAID}${SEATS_FOUND}`);

    const always = await ask("以后都用");
    const second = await card(always);
    await respond(second, "approved");
    const { resultRef } = await phone.command<{ resultRef: string }>(
      "approval.allowance.set",
      { approvalRequestId: second.approvalRequestId, allowFor: "always", days: null },
      "medium",
    );
    await answer(always, `${ON_MAC_SAID}${SEATS_FOUND}`);

    const quiet = await ask("不用再问");
    await answer(quiet, `${ON_MAC_SAID}${SEATS_FOUND}`);
    expect(await phone.approvals()).toEqual([]);

    await phone.command("approval.allowance.revoke", { allowanceId: resultRef }, "medium");
    const asksAgain = await card(await ask("撤销以后"));
    expect(macOf(asksAgain)?.state).toBe("connected");
    await respond(asksAgain, "denied");
  },
  RUN_MS,
);

it(
  "[reverse] [ADR-0381] a no, or the owner opening the page, ends it: nothing goes on when the Mac connects",
  async () => {
    const connected = await ask("不用");
    await respond(await card(connected), "denied");
    await answer(connected, MAC_NOT_USED_SAID);
    expect(await pendingAbout(connected)).toEqual([]);

    await control("mac-chrome/disconnect");
    const refused = await ask("没连着也不用");
    await respond(await card(refused), "denied");
    await answer(refused, MAC_NOT_USED_SAID);
    const opened = await ask("自己打开");
    await respond(await card(opened), "owner_opens");
    await answer(opened, MAC_OPENED_BY_OWNER_SAID);

    await control("mac-chrome/connect");
    await delay(QUIET_MS);
    expect(await answersAbout(refused)).toBe(2);
    expect(await answersAbout(opened)).toBe(2);
    expect(await phone.approvals()).toEqual([]);
  },
  RUN_MS,
);
