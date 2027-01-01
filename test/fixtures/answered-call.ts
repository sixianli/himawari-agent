import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  ExecutionLiveFeed,
  INBOX_LOOP_DEFAULTS,
  type JudgmentPort,
  OpeningLine,
  ownerMessagesPrompt,
} from "@himawari-agent/application";
import type {
  RuntimeProjectionImage,
  RuntimeToolInvocation,
} from "@himawari-agent/application/runtime-port";
import { createThreadId } from "@himawari-agent/domain";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { CALL_PICTURE_ORIGIN } from "../../apps/agent-service/src/context-external-content.ts";
import type { LiveCalls } from "../../apps/agent-service/src/live-calls.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxLoop,
  ProductionInboxWorker,
} from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionOvertakenWords } from "../../apps/agent-service/src/production-overtaken-words.ts";
import {
  ProductionOwnerMessages,
  registerOwnerMessageSource,
} from "../../apps/agent-service/src/production-owner-messages.ts";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
import { ProductionSaidWhileWorking } from "../../apps/agent-service/src/production-said-while-working.ts";
import {
  createScriptedModelFixture,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { agentId, authority, authorityLease, type Harness, ownerId } from "./device-api-harness.ts";
import { runsWithTestModel, SYSTEM_TEXT } from "./production-run-harness.ts";
import { endingsReview } from "./run-endings.ts";
import { type VoiceCallServerOptions, voiceCallServer } from "./voice-call-server.ts";

type Runs = ReturnType<typeof runsWithTestModel>;
type Options = Parameters<typeof runsWithTestModel>[0];

type Steering = ConstructorParameters<typeof ProductionOwnerSteering>[0];

type Judge = NonNullable<ConstructorParameters<typeof ProductionSaidWhileWorking>[0]["judge"]>;

const TICK_MS = 50;
const HANG_UP_MS = 10_000;

function ownerInbox(
  { repository, protector, clock }: Harness,
  {
    judge,
    overtaken,
    pictureSaidWith,
    wakeRuns,
    onFailure,
  }: {
    readonly judge: Judge | undefined;
    readonly overtaken: ProductionOvertakenWords;
    readonly pictureSaidWith: Steering["pictureSaidWith"];
    readonly wakeRuns: () => void;
    readonly onFailure: (error: unknown) => void;
  },
) {
  const threads = repository.threadRepository();
  const payloads = repository.payloadStore(ownerId, agentId);
  const steering = new ProductionOwnerSteering({
    ownerId,
    agentId,
    threads,
    payloads,
    protector,
    skills: { readNamedSkill: async () => undefined },
    ...(pictureSaidWith ? { pictureSaidWith } : {}),
    readCarried: (input) => threads.readCarriedOwnerWords(input),
    hearing: {
      receipts: threads,
      withinMs: INBOX_LOOP_DEFAULTS.ownerHeardWithinSeconds * 1000,
      now: () => clock.now(),
      onLate: () => undefined,
      onFailure,
    },
  });
  const messages = new ProductionOwnerMessages({
    ownerId,
    agentId,
    threads,
    steering,
    whileWorking: new ProductionSaidWhileWorking({
      ownerId,
      agentId,
      threads,
      payloads,
      protector,
      judge,
      steps: async () => [],
      onFailure,
    }),
    overtaken,
    limit: () => INBOX_LOOP_DEFAULTS.eventsPerRun,
    clock,
    released: wakeRuns,
  });
  const store = repository.inbox();
  const scope = { ownerId, agentId };
  const inbox = new ProductionInbox({ scope, store, payloads, protector, clock });
  registerOwnerMessageSource(inbox.sources);
  const loop = new InboxLoop({
    worker: new ProductionInboxWorker({
      scope,
      inbox,
      store,
      payloads,
      protector,
      clock,
      delivery: {
        deliver: async ({ threadId, events, signal }) => {
          if (threadId === null) throw new Error("owner messages name their conversation");
          return messages.deliver({ threadId, events, signal });
        },
      },
    }),
    intervalMs: INBOX_LOOP_DEFAULTS.idleSeconds * 1000,
    onFailure,
  });
  return { steering, loop };
}

export async function answeredCall(
  replies: readonly ScriptedReply[],
  options: {
    readonly tokensPerSecond?: number;
    readonly ear?: VoiceCallServerOptions["ear"];
    readonly sees?: boolean;
    readonly modelTakesPictures?: boolean;
    readonly externalContent?: Options["externalContent"];
    readonly answersInTime?: Options["answersInTime"];
    readonly recall?: Pick<Options, "conversationRecall" | "recallPick" | "searchMemoriesAhead">;
    readonly storedTexts?: Readonly<Record<string, string>> | undefined;
    readonly model?: Options["model"] | undefined;
    readonly tools?: Options["tools"];
    readonly judge?: Judge | undefined;
    readonly endingJudge?: JudgmentPort | undefined;
    readonly reviewsEndings?: () => boolean;
    readonly callJudge?: VoiceCallServerOptions["judge"];
    readonly returns?: (invocation: RuntimeToolInvocation) => string | Promise<string>;
    readonly seesAgain?: (invocation: RuntimeToolInvocation) => Promise<{
      readonly modelContent: string;
      readonly modelImages?: readonly RuntimeProjectionImage[];
    }>;
  } = {},
) {
  const live = new ExecutionLiveFeed();
  const openingLine = new OpeningLine(live);
  const ahead: Parameters<NonNullable<Options["onAskedAhead"]>>[1][] = [];
  const failures: string[] = [];
  const ran: string[] = [];
  let runs: Runs | undefined;
  let inbox: ReturnType<typeof ownerInbox> | undefined;
  const server = await voiceCallServer({
    live,
    readAloud: (runId) => openingLine.readAloud(runId),
    ...(options.ear ? { ear: options.ear } : {}),
    ...(options.callJudge ? { judge: options.callJudge } : {}),
    ...(options.sees ? { sees: true } : {}),
    ...(options.modelTakesPictures === undefined
      ? {}
      : { modelTakesPictures: options.modelTakesPictures }),
    ahead: {
      begin: (sentence) =>
        runs?.askAhead({
          ...sentence,
          words: ownerMessagesPrompt([
            { id: sentence.messageId, text: sentence.text, viaCall: true },
          ]),
        }),
      drop: () => runs?.dropAhead(),
    },
    wake: () => runs?.loop.wakeup(),
    ownerQueued: () => inbox?.loop.wake(),
  });
  const { h, threadId, liveCalls } = server;
  const seen = async (runId: string, messageIds: readonly string[]) => {
    const picture = await liveCalls.pictureSaidWith(runId, messageIds);
    if (picture) await options.externalContent?.mark(runId as never, CALL_PICTURE_ORIGIN);
    return picture;
  };
  for (const [ref, text] of Object.entries({ ...SYSTEM_TEXT, ...options.storedTexts }))
    await h.repository.payloadStore(ownerId, agentId).put(
      await h.protector.protect({
        ownerId,
        agentId,
        ref: ref as never,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(text),
        createdAt: h.clock.now(),
      }),
    );
  await h.repository.threadRepository().claimMain({
    ownerId,
    agentId,
    threadId: createThreadId(threadId),
    claimedAt: h.clock.now(),
  });
  const model =
    options.model ?? (await createScriptedModelFixture(replies, options.tokensPerSecond));
  const adapters = createReferenceAdapterSet({ clock: h.clock });
  const overtaken = new ProductionOvertakenWords({
    ownerId,
    agentId,
    threads: h.repository.threadRepository(),
    runs: h.repository.runLifecycle(ownerId, agentId, authority),
    calls: liveCalls,
    cancelRun: async (input) => {
      await runs?.coordinator.cancel({
        ...input,
        ownerId,
        agentId,
        authority: authorityLease as never,
        reasonCode: "OWNER_REQUESTED_STOP",
      });
    },
    clock: h.clock,
    onFailure: (error) => void failures.push(String(error)),
  });
  inbox = ownerInbox(h, {
    judge: options.judge,
    overtaken,
    pictureSaidWith: seen,
    wakeRuns: () => runs?.loop.wakeup(),
    onFailure: (error) => void failures.push(String(error)),
  });
  const reviewed =
    options.endingJudge &&
    endingsReview({
      ownerId,
      agentId,
      repository: h.repository,
      protector: h.protector,
      judge: options.endingJudge,
      goOn: true,
      now: () => h.clock.now(),
      onFailure: (error) => void failures.push(String(error)),
    });
  const endings = reviewed && {
    review: async (input: Parameters<typeof reviewed.review>[0]) =>
      (options.reviewsEndings?.() ?? true)
        ? reviewed.review(input)
        : { goOn: null, showReply: false },
  };
  runs = runsWithTestModel({
    ownerId,
    agentId,
    model,
    steering: inbox.steering,
    totalRuns: 3,
    ...(options.tools ? { tools: options.tools } : {}),
    execute: async (invocation) => {
      ran.push(invocation.toolCallId);
      return {
        outcome: "succeeded",
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        ...((await options.seesAgain?.(invocation)) ?? {
          modelContent: (await options.returns?.(invocation)) ?? "晴，20 度",
        }),
      };
    },
    ...(options.externalContent ? { externalContent: options.externalContent } : {}),
    live,
    openingLine,
    calls: liveCalls satisfies LiveCalls,
    onAskedAhead: (_runId, outcome) => ahead.push(outcome),
    onRunSettled: (runId) => void overtaken.told(runId),
    answersInTime: {
      otherRoute: () => undefined,
      inCalls: { firstRoute: () => undefined },
      ...options.answersInTime,
    },
    searchMemoriesAhead: ({ queryText, limit, among }) =>
      adapters.memory.search({
        ownerId,
        agentId,
        queryRef: "",
        queryText,
        queryTerms: [],
        limit,
        ...(among ? { among } : {}),
        anySimilarity: true,
      }),
    ...(options.recall ?? {}),
    ...(endings ? { endings } : {}),
    repository: h.repository,
    authority: {
      authorityFence: () => authority,
      authorityLease: () => authorityLease,
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    protector: h.protector,
    memory: adapters.memory,
    clock: h.clock,
    ids: adapters.ids,
    instanceId: "answered-call",
    cwd: h.stateRoot,
    agentDir: path.join(h.stateRoot, "pi-agent"),
    onFailure: (error: unknown) => void failures.push(String(error)),
  });
  await runs.loop.start();
  inbox.loop.start();
  const started = performance.now();
  let passed = 0;
  const ticking = setInterval(() => {
    const now = Math.round(performance.now() - started);
    h.clock.advance(now - passed);
    passed = now;
  }, TICK_MS);
  const callId = randomUUID();
  const phone = await server.dial(callId);
  await phone.hears("state");
  return {
    ...server,
    failures: () => [...failures, ...server.failures],
    phone,
    callId,
    ahead,
    ran,
    requests: model.observed,
    hangUp: async () => {
      phone.tell({ type: "end" });
      clearInterval(ticking);
      await inbox?.loop.stop();
      await runs?.loop.stop(HANG_UP_MS).catch(() => undefined);
    },
  };
}
