import { createHash } from "node:crypto";
import type { RuntimeBackgroundCommandNotice, RuntimeSteerNote } from "@himawari-agent/application";
import {
  fixedTimeZone,
  type PayloadRef,
  RESULTS_NOT_TOLD,
  type RuntimeToolInvocation,
  ToolActionRegistry,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { OWNER_TELL_FIRST, STEP_STOPPED_FOR_OWNER } from "@himawari-agent/prompt-catalog";
import { RUN_IDENTITIES } from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";
import type {
  ProductionComputerToolInput,
  ProductionComputerToolResult,
  ProductionComputerTools,
} from "../src/production-computer-tools.js";
import {
  END_CALL_CAPABILITY_REF,
  OWNER_TELL_CAPABILITY_REF,
  REPLY_SKIP_CAPABILITY_REF,
} from "../src/production-context-recall.js";
import { ConversationToolInputError } from "../src/production-conversation-tools.js";
import { MemoryOpenInputError } from "../src/production-memory-open.js";
import { MemoryWriteError } from "../src/production-memory-write.js";
import { OFFER_OPTIONS_CAPABILITY_REF } from "../src/production-message-options.js";
import {
  MISSED_RECORD_CAPABILITY_REF,
  MissedRecordInputError,
} from "../src/production-missed-records.js";
import { OWED_RECORD_CAPABILITY_REF, OwedInputError } from "../src/production-owed.js";
import { PROJECT_CAPABILITY_REF, ProjectToolError } from "../src/production-project-work.js";
import { ReminderInputError } from "../src/production-reminder-writer.js";
import { REVIEW_CAPABILITY_REF, ReviewInputError } from "../src/production-reviews.js";
import {
  ProductionRuntimeTools,
  type ProductionRuntimeToolsOptions,
  settingsTierRow,
} from "../src/production-runtime-tools.js";
import { ProductionSkillBook } from "../src/production-skill-book.js";
import { ProductionSkillTools } from "../src/production-skills.js";
import { TELL_OWNER_CAPABILITY_REF, TellOwnerInputError } from "../src/production-tell-owner.js";
import { PRODUCTION_TOOL_ACTION_ROWS } from "../src/production-tool-actions.js";
import {
  ProductionViewLook,
  VIEW_CLOSE_CAPABILITY_REF,
  VIEW_KEEP_CAPABILITY_REF,
  VIEW_LOOK_CAPABILITY_REF,
} from "../src/production-view-look.js";
import { loadSkillCatalog } from "../src/skill-catalog.js";
import { runtimeToolFixture as fixture, invocation, now } from "./runtime-tools.fixture.js";

async function exposed(f: ReturnType<typeof fixture>) {
  const tool = f.tool();
  await tool.listAuthorized(invocation.runId);
  return tool;
}

describe("ProductionRuntimeTools", () => {
  it("[ADR-0298] offers no file tool when coding is not configured and refuses a file read asked for anyway", async () => {
    const f = fixture();
    const tool = await exposed(f);
    const descriptors = await tool.listAuthorized(invocation.runId);
    expect(descriptors).toEqual([]);
    const call: RuntimeToolInvocation = {
      ...invocation,
      capabilityRef: "coding.read",
      arguments: { path: "/test/中文.txt", offset: 1, limit: 10 },
    };
    expect(await tool.preflight(call)).toMatchObject({
      allowed: false,
      reasonCode: "FILE_READ_REQUEST_INVALID",
    });
    await expect(tool.execute(call)).rejects.toThrow();
    expect(f.artifacts.size).toBe(0);
  });

  it("offers a think run no tool that is not read-only, and other runs keep theirs", async () => {
    const f = fixture();
    const asked: string[] = [];
    const tool = new ProductionRuntimeTools({
      ...f.options,
      reminders: { run: vi.fn() },
      readOnlyRun: async (runId) => {
        asked.push(runId);
        return runId === invocation.runId;
      },
    });
    const names = async (runId: typeof invocation.runId) =>
      (await tool.listAuthorized(runId)).map(({ name }) => name);
    expect(await names(invocation.runId)).toEqual([
      "reminder_list",
      "tool_result_get",
      "tool_search",
    ]);
    expect(asked).toEqual([invocation.runId]);
    expect(await names("run:other" as typeof invocation.runId)).toEqual([
      "reminder_create",
      "reminder_list",
      "reminder_cancel",
      "tool_result_get",
      "tool_search",
      "user_tell",
      "reply_skip",
      "end_call",
    ]);
  });

  it("[I-261229-zavg] refuses reply_skip while the owner still waits for an answer", async () => {
    const f = fixture();
    const mayStaySilent = vi.fn(async (_runId: string) => false);
    const tool = new ProductionRuntimeTools({
      ...f.options,
      reminders: { run: vi.fn() },
      mayStaySilent,
    });
    await tool.listAuthorized(invocation.runId);
    const skip = {
      ...invocation,
      capabilityRef: REPLY_SKIP_CAPABILITY_REF,
      arguments: {},
    } satisfies RuntimeToolInvocation;
    expect(await tool.preflight({ ...skip, ownerAnswered: false })).toMatchObject({
      allowed: false,
      reasonCode: "REPLY_SKIP_OWNER_WAITS",
    });
    expect(await tool.preflight({ ...skip, ownerAnswered: true })).toMatchObject({ allowed: true });
    mayStaySilent.mockResolvedValue(true);
    expect(await tool.preflight({ ...skip, ownerAnswered: false })).toMatchObject({
      allowed: true,
    });
  });

  it("[ADR-0428] lets end_call through in a round spoken in a live call, REVERSE: refuses it in any other round", async () => {
    const f = fixture();
    const spokenInCall = vi.fn(async (_runId: string) => false);
    const tool = new ProductionRuntimeTools({
      ...f.options,
      reminders: { run: vi.fn() },
      spokenInCall,
    });
    await tool.listAuthorized(invocation.runId);
    const hangUp = {
      ...invocation,
      capabilityRef: END_CALL_CAPABILITY_REF,
      arguments: {},
      ownerAnswered: false,
    } satisfies RuntimeToolInvocation;
    expect(await tool.preflight(hangUp)).toMatchObject({
      allowed: false,
      reasonCode: "END_CALL_NOT_IN_CALL",
    });
    spokenInCall.mockResolvedValue(true);
    expect(await tool.preflight(hangUp)).toMatchObject({ allowed: true });
    expect(spokenInCall).toHaveBeenCalledWith(invocation.runId);
  });

  it.each([
    [true, false, true],
    [false, false, undefined],
    [true, true, undefined],
  ])(
    "[I-261229-zavg] ends the turn once choices hang under a finished answer the owner sees: done %s, quiet %s",
    async (answerDone, quiet, ends) => {
      const f = fixture();
      const tool = new ProductionRuntimeTools({
        ...f.options,
        ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
        quietRun: () => quiet,
        messageOptions: {
          offer: vi.fn(async () => ({ offered: true })),
          offerLaunch: vi.fn(),
          recordProposalOutcome: vi.fn(),
        },
      });
      await tool.listAuthorized(invocation.runId);
      const result = await tool.execute({
        ...invocation,
        capabilityRef: OFFER_OPTIONS_CAPABILITY_REF,
        arguments: { options: [{ label: "好" }], answer_done: answerDone },
      });
      expect(result).toMatchObject({ outcome: "succeeded" });
      expect("answerDone" in result ? result.answerDone : undefined).toBe(ends);
    },
  );

  it("[I-261223-74o2] refuses user_tell in a round whose words the owner never sees, and every other tool in a round that may only talk", async () => {
    const f = fixture();
    const quiet = new Set<string>();
    const talkOnly = new Set<string>();
    const tool = new ProductionRuntimeTools({
      ...f.options,
      reminders: { run: vi.fn() },
      quietRun: (runId) => quiet.has(runId),
      talkOnlyRun: (runId) => talkOnly.has(runId),
    });
    await tool.listAuthorized(invocation.runId);
    const tell: RuntimeToolInvocation = {
      ...invocation,
      capabilityRef: OWNER_TELL_CAPABILITY_REF,
      arguments: { text: "前三家都没货。" },
    };
    const list: RuntimeToolInvocation = {
      ...invocation,
      capabilityRef: "reminder.list",
      arguments: {},
    };
    expect(await tool.preflight(list)).toMatchObject({ allowed: true });
    expect(await tool.preflight(tell)).toMatchObject({ allowed: true });
    quiet.add(invocation.runId);
    expect(await tool.preflight(tell)).toMatchObject({
      allowed: false,
      reasonCode: "OWNER_TELL_QUIET_RUN",
    });
    quiet.clear();
    talkOnly.add(invocation.runId);
    expect(await tool.preflight(tell)).toMatchObject({ allowed: true });
    expect(await tool.preflight(list)).toMatchObject({
      allowed: false,
      reasonCode: "TALK_ONLY_RUN",
    });
  });

  it("does not mistake model-provided approval fields for execution authority", async () => {
    const f = fixture();
    const execute = vi.fn<HostExecute>();
    const { fileRead: _fileRead, ...unauthorized } = hostOptions(f, execute);
    const tool = new ProductionRuntimeTools(unauthorized);
    await tool.listAuthorized(invocation.runId);
    const call = {
      ...hostCodingCall(),
      arguments: { path: "/test.txt", approved: true },
    };
    expect(await tool.preflight(call)).toMatchObject({
      allowed: false,
      reasonCode: "FILE_READ_AUTHORIZATION_UNAVAILABLE",
    });
    await expect(tool.execute(call)).rejects.toThrow();
    expect(await tool.preflight({ ...call, capabilityRef: "shell" })).toMatchObject({
      allowed: false,
      reasonCode: "FILE_READ_REQUEST_INVALID",
    });
    expect(execute).not.toHaveBeenCalled();
  });
});

const hostGrant: import("@himawari-agent/application").HostDirectoryGrant = {
  id: "directory:test",
  revision: 1,
  hostId: "host:test",
  canonicalRootId: "1:2",
  displayPath: "/workspace",
  operations: ["read"] as const,
  dataClassification: "private" as const,
  disclosure: "model" as const,
  pathPolicy: "same_filesystem_no_links" as const,
  mountPolicy: "fixed_device" as const,
  authorizationRef: "owner:test",
  revokedAt: null,
  expiresAt: "2026-09-06T01:00:00.000Z",
};

function hostCodingCall(): RuntimeToolInvocation {
  return {
    ...invocation,
    capabilityRef: "coding.read",
    arguments: { path: "notes.txt" },
    executionDeadlineAt: "2026-09-06T00:01:00.000Z",
    context: {
      threadId: "thread:test" as NonNullable<RuntimeToolInvocation["context"]>["threadId"],
      modelRef: "model:test",
      continuationRef: "payload:continuation" as PayloadRef,
      executionLease: {
        deploymentId: "deployment:test" as NonNullable<
          RuntimeToolInvocation["context"]
        >["executionLease"]["deploymentId"],
        authorityEpoch: 1,
        fencingToken: 1,
        authorityLeaseId: "authority-lease:test" as NonNullable<
          RuntimeToolInvocation["context"]
        >["executionLease"]["authorityLeaseId"],
        authorityFencingToken: 1,
        executionLeaseId: "execution:test" as NonNullable<
          RuntimeToolInvocation["context"]
        >["executionLease"]["executionLeaseId"],
        expectedLeaseRevision: 1,
        consumerId: "consumer:test",
      },
    },
  };
}

type HostExecute = (input: ProductionComputerToolInput) => Promise<ProductionComputerToolResult>;

function hostOptions(f: ReturnType<typeof fixture>, execute: HostExecute) {
  return {
    ...f.options,
    coding: {
      capabilityRef: "coding",
      capabilityVersion: "1.0.0",
      enabledTools: ["read"] as const,
      hostId: "host:test",
      grantId: "directory:test",
      maximumBytes: 4096,
    },
    fileRead: {
      binding: async () => ({
        revision: 1,
        hostId: "host:test",
        capabilityRef: "coding",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        threadId: "thread:test",
        modelRef: "model:test",
        modelIdentity: "model:openrouter:test",
        grant: hostGrant,
      }),
      directoryGrant: async () => ({ revision: 1, grant: hostGrant }),
      authorize: vi.fn(async () => ({
        decision: "ALLOW" as const,
        basis: { type: "grant" as const, ref: "grant:test" },
        executionScope: {
          capabilityRef: "coding",
          operations: ["read"],
          exactResourceRef: null,
          resourcePrefixes: [],
          maxDataClassification: "private" as const,
          sideEffects: ["none" as const],
          maxCostMicrosPerUse: 0,
          maxFrequency: { count: 1, intervalMs: null },
        },
      })),
      commitDispatch: async () => undefined,
      issue: vi.fn(async () => {
        throw new Error("must not issue");
      }),
      computer: { execute },
    },
  };
}

it("answers recall from owner memory, replays the saved result and reports failures to the model", async () => {
  const f = fixture();
  const recall = vi.fn(async () => ({
    output: { memories: [{ text: "主人最喜欢蓝色", current: true }] },
    contentClassification: "private" as const,
    memoryIds: [],
  }));
  const tools = new ProductionRuntimeTools({
    ...f.options,
    memoryRecall: { recallWithClassification: recall },
  });
  const definitions = await tools.listAuthorized(invocation.runId);
  expect(definitions.map((definition) => definition.name)).toContain("memory_search");
  const call = {
    ...invocation,
    capabilityRef: "memory.recall",
    arguments: { query: "我最喜欢什么颜色" },
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const first = await tools.execute(call);
  expect(first.outcome).toBe("succeeded");
  expect(first.modelContent).toContain("蓝色");
  expect(await tools.execute(call)).toEqual(first);
  expect(recall).toHaveBeenCalledTimes(1);
  await expect(tools.execute({ ...call, arguments: { query: "别的" } })).rejects.toThrow(
    "identity",
  );
  recall.mockRejectedValueOnce(new Error("EMBEDDING_DEADLINE_EXCEEDED"));
  const failed = await tools.execute({ ...call, toolCallId: "recall-failed" });
  expect(failed).toMatchObject({ outcome: "failed", errorCode: "MEMORY_RECALL_UNAVAILABLE" });
  expect(failed.modelContent).toContain("不要编造");
  recall.mockRejectedValueOnce(new Error("MEMORY_RECALL_INPUT_INVALID"));
  const invalid = await tools.execute({ ...call, toolCallId: "recall-invalid" });
  expect(invalid).toMatchObject({ outcome: "failed", errorCode: "MEMORY_RECALL_INPUT_INVALID" });
  expect(invalid.modelContent).toContain("改正后再查一次");
  expect(invalid.modelContent).not.toContain("查不了记忆");
});

it("[ADR-0286] answers conversation search and open from the owner's past talk, replays the saved result and reports failures", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({
    output: {
      turns: [{ conversationId: "thread:old", sequence: 3, lines: [{ text: "下周三面试" }] }],
    },
    contentClassification: "private" as const,
    conversationIds: ["thread:old"],
  }));
  const tools = new ProductionRuntimeTools({ ...f.options, conversations: { run } });
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names.slice(-2)).toEqual(["conversation_search", "conversation_open"]);
  const call = {
    ...invocation,
    capabilityRef: "conversation.search",
    arguments: { query: "面试" },
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const first = await tools.execute(call);
  expect(first.outcome).toBe("succeeded");
  expect(first.modelContent).toContain("下周三面试");
  expect(await tools.execute(call)).toEqual(first);
  expect(run).toHaveBeenCalledTimes(1);
  const opened = await tools.execute({
    ...call,
    capabilityRef: "conversation.open",
    toolCallId: "conversation-open",
    arguments: { conversationId: "thread:old", sequence: 3 },
  });
  expect(opened.outcome).toBe("succeeded");
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ capabilityRef: "conversation.open" }),
  );
  run.mockRejectedValueOnce(new Error("EMBEDDING_DEADLINE_EXCEEDED"));
  const failed = await tools.execute({ ...call, toolCallId: "conversation-failed" });
  expect(failed).toMatchObject({ outcome: "failed", errorCode: "CONVERSATION_UNAVAILABLE" });
  expect(failed.modelContent).toContain("不要编造");
  run.mockRejectedValueOnce(new ConversationToolInputError());
  const invalid = await tools.execute({ ...call, toolCallId: "conversation-invalid" });
  expect(invalid).toMatchObject({ outcome: "failed", errorCode: "CONVERSATION_INPUT_INVALID" });
  expect(invalid.modelContent).toContain("改正后再查一次");
});

