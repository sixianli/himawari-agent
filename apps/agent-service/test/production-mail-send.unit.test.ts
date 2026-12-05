import type { ProactiveMailOutgoing, RuntimeToolInvocation } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  MailSendInputError,
  type MailSendOutcome,
  mailSendDescriptor,
  ProductionMailSend,
  parseMailSend,
  parseMailSendAttachments,
} from "../src/production-mail-send.js";
import { productionToolActionRegistry } from "../src/production-tool-actions.js";

const call = (args: Record<string, unknown>) =>
  ({
    runId: "run-1",
    toolCallId: "call-1",
    capabilityRef: "owner.mail.send",
    capabilityHandleRef: null,
    arguments: args,
    dataClassification: "private",
  }) as unknown as RuntimeToolInvocation;

const valid = {
  to: ["tanaka@example.com"],
  subject: "見積もりの件",
  body: "田中様\n\nよろしくお願いします。",
};

function sending(outcome: MailSendOutcome) {
  const sent: ProactiveMailOutgoing[] = [];
  const order: string[] = [];
  const tool = new ProductionMailSend(() => ({
    async senderAccount() {
      return { kind: "account", email: "andy@gmail.com", isDefault: true };
    },
    async sendMail(mail) {
      order.push("send");
      sent.push(mail);
      return outcome;
    },
  }));
  const hooks = {
    authorize: async () => {
      order.push("authorize");
    },
  };
  return { tool, hooks, sent, order };
}

describe("mail_send writes and sends one email for her", () => {
  it("asks first, then sends exactly what was approved, and says where it went", async () => {
    const { tool, hooks, sent, order } = sending({
      kind: "sent",
      messageId: "m-1",
      threadId: "t-1",
      account: "andy@gmail.com",
    });
    const result = await tool.run(call({ ...valid, cc: ["a@example.com"] }), hooks);
    expect(order).toEqual(["authorize", "send"]);
    expect(sent).toEqual([
      {
        to: ["tanaka@example.com"],
        cc: ["a@example.com"],
        subject: "見積もりの件",
        body: valid.body,
        threadId: null,
      },
    ]);
    expect(result).toEqual({
      status: "sent",
      messageId: "m-1",
      threadId: "t-1",
      from: "andy@gmail.com",
      to: ["tanaka@example.com"],
      subject: "見積もりの件",
    });
  });

  it("[reverse] sends nothing when the owner does not approve", async () => {
    const { tool, sent } = sending({
      kind: "sent",
      messageId: "m-1",
      threadId: "t-1",
      account: "andy@gmail.com",
    });
    await expect(
      tool.run(call(valid), {
        authorize: async () => {
          throw new Error("denied");
        },
      }),
    ).rejects.toThrow("denied");
    expect(sent).toEqual([]);
  });

  it("[reverse] passes the mailbox state through instead of pretending the mail went out", async () => {
    for (const kind of ["not_connected", "needs_permission", "failed", "unsupported"] as const)
      expect(await sending({ kind }).tool.run(call(valid), sending({ kind }).hooks)).toEqual({
        status: kind,
      });
    expect(
      await new ProductionMailSend(() => undefined).run(call(valid), {
        authorize: async () => undefined,
      }),
    ).toEqual({ status: "unsupported" });
  });

  it("[reverse] rejects bad recipients, header injection, empty or oversized mail before asking or sending", async () => {
    const bad: Record<string, unknown>[] = [
      {},
      { ...valid, to: [] },
      { ...valid, to: "tanaka@example.com" },
      { ...valid, to: ["not-an-address"] },
      { ...valid, to: ["a@example.com\r\nBcc: x@example.com"] },
      { ...valid, to: ["a@b.com, c@d.com"] },
      { ...valid, cc: ["bad"] },
      { ...valid, subject: "a\r\nBcc: x@example.com" },
      { ...valid, subject: "  " },
      { ...valid, body: "" },
      { ...valid, body: "あ".repeat(20000) },
      { ...valid, extra: true },
      { ...valid, threadId: "" },
      { ...valid, to: Array.from({ length: 11 }, (_, index) => `u${index}@example.com`) },
    ];
    for (const args of bad) {
      const { tool, order } = sending({
        kind: "sent",
        messageId: "m",
        threadId: "t",
        account: "andy@gmail.com",
      });
      await expect(
        tool.run(call(args), { authorize: async () => void order.push("authorize") }),
      ).rejects.toBeInstanceOf(MailSendInputError);
      expect(order).toEqual([]);
    }
  });

  it("drops duplicate recipients and keeps a cc that repeats a to out of the cc line", () => {
    expect(
      parseMailSend({
        ...valid,
        to: ["A@example.com", "a@example.com"],
        cc: ["a@example.com", "b@example.com"],
      }),
    ).toMatchObject({ to: ["A@example.com"], cc: ["b@example.com"] });
  });

  it("offers one fixed tool and registers it as an irreversible send that always goes through the owner", () => {
    const descriptor = mailSendDescriptor();
    expect(descriptor.name).toBe("mail_send");
    expect("parameters" in descriptor && descriptor.parameters).toMatchObject({
      required: ["to", "subject", "body"],
    });
    const description = "description" in descriptor ? descriptor.description : "";
    expect(description).toContain("unknown_account");
    expect(description).toContain("account");
    expect(description).toContain("attachments");
    expect(description).toContain("attachment_not_found");
    const row = productionToolActionRegistry().forTool("mail_send");
    expect(row).toMatchObject({
      authorization: "owner_scope",
      sideEffect: "irreversible",
      reversible: false,
      disclosure: "named_recipients",
    });
  });

  it("parses attachment paths: trims, drops duplicates, and caps the count", () => {
    expect(parseMailSendAttachments({})).toEqual([]);
    expect(parseMailSendAttachments({ attachments: [" a.pdf ", "a.pdf", "b/c.png"] })).toEqual([
      "a.pdf",
      "b/c.png",
    ]);
  });

  it("[reverse] rejects attachments that are not 1 to 5 clean path strings", () => {
    for (const attachments of ["a.pdf", [1], [""], ["a\nb"], ["1", "2", "3", "4", "5", "6"]])
      expect(() => parseMailSendAttachments({ attachments })).toThrow(MailSendInputError);
  });

  it("accepts a body of several thousand characters and rejects one past the limit", () => {
    expect(parseMailSend({ ...valid, body: "字".repeat(9000) }).body).toHaveLength(9000);
    expect(() => parseMailSend({ ...valid, body: "字".repeat(20000) })).toThrow(MailSendInputError);
  });
});
