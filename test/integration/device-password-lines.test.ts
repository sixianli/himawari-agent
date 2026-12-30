import { afterEach, describe, expect, it } from "vitest";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

const call = async (h: Harness, client: PairedClient, path: string, body?: unknown) =>
  send(
    h,
    signedRequest(h, client, {
      method: body ? "POST" : "GET",
      path: `/api/device/v1/${path}`,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );

async function thread(h: Harness, client: PairedClient) {
  const created = await call(h, client, "threads", {
    requestId: "device-request-0091",
    answerLocale: "zh-CN",
  });
  return created.json().payload.threadId as string;
}

async function lines(h: Harness, client: PairedClient, threadId: string) {
  const { messages } = (await call(h, client, `threads/${threadId}`)).json().payload as {
    messages: { role: string; contentRef: string }[];
  };
  const refs = messages.filter(({ role }) => role === "system").map(({ contentRef }) => contentRef);
  if (refs.length === 0) return [];
  const read = (await call(h, client, "payloads/text", { refs })).json() as {
    items: Record<string, { text: string }>;
  };
  return refs.map((ref) => read.items[ref]?.text);
}

describe("[ADR-0409] the one line left in the chat after a password went into the card", () => {
  it("says only whether it was filled in or saved, in the order it happened", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const threadId = await thread(h, client);
    await call(h, client, "messages", {
      messageId: "device-message-0091",
      threadId,
      expectedRevision: 1,
      text: "帮我订票",
    });
    expect(await lines(h, client, threadId)).toEqual([]);
    for (const outcome of ["filled_and_saved", "saved", "filled", "opened"]) {
      const said = await call(h, client, "passwords/said", { threadId, outcome });
      expect(said.statusCode, said.body).toBe(200);
      expect(said.json()).toEqual({ said: true });
    }
    expect(await lines(h, client, threadId)).toEqual([
      "已经填好，也存进了保险箱",
      "已经存进保险箱",
      "已经填好，没有保存",
      "已经打开，密码没有保存",
    ]);
    await h.repository.close();
  });

  it("takes no words from the phone, and says nothing in a chat that is not there or has not begun", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const threadId = await thread(h, client);
    const refused = await call(h, client, "passwords/said", { threadId, outcome: "Blue7River" });
    expect(refused.statusCode).toBe(400);
    const extra = await call(h, client, "passwords/said", {
      threadId,
      outcome: "saved",
      password: "Blue7River",
    });
    expect(extra.statusCode).toBe(400);
    for (const quiet of [threadId, "thread-not-there"]) {
      const said = await call(h, client, "passwords/said", { threadId: quiet, outcome: "saved" });
      expect(said.json()).toEqual({ said: false });
    }
    expect(await lines(h, client, threadId)).toEqual([]);
    await h.repository.close();
  });

  const rightOne = ["Sunny", "Test", "0401"].join("-");
  const wrongOne = ["Rainy", "Test", "0401"].join("-");

  it("hands a password only to the card it was typed on, and answers with a fixed code", async () => {
    const given: string[] = [];
    const h = await harness({
      openWithPassword: async ({ approvalRequestId, password }) => {
        given.push(approvalRequestId);
        return password === rightOne ? "opened" : "wrong_password";
      },
    });
    const client = await pairAndConfirm(h);
    const open = (body: unknown) => call(h, client, "passwords/open", body);
    const wrong = await open({ approvalRequestId: "approval-1", password: wrongOne });
    expect([wrong.statusCode, wrong.json()]).toEqual([409, { code: "wrong_password" }]);
    const right = await open({ approvalRequestId: "approval-1", password: rightOne });
    expect([right.statusCode, right.json()]).toEqual([200, { opened: true }]);
    for (const body of [
      { approvalRequestId: "approval-1", password: "" },
      { approvalRequestId: "approval 1", password: rightOne },
      { approvalRequestId: "approval-1", password: rightOne, threadId: "t" },
    ])
      expect((await open(body)).statusCode).toBe(400);
    expect(given).toEqual(["approval-1", "approval-1"]);
    await h.repository.close();
  });
});