it("[ADR-0286] marks the run as having read outside content when a past conversation it shows had read some", async () => {
  const f = fixture();
  const shown: Record<string, string[]> = {
    "conversation-plain": ["thread:plain"],
    "conversation-outside": ["thread:plain", "thread:web"],
    "conversation-empty": [],
  };
  const run = vi.fn(async (call: RuntimeToolInvocation) => ({
    output: { turns: [] },
    contentClassification: "private" as const,
    conversationIds: shown[call.toolCallId] ?? [],
  }));
  const mark = vi.fn(async () => undefined);
  const readThread = vi.fn(async (threadId: string) =>
    threadId === "thread:web"
      ? [{ origin: "web_fetch", firstRunId: "run:old", firstSeenAt: "2026-11-20T00:00:00.000Z" }]
      : [],
  );
  const tools = new ProductionRuntimeTools({
    ...f.options,
    conversations: { run },
    externalContent: { mark, read: async () => [], readThread } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["externalContent"]
    >,
  });
  await tools.listAuthorized(invocation.runId);
  const call = (toolCallId: string) =>
    tools.execute({
      ...invocation,
      toolCallId,
      capabilityRef: "conversation.search",
      arguments: { query: "面试" },
    });
  expect(await call("conversation-plain")).toMatchObject({ outcome: "succeeded" });
  expect(await call("conversation-empty")).toMatchObject({ outcome: "succeeded" });
  expect(mark).not.toHaveBeenCalled();
  expect(await call("conversation-outside")).toMatchObject({ outcome: "succeeded" });
  expect(mark).toHaveBeenCalledTimes(1);
  expect(mark).toHaveBeenCalledWith(invocation.runId, "recalled_external_conversation");
});

it("[ADR-0286] opens a memory by its number, marks outside content and reports failures", async () => {
  const f = fixture();
  const open = vi.fn(async () => ({
    output: { number: 37, found: true, text: "喝咖啡不加糖", versions: [] },
    contentClassification: "private" as const,
    memoryIds: ["memory:37"],
    externalContent: false,
  }));
  const mark = vi.fn(async () => undefined);
  const tools = new ProductionRuntimeTools({
    ...f.options,
    memoryOpen: { open },
    externalContent: {
      mark,
      read: async () => [],
      readThread: async () => [],
    } as unknown as NonNullable<ProductionRuntimeToolsOptions["externalContent"]>,
  });
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names.at(-1)).toBe("memory_open");
  const call = {
    ...invocation,
    capabilityRef: "memory.open",
    arguments: { number: 37 },
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const first = await tools.execute(call);
  expect(first.outcome).toBe("succeeded");
  expect(first.modelContent).toContain("喝咖啡不加糖");
  expect(await tools.execute(call)).toEqual(first);
  expect(open).toHaveBeenCalledTimes(1);
  expect(mark).not.toHaveBeenCalled();
  open.mockResolvedValueOnce({
    output: { number: 8, found: true, text: "网页上看到的说法", versions: [] },
    contentClassification: "private" as const,
    memoryIds: ["memory:8"],
    externalContent: true,
  });
  expect(await tools.execute({ ...call, toolCallId: "memory-outside" })).toMatchObject({
    outcome: "succeeded",
  });
  expect(mark).toHaveBeenCalledWith(invocation.runId, "recalled_external_record");
  open.mockRejectedValueOnce(new Error("PAYLOAD_UNREADABLE"));
  const failed = await tools.execute({ ...call, toolCallId: "memory-failed" });
  expect(failed).toMatchObject({ outcome: "failed", errorCode: "MEMORY_OPEN_UNAVAILABLE" });
  expect(failed.modelContent).toContain("不要编造");
  open.mockRejectedValueOnce(new MemoryOpenInputError());
  const invalid = await tools.execute({ ...call, toolCallId: "memory-invalid" });
  expect(invalid).toMatchObject({ outcome: "failed", errorCode: "MEMORY_OPEN_INPUT_INVALID" });
  expect(invalid.modelContent).toContain("改正后再打开一次");
  const without = new ProductionRuntimeTools(fixture().options);
  expect((await without.listAuthorized(invocation.runId)).map(({ name }) => name)).not.toContain(
    "memory_open",
  );
});

