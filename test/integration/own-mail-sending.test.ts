import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  fixedTimeZone,
  MailAllowance,
  type ProactiveMailOutgoing,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  type OracleMail,
  type OracleMailOutcome,
  parseRawMail,
  type RawMail,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { sendFromEveryMailbox } from "../../apps/agent-service/src/mailboxes.ts";
import {
  type MailSendAccess,
  type MailSender,
  ProductionMailSend,
} from "../../apps/agent-service/src/production-mail-send.ts";
import { ProductionOwnMailSending } from "../../apps/agent-service/src/production-own-mail-sending.ts";
import { ProductionOwnMailbox } from "../../apps/agent-service/src/production-own-mailbox.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const scope = { ownerId: createOwnerId("owner-send"), agentId: createAgentId("agent-send") };
const START = "2026-12-22T00:00:00.000Z";
const MAIN = "himawari@mail.example";
const signal = AbortSignal.timeout(60_000);

const gmail: MailSender = {
  async senderAccount(account) {
    return account === undefined || account === "andy@gmail.com"
      ? { kind: "account", email: "andy@gmail.com", isDefault: true }
      : { kind: "unknown_account", available: ["andy@gmail.com"] };
  },
  async sendMail(_mail, _signal, account) {
    return { kind: "sent", messageId: "g-1", threadId: "g-1", account: account ?? "" };
  },
};

