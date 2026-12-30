import { fixedTimeZone, type RunId, ThreadCommandService } from "@himawari-agent/application";
import { createSessionId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductionAppTools } from "../../apps/agent-service/src/production-app-tools.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { ProductionInboxWorker } from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionMailRead } from "../../apps/agent-service/src/production-mail-read.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionSubthreads } from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { ProductionToolRecovery } from "../../apps/agent-service/src/production-tool-recovery.ts";
import { ProductionTrials } from "../../apps/agent-service/src/production-trials.ts";
import {
  openRestartableService,
  type RestartableServiceTools,
  type ScriptedToolCall,
  type ServiceForTools,
} from "../fixtures/restartable-service.ts";

const TEST_MS = 60_000;
const MINUTE_MS = 60_000;
const ASKED = "帮我看看 tracker 里登录那个问题修到哪了";
const FIRST_ANSWER = "tracker 现在连不上，我会接着试，最晚等到明天。";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const lookUp: ScriptedToolCall = {
  id: "call-look",
  name: "app_action",
  arguments: { action: "call", app: "tracker", tool: "find_issue", arguments: { text: "登录" } },
};
const readMail: ScriptedToolCall = {
  id: "call-look",
  name: "mail_read",
  arguments: { query: "from:tanaka@example.com" },
};
const openIssue: ScriptedToolCall = {
  id: "call-look",
  name: "app_action",
  arguments: { action: "call", app: "tracker", tool: "open_issue", arguments: { text: "登录" } },
};

function waitFor(tool: string, uselessAfter = "2026-12-08T09:00:00+09:00") {
  const waiting: Record<string, unknown> = {
    tool,
    what: "登录那个问题修到哪了，还没查到",
    useless_after: uselessAfter,
  };
  return { id: "call-wait", name: "recovery_wait_create", arguments: waiting };
}