it("[ADR-0428-D17] [ADR-0401-D13] looks at the shown picture as outside content, REVERSE: is not offered while showing is not configured", async () => {
  const f = fixture();
  const picture = { mimeType: "image/jpeg", data: "UElDVFVSRS1TSE9XTg==" };
  const look = vi.fn(async () => ({
    value: { shown: true, note: "带着一张画面" },
    passingImage: picture,
  }));
  const close = vi.fn(async () => ({
    value: { closed: true as const, note: "画面关了" },
  }));
  const mark = vi.fn(async () => undefined);
  const tools = new ProductionRuntimeTools({
    ...f.options,
    viewLook: { look, close, keep: vi.fn() },
    externalContent: {
      mark,
      read: async () => [],
      readThread: async () => [],
    } as unknown as NonNullable<ProductionRuntimeToolsOptions["externalContent"]>,
  });
  const names = async (offering: ProductionRuntimeTools) =>
    (await offering.listAuthorized(invocation.runId)).map(({ name }) => name);
  expect(await names(tools)).toContain("view_look");
  const call = {
    ...invocation,
    capabilityRef: VIEW_LOOK_CAPABILITY_REF,
    arguments: {},
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const seen = await tools.execute(call);
  expect(seen).toMatchObject({ outcome: "succeeded", modelImages: [picture] });
  expect(seen.modelContent).toContain("带着一张画面");
  const again = await tools.execute({ ...call });
  expect(again).not.toHaveProperty("modelImages");
  expect(mark).toHaveBeenCalledWith(invocation.runId, "view_look");
  mark.mockClear();
  const stopped = await tools.execute({
    ...invocation,
    toolCallId: "stop-looking",
    capabilityRef: VIEW_CLOSE_CAPABILITY_REF,
    arguments: {},
  });
  expect(stopped.modelContent).toContain("画面关了");
  expect(look).toHaveBeenCalledTimes(1);
  expect(mark).not.toHaveBeenCalled();
  look.mockRejectedValueOnce(new Error("CALL_RECORD_UNREADABLE"));
  expect(await tools.execute({ ...call, toolCallId: "look-late" })).toMatchObject({
    outcome: "failed",
    errorCode: "VIEW_LOOK_FAILED",
    modelContent: expect.stringContaining("不要猜画面里有什么"),
  });
  expect(await names(new ProductionRuntimeTools(fixture().options))).not.toContain("view_look");
});

it("[ADR-0401-D11] saves the picture the owner told it to keep through the same files as everything else, REVERSE: says it was not saved when that fails", async () => {
  const f = fixture();
  const bytes = Buffer.from("PICTURE-SHOWN");
  const save = vi.fn(async () => ({
    card: "/srv/work/downloads/水管接头.jpg",
    relativePath: "downloads/水管接头.jpg",
    shownPath: "/srv/work/downloads/水管接头.jpg",
  }));
  const pictureToKeep = vi.fn(async () => ({
    mimeType: "image/jpeg" as const,
    bytes,
    width: 1080,
    height: 1920,
    scale: 0.5,
    takenAtMs: 1,
    shows: "camera" as const,
    orientation: "up" as const,
    covered: [],
  }));
  const tools = new ProductionRuntimeTools({
    ...hostOptions(f, vi.fn()),
    viewLook: new ProductionViewLook({
      calls: { pictureShownTo: vi.fn(), pictureToKeep, stopLooking: vi.fn() },
      acceptsImages: async () => true,
    }),
    workspaceFiles: { save, read: vi.fn() },
    ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
  });
  expect((await tools.listAuthorized(invocation.runId)).map(({ name }) => name)).toContain(
    "view_keep",
  );
  const call = {
    ...invocation,
    capabilityRef: VIEW_KEEP_CAPABILITY_REF,
    arguments: { name: "水管接头" },
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const kept = await tools.execute(call);
  expect(kept).toMatchObject({ outcome: "succeeded" });
  expect(kept.modelContent).toContain("/srv/work/downloads/水管接头.jpg");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "水管接头.jpg", bytes }));
  await tools.execute({ ...call });
  expect(save).toHaveBeenCalledTimes(1);
  save.mockRejectedValueOnce(new Error("COMPUTER_DOWN"));
  expect(await tools.execute({ ...call, toolCallId: "keep-again" })).toMatchObject({
    outcome: "failed",
    errorCode: "VIEW_KEEP_FAILED",
    modelContent: expect.stringContaining("不要说留下了"),
  });
});

it("[ADR-0286] does not offer conversation tools when the conversation index is not configured", async () => {
  const f = fixture();
  const tools = new ProductionRuntimeTools(f.options);
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names).not.toContain("conversation_search");
  const call = {
    ...invocation,
    capabilityRef: "conversation.search",
    arguments: { query: "面试" },
  };
  expect((await tools.preflight(call)).allowed).toBe(false);
});

it("offers reminder tools last, runs them once per call and tells the model why a reminder failed", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({ created: true, reminderId: "reminder:a" }));
  const tools = new ProductionRuntimeTools({
    ...f.options,
    memoryRecall: {
      recallWithClassification: async () => ({
        output: {},
        contentClassification: "private",
        memoryIds: [],
      }),
    },
    reminders: { run },
    ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
  });
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names.slice(-9)).toEqual([
    "memory_search",
    "reminder_create",
    "reminder_list",
    "reminder_cancel",
    "tool_result_get",
    "tool_search",
    "user_tell",
    "reply_skip",
    "end_call",
  ]);
  const again = await tools.listAuthorized(invocation.runId);
  expect(JSON.stringify(again.slice(-3))).toBe(
    JSON.stringify((await tools.listAuthorized(invocation.runId)).slice(-3)),
  );
  const call = {
    ...invocation,
    capabilityRef: "reminder.set",
    arguments: { text: "交周报", due: "2026-11-06T15:00" },
  };
  expect((await tools.preflight(call)).allowed).toBe(true);
  const first = await tools.execute(call);
  expect(first).toMatchObject({ outcome: "succeeded", errorCode: null });
  expect(await tools.execute(call)).toEqual(first);
  expect(run).toHaveBeenCalledTimes(1);
  await expect(
    tools.execute({ ...call, arguments: { text: "别的", due: "2026-11-06T15:00" } }),
  ).rejects.toThrow("identity");
  run.mockRejectedValueOnce(new ReminderInputError("REMINDER_TIME_INVALID"));
  const refused = await tools.execute({ ...call, toolCallId: "reminder-past" });
  expect(refused).toMatchObject({ outcome: "failed", errorCode: "REMINDER_TIME_INVALID" });
  expect(refused.modelContent).toContain("不要说已设好");
  run.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  const broken = await tools.execute({ ...call, toolCallId: "reminder-broken" });
  expect(broken).toMatchObject({ outcome: "failed", errorCode: "REMINDER_UNAVAILABLE" });
});

it("[ADR-0374] tells the model to ask on the spot when a standing request is not confirmed, and to quote a whole sentence when the quote is cut", async () => {
  const f = fixture();
  const run = vi.fn();
  const tools = new ProductionRuntimeTools({
    ...f.options,
    memoryWrite: {
      tools: { run },
      limits: { maximumWritesPerRun: 5, maximumCharacters: 500 },
    },
    ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
  });
  await tools.listAuthorized(invocation.runId);
  const refusal = async (code: ConstructorParameters<typeof MemoryWriteError>[0]) => {
    run.mockRejectedValueOnce(new MemoryWriteError(code));
    const result = await tools.execute({
      ...invocation,
      capabilityRef: "memory.save",
      toolCallId: `rule-${code}`,
      arguments: { text: "以后邮件一律不推", kind: "rule", quote: "以后邮件一律不推" },
    });
    expect(result).toMatchObject({ outcome: "failed", errorCode: code });
    return String(result.modelContent);
  };
  for (const code of [
    "MEMORY_WRITE_RULE_NOT_CONFIRMED",
    "MEMORY_WRITE_RULE_CHECK_UNANSWERED",
  ] as const) {
    const note = await refusal(code);
    expect(note).toContain("规矩还没有动");
    expect(note).toContain("问");
    expect(note).not.toContain("quote 要抄");
  }
  for (const code of [
    "MEMORY_WRITE_RULE_QUOTE_NOT_WHOLE",
    "MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS",
  ] as const) {
    const note = await refusal(code);
    expect(note).toContain("规矩还没有动");
    expect(note).toContain("quote 要抄用户最近消息里完整的一句");
  }
  expect(await refusal("MEMORY_WRITE_RUN_LIMIT")).not.toContain("规矩还没有动");
});

