import { randomUUID } from "node:crypto";
import path from "node:path";
import { ExecutionLiveFeed, OpeningLine, ownerMessagesPrompt } from "@himawari-agent/application";
import type { RuntimeToolInvocation } from "@himawari-agent/application/runtime-port";
import { createThreadId } from "@himawari-agent/domain";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import type { LiveCalls } from "../../apps/agent-service/src/live-calls.ts";
import {
  createScriptedModelFixture,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { agentId, authority, authorityLease, ownerId } from "./device-api-harness.ts";
import { runsWithTestModel, SYSTEM_TEXT } from "./production-run-harness.ts";
import { type VoiceCallServerOptions, voiceCallServer } from "./voice-call-server.ts";

type Runs = ReturnType<typeof runsWithTestModel>;
type Options = Parameters<typeof runsWithTestModel>[0];

const FAST = "answers-first-in-calls";

export async function answeredCall(
  replies: readonly ScriptedReply[],
  options: {
    readonly tokensPerSecond?: number;
    readonly ear?: VoiceCallServerOptions["ear"];
    readonly answersInTime?: Options["answersInTime"];
    readonly recall?: Pick<Options, "conversationRecall" | "recallPick" | "searchMemoriesAhead">;
    readonly storedTexts?: Readonly<Record<string, string>> | undefined;
    readonly model?: Options["model"] | undefined;
    readonly tools?: Options["tools"];
    readonly returns?: (invocation: RuntimeToolInvocation) => string | Promise<string>;
  } = {},
) {
  const live = new ExecutionLiveFeed();
  const openingLine = new OpeningLine(live);
  const ahead: Parameters<NonNullable<Options["onAskedAhead"]>>[1][] = [];
  const failures: string[] = [];
  const ran: string[] = [];
  let runs: Runs | undefined;
  let pumping: Promise<unknown> = Promise.resolve();
  const server = await voiceCallServer({
    live,
    readAloud: (runId) => openingLine.readAloud(runId),
    ...(options.ear ? { ear: options.ear } : {}),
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
    wake: () => {
      pumping = pumping
        .then(() => runs?.dispatcher.pump())
        .catch((error: unknown) => void failures.push(String(error)));
    },
  });
  const { h, threadId, liveCalls } = server;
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
  runs = runsWithTestModel({
    ownerId,
    agentId,
    model,
    ...(options.tools ? { tools: options.tools } : {}),
    execute: async (invocation) => {
      ran.push(invocation.toolCallId);
      return {
        outcome: "succeeded",
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: (await options.returns?.(invocation)) ?? "晴，20 度",
      };
    },
    live,
    openingLine,
    calls: liveCalls satisfies LiveCalls,
    onAskedAhead: (_runId, outcome) => ahead.push(outcome),
    otherModelRef: FAST,
    answersInTime: {
      otherRoute: () => undefined,
      inCalls: { firstRoute: () => FAST },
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
  const phone = await server.dial(randomUUID());
  await phone.hears("state");
  return {
    ...server,
    failures: () => [...failures, ...server.failures],
    phone,
    ahead,
    ran,
    requests: model.observed,
    hangUp: async () => {
      phone.tell({ type: "end" });
      await pumping;
      await runs?.loop.stop(1_000).catch(() => undefined);
    },
  };
}