async function open(input: {
  readonly look: ScriptedToolCall;
  readonly wait: ReturnType<typeof waitFor>;
  readonly next?: ScriptedToolCall;
}) {
  const world = { appWorks: false, mailWorks: false, calls: [] as string[] };
  const parts: {
    recovery?: ProductionToolRecovery;
    trials?: ProductionTrials;
    subthreads?: ProductionSubthreads;
    service?: ServiceForTools;
    mainThread?: ProductionMainThread;
    commands?: ThreadCommandService;
  } = {};
  const failures: string[] = [];
  const changed: string[] = [];
  const timeZone = fixedTimeZone("Asia/Tokyo");
  const registry = productionToolActionRegistry();

  const tools = (service: ServiceForTools): RestartableServiceTools => {
    const { ownerId, agentId, repository, payloads, protector, externalContent } = service;
    const scope = { ownerId, agentId };
    const clock = { now: service.now };
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: service.authority,
    });
    const mainThread = new ProductionMainThread({
      ...scope,
      threads,
      commands,
      payloads,
      protector,
      clock,
    });
    const source = repository.runExecutionSource(ownerId, agentId);
    const threadOf = async (runId: string) => (await source.read(runId as RunId))?.threadId;
    const store = repository.subthreads();
    const tasks: ProductionThreadTasks = new ProductionThreadTasks({
      ...scope,
      store,
      payloads,
      protector,
      clock,
      conversation: (runId) => subthreads.conversation(runId),
    });
    const subthreads: ProductionSubthreads = new ProductionSubthreads({
      ...scope,
      timeZone,
      mainThread,
      threads,
      commands,
      store,
      tasks,
      externalContent,
      threadOf,
      payloads,
      protector,
      clock,
      approvals: repository.authorizationStore(),
      traces: repository.traceStore(),
      ledger: repository.actionLedger(),
      toolActions: registry,
    });
    const trials = new ProductionTrials({
      ...scope,
      store: repository.trials(),
      subthreads,
      subthreadStore: store,
      commands,
      threadOf,
      externalOrigins: async () => [],
      payloads,
      protector,
      clock,
      sweepMs: 5,
      onFailure: (step, error) => failures.push(`${step}:${String(error)}`),
    });
    const recovery = new ProductionToolRecovery({
      ...scope,
      store: repository.toolRecovery(),
      actions: registry,
      payloads,
      protector,
      clock,
      timeZone,
      mainThread: { read: () => threads.readMain(ownerId, agentId) },
      backoff: { firstRetryMs: MINUTE_MS, longestRetryMs: 60 * MINUTE_MS },
      random: () => 0,
      onFailure: (error) => failures.push(String(error)),
      onChanged: (threadId) => changed.push(threadId),
    });
    recovery.attachTrials(trials);
    Object.assign(parts, { service, recovery, trials, subthreads, mainThread, commands });
    return {
      subthreads,
      trials,
      recovery,
      apps: new ProductionAppTools({
        connections: {
          list: async () => [{ name: "tracker", title: "Tracker", status: "connected" }],
          definition: async () => ({
            name: "tracker",
            title: "Tracker",
            trustsReadOnlyLabels: true,
          }),
          tools: async () =>
            [
              ["find_issue", true],
              ["open_issue", false],
            ].map(([name, readOnly]) => ({
              name,
              description: "",
              readOnly,
              inputSchema: { type: "object" },
            })),
          call: async (_app: string, tool: string) => {
            world.calls.push(tool);
            if (!world.appWorks) throw new Error("TRACKER_DOWN");
            return { isError: false, content: [{ type: "text", text: "已经修好" }] };
          },
        } as never,
      }),
      mailRead: new ProductionMailRead(
        () => ({
          readMailThread: async () => ({ kind: "failed" }),
          searchMail: async () => {
            world.calls.push("mail");
            return world.mailWorks
              ? {
                  kind: "found",
                  mails: [],
                  mailAccounts: [],
                  searchedAccounts: ["me@example.com"],
                  unavailableAccounts: [],
                  more: [],
                }
              : { kind: "failed" };
          },
        }),
        timeZone,
        async () => undefined,
      ),
    };
  };

  const service = await openRestartableService({
    toolBatches: [],
    answers: [],
    replies: [
      { tools: [input.look] },
      { tools: [input.wait] },
      { text: FIRST_ANSWER },
      ...(input.next ? [{ tools: [input.next] }] : []),
      { text: "已经修好了。" },
      { text: "这就接着办。" },
    ],
    tools,
    recovery: () => parts.recovery as ProductionToolRecovery,
  });
  closers.push(() => service.close());
  const ready = parts as Required<typeof parts>;
  closers.push(() => ready.trials.close());
  const { ownerId, agentId, repository, payloads, protector } = ready.service;
  const scope = { ownerId, agentId };
  const clock = { now: () => service.clock.now() };
  const inbox = new ProductionInbox({
    scope,
    store: repository.inbox(),
    payloads,
    protector,
    clock,
  });
  ready.subthreads.registerSources(inbox.sources);
  ready.trials.registerSource(inbox.sources);
  ready.recovery.registerSource(inbox.sources);
  ready.subthreads.attach({ inbox, cancelThreadRuns: async () => undefined });
  ready.trials.attach(inbox);
  ready.recovery.attach(inbox);
  const worker = new ProductionInboxWorker({
    scope,
    inbox,
    store: repository.inbox(),
    payloads,
    protector,
    clock,
    delivery: new ProductionInboxDelivery({
      changes: repository.storedChanges(),
      ...scope,
      mainThread: ready.mainThread,
      threads: repository.threadRepository(),
      commands: ready.commands,
      runs: repository.runLifecycle(ownerId, agentId, ready.service.authority()),
      ledger: repository.decisionLedger(),
      externalContent: ready.service.externalContent,
      registry: new InboxRunRegistry(),
      payloads,
      protector,
      clock,
      lookAnywayMs: 5,
      subthreads: ready.subthreads,
      searchTexts: new Map(),
      wakeRuns: () => undefined,
      checkpoints: repository.runCheckpointStore(ownerId, agentId, ready.service.authority()),
    }),
  });
  const deliver = async () => {
    const claim = await vi.waitFor(async () => {
      const found = await worker.claim();
      if (!found) throw new Error("nothing queued");
      return found;
    });
    let over = false;
    const handled = worker.handle(claim).finally(() => {
      over = true;
    });
    while (!over) {
      await service.pump();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await handled;
  };
  const main = await ready.mainThread.ensure();
  const say = async (key: string, words: string) => {
    const thread = await repository.threadRepository().read(ownerId, agentId, main as never);
    const contentRef = key as never;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref: contentRef,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(words),
        createdAt: clock.now(),
      }),
    );
    const { message } = await ready.commands.admitOwnerMessage({
      ...scope,
      threadId: main as never,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("recovery-session"),
      idempotencyKey: key,
      contentRef,
      sourceProofRef: "owner:recovery",
      dataClassification: "private",
      resultRef: contentRef,
    });
    return message;
  };
  const message = await say("asked", ASKED);
  Object.assign(input.wait.arguments, { owner_message: message.id });
  await service.pump();
  const waits = (statuses = ["waiting", "recovered", "expired", "cancelled"] as const) =>
    repository.toolRecovery().list({ ...scope, statuses, limit: 10 });
  const later = async (milliseconds: number) => {
    service.clock.advance(milliseconds);
    await ready.recovery.tick();
  };
  const waitLines = async (threadId: string = main) => {
    const messages = await repository
      .threadRepository()
      .listMessages(ownerId, agentId, main as never, 0, 50);
    const notices = await ready.recovery.notices({ ...scope, threadId, messages });
    return messages
      .filter(({ id }) => notices.has(id))
      .map(({ id, role }) => ({ role, notices: notices.get(id) }));
  };
  return {
    ...ready,
    ready: ready.service,
    service,
    world,
    failures,
    changed,
    main,
    message,
    waits,
    waitLines,
    later,
    deliver,
    say,
  };
}

