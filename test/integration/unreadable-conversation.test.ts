import { afterEach, describe, expect, it } from "vitest";
import { ProductionAppTools } from "../../apps/agent-service/src/production-app-tools.ts";
import { longThought } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { openRestartableService } from "../fixtures/restartable-service.ts";

const TEST_MS = 60_000;
const LOOKED_UP = "门牌是樱丘 17-4";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const directory = () => ({
  apps: new ProductionAppTools({
    connections: {
      list: async () => [{ name: "directory", title: "Directory", status: "connected" }],
      definition: async (name: string) =>
        name === "directory"
          ? { name: "directory", title: "Directory", trustsReadOnlyLabels: true }
          : undefined,
      tools: async () => [
        {
          name: "find_address",
          title: "Find address",
          description: "Find an address",
          readOnly: true,
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "save_address",
          title: "Save address",
          description: "Save an address",
          readOnly: false,
          inputSchema: { type: "object", properties: {} },
        },
      ],
      call: async () => ({ isError: false, content: [{ type: "text", text: LOOKED_UP }] }),
    } as never,
  }),
});

const callDirectory = (tool: string) => ({
  id: `call-${tool}`,
  name: "app_action",
  arguments: { action: "call", app: "directory", tool, arguments: {} },
});

type Script = Parameters<typeof openRestartableService>[0];

async function open(
  answers: Script["answers"],
  toolBatches: Script["toolBatches"] = [[callDirectory("find_address")]],
) {
  const service = await openRestartableService({
    toolBatches,
    answers,
    tools: directory,
  });
  closers.push(() => service.close());
  const say = async (text: string) => {
    const runId = await service.ownerSays(text);
    await service.pump();
    return runId;
  };
  const sent = () =>
    service.observed.map((request) =>
      JSON.stringify((request as { readonly messages: unknown }).messages),
    );
  return { service, say, sent };
}

const withoutLocalTimes = (request: unknown) =>
  JSON.stringify(request, (key, value: unknown) => (key === "timestamp" ? undefined : value));

const times = (text: string, part: string) => text.split(part).length - 1;