it("[I-261228-47ok] tells the model which lines a project has and which link to open when it turns a call away", async () => {
  const f = fixture();
  const turnedAway = async (error: Error) => {
    const tools = new ProductionRuntimeTools({
      ...f.options,
      projects: {
        run: async () => {
          throw error;
        },
      } as unknown as NonNullable<ProductionRuntimeToolsOptions["projects"]>,
    });
    await tools.listAuthorized(invocation.runId);
    const result = await tools.execute({
      ...invocation,
      toolCallId: `p-${error.message}`,
      capabilityRef: PROJECT_CAPABILITY_REF,
      arguments: { action: "drop", project: "p", line: "x" },
    });
    return JSON.parse(result.modelContent);
  };
  expect(await turnedAway(new ProjectToolError("UNKNOWN_LINE", undefined, ["退出"]))).toMatchObject(
    { error: "UNKNOWN_LINE", lines: ["退出"] },
  );
  expect(
    await turnedAway(new ProjectToolError("REPOSITORY_NOT_ALLOWED", "https://example.com/pick")),
  ).toMatchObject({ error: "REPOSITORY_NOT_ALLOWED", open: "https://example.com/pick" });
});

it("[I-261228-47ok] tells the model which part of a message to the owner was wrong, which events it can name and to send it again", async () => {
  const f = fixture();
  const turnedAway = async (error: Error) => {
    const tools = new ProductionRuntimeTools({
      ...f.options,
      tellOwner: {
        run: async () => {
          throw error;
        },
      } as unknown as NonNullable<ProductionRuntimeToolsOptions["tellOwner"]>,
      ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
    });
    await tools.listAuthorized(invocation.runId);
    const result = await tools.execute({
      ...invocation,
      toolCallId: `tell-${error.message}`,
      capabilityRef: TELL_OWNER_CAPABILITY_REF,
      arguments: {
        text: "明早 6:20 前出门",
        push: false,
        urgency: "normal",
        reason: "早班机",
        about: ["review:first"],
      },
    });
    expect(result).toMatchObject({ outcome: "failed", errorCode: error.message });
    return JSON.parse(result.modelContent);
  };
  const about = await turnedAway(
    new TellOwnerInputError(
      "TELL_OWNER_INPUT_INVALID",
      [{ field: "about", problem: "not_allowed_value" }],
      ["inbox:review"],
    ),
  );
  expect(about).toMatchObject({
    problems: [{ field: "about", problem: "not_allowed_value" }],
    lines: ["inbox:review"],
  });
  expect(about.note).toContain("马上再调用一次 user_notify");
  expect(about.note).not.toContain("直接回答用户就行");
  const elsewhere = await turnedAway(new TellOwnerInputError("TELL_OWNER_NOT_AVAILABLE"));
  expect(elsewhere.note).toContain("直接回答用户就行");
  expect(elsewhere).not.toHaveProperty("problems");
});

it("[I-261228-47ok] tells the model which part of a review or an owed thing was wrong when it turns one away", async () => {
  const f = fixture();
  const missing = [{ field: "basis", problem: "missing" }] as const;
  for (const [capabilityRef, error] of [
    [REVIEW_CAPABILITY_REF, new ReviewInputError("REVIEW_INPUT_INVALID", missing)],
    [MISSED_RECORD_CAPABILITY_REF, new MissedRecordInputError(missing)],
    [OWED_RECORD_CAPABILITY_REF, new OwedInputError("OWED_INPUT_INVALID", missing)],
  ] as const) {
    const run = async () => {
      throw error;
    };
    const tools = new ProductionRuntimeTools({
      ...f.options,
      reviews: { schedule: { run }, missed: { run } },
      owed: { run },
      ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
    });
    await tools.listAuthorized(invocation.runId);
    const result = await tools.execute({
      ...invocation,
      toolCallId: `refused-${capabilityRef}`,
      capabilityRef,
      arguments: {},
    });
    expect(JSON.parse(result.modelContent)).toMatchObject({
      error: error.message,
      problems: missing,
      note: expect.stringContaining("problems 里每一条的 field 是哪一栏"),
    });
  }
});

it("[iOS-5] offers the two perception tools last, marks outside content on read and sends only non-read device actions through the owner-scope exit", async () => {
  const f = fixture();
  const performed = vi.fn();
  const perception = vi.fn(
    async (
      call: RuntimeToolInvocation,
      hooks: { authorize: () => Promise<void>; markExternalContent: () => Promise<void> },
    ) => {
      if (call.capabilityRef === "perception.read") {
        if (call.arguments["outside"] === true) await hooks.markExternalContent();
        return { value: { records: [] } };
      }
      if (call.arguments["action"] !== "describe") await hooks.authorize();
      performed(call.toolCallId);
      return { value: { done: true } };
    },
  );
  const authorize = vi.fn().mockResolvedValueOnce(OWNER_SCOPE_ALLOW).mockResolvedValue({
    decision: "DENY",
    reasonCode: "external_content_background",
    alternativesAllowed: false,
  });
  const mark = vi.fn(async () => undefined);
  const tools = new ProductionRuntimeTools({
    ...f.options,
    perception: { run: perception },
    ownerScope: { authorize } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["ownerScope"]
    >,
    externalContent: { mark, read: async () => [] } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["externalContent"]
    >,
  });
  const definitions = await tools.listAuthorized(invocation.runId);
  expect(definitions.map(({ name }) => name).slice(-7)).toEqual([
    "device_action",
    "perception_read",
    "tool_result_get",
    "tool_search",
    "user_tell",
    "reply_skip",
    "end_call",
  ]);
  const base = { ...invocation };
  const read = { ...base, toolCallId: "p-read", capabilityRef: "perception.read", arguments: {} };
  expect((await tools.preflight(read)).allowed).toBe(true);
  expect(await tools.execute(read)).toMatchObject({ outcome: "succeeded" });
  expect(mark).not.toHaveBeenCalled();
  expect(
    await tools.execute({ ...read, toolCallId: "p-read-outside", arguments: { outside: true } }),
  ).toMatchObject({ outcome: "succeeded" });
  expect(mark).toHaveBeenCalledTimes(1);
  expect(mark).toHaveBeenCalledWith(invocation.runId, "perception_read");
  expect(authorize).not.toHaveBeenCalled();
  const act = (toolCallId: string, action: string) => ({
    ...base,
    toolCallId,
    capabilityRef: "device.action",
    arguments: { action },
  });
  expect((await tools.preflight(act("a0", "describe"))).allowed).toBe(true);
  expect(await tools.execute(act("a0", "describe"))).toMatchObject({ outcome: "succeeded" });
  expect(authorize).not.toHaveBeenCalled();
  expect(await tools.execute(act("a1", "set_volume"))).toMatchObject({ outcome: "succeeded" });
  expect(authorize).toHaveBeenCalledTimes(1);
  const refused = await tools.execute(act("a2", "set_volume"));
  expect(refused).toMatchObject({ outcome: "failed" });
  expect(performed.mock.calls.map(([id]) => id)).toEqual(["a0", "a1"]);
});

it("[iOS-5] does not offer or allow the perception tools when they are not configured", async () => {
  const f = fixture();
  const tools = f.tool();
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names).not.toContain("perception_read");
  expect(names).not.toContain("device_action");
  for (const capabilityRef of ["perception.read", "device.action"])
    expect(
      (
        await tools.preflight({
          ...invocation,
          capabilityRef,
          arguments: {},
        })
      ).allowed,
    ).toBe(false);
});

it("does not offer or allow reminder tools when reminders are not configured", async () => {
  const f = fixture();
  const tools = f.tool();
  const names = (await tools.listAuthorized(invocation.runId)).map((definition) => definition.name);
  expect(names.some((name) => name.startsWith("reminder_"))).toBe(false);
  for (const capabilityRef of ["reminder.set", "reminder.list", "reminder.cancel"])
    expect(
      (
        await tools.preflight({
          ...invocation,
          capabilityRef,
          arguments: {},
        })
      ).allowed,
    ).toBe(false);
});

it("does not offer recall when memory is not configured", async () => {
  const f = fixture();
  const tools = f.tool();
  const definitions = await tools.listAuthorized(invocation.runId);
  expect(definitions.map((definition) => definition.name)).not.toContain("memory_search");
  expect(
    (
      await tools.preflight({
        ...invocation,
        capabilityRef: "memory.recall",
        arguments: { query: "颜色" },
      })
    ).allowed,
  ).toBe(false);
});

it("[NL-1] marks only service-process read-only tools for parallel execution", async () => {
  const f = fixture();
  const execute = vi.fn(
    async (_input: ProductionComputerToolInput): Promise<ProductionComputerToolResult> => ({
      modelContent: "unused",
      isError: false,
      errorCode: null,
    }),
  );
  const base = hostOptions(f, execute);
  const route = {
    hostId: "host:test",
    capabilityRef: "search",
    capabilityVersion: "1.0.0",
    maximumBytes: 4096,
    scopeSource: "private_temp" as const,
  };
  const modes = async (hostWeb: boolean) => {
    const descriptors = await new ProductionRuntimeTools({
      ...base,
      coding: { ...base.coding, enabledTools: ["read", "grep", "write", "bash"] as const },
      publicSearch: route,
      publicFetch: route,
      fileRead: {
        ...base.fileRead,
        ...(hostWeb
          ? { hostWeb: { execute: vi.fn(async () => ({ ok: true, code: null, output: "" })) } }
          : {}),
      },
    }).listAuthorized(invocation.runId);
    return descriptors.map((descriptor) => [
      descriptor.name,
      "executionMode" in descriptor ? descriptor.executionMode : undefined,
    ]);
  };
  expect(await modes(true)).toEqual([
    ["read", "parallel"],
    ["grep", "parallel"],
    ["write", undefined],
    ["bash", undefined],
    ["web_search", "parallel"],
    ["web_fetch", "parallel"],
    ["tool_result_get", undefined],
    ["tool_search", undefined],
    ["user_tell", undefined],
    ["reply_skip", undefined],
    ["end_call", undefined],
  ]);
  expect(await modes(false)).toEqual([
    ["read", "parallel"],
    ["grep", "parallel"],
    ["write", undefined],
    ["bash", undefined],
    ["web_search", undefined],
    ["web_fetch", undefined],
    ["tool_result_get", undefined],
    ["tool_search", undefined],
    ["user_tell", undefined],
    ["reply_skip", undefined],
    ["end_call", undefined],
  ]);
});

