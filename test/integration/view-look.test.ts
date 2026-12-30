import type { RuntimeToolInvocation } from "@himawari-agent/application/runtime-port";
import {
  TOOL_RESULT_VIEW_CLOSED,
  TOOL_RESULT_VIEW_NOT_SHOWN,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createProductionModelComposition } from "../../apps/agent-service/src/production-model-composition.ts";
import {
  ProductionViewLook,
  VIEW_CLOSE_CAPABILITY_REF,
  viewCloseDescriptor,
  viewLookDescriptor,
} from "../../apps/agent-service/src/production-view-look.ts";
import { CALL_WORDS } from "../../apps/agent-service/src/production-voice.ts";
import { auxiliaryModelDescriptor } from "../../apps/agent-service/test/auxiliary-model-composition.fixture.ts";
import { answeredCall } from "../fixtures/answered-call.ts";
import { agentId, ownerId, send, signedRequest } from "../fixtures/device-api-harness.ts";
import { closeVoiceCallServers, until, VIEW } from "../fixtures/voice-call-server.ts";

afterEach(closeVoiceCallServers);

const SAW = "红色把手的阀门在水管左边，标签写着“总阀”。";
const looks = (id: string, question: string) => ({
  name: "view_look",
  id,
  arguments: { question },
});

function eyeThatSees() {
  const sent: string[] = [];
  const adapters = createReferenceAdapterSet();
  const line = (choices: readonly unknown[], usage?: object) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "eye", choices, ...(usage ? { usage } : {}) })}\n\n`;
  const { viewEye } = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId,
    agentId,
    descriptors: [
      { ...auxiliaryModelDescriptor(VIEW.eyeModelRef), model: "eye", input: ["text", "image"] },
    ],
    handles: adapters.secret,
    secretSource: {
      kind: "macos-keychain" as const,
      productionSuitable: true,
      resolve: async () => "fixture-provider-value",
    },
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: adapters.clock,
    fetch: async (_url, init) => {
      sent.push(String(init?.body));
      return new Response(
        [
          line([{ index: 0, delta: { role: "assistant", content: SAW }, finish_reason: null }]),
          line([{ index: 0, delta: {}, finish_reason: "stop" }]),
          line([], { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 }),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const eye = viewEye?.(VIEW);
  if (!eye) throw new Error("VIEW_EYE_MISSING");
  return { eye, sent };
}

async function callThatLooks(replies: Parameters<typeof answeredCall>[0]) {
  const { eye, sent } = eyeThatSees();
  let look: ((invocation: RuntimeToolInvocation) => Promise<string>) | undefined;
  const call = await answeredCall(replies, {
    sees: true,
    tools: [viewLookDescriptor(), viewCloseDescriptor()],
    returns: async (invocation) => (await look?.(invocation)) ?? "",
  });
  const viewLook = new ProductionViewLook({ calls: call.liveCalls, eye, pictures: 1 });
  look = async (invocation) =>
    JSON.stringify(
      invocation.capabilityRef === VIEW_CLOSE_CAPABILITY_REF
        ? await viewLook.close(invocation)
        : await viewLook.look(invocation, new AbortController().signal),
    );
  const shows = async (mark: string, at: number) => {
    const body = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from(mark),
      Buffer.from([0xff, 0xd9]),
    ]);
    const { statusCode } = await send(
      call.h,
      signedRequest(call.h, call.client, {
        method: "POST",
        path: "/api/device/v1/voice/pictures",
        query: `call=${call.callId}&at=${at}&width=1080&height=1920&scale=0.5`,
        body,
        contentType: "image/jpeg",
      }),
    );
    expect(statusCode).toBe(204);
    return body.toString("base64");
  };
  return { call, sent, viewLook, shows };
}

describe("the main conversation looks at what the owner shows it during a call", () => {
  it("[ADR-0428-D17] [ADR-0401-D12] looks at the newest picture and answers from the words it gets, never from a picture in its own history", async () => {
    const { call, sent, shows } = await callThatLooks([
      { text: "我看一眼。", tools: [looks("first", "用户问先拧哪个阀门")] },
      { text: "先拧左边红色的那个。" },
    ]);
    const older = await shows("older", 1_000);
    const newest = await shows("newest", 2_000);
    call.phone.says("先拧哪个");
    await call.phone.hears("saying", ({ text }) => text.includes("先拧左边"));
    await call.hangUp();

    expect(call.failures()).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(newest);
    expect(sent[0]).not.toContain(older);
    expect(sent[0]).toContain("用户问先拧哪个阀门");
    expect(sent[0]).toContain("先写清眼前是什么东西，看得见牌子、品名的照抄");
    const answered = JSON.stringify(call.requests.at(-1));
    expect(answered).toContain("红色把手的阀门在水管左边");
    expect(answered).not.toContain(newest);
  }, 60_000);

  it("[ADR-0401-D3] REVERSE: once the camera is closed it says it cannot see, and nothing is sent to the eye", async () => {
    const { call, sent, shows } = await callThatLooks([
      { tools: [looks("closed", "这是什么")] },
      { text: "我现在看不见。" },
    ]);
    await shows("gone", 1_000);
    call.phone.tell({ type: "view", state: "closed" });
    call.phone.says("这是什么");
    await call.phone.hears("saying", ({ text }) => text.includes("看不见"));
    await call.hangUp();

    expect(sent).toEqual([]);
    expect(JSON.stringify(call.requests.at(-1))).toContain(TOOL_RESULT_VIEW_NOT_SHOWN.text);
  }, 60_000);

  it("REVERSE: a round that was not spoken in this call sees nothing, even while a picture is shown", async () => {
    const { call, sent, viewLook, shows } = await callThatLooks([{ text: "晴。" }]);
    await shows("private", 1_000);
    const elsewhere = { runId: "run:elsewhere" as never, arguments: { question: "这是什么" } };
    const looked = await viewLook.look(elsewhere, new AbortController().signal);
    await call.hangUp();
    await until("the call to be over", () => call.calls()[0]?.endedAt);

    expect(looked).toEqual({ shown: false, note: TOOL_RESULT_VIEW_NOT_SHOWN.text });
    expect(sent).toEqual([]);
  }, 60_000);

  it("[ADR-0401-D3] told to stop looking, it closes the view on the phone and keeps the call, REVERSE: a picture still on its way is not seen", async () => {
    const { call, sent, viewLook, shows } = await callThatLooks([
      { tools: [{ name: "view_close", id: "close", arguments: {} }] },
      { text: "好，不看了。" },
      { tools: [looks("after", "这是什么")] },
      { text: "我现在看不见。" },
    ]);
    await shows("before", 1_000);
    call.phone.says("别看了");
    await call.phone.hears("view", ({ state }) => state === "close");
    await shows("late", 2_000);
    await call.phone.hears("saying", ({ text }) => text.includes("不看了"));
    expect(JSON.stringify(call.requests.at(-1))).toContain(TOOL_RESULT_VIEW_CLOSED.text);
    call.phone.says("这是什么");
    await call.phone.hears("saying", ({ text }) => text.includes("看不见"));
    expect(sent).toEqual([]);

    expect((await viewLook.close({ runId: "run:elsewhere" as never })).note).toBe(
      TOOL_RESULT_VIEW_NOT_SHOWN.text,
    );
    expect(call.phone.told.filter(({ type }) => type === "view")).toHaveLength(1);
    await call.hangUp();
    expect(call.failures()).toEqual([]);
  }, 60_000);

  it("[ADR-0401-D10] asks for written passwords to be put away the first time the view is opened, REVERSE: not on a call that cannot see", async () => {
    const said = ({ told }: Pick<Awaited<ReturnType<typeof answeredCall>>["phone"], "told">) =>
      told.flatMap((message) => (message.type === "saying" ? [message.text] : []));
    const { call } = await callThatLooks([]);
    expect(call.phone.told[0]).toMatchObject({ type: "state", sees: true });
    call.phone.tell({ type: "view", state: "first_time" });
    await call.phone.hears("said");
    expect(said(call.phone)).toEqual([CALL_WORDS.firstLook]);
    await call.hangUp();

    const blind = await answeredCall([{ text: "晴。" }]);
    expect(blind.phone.told[0]).not.toHaveProperty("sees");
    blind.phone.tell({ type: "view", state: "first_time" });
    blind.phone.says("天气怎么样");
    await blind.phone.hears("said");
    expect(said(blind.phone)).toEqual(["晴。"]);
    await blind.hangUp();
  }, 60_000);
});