const lastAsked = (requests: readonly unknown[]) => JSON.stringify(requests.at(-1));

describe("[ADR-0400] 工具坏了，等它好了自己回来", () => {
  it(
    "挂上以后程序自己再试那一步，越隔越久；好了带着原话叫醒主对话，再试的时候不问模型",
    async () => {
      const f = await open({ look: lookUp, wait: waitFor("app_action") });
      expect(f.failures).toEqual([]);
      const [wait] = await f.waits();
      expect(wait).toMatchObject({ tool: "app_action", status: "waiting", tries: 0 });
      expect(f.service.observed).toHaveLength(3);
      expect(await f.recovery.board(f.main)).toContain("登录那个问题修到哪了");
      expect(await f.recovery.waitingFor(f.main)).toEqual([
        { kind: "tool", title: "用连接的应用做事：登录那个问题修到哪了，还没查到" },
      ]);

      await f.later(MINUTE_MS - 1);
      expect(f.world.calls).toEqual(["find_issue"]);
      await f.later(1);
      await f.deliver();
      expect(f.world.calls).toEqual(["find_issue", "find_issue"]);
      const failedOnce = (await f.waits())[0];
      expect(failedOnce).toMatchObject({ status: "waiting", tries: 1, trying: false });
      expect(Date.parse(failedOnce?.nextTryAt ?? "")).toBe(
        Date.parse(f.service.clock.now()) + 2 * MINUTE_MS,
      );
      expect(f.service.observed).toHaveLength(3);

      f.world.appWorks = true;
      await f.later(2 * MINUTE_MS);
      await f.deliver();
      expect((await f.waits())[0]).toMatchObject({ status: "recovered", tries: 2 });
      expect(await f.recovery.board(f.main)).toBeUndefined();
      expect(f.service.observed).toHaveLength(3);

      await f.deliver();
      expect(f.service.observed).toHaveLength(4);
      const woken = lastAsked(f.service.observed);
      expect(woken).toContain("之前坏掉的工具好了");
      expect(woken.split(ASKED).length).toBeGreaterThan(2);
      await f.later(60 * MINUTE_MS);
      expect(f.world.calls).toHaveLength(3);
      expect(f.failures).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "删掉那句话时，替它再试的那几次和带着原话回来的那一轮一起删，别的话不动",
    async () => {
      const f = await open({ look: lookUp, wait: waitFor("app_action") });
      await f.later(MINUTE_MS);
      await f.deliver();
      f.world.appWorks = true;
      await f.later(2 * MINUTE_MS);
      await f.deliver();
      await f.deliver();
      const other = await f.say("other", "今天天气怎么样");
      await f.service.pump();
      const { ownerId, agentId, repository } = f.ready;
      const scopeOf = async (messageId: string) =>
        (await repository.chatDeletions().evidence({ ownerId, agentId, messageIds: [messageId] }))
          .scope;
      const taken = await scopeOf(f.message.id);
      const working = taken.dispatchedThreadIds.filter((id) => id.startsWith("thread:trial:"));
      expect(working).toHaveLength(2);
      for (const id of working) expect((await f.trials.read(id))?.kind).toBe("tool-recovery");
      expect(taken.dispatchedThreadIds).toHaveLength(4);
      expect(taken.sequences).toHaveLength(4);
      const left = await scopeOf(other.id);
      expect(left.dispatchedThreadIds).toEqual([]);
      expect(taken.messageIds).not.toContain(other.id);
    },
    TEST_MS,
  );

  it(
    "邮箱回答“没读成”也算坏了，读得成才算好",
    async () => {
      const f = await open({ look: readMail, wait: waitFor("mail_read") });
      await f.later(MINUTE_MS);
      await f.deliver();
      expect((await f.waits())[0]).toMatchObject({ status: "waiting", tries: 1 });
      f.world.mailWorks = true;
      await f.later(2 * MINUTE_MS);
      await f.deliver();
      expect((await f.waits())[0]).toMatchObject({ status: "recovered", tries: 2 });
    },
    TEST_MS,
  );

  it(
    "别的活先用通了同一个工具，就提前再试，不用等到排好的时间",
    async () => {
      const f = await open({ look: lookUp, wait: waitFor("app_action"), next: lookUp });
      await f.later(MINUTE_MS);
      await f.deliver();
      await f.later(2 * MINUTE_MS);
      await f.deliver();
      const due = (await f.waits())[0];
      expect(due).toMatchObject({ status: "waiting", tries: 2 });
      f.world.appWorks = true;
      f.service.clock.advance(MINUTE_MS);
      await f.say("again", "再看一眼 tracker");
      await f.service.pump();
      expect(f.world.calls).toHaveLength(4);
      expect(Date.parse(due?.nextTryAt ?? "")).toBeGreaterThan(Date.parse(f.service.clock.now()));
      await f.recovery.tick();
      await f.deliver();
      expect((await f.waits())[0]).toMatchObject({ status: "recovered", tries: 3 });
    },
    TEST_MS,
  );

  it(
    "挂上的那条回答下面写着在等什么，好了就不写了，并叫手机重新读",
    async () => {
      const f = await open({ look: lookUp, wait: waitFor("app_action") });
      const itemId = (await f.waits())[0]?.id;
      expect(await f.waitLines()).toEqual([
        { role: "agent", notices: [{ itemId, tool: "tracker" }] },
      ]);
      expect(await f.waitLines("thread-elsewhere")).toEqual([]);
      expect(await f.recovery.shown()).toEqual([
        {
          itemId,
          what: "登录那个问题修到哪了，还没查到",
          tool: "tracker",
          until: "2026-12-08T00:00:00.000Z",
        },
      ]);
      expect(f.changed).toEqual([]);
      f.world.appWorks = true;
      await f.later(MINUTE_MS);
      await f.deliver();
      expect(await f.waitLines()).toEqual([]);
      expect(await f.recovery.shown()).toEqual([]);
      expect(f.changed).toEqual([f.main]);
    },
    TEST_MS,
  );

  it(
    "用户在页面上点“不要了”就不再等，工具好了也不再试；编号不对不算去掉",
    async () => {
      const f = await open({ look: readMail, wait: waitFor("mail_read") });
      const id = (await f.waits())[0]?.id ?? "";
      expect(await f.recovery.shown()).toMatchObject([{ tool: "读整串邮件" }]);
      expect(await f.recovery.drop("r-0000000000")).toBe(false);
      expect(await f.recovery.drop("o-0123456789")).toBe(false);
      expect(await f.waitLines()).toHaveLength(1);
      expect(await f.recovery.drop(id)).toBe(true);
      expect(await f.recovery.drop(id)).toBe(true);
      expect(f.changed).toEqual([f.main]);
      expect(await f.waitLines()).toEqual([]);
      f.world.mailWorks = true;
      await f.later(60 * MINUTE_MS);
      expect(f.world.calls).toEqual(["mail"]);
    },
    TEST_MS,
  );

  it(
    "用户说不要了就去掉，工具好了也不再试、不再来说",
    async () => {
      const cancel = {
        id: "call-cancel",
        name: "recovery_wait_cancel",
        arguments: { item: "", reason: "用户说不用看了" },
      };
      const f = await open({ look: lookUp, wait: waitFor("app_action"), next: cancel });
      cancel.arguments.item = (await f.waits())[0]?.id ?? "";
      await f.say("never-mind", "tracker 那件不用看了");
      await f.service.pump();
      expect((await f.waits())[0]?.status).toBe("cancelled");
      expect(await f.recovery.board(f.main)).toBeUndefined();
      f.world.appWorks = true;
      await f.later(60 * MINUTE_MS);
      expect(f.world.calls).toEqual(["find_issue"]);
    },
    TEST_MS,
  );

  it(
    "过了没用的时间就不再试，也不来打扰",
    async () => {
      const f = await open({
        look: lookUp,
        wait: waitFor("app_action", "2026-12-07T09:00:30+09:00"),
      });
      expect((await f.waits())[0]?.status).toBe("waiting");
      f.world.appWorks = true;
      await f.later(MINUTE_MS);
      expect((await f.waits())[0]?.status).toBe("expired");
      expect(f.changed).toEqual([f.main]);
      expect(f.world.calls).toEqual(["find_issue"]);
      expect(f.service.observed).toHaveLength(3);
    },
    TEST_MS,
  );

  it(
    "反向：失败的那一步会改外面的东西，挂不上，也不会替你再试",
    async () => {
      const f = await open({ look: openIssue, wait: waitFor("app_action") });
      expect(await f.waits()).toEqual([]);
      await f.later(60 * MINUTE_MS);
      expect(f.world.calls.filter((tool) => tool === "open_issue").length).toBeLessThan(2);
    },
    TEST_MS,
  );

  it(
    "反向：这一轮里那个工具没失败过，挂不上",
    async () => {
      const f = await open({ look: lookUp, wait: waitFor("mail_read") });
      expect(await f.waits()).toEqual([]);
      expect(lastAsked(f.service.observed)).toContain("RECOVERY_STEP_NOT_FOUND");
    },
    TEST_MS,
  );
});