it("[NL-11] tells the model how to continue reading a long page with offset", async () => {
  const f = fixture();
  const base = hostOptions(
    f,
    vi.fn(async () => ({ modelContent: "unused", isError: false, errorCode: null })),
  );
  const route = {
    hostId: "host:test",
    capabilityRef: "fetch",
    capabilityVersion: "1.0.0",
    maximumBytes: 100 * 1024,
    scopeSource: "private_temp" as const,
  };
  const descriptors = await new ProductionRuntimeTools({
    ...base,
    publicFetch: route,
  }).listAuthorized(invocation.runId);
  const fetch = descriptors.find((descriptor) => descriptor.name === "web_fetch");
  expect(fetch && "parameters" in fetch ? fetch.parameters : undefined).toMatchObject({
    properties: { url: { type: "string" }, offset: { type: "integer", minimum: 0 } },
    required: ["url"],
    additionalProperties: false,
  });
  expect(fetch && "description" in fetch ? fetch.description : "").toMatch(/nextOffset/);
});

it("exposes task management only when bash can move to the background", async () => {
  const f = fixture();
  const execute = vi.fn(
    async (_input: ProductionComputerToolInput): Promise<ProductionComputerToolResult> => ({
      modelContent: "unused",
      isError: false,
      errorCode: null,
    }),
  );
  const base = hostOptions(f, execute);
  const names = async (options: ConstructorParameters<typeof ProductionRuntimeTools>[0]) =>
    (await new ProductionRuntimeTools(options).listAuthorized(invocation.runId))
      .map((descriptor) => descriptor.name)
      .filter((name) => name.startsWith("background_task_"));
  expect(await names(base)).toEqual([]);
  expect(
    await names({
      ...base,
      backgroundCommands: { waitMs: 30_000, maximumMs: 60_000 },
    }),
  ).toEqual([]);
  const bash = {
    ...base,
    coding: { ...base.coding, enabledTools: ["read", "bash"] as const },
    backgroundCommands: { waitMs: 30_000, maximumMs: 60_000 },
  };
  expect(await names(bash)).toEqual([
    "background_task_status",
    "background_task_output",
    "background_task_cancel",
  ]);
  const tools = new ProductionRuntimeTools(bash);
  await tools.listAuthorized(invocation.runId);
  const status = {
    ...invocation,
    capabilityRef: "execution.task.status",
    arguments: { resourceRef: "background-command:000000000000000000000000" },
  };
  expect((await tools.preflight(status)).allowed).toBe(true);
  expect(await tools.execute(status)).toMatchObject({
    outcome: "failed",
    errorCode: "BACKGROUND_COMMAND_NOT_FOUND",
  });
});

it("[BG-8] gives a bash command its own 30-minute limit instead of the 5-minute answer limit", async () => {
  const f = fixture();
  const issued: string[] = [];
  const base = hostOptions(
    f,
    vi.fn(async (input: ProductionComputerToolInput) => {
      issued.push(input.deadlineAt);
      return { modelContent: "ok", isError: false, errorCode: null };
    }),
  );
  const deadlines: (string | undefined)[] = [];
  const options = {
    ...base,
    coding: { ...base.coding, enabledTools: ["read", "bash"] as const },
    backgroundCommands: { waitMs: 30_000, maximumMs: 1_800_000 },
    fileRead: {
      ...base.fileRead,
      binding: async (call: RuntimeToolInvocation) => {
        deadlines.push(call.executionDeadlineAt);
        return {
          ...(await base.fileRead.binding()),
          grant: { ...hostGrant, operations: ["read", "create", "update"] as const },
        };
      },
      authorize: vi.fn(async () => ({
        decision: "ALLOW" as const,
        basis: { type: "grant" as const, ref: "grant:test" },
        executionScope: {
          capabilityRef: "coding",
          operations: ["bash"],
          exactResourceRef: null,
          resourcePrefixes: [],
          maxDataClassification: "private" as const,
          sideEffects: ["none" as const],
          maxCostMicrosPerUse: 0,
          maxFrequency: { count: 1, intervalMs: null },
        },
      })),
    },
  };
  const tools = new ProductionRuntimeTools(options);
  await tools.listAuthorized(invocation.runId);
  const bash = {
    ...hostCodingCall(),
    capabilityRef: "coding.bash",
    arguments: { command: "sleep 600" },
    executionDeadlineAt: "2026-09-06T00:05:00.000Z",
  };
  await tools.execute(bash).catch(() => undefined);
  await tools.execute(bash).catch(() => undefined);
  expect(deadlines.slice(0, 2)).toEqual(["2026-09-06T00:30:00.000Z", "2026-09-06T00:30:00.000Z"]);
  expect(issued).toEqual(["2026-09-06T00:30:00.000Z"]);
  const read = { ...hostCodingCall(), executionDeadlineAt: "2026-09-06T00:05:00.000Z" };
  await tools.execute(read).catch(() => undefined);
  expect(deadlines.at(-1)).toBe("2026-09-06T00:05:00.000Z");
});

it("[ADR-0369] 换了进程以后，按存下的编号接回还在电脑里跑的命令，做完照常通知；反向：没存过的编号不认", async () => {
  const f = fixture();
  const attached: string[] = [];
  const writableGrant = { ...hostGrant, operations: ["read", "create", "update"] as const };
  const service = (computer: ProductionComputerTools) => {
    const base = hostOptions(f, computer.execute);
    return new ProductionRuntimeTools({
      ...base,
      coding: { ...base.coding, enabledTools: ["read", "bash"] as const },
      backgroundCommands: { waitMs: 10, maximumMs: 1_800_000 },
      assertAuthority: async () => undefined,
      fileRead: {
        ...base.fileRead,
        computer,
        binding: async () =>
          computer.attach
            ? undefined
            : { ...(await base.fileRead.binding()), grant: writableGrant },
        directoryGrant: async () => ({ revision: 1, grant: writableGrant }),
        authorize: async () => ({
          decision: "ALLOW" as const,
          basis: { type: "grant" as const, ref: "grant:test" },
          executionScope: {
            capabilityRef: "coding",
            operations: ["bash"],
            exactResourceRef: null,
            resourcePrefixes: [],
            maxDataClassification: "private" as const,
            sideEffects: ["none" as const],
            maxCostMicrosPerUse: 0,
            maxFrequency: { count: 1, intervalMs: null },
          },
        }),
      },
    });
  };
  const before = service({ execute: () => new Promise(() => undefined) });
  await before.listAuthorized(invocation.runId);
  const moved = await before.execute({
    ...hostCodingCall(),
    capabilityRef: "coding.bash",
    arguments: { command: "npm test" },
  });
  expect(moved.modelContent).toContain("已转入后台继续运行");
  const taskRefs = before.backgroundTaskRefs(invocation.runId);
  expect(taskRefs).toHaveLength(1);

  const after = service({
    execute: async () => {
      throw new Error("RUN_AGAIN");
    },
    attach: async ({ toolCallId }) => {
      attached.push(toolCallId);
      return { modelContent: "Tests 42 passed", isError: false, errorCode: null };
    },
  });
  const notices: RuntimeBackgroundCommandNotice[] = [];
  await after.resumeBackground(invocation.runId, ["background-command:没存过", ...taskRefs]);
  await after.resumeBackground(invocation.runId, taskRefs);
  after.subscribeBackground(invocation.runId, (notice) => {
    notices.push(notice);
    return true;
  });
  await vi.waitFor(() => expect(notices).toHaveLength(1));
  expect(notices[0]).toMatchObject({ taskRef: taskRefs[0] });
  expect(notices[0]?.modelContent).toContain("命令：npm test");
  expect(notices[0]?.modelContent).toContain("Tests 42 passed");
  expect(attached).toEqual([invocation.toolCallId]);
  expect(after.backgroundTaskRefs(invocation.runId)).toEqual([]);
});

