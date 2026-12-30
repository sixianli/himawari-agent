import {
  archiveThreadV3CommandSchema,
  ContractValidationError,
  chooseThreadOptionV3CommandSchema,
  deleteThreadPermanentlyV3CommandSchema,
  forkThreadV3CommandSchema,
  messageOptionsV3Schema,
  resolveThreadTaskV3CommandSchema,
  searchThreadsV3QuerySchema,
  setThreadAnswerLocaleV3CommandSchema,
  submitThreadMessageV3CommandSchema,
  THREAD_GATEWAY_SCHEMA_VERSION,
  threadBackgroundWorkSchema,
  threadCollectionSnapshotV3Schema,
  threadConflictV3Schema,
  threadDetailSnapshotV3Schema,
  threadEventsV3SubscriptionSchema,
  threadExecutionRecordSchema,
  threadExecutionStateSchema,
  threadGatewayMessageSchema,
  threadRoundProgressSchema,
} from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";

const scope = { ownerId: "owner-s2", agentId: "agent-s2" };
const authority = { deploymentId: "deployment-s2", authorityEpoch: 2, fencingToken: 7 };
const actor = { actorType: "owner" as const, actorId: "owner-s2" };
const envelope = {
  schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
  messageId: "message-command-s2",
  correlationId: "correlation-s2",
  causationId: null,
  scope,
  authority,
  actor,
};

const roundProgress = {
  messageId: "message-s2",
  forMessageId: "message-s2",
  receivedAt: "2026-08-28T00:00:30.000Z",
  startedAt: "2026-08-28T00:00:31.000Z",
  waitedForRunId: null,
  inBackground: true,
  line: { kind: "done" },
  receipt: null,
  foldedInto: null,
  answer: null,
};

