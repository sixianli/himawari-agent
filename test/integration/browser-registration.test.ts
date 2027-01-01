import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  fixedTimeZone,
  type SubmissionCheckAnswer,
  type SubmissionCheckRequest,
  VaultService,
} from "@himawari-agent/application";
import { NodeVaultCrypto } from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, VaultTestPhone } from "@himawari-agent/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ProductionMailboxControl } from "../../apps/agent-service/src/production-mailbox-control.ts";
import { ProductionOwnMailbox } from "../../apps/agent-service/src/production-own-mailbox.ts";
import {
  browserTools,
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  handOvers,
  installBrowserToolHarness,
  pending,
  pendingCount,
  refOf,
  resource,
  respond,
  Stopped,
  stepFinding,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { Live, WATCH } from "../fixtures/live-browser.ts";
import {
  HUMAN_BOX_AT,
  HUMAN_SUBMIT_AT,
  SIGN_UP_SITE,
  SIGN_UP_SITE_HOST,
  startSignUpSite,
} from "../fixtures/sign-up-site.ts";
import { AGENT_ID, OWNER_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const SITE = "himawari.test";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const DEVICE = "device-registration-phone-0001";
const CARD = {
  title: "用我自己的名义注册 Join？",
  rows: [{ label: "显示的名字", value: "Himawari" }],
  shares: [],
  also: ["注册会接受这个网站的服务条款。"],
};
const VERDICTS = {
  same: { verdict: "same", confidence: 980 },
  unsaid: { verdict: "nothing", confidence: 980 },
  ready: { verdict: "ready", confidence: 980 },
  step: { verdict: "agent", confidence: 980 },
  plain: { verdict: "plain", confidence: 980 },
} as const;

let site: Awaited<ReturnType<typeof startSignUpSite>>;
let mailbox: ProductionOwnMailbox;
let vault: VaultService;
let phone: VaultTestPhone;
let tools: ReturnType<typeof browserTools>;
let steps = 0;
let mails = 0;
let given: string[] = [];
let judged: SubmissionCheckRequest[] = [];
let judge: (request: SubmissionCheckRequest) => SubmissionCheckAnswer = () => VERDICTS;
let answerVault: "approve" | "deny" = "approve";
let vaultAsked: Awaited<ReturnType<VaultService["snapshot"]>>["pending"][number][] = [];
const madeOnPhone: string[] = [];

async function onPhone(requestId: string): Promise<void> {
  const request = (await vault.snapshot(scope)).pending.find(({ id }) => id === requestId);
  if (!request) return;
  vaultAsked.push(request);
  if (answerVault === "deny") {
    await vault.deny(scope, { requestId, nonce: request.nonce });
    return;
  }
  const made = `Kept-${randomBytes(6).toString("hex")}`;
  const change = request.newLogin ? phone.createFor(request, made) : undefined;
  if (change) madeOnPhone.push(made);
  await vault.approve(
    scope,
    { deviceId: DEVICE, confirmed: true },
    { ...(await phone.approval({ request, deviceId: DEVICE })), ...(change ? { change } : {}) },
  );
}

beforeAll(async () => {
  const { repository } = resource;
  const adapters = createReferenceAdapterSet();
  phone = new VaultTestPhone();
  vault = new VaultService({
    store: repository.vault(),
    crypto: new NodeVaultCrypto(),
    notifier: {
      approvalNeeded: async ({ requestId }) => {
        queueMicrotask(() => void onPhone(requestId));
      },
      codeNeeded: async () => undefined,
    },
    now: () => new Date(),
  });
  mailbox = new ProductionOwnMailbox({
    scope,
    address: { name: "himawari", domain: "mail.example" },
    store: repository.ownMailbox(),
    payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
    protector: adapters.payloadProtector,
    clock: { now: () => new Date().toISOString() },
    newId: () => `mail-${++mails}`,
    randomName: () => `h${randomBytes(6).toString("hex")}`,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    ownerAddresses: async () => [],
  });
  await mailbox.prepare();
  site = await startSignUpSite(async (to, body) => {
    mails += 1;
    await mailbox.accept({
      to,
      raw: new TextEncoder().encode(
        [
          `From: Join <no-reply@${SIGN_UP_SITE_HOST}>`,
          `To: ${to}`,
          "Subject: Finish signing up",
          `Message-ID: <${mails}@${SIGN_UP_SITE_HOST}>`,
          "",
          body,
        ].join("\r\n"),
      ),
    });
  });
  computer.pageProxy = site.proxy;
  computer.trustedSpki = site.trustedSpki;
  tools = browserTools({
    vault: { scope, service: vault },
    ownMailbox: () => mailbox,
    submissionCheck: {
      check: {
        check: async (request) => {
          judged.push(request);
          return judge(request);
        },
      },
      minConfidence: 900,
    },
  });
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  computer.trustedSpki = null;
  await site?.close();
}, CALL_MS);

beforeEach(() => {
  given = [];
  judged = [];
  vaultAsked = [];
  answerVault = "approve";
  judge = () => VERDICTS;
  stepFinding.of = () => ({ confirmed: false, outsideEffect: "none" });
});

interface Answer {
  readonly page: { readonly url: string; readonly title: string };
  readonly text: string;
  readonly note?: string;
}

const step = (args: Record<string, unknown>) =>
  call(
    `registration-${++steps}`,
    { ...(args["action"] === "open" ? { account: "himawari" } : {}), ...args },
    "model-with-images",
  );

async function act(invocation: ReturnType<typeof step>): Promise<Answer> {
  try {
    const result = await use(invocation, tools);
    given.push(JSON.stringify([result.value, result.images ?? []]));
    return result.value as Answer;
  } catch (error) {
    given.push(JSON.stringify(error, Object.getOwnPropertyNames(error)));
    throw error;
  }
}

async function signUpForm() {
  const { text } = await act(step({ action: "open", url: `${SIGN_UP_SITE}/` }));
  const ref = (pattern: RegExp) => refOf(text, pattern);
  return {
    action: "sign_up",
    entries: [
      { ref: ref(/^textbox Display name$/u), text: "Himawari" },
      { ref: ref(/^checkbox I agree/u), checked: true },
    ],
    fields: {
      username: ref(/^textbox Email$/u),
      password: ref(/^textbox Password$/u),
      password_again: ref(/^textbox Password again$/u),
    },
    accepts: [ref(/^link Terms of Service$/u)],
    ref: ref(/^button Create account$/u),
    card: CARD,
  };
}

async function signUp(decision: "approved" | "denied" = "approved") {
  const invocation = step(await signUpForm());
  await expect(act(invocation)).rejects.toBeInstanceOf(Stopped);
  const approval = await pending();
  await respond(approval, decision);
  return { approval, finish: () => act(invocation) };
}

async function newestMail(): Promise<string> {
  const [newest] = (await mailbox.listed("received", null, 1)).mails;
  if (!newest) throw new Error("no mail");
  return newest.id;
}

async function accounts() {
  const control = new ProductionMailboxControl({
    scope,
    mailbox,
    vault,
    expiry: { read: async () => null },
    clock: { now: () => new Date().toISOString() },
  });
  const { payload } = await control.query({ type: "mailbox.read", payload: {} } as never);
  return (payload as { readonly accounts: unknown }).accounts;
}

const code = async (text: string, more: Record<string, unknown> = {}) =>
  step({
    action: "mail_code",
    mail: await newestMail(),
    number: 1,
    ref: refOf(text, /^textbox Verification code$/u),
    submit: true,
    ...more,
  });

const secretsSoFar = () => [
  ...madeOnPhone,
  ...site.sent.flatMap(({ code: one, token }) => [one, token]),
];

function expectNothingSecretGiven() {
  const all = given.join("\n");
  for (const secret of secretsSoFar()) expect(all).not.toContain(secret);
}

describe("[ADR-0382] registering a website account under Himawari's own name", () => {
  it(
    "one card names the site, the address, the terms and that it is free; then the password is made and kept, the form is sent, and the mailed code finishes it without the model seeing either",
    async () => {
      const { approval, finish } = await signUp();
      const address = await mailbox.addressForSite(SITE);
      expect(approval.display).toMatchObject({
        displayTitle: CARD.title,
        card: {
          rows: [
            { label: "显示的名字", value: "Himawari" },
            { label: "用的地址", value: address },
            { label: "密码", value: "你的 iPhone 当场生成，存进保险箱" },
            { label: "价钱", value: "不花钱" },
            { label: "条款", value: `${SIGN_UP_SITE}/terms` },
            { label: "网站", value: SIGN_UP_SITE_HOST },
          ],
          warnings: CARD.also,
          confirm: "注册",
          decline: "先不注册",
          newLogin: { name: SIGN_UP_SITE_HOST, username: address },
        },
      });
      expect(approval.recentAuthenticationRequired).toBe(false);
      expect(site.joined).toEqual([]);
      expect(vaultAsked).toEqual([]);

      const sent = await finish();
      expect(vaultAsked).toHaveLength(1);
      expect(vaultAsked[0]).toMatchObject({
        origin: SIGN_UP_SITE,
        newLogin: { name: SIGN_UP_SITE_HOST, username: address, maximumLength: 24 },
      });
      expect(site.joined).toEqual([
        { name: "Himawari", email: address, password: madeOnPhone[0], terms: true },
      ]);
      expect(sent.text).toContain("Check your email");
      expect(judged.every(({ signsUp }) => signsUp)).toBe(true);

      const done = await act(await code(sent.text));
      expect(done.text).toContain("Your free plan is ready");
      expect(site.confirmed).toEqual([address]);
      expect(await vault.listForModel(scope)).toMatchObject([
        { name: SIGN_UP_SITE_HOST, kind: "login", sites: [SIGN_UP_SITE] },
      ]);
      expect(await accounts()).toEqual([
        { site: SITE, address, closed: false, passwordKept: true },
      ]);
      expect(await pendingCount()).toBe(0);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "keeps the account apart from the owner's sign-ins: still signed in after the browser stopped, and unknown on the owner's side",
    async () => {
      const home = { action: "open", url: `${SIGN_UP_SITE}/home` };
      expect((await act(step({ ...home, account: undefined }))).text).toContain("not signed in");
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      expect((await act(step(home))).text).toContain("Your free plan is ready");
    },
    CALL_MS,
  );

  it(
    "opens the mailed link itself, and its address stays hidden on that page and when the page is read again",
    async () => {
      const { finish } = await signUp();
      await finish();
      const before = site.confirmed.length;
      const opened = await act(step({ action: "mail_link", mail: await newestMail(), number: 1 }));
      expect(opened.text).toContain("Your account is ready");
      expect(site.confirmed).toHaveLength(before + 1);
      const again = await act(step({ action: "read" }));
      expect(again.text).toContain("Your account is ready");
      expect(again.page.url).not.toContain(site.sent.at(-1)?.token);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "REVERSE: neither the card that hands the opened letter link over nor the place kept for a stopped browser holds the link, and the card shows that same page",
    async () => {
      const { finish } = await signUp();
      await finish();
      await act(step({ action: "mail_link", mail: await newestMail(), number: 1 }));
      const { token } = site.sent.at(-1) as (typeof site.sent)[number];
      const confirmed = site.confirmed.length;
      await act(step({ action: "hand_over", reason: "这一页要你本人看一眼。" }));
      const { threadId } = step({}).context as { readonly threadId: string };
      const [left] = await handOvers.waiting(threadId);
      if (!left) throw new Error("no card left");
      expect(left.handOver).toMatchObject({ own: true, url: `${SIGN_UP_SITE}/` });

      const { session, open } = await tools.openingAgain(left);
      const live = new Live(
        {
          PATH: process.env["PATH"] ?? "",
          HOME: computer.home,
          HTTP_PROXY: site.proxy,
          HTTPS_PROXY: site.proxy,
          HIMAWARI_BROWSER_TRUSTED_SPKI: site.trustedSpki,
          ...chromiumEnv(),
        },
        { ...WATCH, session, open },
      );
      await live.next(({ type }) => type === "ready");
      const told = await live.next(
        ({ type, state }) => type === "state" && state?.phase === "needs_you",
      );
      expect(told.state).toMatchObject({ url: `${SIGN_UP_SITE}/` });
      await live.close();
      expect((await act(step({ action: "read" }))).text).toContain("Your account is ready");
      expect(site.confirmed).toHaveLength(confirmed);
      await respond(await pending(), "denied");

      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      const kept = await readFile(
        path.join(computer.home, ".himawari", "browser", "himawari-pages.json"),
        "utf8",
      );
      expect(kept).toContain(`${SIGN_UP_SITE}/`);
      expect(kept).not.toContain(token);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "REVERSE: a code left in its box is hidden when the page is read, and no picture of it reaches the model",
    async () => {
      const { finish } = await signUp();
      const sent = await finish();
      await act(await code(sent.text, { submit: false }));
      const read = await act(step({ action: "read" }));
      expect(read.text).toMatch(/Verification code" \(value hidden\)/u);
      const pictured = await use(step({ action: "screenshot" }), tools);
      expect(pictured.images ?? []).toEqual([]);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "types a code into a page that has one box for each digit, and keeps every digit hidden",
    async () => {
      const { finish } = await signUp();
      await finish();
      const boxes = await act(step({ action: "open", url: `${SIGN_UP_SITE}/boxes` }));
      const first = refOf(boxes.text, /^textbox Digit 1$/u);
      const args = { action: "mail_code", mail: await newestMail(), number: 1, ref: first };
      const filled = await act(step(args));
      expect(filled.text.match(/\(value hidden\)/gu)).toHaveLength(6);
      const before = site.confirmed.length;
      const verified = await act(
        step({ action: "click", ref: refOf(filled.text, /^button Verify$/u) }),
      );
      expect(verified.text).toContain("Your free plan is ready");
      expect(site.confirmed).toHaveLength(before + 1);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "signs in again with the login kept for that account, and REVERSE: never with one of the owner's own",
    async () => {
      const [kept] = await vault.listForModel(scope);
      const owners = phone.add({
        name: "Join",
        kind: "login",
        origins: [SIGN_UP_SITE],
        values: { username: "owner@example.com", password: ["owners", "own"].join("-") },
      });
      await vault.applyDeviceChange(scope, owners.change);
      const { username, password } = (await signUpForm()).fields;
      const signInFields = { username, password };
      const signIn = (item: string | undefined) =>
        step({
          action: "sign_in",
          item,
          fields: signInFields,
          purpose: "看账号",
        });
      await expect(act(signIn(owners.id))).rejects.toMatchObject({
        code: "VAULT_ORIGIN_NOT_ALLOWED",
      });
      expect(vaultAsked).toEqual([]);
      const signedIn = await act(signIn(kept?.id));
      expect(signedIn.text).toContain('"Password" (value hidden)');
      expect(vaultAsked).toMatchObject([{ itemIds: [kept?.id], newLogin: null }]);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "[I-270102-p4lj] a question only a person may answer leaves the owner that one box and the last tap: the address and the phone-made password are already in, and the mailed code still finishes it",
    async () => {
      judge = ({ press }) => ({
        ...VERDICTS,
        step: { verdict: press?.includes("Sign up") ? "owner" : "agent", confidence: 980 },
      });
      const joined = site.joined.length;
      const { text } = await act(step({ action: "open", url: `${SIGN_UP_SITE}/signup` }));
      const ref = (pattern: RegExp) => refOf(text, pattern);
      const invocation = step({
        action: "sign_up",
        ref: ref(/^button Sign up$/u),
        fields: {
          username: ref(/^textbox Email$/u),
          password: ref(/^textbox Password$/u),
          password_again: ref(/^textbox Retype Password$/u),
        },
        entries: [{ ref: ref(/^checkbox I have read/u), checked: true }],
        accepts: [ref(/^link T&C's$/u)],
        card: CARD,
      });
      await expect(act(invocation)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display?.card?.rows).toContainEqual({
        label: "最后一步",
        value: "要你本人来：我填好以后，请你过完网页的验证，再点提交",
      });
      await respond(approval, "approved");
      const left = (await act(invocation)) as unknown as { readonly outcome: string };
      expect(left.outcome).toBe("left");
      expect(site.joined).toHaveLength(joined);
      expect(vaultAsked).toHaveLength(1);

      const { threadId } = step({}).context as { readonly threadId: string };
      const [card] = await handOvers.waiting(threadId);
      if (!card) throw new Error("no card left");
      expect(card.handOver).toMatchObject({ own: true, url: `${SIGN_UP_SITE}/signup` });
      const asked = await pending();
      expect(asked.display?.bodyPreview).toContain("地址和密码都填好了");
      expect(asked.display?.bodyPreview).toContain("Sign up");

      const { session, open } = await tools.openingAgain(card);
      const owner = new Live(
        {
          PATH: process.env["PATH"] ?? "",
          HOME: computer.home,
          HTTP_PROXY: site.proxy,
          HTTPS_PROXY: site.proxy,
          HIMAWARI_BROWSER_TRUSTED_SPKI: site.trustedSpki,
          ...chromiumEnv(),
        },
        { ...WATCH, session, open },
      );
      await owner.next(({ type }) => type === "ready");
      const { width = 1, height = 1 } = await owner.frame();
      const tap = ({ x, y }: { readonly x: number; readonly y: number }) =>
        owner.send({ type: "tap", x: x / width, y: y / height });
      owner.send({ type: "control", mode: "takeover" });
      await owner.next(({ type }) => type === "control");
      tap(HUMAN_BOX_AT);
      await owner.next(({ type, editable }) => type === "focus" && editable === true);
      owner.send({ type: "text", text: "6" });
      tap(HUMAN_SUBMIT_AT);
      await expect.poll(() => site.joined.length, { timeout: 30_000 }).toBe(joined + 1);
      owner.send({ type: "control", mode: "view" });
      await owner.next(({ type }) => type === "control");
      await owner.close();
      await respond(asked, "approved");
      const made = madeOnPhone.at(-1);
      expect(made).toBeDefined();
      expect(site.joined.at(-1)).toMatchObject({
        email: await mailbox.addressForSite(SITE),
        password: made,
        terms: true,
      });

      const back = await act(step({ action: "read" }));
      expect(back.text).toContain("Check your email");
      expect((await act(await code(back.text))).text).toContain("Your free plan is ready");
      expect(await pendingCount()).toBe(0);
      expectNothingSecretGiven();
    },
    CALL_MS,
  );

  it(
    "REVERSE: a no on the card, a no on the phone, or a step that costs money leaves nothing on the site",
    async () => {
      const joined = site.joined.length;
      const refused = await signUp("denied");
      await expect(refused.finish()).rejects.toThrow(/DENY/u);
      expect(vaultAsked).toEqual([]);

      answerVault = "deny";
      const unlocked = await signUp();
      await expect(unlocked.finish()).rejects.toMatchObject({ code: "VAULT_DENIED" });
      const asked = await signUp("denied");
      await expect(asked.finish()).rejects.toThrow(/DENY/u);

      judge = () => ({
        ...VERDICTS,
        step: { verdict: "owner", confidence: 980 },
        unsaid: { verdict: "something", confidence: 980 },
      });
      await expect(act(step(await signUpForm()))).rejects.toMatchObject({
        code: "BROWSER_SIGN_UP_REFUSED",
        note: expect.stringContaining("不要用 hand_over"),
      });
      expect(await pendingCount()).toBe(0);
      expect(site.joined).toHaveLength(joined);
    },
    CALL_MS,
  );

  it(
    "REVERSE: does not register with an address the owner closed or while the mailbox is off, because the mail would be turned away",
    async () => {
      const joined = site.joined.length;
      const address = await mailbox.addressForSite(SITE);
      await mailbox.setAddressClosed(address, true);
      await expect(act(step(await signUpForm()))).rejects.toMatchObject({
        code: "BROWSER_MAIL_REFUSED",
        detail: "address_closed",
      });
      await mailbox.setAddressClosed(address, false);
      await mailbox.setPaused(true);
      await expect(act(step(await signUpForm()))).rejects.toMatchObject({
        code: "BROWSER_MAIL_REFUSED",
        detail: "mailbox_off",
      });
      await mailbox.setPaused(false);
      expect(await pendingCount()).toBe(0);
      expect(vaultAsked).toEqual([]);
      expect(site.joined).toHaveLength(joined);
    },
    CALL_MS,
  );

  it(
    "REVERSE: signing up works only on Himawari's own side, with a card, and never with the password written by the model",
    async () => {
      const mail = await newestMail();
      await act(step({ action: "open", url: `${SIGN_UP_SITE}/`, account: undefined }));
      const code = { action: "mail_code", mail, number: 1, ref: "e1" };
      for (const args of [{ action: "sign_up", ref: "e1", card: CARD }, code])
        await expect(act(step(args))).rejects.toMatchObject({ code: "BROWSER_OWN_ACCOUNT_WANTED" });
      const both = { action: "open", url: `${SIGN_UP_SITE}/`, where: "mac" };
      await expect(act(step(both))).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
      const form = await signUpForm();
      const { card: _, ...bare } = form;
      await expect(act(step(bare))).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
      await expect(
        act(
          step({
            ...form,
            entries: [...form.entries, { ref: form.fields.password, text: "Chosen-by-model-1" }],
          }),
        ),
      ).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "REVERSE: a mail to another address, or a website that is not being registered, gives no code",
    async () => {
      const { finish } = await signUp();
      const sent = await finish();
      const confirmed = site.confirmed.length;
      const stranger = await mailbox.accept({
        to: "himawari@mail.example",
        raw: new TextEncoder().encode(
          "From: x@evil.example\r\nTo: himawari@mail.example\r\nSubject: code\r\nMessage-ID: <evil@evil.example>\r\n\r\nYour verification code is 000111.",
        ),
      });
      expect(stranger).toEqual({ kind: "stored" });
      await expect(act(await code(sent.text))).rejects.toMatchObject({
        code: "BROWSER_MAIL_REFUSED",
      });
      await expect(act(await code(sent.text, { number: 9 }))).rejects.toMatchObject({
        code: "BROWSER_MAIL_REFUSED",
      });
      expect(site.confirmed).toHaveLength(confirmed);
    },
    CALL_MS,
  );
});