describe("sending from Himawari's own mailbox", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(
    options: {
      readonly free?: number;
      readonly maximumBytes?: number;
      readonly answers?: readonly OracleMailOutcome[];
      readonly off?: boolean;
      readonly returned?: Awaited<ReturnType<OracleMail["undeliverableSince"]>>;
      readonly name?: string | null;
    } = {},
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-own-mail-sending-"));
    directories.push(stateRoot);
    await mkdir(path.join(stateRoot, "data"));
    const file = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(scope.ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(scope.agentId, scope.ownerId);
    database.close();
    const clock = { now: () => START };
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now: clock.now,
    });
    closers.push(() => repository.close());
    let next = 0;
    const newId = () => `id-${++next}`;
    const mailbox = new ProductionOwnMailbox({
      scope,
      address: { name: "himawari", domain: "mail.example" },
      store: repository.ownMailbox(),
      payloads: repository.payloadStore(scope.ownerId, scope.agentId),
      protector: createReferenceAdapterSet().payloadProtector,
      clock,
      newId,
      randomName: () => `n${++next}`,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      ownerAddresses: async () => ["andy@gmail.com"],
    });
    await mailbox.prepare();
    const submitted: { sender: string; recipients: readonly string[]; mail: RawMail }[] = [];
    const answers = [...(options.answers ?? [])];
    const failures: unknown[] = [];
    const sending = new ProductionOwnMailSending({
      scope,
      name: "Himawari",
      mailbox,
      allowance: new MailAllowance({
        store: repository.mailAllowance(),
        clock,
        readFreeMails: async () => options.free ?? 3000,
      }),
      service: options.off
        ? undefined
        : async () => ({
            maximumBytes: async () => options.maximumBytes ?? 2_000_000,
            async submit({ sender, recipients, mime }) {
              submitted.push({
                sender,
                recipients,
                mail: await parseRawMail(new TextEncoder().encode(mime)),
              });
              return (
                answers.shift() ?? {
                  kind: "accepted",
                  envelopeId: "envelope",
                  messageId: null,
                  undeliverable: [],
                }
              );
            },
            undeliverableSince: async () => options.returned ?? [],
          }),
      ownerName: async () => (options.name === undefined ? "Andy" : options.name),
      clock,
      newId,
      onFailure: (step, error) => failures.push([step, error]),
    });
    const cards: MailSendAccess[] = [];
    const tool = new ProductionMailSend(() => sendFromEveryMailbox(gmail, sending));
    const send = (
      args: Record<string, unknown> = {},
      approve: (card: MailSendAccess) => Promise<void> = async (card) => {
        cards.push(card);
      },
    ) =>
      tool.run(
        {
          arguments: {
            to: ["shop@salon.example"],
            subject: "Booking",
            body: "Can I come at 4 pm?",
            account: "himawari",
            ...args,
          },
        } as never,
        { authorize: approve },
      );
    const sent = async () => (await mailbox.listed("sent", null, 10)).mails;
    return { mailbox, sending, send, sent, submitted, cards, failures };
  }

  it("[ADR-0382] shows the whole mail with its last line first, sends exactly that, and keeps it", async () => {
    const { send, sent, submitted, cards } = await fixture();
    const result = await send();
    const text = "Can I come at 4 pm?\n\nI am an AI writing on behalf of Andy.";
    expect(cards).toMatchObject([
      { account: MAIN, mail: { to: ["shop@salon.example"], subject: "Booking", body: text } },
    ]);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      sender: MAIN,
      recipients: ["shop@salon.example"],
      mail: {
        from: { name: "Himawari", address: MAIN },
        to: ["shop@salon.example"],
        subject: "Booking",
        text,
        answers: [],
      },
    });
    expect(result).toMatchObject({ status: "sent", from: MAIN, to: ["shop@salon.example"] });
    expect(await sent()).toMatchObject([
      { id: result["messageId"], sender: "himawari", subject: "Booking", text },
    ]);
  });

  it("[ADR-0382] REVERSE: without a yes nothing goes out and nothing is counted", async () => {
    const { send, sent, submitted } = await fixture({ free: 1 });
    await expect(
      send({}, async () => {
        throw new Error("the owner said no");
      }),
    ).rejects.toThrow("the owner said no");
    expect(submitted).toEqual([]);
    expect(await sent()).toEqual([]);
    expect(await send()).toMatchObject({ status: "sent" });
  });

  it.each([
    ["你好，四点可以吗？", "Andy", "我是 AI，替Andy办事。"],
    ["四時に伺えますか。", "Andy", "私は AI です。Andy の代わりにご連絡しています。"],
    ["Is 4 pm fine?", null, "I am an AI writing on behalf of my user."],
  ])("[ADR-0382] ends %s in the language of the mail", async (body, name, last) => {
    const { send, submitted } = await fixture({ name });
    await send({ body });
    expect(submitted[0]?.mail.text).toBe(`${body}\n\n${last}`);
  });

  it("[ADR-0382] the name the owner chose for the last line wins over the one it goes by", async () => {
    const { mailbox, sending, send, submitted } = await fixture();
    expect(await sending.signature("zh-CN")).toEqual({
      onBehalfOf: "Andy",
      line: "我是 AI，替Andy办事。",
    });
    await mailbox.setOnBehalfOf("A. Li");
    await send();
    expect(submitted[0]?.mail.text).toBe(
      "Can I come at 4 pm?\n\nI am an AI writing on behalf of A. Li.",
    );
    expect(await sending.signature("ja")).toEqual({
      onBehalfOf: "A. Li",
      line: "私は AI です。A. Li の代わりにご連絡しています。",
    });
    await mailbox.setOnBehalfOf(null);
    expect(await sending.signature("en")).toMatchObject({ onBehalfOf: "Andy" });
  });

  it("[ADR-0382] REVERSE: with sending off there is no last line to show", async () => {
    const { sending } = await fixture({ off: true });
    expect(await sending.signature("zh-CN")).toBeNull();
  });

  it("[ADR-0382] a sent mail says who it went to, copies included", async () => {
    const { send, sent } = await fixture();
    await send({ cc: ["desk@salon.example"] });
    expect(await sent()).toMatchObject([{ to: "shop@salon.example, desk@salon.example" }]);
  });

  it("[ADR-0382] adds no last line when it only writes to the owner", async () => {
    const { send, submitted } = await fixture();
    await send({ to: ["Andy@Gmail.com"] });
    expect(submitted[0]?.mail.text).toBe("Can I come at 4 pm?");
  });

  it("[ADR-0382] the owner's mailbox still sends the owner's mail, untouched", async () => {
    const { send, submitted, cards } = await fixture();
    expect(await send({ account: undefined })).toMatchObject({
      status: "sent",
      from: "andy@gmail.com",
    });
    expect(cards[0]?.mail.body).toBe("Can I come at 4 pm?");
    expect(submitted).toEqual([]);
    expect(await send({ account: "who@else.example" })).toEqual({
      status: "unknown_account",
      accounts: ["andy@gmail.com", MAIN],
    });
  });

  it("[ADR-0382] answers from the mailbox that got the mail, in the same conversation", async () => {
    const { mailbox, send, submitted } = await fixture();
    const site = await mailbox.addressForSite("salon.example");
    await mailbox.accept({
      to: site,
      raw: new TextEncoder().encode(
        [
          "From: shop@salon.example",
          "Subject: Hi",
          "Message-ID: <q@salon.example>",
          "",
          "3 pm?",
        ].join("\r\n"),
      ),
    });
    const [question] = (await mailbox.listed("received", null, 1)).mails;
    const answered = await send({ account: undefined, threadId: question?.id, subject: "Re: Hi" });
    expect(answered).toMatchObject({ status: "sent", from: MAIN, threadId: question?.id });
    expect(submitted[0]?.mail.answers).toEqual(["<q@salon.example>"]);
    const read = await mailbox.readMailThread(question?.id ?? "", signal);
    if (read.kind !== "thread") throw new Error(read.kind);
    expect(read.mails.map(({ sender }) => sender).sort()).toEqual(["himawari", "site"]);
  });

  it("[ADR-0382] REVERSE: past the free mails it does not ask, does not send, and says when it can", async () => {
    const { send, submitted, cards } = await fixture({ free: 1 });
    expect(await send()).toMatchObject({ status: "sent" });
    expect(await send()).toEqual({
      status: "allowance_used",
      free: 1,
      again: "2027-01-01T00:00:00.000Z",
    });
    expect(submitted).toHaveLength(1);
    expect(cards).toHaveLength(1);
  });

  it("[ADR-0382] REVERSE: two mails approved at once cannot both take the last free one", async () => {
    const { send, submitted } = await fixture({ free: 1 });
    const results = await Promise.all([send(), send()]);
    expect(results.map(({ status }) => status).sort()).toEqual(["allowance_used", "sent"]);
    expect(submitted).toHaveLength(1);
  });

  it("[ADR-0382] REVERSE: a mail that is too large, a mailbox switched off and sending not opened yet all stop before the card", async () => {
    const large = await fixture({ maximumBytes: 100 });
    expect(await large.send()).toEqual({ status: "mail_too_large", maximumBytes: 100 });
    const paused = await fixture();
    await paused.mailbox.setPaused(true);
    expect(await paused.send()).toEqual({ status: "mailbox_off" });
    const closed = await fixture({ off: true });
    expect(await closed.send()).toEqual({ status: "sending_off" });
    expect([...large.cards, ...paused.cards, ...closed.cards]).toEqual([]);
  });

  it("[ADR-0382] a refused mail gives its count back; one that may have gone out does not", async () => {
    const refused = await fixture({
      free: 1,
      answers: [{ kind: "refused", status: 404, code: "NotAuthorizedOrNotFound" }],
    });
    expect(await refused.send()).toEqual({ status: "not_sent" });
    expect(refused.failures).toMatchObject([["send", { code: "OWN_MAIL_REFUSED_404" }]]);
    expect(await refused.sent()).toEqual([]);
    expect(await refused.send()).toMatchObject({ status: "sent" });
    const unknown = await fixture({ free: 1, answers: [{ kind: "unknown" }] });
    expect(await unknown.send()).toEqual({ status: "maybe_sent" });
    expect(await unknown.send()).toMatchObject({ status: "allowance_used" });
  });

  it("[ADR-0382] says which recipients the service will not deliver to", async () => {
    const { send } = await fixture({
      answers: [
        {
          kind: "accepted",
          envelopeId: "envelope",
          messageId: "given@oracle.example",
          undeliverable: ["shop@salon.example"],
        },
      ],
    });
    expect(await send()).toMatchObject({
      status: "sent",
      undeliverable: ["shop@salon.example"],
    });
  });

  it("[ADR-0382] a mail that comes back joins its conversation once; other addresses are left alone", async () => {
    const { mailbox, sending, send } = await fixture({
      returned: [
        { address: "shop@salon.example", reason: "HARDBOUNCE", at: "2026-12-22T00:00:05Z" },
        { address: "someone@else.example", reason: "HARDBOUNCE", at: "2026-12-22T00:00:05Z" },
      ],
    });
    await sending.checkUndelivered(signal);
    expect((await mailbox.listed("received", null, 10)).mails).toEqual([]);
    const { threadId } = await send();
    await sending.checkUndelivered(signal);
    await sending.checkUndelivered(signal);
    const read = await mailbox.readMailThread(String(threadId), signal);
    if (read.kind !== "thread") throw new Error(read.kind);
    expect(read.mails.map(({ sender }) => sender).sort()).toEqual(["delivery", "himawari"]);
    const [returned] = (await mailbox.listed("received", null, 10)).mails;
    expect(returned).toMatchObject({ sender: "delivery", subject: "没送到：Booking" });
    expect(returned?.text).toContain("shop@salon.example");
  });

  it("[ADR-0382] REVERSE: a bounce from before the mail went out is not about it", async () => {
    const { mailbox, sending, send } = await fixture({
      returned: [{ address: "shop@salon.example", reason: "MANUAL", at: "2026-12-21T23:00:00Z" }],
    });
    await send();
    await sending.checkUndelivered(signal);
    expect((await mailbox.listed("received", null, 10)).mails).toEqual([]);
  });

  it("[ADR-0382] sends an attached file whole", async () => {
    const { sending, submitted } = await fixture();
    const mail: ProactiveMailOutgoing = {
      to: ["shop@salon.example"],
      cc: ["other@salon.example"],
      subject: "图纸",
      body: "请看附件",
      threadId: null,
      attachments: [
        { name: "plan.pdf", mediaType: "application/pdf", bytes: new Uint8Array([1, 2, 255]) },
      ],
    };
    expect(await sending.sendMail(mail, signal)).toMatchObject({ kind: "sent" });
    expect(submitted[0]?.recipients).toEqual(["shop@salon.example", "other@salon.example"]);
    expect(submitted[0]?.mail.subject).toBe("图纸");
    expect(submitted[0]?.mail.attachments).toMatchObject([
      { filename: "plan.pdf", bytes: new Uint8Array([1, 2, 255]) },
    ]);
  });
});