describe("[ADR-0418] the step in hand when the owner speaks", () => {
  type HostRun = (input: ProductionComputerToolInput) => Promise<ProductionComputerToolResult>;
  const forever: HostRun = () => new Promise(() => undefined);
  const words = { ref: "words", modelContent: "换成蓝色", cutsIn: true } as RuntimeSteerNote;

  const working = async (tool: "read" | "bash" | "write", run: HostRun) => {
    const execute = vi.fn(run);
    const base = hostOptions(fixture(), execute);
    const grant = { ...hostGrant, operations: ["read", "create", "update"] as const };
    const held = vi.fn();
    let say: ((note: RuntimeSteerNote) => boolean) | undefined;
    const tools = new ProductionRuntimeTools({
      ...base,
      coding: { ...base.coding, enabledTools: ["read", "bash", "write"] as const },
      backgroundCommands: { waitMs: 60_000, maximumMs: 1_800_000 },
      assertAuthority: async () => undefined,
      steering: {
        follow: () => ({}) as never,
        subscribe: (_runId, listener) => {
          say = listener;
          return () => undefined;
        },
        held,
      },
      fileRead: {
        ...base.fileRead,
        binding: async () => ({ ...(await base.fileRead.binding()), grant }),
        directoryGrant: async () => ({ revision: 1, grant }),
        authorize: async () => ({
          decision: "ALLOW" as const,
          basis: { type: "grant" as const, ref: "grant:test" },
          executionScope: {
            capabilityRef: "coding",
            operations: [tool],
            exactResourceRef: null,
            resourcePrefixes: [],
            maxDataClassification: "private" as const,
            sideEffects: ["none" as const],
            maxCostMicrosPerUse: 0,
            maxFrequency: { count: 1, intervalMs: null },
          },
        }),
      },
    });
    tools.subscribeSteer(invocation.runId, () => true);
    await tools.listAuthorized(invocation.runId);
    const step = tools.execute({
      ...hostCodingCall(),
      capabilityRef: `coding.${tool}`,
      arguments: {
        read: { path: "notes.txt" },
        bash: { command: "npm test" },
        write: { path: "notes.txt", content: "x" },
      }[tool],
    });
    await vi.waitFor(() => expect(execute).toHaveBeenCalled());
    return { step, held, execute, say: (note: RuntimeSteerNote) => say?.(note) };
  };

  it("stops a step that only looks something up, and tells the model why", async () => {
    const f = await working("read", forever);
    expect(f.say(words)).toBe(true);
    expect(await f.step).toMatchObject({
      outcome: "succeeded",
      modelContent: STEP_STOPPED_FOR_OWNER.text,
    });
    expect(f.execute.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(f.held).not.toHaveBeenCalled();
  });

  it("sends a command on in the background without stopping it", async () => {
    const f = await working("bash", forever);
    f.say(words);
    expect((await f.step).modelContent).toContain("background-command:");
    expect(f.execute.mock.calls[0]?.[0].signal?.aborted ?? false).toBe(false);
    expect(f.held).not.toHaveBeenCalled();
  });

  it("REVERSE: a step that changes something is finished first, and the words are marked as waiting for it", async () => {
    let finish: (value: ProductionComputerToolResult) => void = () => undefined;
    const f = await working(
      "write",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    f.say(words);
    expect(f.held).toHaveBeenCalledWith(invocation.runId, "words");
    expect(await Promise.race([f.step, Promise.resolve("still going")])).toBe("still going");
    finish({ modelContent: "written", isError: false, errorCode: null });
    expect((await f.step).modelContent).toContain("written");
  });

  it("REVERSE: a note that does not cut in leaves the step alone", async () => {
    const f = await working("read", forever);
    f.say({ ref: "aside", modelContent: "x" } as RuntimeSteerNote);
    expect(await Promise.race([f.step, Promise.resolve("still going")])).toBe("still going");
    expect(f.held).not.toHaveBeenCalled();
  });
});

const OWNER_SCOPE_ALLOW = {
  decision: "ALLOW" as const,
  basis: { type: "grant" as const, ref: "grant:owner-scope" },
  executionScope: {
    capabilityRef: "reminder.set",
    operations: ["set"],
    exactResourceRef: null,
    resourcePrefixes: [],
    maxDataClassification: "private" as const,
    sideEffects: ["reversible" as const],
    maxCostMicrosPerUse: 0,
    maxFrequency: { count: 1, intervalMs: null },
  },
};

function everyToolOptions(f: ReturnType<typeof fixture>) {
  const base = hostOptions(
    f,
    vi.fn(async () => ({ modelContent: "unused", isError: false, errorCode: null })),
  );
  const route = {
    hostId: "host:test",
    capabilityRef: "web",
    capabilityVersion: "1.0.0",
    maximumBytes: 4096,
    scopeSource: "private_temp" as const,
  };
  return {
    ...base,
    coding: {
      ...base.coding,
      enabledTools: ["read", "write", "edit", "bash", "find", "grep", "ls"] as const,
    },
    publicSearch: route,
    publicFetch: route,
    backgroundCommands: { waitMs: 1000, maximumMs: 1000 },
    memoryRecall: {
      recallWithClassification: async () => ({
        output: {},
        contentClassification: "private" as const,
        memoryIds: [],
      }),
    },
    reminders: { run: vi.fn(async () => ({})) },
    conversations: {
      run: async () => ({
        output: {},
        contentClassification: "private" as const,
        conversationIds: [],
      }),
    },
    memoryOpen: {
      open: async () => ({
        output: {},
        contentClassification: "private" as const,
        memoryIds: [],
        externalContent: false,
      }),
    },
  } satisfies ProductionRuntimeToolsOptions;
}

it("[ADR-0257] offers every tool through the action registry with unchanged definitions and order", async () => {
  const f = fixture();
  const offered = await new ProductionRuntimeTools(everyToolOptions(f)).listAuthorized(
    invocation.runId,
  );
  expect(
    offered
      .filter((tool) => tool.definition === undefined && tool.showsWebPages === true)
      .map(({ name }) => name),
  ).toEqual(["web_search", "web_fetch"]);
  const descriptors = offered.map((tool) =>
    Object.fromEntries(Object.entries(tool).filter(([field]) => field !== "showsWebPages")),
  );
  expect(descriptors.map(({ name }) => name)).toEqual(EVERY_TOOL_NAMES);
  expect(createHash("sha256").update(JSON.stringify(descriptors)).digest("hex")).toBe(
    EVERY_TOOL_DEFINITIONS_SHA256,
  );
  expect(
    createHash("sha256")
      .update(JSON.stringify(descriptors.slice(0, -3)))
      .digest("hex"),
  ).toBe(TOOL_DEFINITIONS_BEFORE_CONVERSATIONS_SHA256);
  expect(
    createHash("sha256")
      .update(JSON.stringify(descriptors.slice(0, -1)))
      .digest("hex"),
  ).toBe(TOOL_DEFINITIONS_BEFORE_MEMORY_OPEN_SHA256);
  const withoutRegistry = new ToolActionRegistry(
    PRODUCTION_TOOL_ACTION_ROWS.filter(({ tool }) => tool !== "reminder_create"),
  );
  const fewer = await new ProductionRuntimeTools({
    ...everyToolOptions(f),
    toolActions: withoutRegistry,
  }).listAuthorized(invocation.runId);
  expect(fewer.map(({ name }) => name)).toEqual(
    EVERY_TOOL_NAMES.filter((name) => name !== "reminder_create"),
  );
});

it("[ADR-0257] refuses a tool with consequences when no authorization exit is wired, and still reads", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({ reminders: [] }));
  const tools = new ProductionRuntimeTools({ ...f.options, reminders: { run } });
  await tools.listAuthorized(invocation.runId);
  const set = {
    ...invocation,
    capabilityRef: "reminder.set",
    arguments: { text: "交周报", due: "2026-11-06T15:00" },
  };
  expect((await tools.preflight(set)).allowed).toBe(false);
  await expect(tools.execute(set)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  const list = { ...set, capabilityRef: "reminder.list", toolCallId: "list", arguments: {} };
  expect((await tools.preflight(list)).allowed).toBe(true);
  expect(await tools.execute(list)).toMatchObject({ outcome: "succeeded" });
  expect(run).toHaveBeenCalledTimes(1);
});

it("[ADR-0257] reports a failed check and does nothing when the authorization exit breaks, then works once it recovers", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({ created: true }));
  const authorize = vi
    .fn()
    .mockRejectedValueOnce(new Error("state store unavailable"))
    .mockResolvedValue(OWNER_SCOPE_ALLOW);
  const tools = new ProductionRuntimeTools({
    ...f.options,
    reminders: { run },
    ownerScope: { authorize } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["ownerScope"]
    >,
  });
  await tools.listAuthorized(invocation.runId);
  const set = {
    ...invocation,
    capabilityRef: "reminder.set",
    arguments: { text: "交周报", due: "2026-11-13T15:00" },
  };
  const broken = await tools.execute(set);
  expect(broken).toMatchObject({
    outcome: "failed",
    errorCode: "authorization_component_error",
    dispatchState: "not_sent",
  });
  expect(broken.modelContent).not.toContain("state store unavailable");
  expect(run).not.toHaveBeenCalled();
  const diagnostics = () =>
    [...f.artifacts.keys()].filter((key) => key.startsWith("runtime-tool-diagnostic:"));
  expect(diagnostics()).toHaveLength(1);
  const artifacts = f.options.artifacts as { commit: typeof f.options.artifacts.commit };
  const commit = artifacts.commit;
  artifacts.commit = async (input) => {
    if (input.operationKey.startsWith("runtime-tool-diagnostic:")) throw new Error("disk full");
    return commit(input);
  };
  authorize.mockRejectedValueOnce(new TypeError("state store unavailable"));
  expect(await tools.execute({ ...set, toolCallId: "unrecorded" })).toMatchObject({
    outcome: "failed",
    errorCode: "authorization_component_error",
  });
  expect(diagnostics()).toHaveLength(1);
  artifacts.commit = commit;
  expect(await tools.execute(set)).toMatchObject({ outcome: "succeeded" });
  expect(run).toHaveBeenCalledTimes(1);
});

it("[ADR-0257] throws instead of reporting a failed check when the run has stopped or the call was cancelled while the exit broke", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({ created: true }));
  const assertRunActive = vi.fn(async () => undefined);
  const authorize = vi.fn(async () => {
    throw new Error("state store unavailable");
  });
  const tools = new ProductionRuntimeTools({
    ...f.options,
    assertRunActive,
    reminders: { run },
    ownerScope: { authorize } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["ownerScope"]
    >,
  });
  await tools.listAuthorized(invocation.runId);
  const set = {
    ...invocation,
    capabilityRef: "reminder.set",
    arguments: { text: "交周报", due: "2026-11-13T15:00" },
  };
  const controller = new AbortController();
  authorize.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error("state store unavailable");
  });
  await expect(
    tools.execute({ ...set, toolCallId: "cancelled" }, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  authorize.mockImplementationOnce(async () => {
    assertRunActive.mockRejectedValue(new Error("RUN_STOPPED"));
    throw new Error("state store unavailable");
  });
  await expect(tools.execute({ ...set, toolCallId: "stopped" })).rejects.toThrow("RUN_STOPPED");
  expect(run).not.toHaveBeenCalled();
  expect(
    [...f.artifacts.keys()].filter((key) => key.startsWith("runtime-tool-diagnostic:")),
  ).toEqual([]);
});