describe("Thread Gateway v3 contracts", () => {
  it("adds an independent execution-state query without changing the strict legacy snapshot", () => {
    const query = {
      ...envelope,
      kind: "query",
      type: "thread.execution_state",
      payload: { threadId: "thread-s2", runId: "run-s2" },
    };
    expect(threadGatewayMessageSchema.parse(query)).toEqual(query);
    expect(() =>
      threadGatewayMessageSchema.parse({
        ...query,
        payload: { ...query.payload, afterSequence: 0 },
      }),
    ).toThrow();
    const legacy = {
      ...envelope,
      kind: "snapshot",
      type: "thread.execution_snapshot",
      payload: {
        threadId: "thread-s2",
        runId: "run-s2",
        records: [],
        nextSequence: null,
        generatedAt: "2026-09-20T00:00:00.000Z",
      },
    };
    expect(threadGatewayMessageSchema.parse(legacy)).toEqual(legacy);
    expect(() =>
      threadGatewayMessageSchema.parse({ ...legacy, payload: { ...legacy.payload, state: {} } }),
    ).toThrow();
  });

  it("[ADR-0395] knows six kinds of round lines, and only a working one carries a clock", () => {
    const doing = {
      activity: "step",
      text: "打开第二个网站",
      icon: "globe",
      startedAt: "2026-08-28T00:00:40.000Z",
      again: false,
    };
    for (const line of [
      { kind: "queued" },
      { kind: "working", doing },
      { kind: "waiting" },
      { kind: "failed", reasonCode: "PI_MODEL_RATE_LIMITED", triedAgain: true },
      { kind: "stopped" },
      { kind: "done" },
    ])
      expect(threadRoundProgressSchema.parse({ ...roundProgress, line }).line).toEqual(line);
    for (const line of [
      { kind: "thinking" },
      { kind: "working" },
      { kind: "working", doing: { ...doing, activity: "resting" } },
      { kind: "waiting", startedAt: doing.startedAt },
      { kind: "failed" },
      {},
      null,
    ])
      expect(() => threadRoundProgressSchema.parse({ ...roundProgress, line })).toThrow();
  });

  it("[ADR-0430] says where an answer being written stands, and which message took a folded one in", () => {
    const parse = (patch: object) =>
      threadRoundProgressSchema.parse({ ...roundProgress, ...patch });
    const answer = { below: true, startedAt: "2026-12-30T00:21:00.000Z" };
    expect(parse({ answer, foldedInto: "message-1" })).toMatchObject({
      answer,
      foldedInto: "message-1",
    });
    expect(() => parse({ answer: { below: "below", startedAt: answer.startedAt } })).toThrow();
  });

  it("[ADR-0418] knows five receipts for a sentence, each naming the job it was about", () => {
    const receipt = {
      kind: "joined",
      jobRunId: "run-s1",
      jobMessageId: "message-s1",
      heardAt: "2026-08-28T00:00:33.000Z",
    };
    for (const kind of ["sending", "waiting_for_step", "joined", "job_done", "separate"])
      expect(
        threadRoundProgressSchema.parse({ ...roundProgress, receipt: { ...receipt, kind } }),
      ).toMatchObject({ receipt: { kind } });
    for (const patch of [{ kind: "ignored" }, { jobRunId: null }, { heardAt: "刚才" }])
      expect(() =>
        threadRoundProgressSchema.parse({ ...roundProgress, receipt: { ...receipt, ...patch } }),
      ).toThrow();
  });

  it("[ADR-0285] describes background work by matter with each subthread's activity and visible to-dos", () => {
    const query = { ...envelope, kind: "query", type: "thread.background_work", payload: {} };
    expect(threadGatewayMessageSchema.parse(query)).toEqual(query);
    expect(() =>
      threadGatewayMessageSchema.parse({ ...query, payload: { threadId: "thread-s2" } }),
    ).toThrow();
    const subthread = {
      subthreadId: "thread:subthread:abc",
      parentSubthreadId: null,
      openedByRunId: "run:owner-1",
      forMessageId: "message:owner-1",
      openedByStepId: "tool:abc",
      onlineComputer: false,
      layer: 2,
      waitingApproval: false,
      doing: { text: "在查新干线时刻", icon: "train" },
      status: "open",
      activity: "running",
      openedAt: "2026-11-25T00:00:00.000Z",
      updatedAt: "2026-11-25T00:01:00.000Z",
      progress: "查到三个选项，正在比价",
      progressAt: "2026-11-25T00:01:00.000Z",
      runCount: 2,
      spentMicros: 120_000,
      budgetMicros: 500_000,
      title: "查航班",
      startedBy: "self",
      own: { basis: "来信说航班改到 21:40", told: null, reason: null },
      runs: [
        {
          runId: "run:inbox:abc",
          status: "completed",
          startedAt: "2026-11-25T00:00:00.000Z",
          updatedAt: "2026-11-25T00:01:00.000Z",
        },
      ],
      exchanges: [
        {
          direction: "to_main",
          kind: "progress",
          text: "查到三个选项",
          at: "2026-11-25T00:01:00.000Z",
        },
      ],
      tasks: [{ number: 1, status: "in_progress", subject: "查航班", activeForm: "正在查航班" }],
    };
    const work = { matters: [{ matter: "大阪出差", subthreads: [subthread] }] };
    expect(threadBackgroundWorkSchema.parse(work)).toEqual(work);
    const round = {
      runId: "run:owner-1",
      threadId: "thread:main",
      revision: 4,
      status: "awaiting_approval",
      title: "试五个网站",
      startedBy: "owner",
      progress: {
        messageId: "message:owner-1",
        forMessageId: "message:owner-1",
        receivedAt: "2026-11-25T00:00:00.000Z",
        startedAt: "2026-11-25T00:00:01.000Z",
        waitedForRunId: null,
        inBackground: true,
        line: { kind: "waiting" },
        receipt: null,
        foldedInto: null,
        answer: null,
      },
    };
    const snapshot = {
      ...envelope,
      kind: "snapshot",
      type: "thread.background_work_snapshot",
      payload: { work, rounds: [round], generatedAt: "2026-11-25T00:02:00.000Z" },
    };
    expect(threadGatewayMessageSchema.parse(snapshot)).toEqual(snapshot);
    expect(() =>
      threadGatewayMessageSchema.parse({
        ...snapshot,
        payload: { ...snapshot.payload, rounds: [{ ...round, startedBy: "someone" }] },
      }),
    ).toThrow();
    const tree = {
      ...envelope,
      kind: "query",
      type: "thread.task_tree",
      payload: { runId: "run:main:1" },
    };
    expect(threadGatewayMessageSchema.parse(tree)).toEqual(tree);
    expect(() => threadGatewayMessageSchema.parse({ ...tree, payload: {} })).toThrow();
    const computer = {
      ...envelope,
      kind: "snapshot",
      type: "thread.online_computer_snapshot",
      payload: {
        subthreadId: "thread:sub:1",
        computer: {
          putAway: true,
          onlyTheseSites: ["data.example.com"],
          files: [{ name: "书单.xlsx", sizeBytes: 12, because: "agreed" }],
          traffic: {
            sites: [{ host: "data.example.com", submitted: false, agreed: false }],
            blocked: [
              {
                host: "pages.example.com",
                method: "POST",
                path: "/publish",
                reason: "LEAVES_SOMETHING_BEHIND",
              },
              { host: "x.example.com", method: null, path: null, reason: "SITE_NOT_ALLOWED" },
            ],
            more: false,
          },
          back: [{ path: "/srv/work/downloads/表.csv", sizeBytes: 3 }],
          left: [],
        },
        generatedAt: "2026-11-25T00:02:00.000Z",
      },
    };
    expect(threadGatewayMessageSchema.parse(computer)).toEqual(computer);
    const ask = {
      ...envelope,
      kind: "query",
      type: "thread.online_computer",
      payload: { subthreadId: "thread:sub:1" },
    };
    expect(threadGatewayMessageSchema.parse(ask)).toEqual(ask);
    expect(() => threadGatewayMessageSchema.parse({ ...ask, payload: {} })).toThrow();
    const treeSnapshot = {
      ...envelope,
      kind: "snapshot",
      type: "thread.task_tree_snapshot",
      payload: {
        runId: "run:main:1",
        work,
        runs: [
          {
            runId: "run:main:1",
            startedAt: "2026-11-25T00:00:00.000Z",
            kind: "owner",
            causedBy: [],
          },
          {
            runId: "run:inbox:1",
            startedAt: "2026-11-25T00:01:30.000Z",
            kind: "follow_up",
            causedBy: ["thread:sub:1"],
          },
        ],
        generatedAt: "2026-11-25T00:02:00.000Z",
      },
    };
    expect(threadGatewayMessageSchema.parse(treeSnapshot)).toEqual(treeSnapshot);
    expect(() =>
      threadGatewayMessageSchema.parse({
        ...treeSnapshot,
        payload: { ...treeSnapshot.payload, runs: [{ runId: "run:x", kind: "inbox" }] },
      }),
    ).toThrow();
    expect(() =>
      threadGatewayMessageSchema.parse({
        ...treeSnapshot,
        payload: { work, generatedAt: "2026-11-25T00:02:00.000Z" },
      }),
    ).toThrow();
    const rounds = {
      ...envelope,
      kind: "query",
      type: "thread.rounds",
      payload: { runIds: ["run:main:1", "run:main:2"] },
    };
    expect(threadGatewayMessageSchema.parse(rounds)).toEqual(rounds);
    expect(() => threadGatewayMessageSchema.parse({ ...rounds, payload: {} })).toThrow();
    const stepResults = {
      ...envelope,
      kind: "query",
      type: "thread.step_results",
      payload: {
        threadId: "thread:main",
        runId: "run:main:1",
        locale: "ja",
        itemIds: ["tool:1"],
        write: true,
      },
    };
    expect(threadGatewayMessageSchema.parse(stepResults)).toEqual(stepResults);
    expect(() =>
      threadGatewayMessageSchema.parse({
        ...stepResults,
        payload: { ...stepResults.payload, locale: "fr" },
      }),
    ).toThrow();
    const stepResultsSnapshot = {
      ...envelope,
      kind: "snapshot",
      type: "thread.step_results_snapshot",
      payload: {
        runId: "run:main:1",
        results: [{ itemId: "tool:1", title: null, result: "未読が 3 通ありました" }],
        generatedAt: "2026-11-25T00:02:00.000Z",
      },
    };
    expect(threadGatewayMessageSchema.parse(stepResultsSnapshot)).toEqual(stepResultsSnapshot);
    const roundsSnapshot = {
      ...envelope,
      kind: "snapshot",
      type: "thread.rounds_snapshot",
      payload: {
        rounds: [
          { runId: "run:main:1", title: "比较难波附近三家酒店", subthreadCount: 3 },
          { runId: "run:main:2", title: null, subthreadCount: 0 },
        ],
        generatedAt: "2026-11-25T00:02:00.000Z",
      },
    };
    expect(threadGatewayMessageSchema.parse(roundsSnapshot)).toEqual(roundsSnapshot);
    for (const round of [
      { runId: "run:main:1", title: "标题", subthreadCount: -1 },
      { runId: "run:main:1", subthreadCount: 0 },
      { runId: "run:main:1", title: "x".repeat(121), subthreadCount: 0 },
    ])
      expect(() =>
        threadGatewayMessageSchema.parse({
          ...roundsSnapshot,
          payload: { ...roundsSnapshot.payload, rounds: [round] },
        }),
      ).toThrow();
    for (const patch of [
      { activity: "thinking" },
      { status: "failed" },
      { tasks: [{ ...subthread.tasks[0], status: "deleted" }] },
      { runCount: -1 },
      { spentMicros: -1 },
      { budgetMicros: 0 },
      { title: "一二三四五六七八九十一二三四五六七八九十一" },
      {
        exchanges: [
          { direction: "sideways", kind: "progress", text: "x", at: "2026-11-25T00:01:00.000Z" },
        ],
      },
      { brief: "任务说明原文" },
      { layer: 1 },
      { waitingApproval: "yes" },
      { parentSubthreadId: undefined },
      { openedByRunId: undefined },
      { doing: undefined },
      { doing: { text: "x" } },
    ])
      expect(() =>
        threadBackgroundWorkSchema.parse({
          matters: [{ matter: "大阪出差", subthreads: [{ ...subthread, ...patch }] }],
        }),
      ).toThrow();
  });

  it("[ADR-0320] lets the App stop one subthread or every subthread of a task", () => {
    const stop = {
      ...envelope,
      kind: "command",
      type: "thread.background.stop",
      idempotencyKey: "stop-s2",
      payload: { threadId: "thread:subthread:abc", matter: null, resultRef: "payload:stop" },
    };
    expect(threadGatewayMessageSchema.parse(stop)).toEqual(stop);
    const task = {
      ...stop,
      payload: { ...stop.payload, threadId: "thread-main", matter: "大阪出差" },
    };
    expect(threadGatewayMessageSchema.parse(task)).toEqual(task);
    for (const payload of [
      { threadId: "thread:subthread:abc", resultRef: "payload:stop" },
      { ...stop.payload, matter: "一".repeat(129) },
      { ...stop.payload, reason: "不要了" },
    ])
      expect(() => threadGatewayMessageSchema.parse({ ...stop, payload })).toThrow();
  });

  it("rejects invented phases, timing and unknown action commands in execution state", () => {
    const state = {
      runRevision: 1,
      revision: "state-v1",
      lastObservedAt: "2026-09-20T00:00:00.000Z",
      displayPhase: "unresolved",
      reasonCode: "EXECUTION_RESULT_UNCONFIRMED",
      availableActions: [],
      needsAttention: false,
      timing: { executionMilliseconds: null, reviewMilliseconds: null },
      effectSummary: [],
      operations: [],
    };
    expect(threadExecutionStateSchema.parse(state)).toEqual(state);
    for (const patch of [
      { displayPhase: "executing_without_start" },
      { availableActions: ["rerun_tool"] },
      { timing: { executionMilliseconds: -1, reviewMilliseconds: null } },
    ])
      expect(() => threadExecutionStateSchema.parse({ ...state, ...patch })).toThrow();
  });

  it("freezes idempotent revision-checked message admission", () => {
    expect(
      submitThreadMessageV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.message.submit",
        idempotencyKey: "submit-s2",
        payload: {
          threadId: "thread-s2",
          expectedRevision: 1,
          messageId: "message-s2",
          turnId: "turn-s2",
          runId: "run-s2",
          sessionId: "session-s2",
          contentRef: "payload:message-s2",
          sourceProofRef: "source-proof-s2",
          dataClassification: "private",
          occurredAt: "2026-08-28T00:00:00.000Z",
          resultRef: "payload:result-s2",
        },
      }),
    ).toMatchObject({ type: "thread.message.submit", payload: { expectedRevision: 1 } });
  });

  it("freezes lifecycle, locale, Fork and opaque search contracts", () => {
    expect(
      archiveThreadV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.archive",
        idempotencyKey: "archive-s2",
        payload: {
          threadId: "thread-s2",
          expectedRevision: 2,
          reasonCode: "owner_requested",
          resultRef: "payload:archive-result",
        },
      }),
    ).toMatchObject({ type: "thread.archive" });
    expect(
      setThreadAnswerLocaleV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.set_answer_locale",
        idempotencyKey: "locale-s2",
        payload: {
          threadId: "thread-s2",
          expectedRevision: 3,
          answerLocale: "ja",
          resultRef: "payload:locale-result",
        },
      }),
    ).toMatchObject({ payload: { answerLocale: "ja" } });
    expect(
      forkThreadV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.fork",
        idempotencyKey: "fork-s2",
        payload: {
          sourceThreadId: "thread-s2",
          sourceTurnId: "turn-s2",
          sourceWatermark: 2,
          targetThreadId: "thread-fork-s2",
          summaryRefs: ["payload:summary-s2"],
          policyRefs: ["policy:answer-locale:ja"],
          resultRef: "payload:fork-result",
        },
      }),
    ).toMatchObject({ payload: { sourceWatermark: 2 } });
    expect(
      searchThreadsV3QuerySchema.parse({
        ...envelope,
        kind: "query",
        type: "thread.search",
        payload: {
          queryRef: "payload:query-s2",
          tokenRefs: ["search-token:001"],
          projectionVersion: "projection-v1",
          statuses: ["active", "archived"],
          jobStatuses: ["active"],
          updatedAfter: null,
          updatedBefore: null,
          afterCursor: null,
          limit: 20,
        },
      }),
    ).toMatchObject({ payload: { tokenRefs: ["search-token:001"] } });
  });

  it("[OPTIONS-CONTRACT] carries options under a message and the owner's choice of one", () => {
    expect(
      chooseThreadOptionV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.option.choose",
        idempotencyKey: "device-option-s2",
        payload: {
          threadId: "thread-s2",
          messageId: "message-s2",
          setId: "set:s2",
          optionId: "o1",
        },
      }),
    ).toMatchObject({ payload: { setId: "set:s2", optionId: "o1" } });
    const options = {
      setId: "set:s2",
      items: [
        {
          optionId: "o1",
          label: "回复 田中：周四可以",
          reason: null,
          action: { tool: "mail_reply", summary: "给田中回邮件：周四可以" },
          ownerPresence: false,
          launch: null,
          chatDeletion: null,
          state: "open",
        },
        {
          optionId: "o2",
          label: "换个时间",
          reason: null,
          action: null,
          ownerPresence: false,
          launch: null,
          chatDeletion: null,
          state: "open",
        },
      ],
    };
    expect(messageOptionsV3Schema.parse(options).items).toHaveLength(2);
    expect(() =>
      messageOptionsV3Schema.parse({
        ...options,
        items: [{ ...options.items[1], state: "hidden" }],
      }),
    ).toThrow(ContractValidationError);
  });

  it("requires explicit task resolution and one-time permanent-delete authorization", () => {
    expect(
      resolveThreadTaskV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.task.resolve",
        idempotencyKey: "resolve-task-s2",
        payload: {
          threadId: "thread-s2",
          taskId: "task-s2",
          expectedTaskRevision: 4,
          action: "rebind",
          targetThreadId: "thread-target-s2",
          reasonCode: "owner_selected_rebind",
          resultRef: "payload:task-resolution-result",
        },
      }),
    ).toMatchObject({ payload: { action: "rebind", targetThreadId: "thread-target-s2" } });
    expect(() =>
      resolveThreadTaskV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.task.resolve",
        idempotencyKey: "resolve-task-invalid-s2",
        payload: {
          threadId: "thread-s2",
          taskId: "task-s2",
          expectedTaskRevision: 4,
          action: "pause",
          targetThreadId: "thread-target-s2",
          reasonCode: "invalid_extra_target",
          resultRef: "payload:task-resolution-result",
        },
      }),
    ).toThrow(ContractValidationError);
    expect(
      deleteThreadPermanentlyV3CommandSchema.parse({
        ...envelope,
        kind: "command",
        type: "thread.delete_permanently",
        idempotencyKey: "delete-permanently-s2",
        payload: {
          threadId: "thread-s2",
          expectedRevision: 5,
          reasonCode: "owner_requested",
          authorizationRef: "approval:delete-s2",
          recentAuthenticationRef: "recent-auth:owner-s2",
          resultRef: "payload:delete-result",
        },
      }),
    ).toMatchObject({ type: "thread.delete_permanently" });
  });

  it("freezes collection, detail, conflict and durable event subscription responses", () => {
    const thread = {
      threadId: "thread-s2",
      revision: 4,
      status: "active",
      titleRef: "payload:title-s2",
      titleSource: "owner",
      titleRevision: 1,
      pinOrder: 0,
      answerLocale: "ja",
      messageWatermark: 2,
      removalRevision: 3,
      sourceThreadId: null,
      sourceWatermark: null,
      createdAt: "2026-08-28T00:00:00.000Z",
      updatedAt: "2026-08-28T00:01:00.000Z",
    } as const;
    expect(
      threadCollectionSnapshotV3Schema.parse({
        ...envelope,
        kind: "snapshot",
        type: "thread.collection_snapshot",
        actor: { actorType: "system", actorId: "thread-gateway" },
        payload: {
          threads: [thread],
          nextCursor: "2026-08-28T00:01:00.000Z",
          snapshotRef: "snapshot:collection-s2",
          generatedAt: "2026-08-28T00:02:00.000Z",
        },
      }),
    ).toMatchObject({ payload: { threads: [{ revision: 4 }] } });
    expect(
      threadDetailSnapshotV3Schema.parse({
        ...envelope,
        kind: "snapshot",
        type: "thread.detail_snapshot",
        actor: { actorType: "system", actorId: "thread-gateway" },
        payload: {
          thread,
          messages: [
            {
              messageId: "message-s2",
              sequence: 1,
              role: "owner",
              contentRef: "payload:message-s2",
              dataClassification: "private",
              status: "committed",
              turnId: "turn-s2",
              runId: "run-s2",
              committedAt: "2026-08-28T00:00:30.000Z",
              options: null,
              chosenFrom: null,
              spoken: false,
              call: { callId: "call-1", cut: true, lastWordsRef: "call-stopped:1" },
              files: [],
              saidInMainChat: false,
              moved: { direction: "to_main", projectId: "project:1", project: "记账网页" },
              memoryNotices: [
                {
                  batchId: "cascade:7",
                  batchIds: ["cascade:7"],
                  kind: "cascade",
                  stored: 0,
                  changed: 2,
                  trashed: 0,
                  unsure: 1,
                  stale: 0,
                  rulesChanged: 0,
                  rulesWaiting: 0,
                  rulesUnsure: 0,
                },
              ],
              letters: [{ mailId: "own-mail:one", sender: "owner" }],
              projects: ["project:01"],
              skillNotices: [{ name: "expense-report", title: "做报销表", version: 1 }],
              soulNotices: [
                {
                  version: 2,
                  current: true,
                  changes: [{ before: "先给结论。", after: "只给结论。" }],
                },
              ],
              fromChatApp: "LINE",
              sentToChatApp: null,
              answersBelow: false,
              owedNotices: [{ itemId: "o-0123456789", missing: "打电话" }],
              waitNotices: [{ itemId: "r-0123456789", tool: "联网搜索" }],
            },
          ],
          runs: [
            {
              runId: "run-s2",
              revision: 2,
              status: "running",
              createdAt: "2026-08-28T00:00:30.000Z",
              updatedAt: "2026-08-28T00:01:00.000Z",
              background: {
                count: 1,
                startedAt: "2026-08-28T00:00:40.000Z",
                deadlineAt: "2026-08-28T00:30:40.000Z",
              },
              backgroundCommands: [
                {
                  taskRef: "background-command:s2",
                  commandRef: "payload:command-s2",
                  outputRef: null,
                  startedAt: "2026-08-28T00:00:40.000Z",
                  deadlineAt: "2026-08-28T00:30:40.000Z",
                  endedAt: null,
                  outcome: null,
                  noticeRunId: null,
                },
              ],
              progress: roundProgress,
            },
          ],
          nextSequence: null,
          snapshotRef: "snapshot:detail-s2",
          generatedAt: "2026-08-28T00:02:00.000Z",
        },
      }),
    ).toMatchObject({ payload: { messages: [{ contentRef: "payload:message-s2" }] } });
    expect(
      threadConflictV3Schema.parse({
        ...envelope,
        kind: "conflict",
        type: "thread.conflict",
        actor: { actorType: "system", actorId: "thread-gateway" },
        payload: {
          commandType: "thread.pin",
          threadId: "thread-s2",
          reasonCode: "PORT_CONFLICT",
          latest: thread,
          generatedAt: "2026-08-28T00:02:00.000Z",
        },
      }),
    ).toMatchObject({ payload: { latest: { revision: 4 } } });
    expect(
      threadEventsV3SubscriptionSchema.parse({
        ...envelope,
        kind: "subscription",
        type: "thread.events",
        payload: { afterCursor: "thread-cursor:42" },
      }),
    ).toMatchObject({ payload: { afterCursor: "thread-cursor:42" } });
  });

  it.each([
    ["stale-compatible zero revision", { expectedRevision: 0 }],
    ["unknown field injection", { unexpected: "value" }],
    ["invalid locale", { answerLocale: "zh" }],
  ])("rejects %s", (name, patch) => {
    const base = {
      ...envelope,
      kind: "command",
      type: "thread.set_answer_locale",
      idempotencyKey: `invalid-${name}`,
      payload: {
        threadId: "thread-s2",
        expectedRevision: 1,
        answerLocale: "en",
        resultRef: "payload:locale-result",
        ...patch,
      },
    };
    expect(() => setThreadAnswerLocaleV3CommandSchema.parse(base)).toThrow(ContractValidationError);
  });
});

