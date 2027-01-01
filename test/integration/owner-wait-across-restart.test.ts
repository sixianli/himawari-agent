import { afterEach, describe, expect, it } from "vitest";
import { ProductionAppTools } from "../../apps/agent-service/src/production-app-tools.ts";
import { openRestartableService } from "../fixtures/restartable-service.ts";

const TEST_MS = 60_000;
const CARD_MS = 600_000;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function issueTracker(answered: () => Promise<void> = async () => undefined) {
  const sent: string[] = [];
  const definition = { name: "tracker", title: "Tracker" };
  return {
    sent,
    tools: () => ({
      apps: new ProductionAppTools({
        connections: {
          list: async () => [{ name: "tracker", title: "Tracker", status: "connected" }],
          definition: async (name: string) => (name === "tracker" ? definition : undefined),
          tools: async () => [
            {
              name: "create_issue",
              title: "Create issue",
              description: "Open an issue",
              readOnly: false,
              inputSchema: { type: "object", properties: { title: { type: "string" } } },
            },
          ],
          call: async (_app: string, _tool: string, input: { readonly title?: unknown }) => {
            sent.push(String(input.title));
            await answered();
            return { isError: false, content: [{ type: "text", text: `opened ${input.title}` }] };
          },
        } as never,
      }),
    }),
  };
}

const createIssue = (id: string, title: string) => ({
  id,
  name: "app_action",
  arguments: { action: "call", app: "tracker", tool: "create_issue", arguments: { title } },
});

const tellOwner = (id: string, text: string) => ({ id, name: "user_tell", arguments: { text } });

const messagesOf = (request: unknown) =>
  JSON.stringify((request as { readonly messages: unknown }).messages);

type Service = Awaited<ReturnType<typeof openRestartableService>>;

async function open(script: Parameters<typeof openRestartableService>[0]) {
  const service = await openRestartableService(script);
  closers.push(() => service.close());
  return service;
}