it("[ADR-0257] only the listing, recall, conversation, mail, perception, vault, settings and skill read tools skip the authorization exit among the built-in tools", () => {
  const phone = PRODUCTION_TOOL_ACTION_ROWS.filter(({ tool }) => tool.startsWith("phone_call_"));
  expect(phone.map(({ tool, authorization }) => [tool, authorization])).toEqual([
    ["phone_call_place", "owner_scope"],
    ["phone_call_stop", "owner_scope"],
  ]);
  const builtin = PRODUCTION_TOOL_ACTION_ROWS.filter(
    (row) => row.family === "builtin" && !phone.includes(row),
  );
  expect(
    builtin.filter(({ authorization }) => authorization === "read").map(({ tool }) => tool),
  ).toEqual([
    "memory_search",
    "conversation_search",
    "conversation_open",
    "memory_open",
    "view_look",
    "view_close",
    "mail_read",
    "trial_work",
    "ability_list",
    "subthread_view",
    "result_board_read",
    "plan_item_list",
    "plan_item_get",
    "reminder_list",
    "tool_result_get",
    "user_tell",
    "reply_skip",
    "end_call",
    "tool_search",
    "perception_read",
    "settings_list",
    "skill",
    "vault_list",
  ]);
  expect(
    builtin
      .filter(({ authorization }) => authorization === "owner_scope")
      .map(({ tool }) => tool)
      .sort(),
  ).toEqual([
    "acceptance_report",
    "app_action",
    "background_job_tell",
    "browser",
    "chat_deletion_offer",
    "condition_task_cancel",
    "condition_task_create",
    "condition_task_update",
    "device_action",
    "mail_send",
    "main_thread_notify",
    "memory_create",
    "memory_delete",
    "memory_import",
    "memory_update",
    "missed_record",
    "online_computer",
    "owed_record",
    "owed_review_done",
    "owed_update",
    "password_ask",
    "plan_item_create",
    "plan_item_update",
    "project_manage",
    "proposal_outcome_record",
    "recovery_wait_cancel",
    "recovery_wait_create",
    "reminder_cancel",
    "reminder_create",
    "reply_options_create",
    "result_board_post",
    "result_board_wait",
    "review_schedule",
    "scheduled_task_create",
    "settings_change",
    "settings_undo",
    "skill_choice",
    "skill_description",
    "skill_trial_plan",
    "skill_write",
    "soul_propose",
    "soul_update",
    "subthread_open",
    "subthread_return",
    "subthread_send",
    "subthread_stop",
    "user_notify",
    "view_keep",
    "workspace_file_apply",
  ]);
  expect(
    builtin.filter(({ authorization }) => !["read", "owner_scope"].includes(authorization)),
  ).toEqual([]);
});

it("[ADR-0285] gives the main conversation the subthread tools and a subthread its own, without user_notify", async () => {
  const f = fixture();
  const reviews = { schedule: { run: vi.fn() }, missed: { run: vi.fn() } };
  const kinds: Readonly<Record<string, "main" | "subthread" | "other">> = {
    "run:main": "main",
    "run:sub": "subthread",
    "run:mid": "subthread",
    "run:other": "other",
  };
  const tools = new ProductionRuntimeTools({
    ...f.options,
    tellOwner: { run: vi.fn() },
    reviews,
    owed: { run: vi.fn() },
    recovery: { run: vi.fn(), observe: vi.fn(), repeats: () => false },
    messageOptions: { offer: vi.fn(), offerLaunch: vi.fn(), recordProposalOutcome: vi.fn() },
    subthreads: {
      run: vi.fn(),
      conversation: async (runId) => {
        const kind = kinds[runId];
        return kind ? { threadId: `thread:${runId}`, kind } : undefined;
      },
      canOpenSubthreads: async (threadId) => threadId === "thread:run:mid",
    },
    threadTasks: { run: vi.fn() },
  });
  const names = async (runId: string) =>
    (await tools.listAuthorized(runId as never)).map(({ name }) => name);
  const main = await names("run:main");
  const sub = await names("run:sub");
  const mid = await names("run:mid");
  const other = await names("run:other");
  const plan = ["plan_item_create", "plan_item_update", "plan_item_list", "plan_item_get"];
  expect(main).toEqual(
    expect.arrayContaining([
      "user_notify",
      "reply_options_create",
      "proposal_outcome_record",
      "subthread_open",
      "subthread_send",
      "subthread_stop",
      "subthread_view",
      "result_board_read",
      "review_schedule",
      "missed_record",
      "owed_record",
      "owed_review_done",
      "owed_update",
      "recovery_wait_create",
      "recovery_wait_cancel",
      ...plan,
    ]),
  );
  for (const name of [
    "main_thread_notify",
    "subthread_return",
    "result_board_post",
    "result_board_wait",
  ])
    expect(main).not.toContain(name);
  expect(sub).toEqual(
    expect.arrayContaining([
      "main_thread_notify",
      "subthread_return",
      "result_board_post",
      "result_board_read",
      "result_board_wait",
      ...plan,
    ]),
  );
  for (const name of [
    "user_notify",
    "reply_options_create",
    "proposal_outcome_record",
    "subthread_open",
    "subthread_send",
  ])
    expect(sub).not.toContain(name);
  for (const name of [
    "subthread_open",
    "main_thread_notify",
    "result_board_read",
    "review_schedule",
    "missed_record",
    "owed_record",
    "owed_review_done",
    "owed_update",
    "password_ask",
    "recovery_wait_create",
    "recovery_wait_cancel",
    ...plan,
  ])
    expect(other).not.toContain(name);
  expect(sub).not.toContain("review_schedule");
  expect(sub).not.toContain("missed_record");
  expect(sub).not.toContain("owed_record");
  expect((await tools.mainConversationTools()).map(({ name }) => name)).toEqual(main);
  expect(other).toContain("user_notify");
  expect(await names("run:main")).toEqual(main);
  expect(mid).toEqual(
    expect.arrayContaining([
      "main_thread_notify",
      "subthread_return",
      "subthread_open",
      "subthread_send",
      "subthread_stop",
      "subthread_view",
      "result_board_read",
    ]),
  );
  expect(mid.filter((name) => name === "result_board_read")).toHaveLength(1);
  expect(mid.filter((name) => name === "subthread_open")).toHaveLength(1);
  expect(mid).not.toContain("scheduled_task_create");
  const opener = (await tools.listAuthorized("run:mid" as never)).find(
    ({ name }) => name === "subthread_open",
  );
  expect(JSON.stringify(opener)).not.toContain("owner_messages");
});

it("[ADR-0257] runs a tool with consequences only after the exit allows it, and never asks the exit for a read", async () => {
  const f = fixture();
  const run = vi.fn(async () => ({ created: true }));
  const decisions: unknown[] = [
    { decision: "DENY", reasonCode: "action_rule_refused", alternativesAllowed: true },
    {
      decision: "ASK",
      approvalRequest: { id: "approval:1", semanticSnapshotHash: "hash", expiresAt: now },
    },
    OWNER_SCOPE_ALLOW,
  ];
  const authorize = vi.fn(async () => decisions.shift());
  const tools = new ProductionRuntimeTools({
    ...f.options,
    reminders: { run },
    ownerScope: { authorize } as unknown as NonNullable<
      ProductionRuntimeToolsOptions["ownerScope"]
    >,
  });
  await tools.listAuthorized(invocation.runId);
  const call = {
    ...invocation,
    capabilityRef: "reminder.set",
    arguments: { text: "交账单", remindAt: "2026-12-30T09:00:00+09:00" },
  };
  expect(await tools.execute(call)).toMatchObject({
    outcome: "failed",
    errorCode: "action_rule_refused",
    dispatchState: "not_sent",
  });
  expect(await tools.execute(call)).toMatchObject({
    outcome: "awaiting_approval",
    approval: { approvalRequestId: "approval:1" },
  });
  expect(run).not.toHaveBeenCalled();
  const done = await tools.execute(call);
  expect(done).toMatchObject({ outcome: "succeeded" });
  expect(await tools.execute(call)).toEqual(done);
  expect(run).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledTimes(3);
  expect(
    (authorize.mock.calls as unknown as readonly (readonly unknown[])[])[0]?.[1],
  ).toMatchObject({ tool: "reminder_create" });
  await tools.execute({
    ...call,
    capabilityRef: "reminder.list",
    toolCallId: "list",
    arguments: {},
  });
  expect(authorize).toHaveBeenCalledTimes(3);
});

const EVERY_TOOL_NAMES = [
  "read",
  "write",
  "edit",
  "bash",
  "find",
  "grep",
  "ls",
  "web_search",
  "web_fetch",
  "background_task_status",
  "background_task_output",
  "background_task_cancel",
  "memory_search",
  "reminder_create",
  "reminder_list",
  "reminder_cancel",
  "tool_result_get",
  "tool_search",
  "user_tell",
  "reply_skip",
  "end_call",
  "conversation_search",
  "conversation_open",
  "memory_open",
];
const EVERY_TOOL_DEFINITIONS_SHA256 =
  "7f1096191c8e450f2196e7d5bfd38f517826dca32583c4ea23ff92a2b2201618";
const TOOL_DEFINITIONS_BEFORE_MEMORY_OPEN_SHA256 =
  "46fb03c3fe8e837e5ee58df730bfae9221be6eb74fa2dac6bcff5e4827ddfb77";
const TOOL_DEFINITIONS_BEFORE_CONVERSATIONS_SHA256 =
  "1b55014116edad45de1e20419f5a082979596f7503dc2d982f0aa395ac3d2de2";