describe("displayable execution records", () => {
  const record = {
    id: "record",
    sequence: 1,
    itemId: "item",
    kind: "tool",
    phase: "started",
    name: "read",
    text: "",
    input: "fixture input",
    output: "",
    activity: "",
    activityIcon: "",
    fields: [],
    motion: "",
    occurredAt: "2026-09-14T00:00:00.000Z",
  };
  it("preserves empty and bounded display content without treating it as a machine identifier", () => {
    expect(threadExecutionRecordSchema.parse(record)).toEqual(record);
    expect(
      threadExecutionRecordSchema.parse({
        ...record,
        input: "a".repeat(65536),
        output: "line one\nline two",
      }).output,
    ).toBe("line one\nline two");
  });
  it("[ICON-2] carries the model's activity and icon and rejects a record without them", () => {
    const step = { ...record, activity: "查东京明天的天气", activityIcon: "cloud" };
    expect(threadExecutionRecordSchema.parse(step)).toEqual(step);
    const { activity: _activity, ...withoutActivity } = step;
    expect(() => threadExecutionRecordSchema.parse(withoutActivity)).toThrow("$.activity");
    expect(() => threadExecutionRecordSchema.parse({ ...step, activityIcon: 7 })).toThrow(
      "$.activityIcon",
    );
  });
  it("[ADR-0413] carries which motion the sunflower plays, empty for a tool nobody listed", () => {
    const step = { ...record, motion: "globe.find" };
    expect(threadExecutionRecordSchema.parse(step)).toEqual(step);
    expect(() => threadExecutionRecordSchema.parse({ ...step, motion: 7 })).toThrow("$.motion");
  });
  it.each([null, 42, "a".repeat(65537)])(
    "rejects non-text or oversized execution input",
    (input) => {
      expect(() => threadExecutionRecordSchema.parse({ ...record, input })).toThrow("$.input");
    },
  );
});