describe("a round that stopped to wait for the owner survives a new version taking over", () => {
  it.each([{ restarts: 0 }, { restarts: 1 }, { restarts: 3 }])(
    "sends the approved action once and answers after $restarts restarts",
    async ({ restarts }) => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      expect(await service.statusOf(runId)).toBe("awaiting_approval");
      expect(tracker.sent).toEqual([]);
      for (let count = 0; count < restarts; count += 1) await service.restart();
      const [card, ...others] = await service.waitingCards();
      expect(others).toEqual([]);
      await service.answer(card, true);
      await service.pump();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(tracker.sent).toEqual(["first"]);
      expect(await service.approvals()).toHaveLength(1);
    },
    TEST_MS,
  );

  it(
    "records which version stopped, and still continues a card that an older release left without that record",
    async () => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      const stoppedBy = service.process().authority;
      expect((await service.checkpointOf(runId))?.suspension?.authority).toEqual(stoppedBy);
      expect(await service.forgetWhoStopped(runId)).toBe(1);
      await service.restart();
      expect((await service.checkpointOf(runId))?.suspension?.authority).toBeUndefined();
      await service.answer((await service.waitingCards())[0], true);
      await service.pump();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(tracker.sent).toEqual(["first"]);
    },
    TEST_MS,
  );

  it.each([
    {
      end: "denied",
      told: "approval_denied",
      settle: async (service: Service) => service.answer((await service.waitingCards())[0], false),
    },
    {
      end: "expired",
      told: "intent_expired",
      settle: async (service: Service) => service.clock.advance(CARD_MS + 1_000),
    },
  ])(
    "tells the model and finishes the round when the card is $end after a restart, without sending anything",
    async ({ told, settle }) => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["那就不办了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      await service.restart();
      await settle(service);
      await service.pump();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(tracker.sent).toEqual([]);
      expect(messagesOf(service.observed.at(-1))).toContain(told);
      expect(await service.approvals()).toHaveLength(1);
    },
    TEST_MS,
  );

  it.each([
    { change: "adds and removes other tools", version: { tools: { mailRead: {} as never } } },
    {
      change: "changes the model's price list",
      version: { model: { version: "2.0.0-test", priority: 7 } },
    },
  ])(
    "keeps going when the new version $change",
    async ({ version }) => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: () => ({ ...tracker.tools(), reminders: {} as never }),
      });
      const runId = await service.ownerSays();
      await service.pump();
      await service.restart({
        ...version,
        tools: {
          ...tracker.tools(),
          ...("tools" in version ? version.tools : { reminders: {} as never }),
        },
      });
      await service.answer((await service.waitingCards())[0], true);
      await service.pump();
      expect(service.failures).toEqual([]);
      expect(await service.failureOf(runId)).toBeUndefined();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(tracker.sent).toEqual(["first"]);
    },
    TEST_MS,
  );

  it(
    "tells the model the step was not done when the new version no longer has the waiting tool",
    async () => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["这一步没办成"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      await service.restart({ tools: {} });
      await service.answer((await service.waitingCards())[0], true);
      await service.pump();
      expect(service.failures).toEqual([]);
      expect(await service.statusOf(runId)).toBe("completed");
      expect(messagesOf(service.observed.at(-1))).toContain("TOOL_RETIRED");
      expect(tracker.sent).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "survives a restart in front of every card of the same round",
    async () => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [
          [createIssue("call-1", "first"), createIssue("call-2", "second")],
          [tellOwner("tell-1", "第一件开好了"), createIssue("call-2-again", "second")],
          [tellOwner("tell-2", "第二件开好了"), createIssue("call-3", "third")],
        ],
        answers: ["三件都办好了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      for (const done of [["first"], ["first", "second"], ["first", "second", "third"]]) {
        expect(await service.statusOf(runId)).toBe("awaiting_approval");
        await service.restart();
        await service.answer((await service.waitingCards())[0], true);
        await service.pump();
        expect(tracker.sent).toEqual(done);
      }
      expect(await service.statusOf(runId)).toBe("completed");
      expect(await service.approvals()).toHaveLength(3);
    },
    TEST_MS,
  );

  it(
    "survives a restart in front of every card of the same tool call",
    async () => {
      const sent: string[] = [];
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: () => ({
          apps: {
            onlyReads: async () => false,
            run: async (_call, hooks) => {
              for (const step of ["one", "two", "three"])
                await hooks.authorize(
                  {
                    app: "tracker",
                    title: "Tracker",
                    tool: step,
                    toolTitle: step,
                    arguments: {},
                    effect: "outside",
                  },
                  step,
                );
              sent.push("first");
              return {};
            },
          },
        }),
      });
      const runId = await service.ownerSays();
      await service.pump();
      for (let card = 0; card < 3; card += 1) {
        expect(sent).toEqual([]);
        expect(await service.statusOf(runId)).toBe("awaiting_approval");
        await service.restart();
        await service.answer((await service.waitingCards())[0], true);
        await service.pump();
      }
      expect(await service.statusOf(runId)).toBe("completed");
      expect(sent).toEqual(["first"]);
    },
    TEST_MS,
  );

  it(
    "continues an older round from its own history after newer rounds were answered in the meantime",
    async () => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["第二句的回答", "第三句的回答", "第一句办好了"],
        tools: tracker.tools,
        totalRuns: 2,
      });
      const waiting = await service.ownerSays("第一句，开个单");
      await service.pump();
      const newer = [await service.ownerSays("第二句")];
      await service.pump();
      newer.push(await service.ownerSays("第三句"));
      await service.pump();
      for (const runId of newer) expect(await service.statusOf(runId)).toBe("completed");
      expect(await service.statusOf(waiting)).toBe("awaiting_approval");
      await service.restart();
      await service.answer((await service.waitingCards())[0], true);
      await service.pump();
      expect(await service.statusOf(waiting)).toBe("completed");
      expect(tracker.sent).toEqual(["first"]);
      const resumed = messagesOf(service.observed.at(-1));
      expect(resumed).toContain("第一句，开个单");
      expect(resumed).toContain("opened first");
      expect(resumed).not.toContain("第二句");
      expect(resumed).not.toContain("第三句");
    },
    TEST_MS,
  );
});

describe("a version that was replaced never acts again", () => {
  it(
    "leaves the approved action to the new version",
    async () => {
      const tracker = issueTracker();
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      const replaced = await service.takeOver();
      await service.answer((await service.waitingCards())[0], true);
      await replaced.composed.dispatcher.pump().catch(() => undefined);
      expect(tracker.sent).toEqual([]);
      expect(await service.statusOf(runId)).toBe("awaiting_approval");
      await service.pump();
      expect(await service.statusOf(runId)).toBe("completed");
      expect(tracker.sent).toEqual(["first"]);
    },
    TEST_MS,
  );

  it(
    "does not send an approved action again when the version that was sending it died halfway",
    async () => {
      let reached: () => void = () => undefined;
      const sending = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const tracker = issueTracker(() => {
        reached();
        return new Promise(() => undefined);
      });
      const service = await open({
        toolBatches: [[createIssue("call-1", "first")]],
        answers: ["办好了"],
        tools: tracker.tools,
      });
      const runId = await service.ownerSays();
      await service.pump();
      await service.restart();
      await service.answer((await service.waitingCards())[0], true);
      void service.pump().catch(() => undefined);
      await sending;
      await service.takeOver();
      service.clock.advance(60_000);
      await service.process().composed.dispatcher.recover(10);
      await service.pump();
      await service.pump();
      expect(tracker.sent).toEqual(["first"]);
      expect(await service.statusOf(runId)).toBe("reconciling_external_result");
    },
    TEST_MS,
  );
});