describe("[ADR-0323] the skill tool lists and reads skills without the authorization exit", () => {
  const skillTools = (commandPath: (directory: string) => Promise<string | null>) => {
    const { payloads, protector } = fixture().options;
    return new ProductionSkillTools({
      book: new ProductionSkillBook({
        scope: { ownerId: RUN_IDENTITIES.ownerId, agentId: RUN_IDENTITIES.agentId },
        store: {
          list: async () => [],
          recordRead: async () => undefined,
        } as unknown as ReturnType<SqliteProductStateRepository["ownerSkills"]>,
        payloads,
        protector,
        bundled: loadSkillCatalog(),
        indexWindowShare: 0.02,
      }),
      commandPath,
      place: async () => null,
      now: () => now,
    });
  };

  it("offers one fixed skill tool, describes every skill and returns the full text with the directory as commands see it", async () => {
    const f = fixture();
    const authorize = vi.fn(async () => OWNER_SCOPE_ALLOW);
    const tools = new ProductionRuntimeTools({
      ...f.options,
      skills: skillTools(async () => "/opt/himawari/skills/documents"),
      ownerScope: { authorize } as unknown as NonNullable<
        ProductionRuntimeToolsOptions["ownerScope"]
      >,
    });
    const offered = await tools.listAuthorized(invocation.runId);
    const skill = offered.filter((descriptor) => descriptor.name === "skill");
    expect(skill).toHaveLength(1);
    expect(JSON.stringify(skill)).not.toContain("documents");
    const call = { ...invocation, capabilityRef: "skill.read" };
    const described = await tools.execute({
      ...call,
      toolCallId: "d",
      arguments: { action: "describe" },
    });
    expect(described.outcome).toBe("succeeded");
    expect(JSON.parse(described.modelContent).skills).toEqual(
      loadSkillCatalog().map(({ name, title, description }) => ({ name, title, description })),
    );
    const read = await tools.execute({
      ...call,
      toolCallId: "r",
      arguments: { action: "read", name: "documents" },
    });
    const body = JSON.parse(read.modelContent);
    expect(body.directory).toBe("/opt/himawari/skills/documents");
    expect(body.files).toEqual(["a4.css", "make_pdf.py", "reference.docx"]);
    expect(body.content).toContain("技能目录/make_pdf.py");
    expect(body.note).toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();
  });

  it("REVERSE: an unknown name, a stray argument and a run without commands are told apart", async () => {
    const f = fixture();
    const tools = new ProductionRuntimeTools({
      ...f.options,
      skills: skillTools(async () => null),
    });
    await tools.listAuthorized(invocation.runId);
    const call = { ...invocation, capabilityRef: "skill.read" };
    const unknown = await tools.execute({
      ...call,
      toolCallId: "u",
      arguments: { action: "read", name: "booking" },
    });
    expect(unknown).toMatchObject({ outcome: "failed", errorCode: "SKILL_UNKNOWN" });
    const stray = await tools.execute({
      ...call,
      toolCallId: "s",
      arguments: { action: "describe", name: "documents" },
    });
    expect(stray).toMatchObject({ outcome: "failed", errorCode: "SKILL_INPUT_INVALID" });
    const plain = JSON.parse(
      (
        await tools.execute({
          ...call,
          toolCallId: "p",
          arguments: { action: "read", name: "documents" },
        })
      ).modelContent,
    );
    expect(plain.directory).toBeNull();
    expect(plain.note).toContain("本轮不能运行命令");
  });
});

describe("[ADR-0322] settings changes are listed with the undo the owner can really get", () => {
  const row = PRODUCTION_TOOL_ACTION_ROWS.find((entry) => entry.tool === "settings_change");
  if (!row) throw new Error("settings_change row missing");

  it("a change whose way back stays within direct tiers keeps one-tap undo", () => {
    expect(settingsTierRow(row, { tier: 1, undoTier: 2 })).toMatchObject({
      undo: "program",
      himawariSideOnly: true,
    });
    expect(settingsTierRow(row, { tier: 3, undoTier: 1 })).toMatchObject({
      undo: "program",
      sideEffect: "irreversible",
    });
  });

  it("a way back that needs approval goes to Himawari, and one that cannot be taken back offers none", () => {
    expect(settingsTierRow(row, { tier: 1, undoTier: 3 }).undo).toBe("assisted");
    expect(settingsTierRow(row, { tier: 2, undoTier: null }).undo).toBe("none");
    expect(settingsTierRow(row, { tier: 4, undoTier: null })).toMatchObject({
      undo: "none",
      ownerPresenceRequired: true,
    });
  });
});

it("[I-261215-gshp] 网页原文里的 UTC 时间原样给模型，只有系统自己的工具结果换成用户时区", async () => {
  const f = fixture();
  const base = hostOptions(
    f,
    vi.fn(async () => ({ modelContent: "unused", isError: false, errorCode: null })),
  );
  const route = {
    hostId: "host:test",
    capabilityRef: "coding",
    capabilityVersion: "1.0.0",
    maximumBytes: 100 * 1024,
    scopeSource: "private_temp" as const,
  };
  const tools = new ProductionRuntimeTools({
    ...base,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    publicFetch: route,
    fileRead: {
      ...base.fileRead,
      hostWeb: {
        execute: vi.fn(async () => ({
          ok: true,
          code: null,
          output: "deployed at 2026-12-14T19:05:04Z",
        })),
      },
    },
  });
  await tools.listAuthorized(invocation.runId);
  const result = await tools.execute({
    ...hostCodingCall(),
    capabilityRef: "coding.web_fetch",
    arguments: { url: "https://example.com/status" },
  });
  expect(result.modelContent).toContain("deployed at 2026-12-14T19:05:04Z");
});

it("[I-261220-qou7] hands the run's stop signal to the browser tool, so stopping the run stops the browser step", async () => {
  const f = fixture();
  const seen: (AbortSignal | undefined)[] = [];
  const tools = new ProductionRuntimeTools({
    ...f.options,
    browser: {
      awaitsApproval: async () => undefined,
      run: async (_call, hooks) => {
        seen.push(hooks.signal);
        return { value: { page: { url: "https://example.com/", title: "Example" } } };
      },
    },
    ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
  });
  await tools.listAuthorized(invocation.runId);
  const stopping = new AbortController();
  const result = await tools.execute(
    {
      ...invocation,
      capabilityRef: "browser.use",
      arguments: { action: "open", url: "https://example.com/" },
      executionDeadlineAt: "2026-09-06T00:30:00.000Z",
    },
    { signal: stopping.signal },
  );
  expect(result).toMatchObject({ outcome: "succeeded" });
  expect(seen).toEqual([stopping.signal]);
});

it.each([
  [
    "awaiting_approval",
    {
      decision: "ASK",
      approvalRequest: { id: "approval:1", semanticSnapshotHash: "hash", expiresAt: now },
    },
    ["call:step"],
  ],
  [
    "failed",
    { decision: "DENY", reasonCode: "external_content_background", alternativesAllowed: false },
    [],
  ],
])(
  "[ADR-0415] a browser step that ends as %s keeps its page only for a waiting card, and ends the same when the browser cannot be told",
  async (outcome, verdict, kept) => {
    const f = fixture();
    const told: string[] = [];
    const tools = new ProductionRuntimeTools({
      ...f.options,
      browser: {
        awaitsApproval: async ({ toolCallId }) => {
          told.push(toolCallId);
          throw new Error("BROWSER_GONE");
        },
        run: async (_call, hooks) => {
          await hooks.authorizeSites(
            ["shop.example.com"],
            async () => ({ displayTitle: "提交", bodyPreview: "提交", origin: null }),
            { signedIn: false, givesFile: false, parameters: {} },
          );
          return { value: { done: true } };
        },
      },
      ownerScope: { authorize: async () => verdict } as unknown as NonNullable<
        ProductionRuntimeToolsOptions["ownerScope"]
      >,
    });
    await tools.listAuthorized(invocation.runId);
    const result = await tools.execute({
      ...invocation,
      toolCallId: "call:step",
      capabilityRef: "browser.use",
      arguments: { action: "read" },
      executionDeadlineAt: "2026-09-06T00:30:00.000Z",
    });
    expect(result.outcome).toBe(outcome);
    expect(told).toEqual(kept);
  },
);

it("[I-261223-74o2] refuses to wait for Face ID while there are untold results, even though the site itself is already allowed", async () => {
  const f = fixture();
  const waited: string[] = [];
  const tools = new ProductionRuntimeTools({
    ...f.options,
    browser: {
      awaitsApproval: async () => undefined,
      run: async (call, hooks) => {
        await hooks.authorizeSites(
          ["shop.example.com"],
          async () => ({ displayTitle: "登录", bodyPreview: "登录", origin: null }),
          { signedIn: false, givesFile: false, parameters: {} },
        );
        hooks.tellBeforeOwnerWait();
        waited.push(call.toolCallId);
        return { value: { filled: ["password"] } };
      },
    },
    ownerScope: { authorize: async () => OWNER_SCOPE_ALLOW },
  });
  await tools.listAuthorized(invocation.runId);
  const signIn = (toolCallId: string) => ({
    ...invocation,
    toolCallId,
    capabilityRef: "browser.use",
    arguments: { action: "sign_in", item: "item-1", fields: { password: "e2" }, purpose: "登录" },
    executionDeadlineAt: "2026-09-06T00:30:00.000Z",
  });
  const held = await tools.execute(signIn("call:untold"), { tellFirst: true });
  expect(held).toMatchObject({
    outcome: "failed",
    errorCode: RESULTS_NOT_TOLD,
    modelContent: OWNER_TELL_FIRST.text,
  });
  expect(waited).toEqual([]);
  expect(await tools.execute(signIn("call:told"))).toMatchObject({ outcome: "succeeded" });
  expect(waited).toEqual(["call:told"]);
});