describe("[ADR-0405] a conversation that cannot be used steps back one round", () => {
  it(
    "answers from the round before the unreadable one, with the unreadable round's own words added",
    async () => {
      const { service, say, sent } = await open(["一号答", "二号答", "三号答", "四号答"]);
      await say("一号问");
      const second = await say("二号问");
      await service.loseConversationOf(second);
      await service.restart();
      const before = sent().length;
      const third = await say("三号问");
      expect(await service.statusOf(third)).toBe("completed");
      expect(sent()).toHaveLength(before + 1);
      const request = sent().at(-1) ?? "";
      const inOrder = [LOOKED_UP, "一号答", "二号问", "二号答", "三号问"].map((part) =>
        request.indexOf(part),
      );
      expect(inOrder.every((at) => at >= 0)).toBe(true);
      expect(inOrder).toEqual([...inOrder].sort((left, right) => left - right));
      expect(await service.historyRecoveriesOf(third)).toEqual([
        expect.objectContaining({
          reason: "unreadable",
          causeCode: "PORT_INVALID_OPERATION",
          roundsBack: 1,
          continuedFrom: "earlier_round",
        }),
      ]);

      const fourth = await say("四号问");
      const next = sent().at(-1) ?? "";
      for (const part of [LOOKED_UP, "一号问", "二号问", "二号答", "三号问", "三号答", "四号问"])
        expect([part, times(next, part)]).toEqual([part, 1]);
      expect(await service.historyRecoveriesOf(fourth)).toEqual([]);
    },
    TEST_MS,
  );

  it.each(["400 invalid request", "413 request too large", "422 unprocessable"])(
    "leaves out the latest round's record when the provider refuses the conversation: %s",
    async (failure) => {
      const { service, say, sent } = await open(["一号答", "二号答", { failure }, "三号答"]);
      await say("一号问");
      await say("二号问");
      const before = sent().length;
      const third = await say("三号问");
      expect(await service.statusOf(third)).toBe("completed");
      expect(sent()).toHaveLength(before + 2);
      const request = sent().at(-1) ?? "";
      for (const part of [LOOKED_UP, "二号问", "二号答", "三号问"]) expect(request).toContain(part);
      expect(await service.historyRecoveriesOf(third)).toEqual([
        expect.objectContaining({
          reason: "refused",
          roundsBack: 1,
          continuedFrom: "earlier_round",
        }),
      ]);
      expect(await service.failureOf(third)).toMatchObject({
        causeCode: `PROVIDER_STATUS_${failure.slice(0, 3)}`,
      });
    },
    TEST_MS,
  );

  it(
    "tells the reason and stops after the conversation is refused twice",
    async () => {
      const refused = { failure: "400 invalid request" };
      const { service, say, sent } = await open(["一号答", "二号答", refused, refused, "不该用到"]);
      await say("一号问");
      await say("二号问");
      const before = sent().length;
      const third = await say("三号问");
      expect(await service.statusOf(third)).toBe("failed");
      expect(sent()).toHaveLength(before + 2);
      expect((await service.checkpointOf(third))?.diagnosticCode).toBe("PI_MODEL_ERROR");
    },
    TEST_MS,
  );

  it.each(["503 overloaded", "429 slow down", "socket hang up"])(
    "sends exactly the same conversation again when the provider is busy or drops the line: %s",
    async (failure) => {
      const { service, say } = await open(["一号答", { failure }, "二号答"]);
      await say("一号问");
      const second = await say("二号问");
      expect(await service.statusOf(second)).toBe("completed");
      const [first, again] = service.observed.slice(-2).map(withoutLocalTimes);
      expect(first).toContain(LOOKED_UP);
      expect(again === first).toBe(true);
      expect(await service.historyRecoveriesOf(second)).toEqual([]);
    },
    TEST_MS,
  );

  it.each(["400 invalid request", "socket hang up"])(
    "still continues after the owner approves when the round got there on its second try: %s",
    async (failure) => {
      const { service, say, sent } = await open(
        ["存好了"],
        [{ failure }, [callDirectory("save_address")]],
      );
      const runId = await say("存下这个地址");
      expect(await service.statusOf(runId)).toBe("awaiting_approval");
      await service.answer((await service.waitingCards())[0], true);
      await service.pump();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(sent().at(-1)).toContain(LOOKED_UP);
    },
    TEST_MS,
  );

  it.each([
    ["402 insufficient balance", "PI_MODEL_QUOTA_EXCEEDED"],
    ["401 invalid key", "PI_MODEL_KEY_REJECTED"],
    ["403 key disabled", "PI_MODEL_REFUSED"],
    ["404 no such model", "PI_MODEL_GONE"],
  ])(
    "does not ask again when the money ran out or the key is wrong: %s",
    async (failure, errorCode) => {
      const { service, say, sent } = await open(["一号答", { failure }, "不该用到"]);
      await say("一号问");
      const before = sent().length;
      const second = await say("二号问");
      expect(await service.statusOf(second)).toBe("failed");
      expect(sent()).toHaveLength(before + 1);
      expect(await service.failureOf(second)).toMatchObject({ errorCode });
    },
    TEST_MS,
  );

  it(
    "rebuilds from the newest words within the limit when no round can be read, and says where the rest is",
    async () => {
      const long = (name: string) => `${name}${longThought(1_500)}`;
      const { service, say, sent } = await open([long("一号答"), "二号答", "三号答", "四号答"]);
      const first = await say(long("一号问"));
      const second = await say("二号问");
      await service.loseConversationOf(second);
      await service.loseConversationOf(first);
      await service.restart();
      const before = sent().length;
      const third = await say("三号问");
      expect(await service.statusOf(third)).toBe("completed");
      expect(sent()).toHaveLength(before + 1);
      const request = sent().at(-1) ?? "";
      expect(request).not.toContain("一号问");
      for (const part of ["二号问", "二号答", "三号问", "conversation_search", "conversation_open"])
        expect(request).toContain(part);
      expect(await service.historyRecoveriesOf(third)).toEqual([
        expect.objectContaining({
          reason: "unreadable",
          roundsBack: 2,
          continuedFrom: "thread_messages",
        }),
      ]);

      await say("四号问");
      const next = sent().at(-1) ?? "";
      expect(next).not.toContain("一号问");
      for (const part of ["二号问", "三号答", "四号问"]) expect(times(next, part)).toBe(1);
    },
    TEST_MS,
  );

  it(
    "keeps every word when a rebuilt conversation fits, without saying that something is missing",
    async () => {
      const { service, say, sent } = await open(["一号答", "二号答"]);
      await service.loseConversationOf(await say("一号问"));
      await service.restart();
      const second = await say("二号问");
      expect(await service.statusOf(second)).toBe("completed");
      const request = sent().at(-1) ?? "";
      for (const part of ["一号问", "一号答", "二号问"]) expect(request).toContain(part);
      expect(request).not.toContain("更早的对话没有附上");
    },
    TEST_MS,
  );
});
