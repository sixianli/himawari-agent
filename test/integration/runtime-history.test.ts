import { RuntimeHistoryService } from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId } from "@himawari-agent/domain";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock } from "@himawari-agent/testing";
import { describe, expect, it } from "vitest";
import { clearEarlierThanTheLastBranch, replayRandomRounds } from "../fixtures/history-rounds.ts";

const ownerId = createOwnerId("history-owner"),
  agentId = createAgentId("history-agent");
function fixture() {
  const clock = new ManualClock("2026-09-11T00:00:00.000Z");
  const adapters = createReferenceAdapterSet({ clock, scope: { ownerId, agentId } });
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "history-key@v1": new Uint8Array(32).fill(9) }),
    activeKey: { keyRef: "history-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const dependencies = {
    ownerId,
    agentId,
    clock,
    ids: adapters.ids,
    artifacts: adapters.runPayloadArtifacts,
    payloads: adapters.payload,
    protector,
  };
  const written = { payloads: 0, bytes: 0 };
  const protect = protector.protect.bind(protector);
  protector.protect = async (request) => {
    written.payloads += 1;
    written.bytes += request.plaintext.byteLength;
    return protect(request);
  };
  return { adapters, dependencies, written, service: new RuntimeHistoryService(dependencies) };
}
const messages = [
  { role: "user", content: "创建文件", timestamp: 1 },
  {
    role: "assistant",
    provider: "original-provider",
    model: "original-model",
    api: "openai-completions",
    stopReason: "toolUse",
    content: [
      { type: "toolCall", id: "call-1", name: "write", arguments: { path: "acceptance.txt" } },
    ],
    timestamp: 2,
  },
  {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "write",
    isError: true,
    content: [{ type: "text", text: "approval_denied" }],
    timestamp: 3,
  },
];
describe("protected runtime history", () => {
  it("restores native tool history and model identity after restarting the service", async () => {
    const f = fixture();
    const reference = await f.service.save({
      runId: createRunId("history-run"),
      dataClassification: "private",
      messages,
    });
    const restarted = new RuntimeHistoryService(f.dependencies);
    expect((await restarted.load(reference, "private")).messages).toEqual(messages);
  });
  it("keeps a pinned snapshot immutable when a later message arrives", async () => {
    const f = fixture();
    const first = await f.service.save({
      runId: createRunId("history-run"),
      dataClassification: "private",
      messages,
    });
    await f.service.save({
      runId: createRunId("history-run"),
      dataClassification: "private",
      messages: [...messages, { role: "user", content: "现在的天气怎么样？", timestamp: 4 }],
    });
    expect((await f.service.load(first, "private")).messages).toEqual(messages);
  });

  it("[ADR 0331] loads a history saved as sensitive before under the private ceiling and still keeps restricted history out", async () => {
    const f = fixture();
    const old = await f.service.save({
      runId: createRunId("history-run-sensitive"),
      dataClassification: "private",
      messages,
    });
    expect((await f.service.load(old, "private")).messages).toEqual(messages);
    const secret = await f.service.save({
      runId: createRunId("history-run-restricted"),
      dataClassification: "restricted",
      messages,
    });
    await expect(f.service.load(secret, "private")).rejects.toThrow(
      "RUNTIME_HISTORY_CLASSIFICATION_DENIED",
    );
  });

  it("appends each new message once instead of rewriting the whole history", async () => {
    const f = fixture();
    const runId = createRunId("history-run");
    const grown: unknown[] = [...messages];
    let reference = await f.service.save({ runId, dataClassification: "private", messages: grown });
    const afterFirst = { ...f.written };
    for (let index = 0; index < 50; index += 1) {
      grown.push({ role: "user", content: `第 ${index} 条`, timestamp: 10 + index });
      reference = await f.service.save({ runId, dataClassification: "private", messages: grown });
    }
    expect(f.written.payloads - afterFirst.payloads).toBe(50);
    expect(f.written.bytes - afterFirst.bytes).toBeLessThan(50 * 80);
    expect(reference).toMatchObject({ runId, length: 53 });
    const restarted = new RuntimeHistoryService(f.dependencies);
    expect((await restarted.load(reference, "private")).messages).toEqual(grown);
  });

  it("continues an earlier turn without copying its messages and keeps every covered run", async () => {
    const f = fixture();
    const first = createRunId("history-run-1");
    const second = createRunId("history-run-2");
    const base = await f.service.save({
      runId: first,
      dataClassification: "private",
      messages,
      coveredRunIds: [createRunId("history-run-0")],
    });
    const restarted = new RuntimeHistoryService(f.dependencies);
    const loaded = await restarted.load(base, "private");
    const before = f.written.payloads;
    const next = [...loaded.messages, { role: "user", content: "再来一个", timestamp: 9 }];
    const head = await restarted.save({
      runId: second,
      dataClassification: "private",
      messages: next,
      coveredRunIds: loaded.coveredRunIds,
      ...(loaded.reference ? { base: loaded.reference } : {}),
    });
    expect(f.written.payloads - before).toBe(1);
    const state = await new RuntimeHistoryService(f.dependencies).load(head, "private");
    expect(state.messages).toEqual(next);
    expect([...state.coveredRunIds].sort()).toEqual(
      [createRunId("history-run-0"), first, second].sort(),
    );
    expect((await f.service.load(base, "private")).messages).toEqual(messages);
  });

  it("resumes its own run from a tool checkpoint position after a restart without copying any message", async () => {
    const f = fixture();
    const earlier = createRunId("history-resume-0");
    const runId = createRunId("history-resume");
    const base = await f.service.save({
      runId: earlier,
      dataClassification: "private",
      messages,
    });
    const asked = [...messages, { role: "user", content: "再试一次", timestamp: 4 }];
    await f.service.save({
      runId,
      dataClassification: "private",
      messages: asked,
      base,
    });
    const checkpoint = await f.service.save({
      runId,
      dataClassification: "private",
      messages: [...asked, { ...messages[1], timestamp: 5 }],
      base,
    });
    const lost = [...asked, { ...messages[1], timestamp: 5 }, { ...messages[2], timestamp: 6 }];
    await f.service.save({
      runId,
      dataClassification: "private",
      messages: lost,
      base,
    });
    const restarted = new RuntimeHistoryService(f.dependencies);
    const loaded = await restarted.load(checkpoint, "private");
    const payloads = f.written.payloads;
    const replayed = await restarted.save({
      runId,
      dataClassification: "private",
      messages: loaded.messages,
      base: checkpoint,
    });
    const finished = [
      ...loaded.messages,
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "write",
        isError: false,
        content: [{ type: "text", text: "已写入" }],
        timestamp: 7,
      },
    ];
    const head = await restarted.save({
      runId,
      dataClassification: "private",
      messages: finished,
      base: checkpoint,
    });
    expect(f.written.payloads - payloads).toBe(1);
    expect(replayed.length).toBe(checkpoint.length);
    expect(replayed.segmentId).not.toBe(checkpoint.segmentId);
    const state = await new RuntimeHistoryService(f.dependencies).load(head, "private");
    expect(state.messages).toEqual(finished);
    expect([...state.coveredRunIds].sort()).toEqual([earlier, runId].sort());
    expect((await f.service.load(checkpoint, "private")).messages).toEqual(loaded.messages);
  });

  it("branches inside the same process when a resumed run replays a shorter list than it last saved", async () => {
    const f = fixture();
    const runId = createRunId("history-replay");
    const longer = [...messages, { role: "user", content: "后来的", timestamp: 4 }];
    await f.service.save({
      runId,
      dataClassification: "private",
      messages: longer,
    });
    const payloads = f.written.payloads;
    const shorter = await f.service.save({
      runId,
      dataClassification: "private",
      messages: messages.slice(0, 2),
    });
    const next = [...messages.slice(0, 2), { role: "user", content: "换个说法", timestamp: 8 }];
    const head = await f.service.save({
      runId,
      dataClassification: "private",
      messages: next,
    });
    expect(f.written.payloads - payloads).toBe(1);
    expect(shorter.length).toBe(2);
    expect(
      (await new RuntimeHistoryService(f.dependencies).load(head, "private")).messages,
    ).toEqual(next);
  });

  it("[I-261223-y4bh] reads back a history whose oldest message changed after two earlier rounds branched later", async () => {
    const f = fixture();
    await clearEarlierThanTheLastBranch(
      () => new RuntimeHistoryService(f.dependencies),
      [createRunId("history-odd"), createRunId("history-even")],
    );
  });

  it("[I-261223-y4bh] reads back every round of random appends, clearings and compactions", async () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const f = fixture();
      await replayRandomRounds(
        () => new RuntimeHistoryService(f.dependencies),
        [createRunId("history-odd"), createRunId("history-even")],
        seed,
        12,
      );
    }
  });

  it("starts a new segment after compaction and leaves the earlier history readable", async () => {
    const f = fixture();
    const runId = createRunId("history-run");
    const before = await f.service.save({ runId, dataClassification: "private", messages });
    const compacted = [
      { role: "compactionSummary", summary: "用户让创建文件，被拒绝了。", timestamp: 5 },
      messages[2],
    ];
    const payloads = f.written.payloads;
    const after = await f.service.save({
      runId,
      dataClassification: "private",
      messages: compacted,
    });
    expect(f.written.payloads - payloads).toBe(1);
    expect((await f.service.load(after, "private")).messages).toEqual(compacted);
    expect((await f.service.load(before, "private")).messages).toEqual(messages);
  });

  it("reads the saved history once for a round that needs it both to look up earlier talk and to build the request", async () => {
    const f = fixture();
    const reference = await f.service.save({
      runId: createRunId("history-run"),
      dataClassification: "private",
      messages,
    });
    let lists = 0;
    let broken = false;
    const { artifacts } = f.dependencies;
    const readConversation = artifacts.readConversation.bind(artifacts);
    artifacts.readConversation = async (head) => {
      lists += 1;
      if (broken) throw new Error("CONVERSATION_READ_FAILED");
      return readConversation(head);
    };
    const { service } = f;
    const next = createRunId("history-run-next");
    const other = createRunId("history-run-other");
    expect((await service.prepare(next, reference, "private")).messages).toEqual(messages);
    expect(lists).toBe(1);
    expect((await service.loadPrepared(next, reference, "private")).messages).toEqual(messages);
    expect(lists).toBe(1);
    expect((await service.loadPrepared(next, reference, "private")).messages).toEqual(messages);
    expect((await service.loadPrepared(other, reference, "private")).messages).toEqual(messages);
    expect(lists).toBe(3);
    broken = true;
    await expect(service.prepare(next, reference, "private")).rejects.toThrow(
      "CONVERSATION_READ_FAILED",
    );
    broken = false;
    expect((await service.loadPrepared(next, reference, "private")).messages).toEqual(messages);
  });

  it("[I-261222-tysi] reads a long saved history in overlapping pages, in order, instead of one message after another", async () => {
    const f = fixture();
    const long = Array.from({ length: 150 }, (_, index) => ({
      role: "user",
      content: `第 ${index} 句`,
      timestamp: index + 1,
    }));
    const reference = await f.service.save({
      runId: createRunId("history-run-long"),
      dataClassification: "private",
      messages: long,
    });
    let turns = 0;
    let waiting: (() => void)[] = [];
    const service = new RuntimeHistoryService({
      ...f.dependencies,
      payloads: {
        get: async (ref) => {
          await new Promise<void>((resolve) => {
            waiting.push(resolve);
            if (waiting.length === 1)
              setImmediate(() => {
                turns += 1;
                const ready = waiting;
                waiting = [];
                for (const release of ready.reverse()) release();
              });
          });
          return f.dependencies.payloads.get(ref);
        },
      },
    });
    expect((await service.load(reference, "private")).messages).toEqual(long);
    expect(turns).toBeLessThanOrEqual(3);
  });

  it("reads and opens only the messages it has not seen when the next round continues a history", async () => {
    const f = fixture();
    const first = await f.service.save({
      runId: createRunId("history-seen-1"),
      dataClassification: "private",
      messages,
    });
    const next = [...messages, { role: "user", content: "再来一个", timestamp: 9 }];
    const second = await f.service.save({
      runId: createRunId("history-seen-2"),
      dataClassification: "private",
      messages: next,
      base: first,
    });
    const read: string[] = [];
    const service = new RuntimeHistoryService({
      ...f.dependencies,
      payloads: {
        get: (ref) => {
          read.push(ref);
          return f.dependencies.payloads.get(ref);
        },
      },
    });
    const before = await service.load(first, "private");
    expect(read).toHaveLength(3);
    (before.messages[0] as { content: string }).content = "调用方改了自己那份";
    expect((await service.load(second, "private")).messages).toEqual(next);
    expect(read).toHaveLength(4);
    expect(new Set(read).size).toBe(4);
  });

  it("stores the new messages of a round side by side, and a repeated message once", async () => {
    const f = fixture();
    let storing = 0;
    let most = 0;
    const { artifacts } = f.dependencies;
    const commit = artifacts.commit.bind(artifacts);
    artifacts.commit = async (input) => {
      storing += 1;
      most = Math.max(most, storing);
      await new Promise((resolve) => setImmediate(resolve));
      storing -= 1;
      return commit(input);
    };
    const repeated = [...messages, messages[0], messages[0]];
    const head = await f.service.save({
      runId: createRunId("history-side-by-side"),
      dataClassification: "private",
      messages: repeated,
    });
    expect(most).toBe(3);
    expect(f.written.payloads).toBe(3);
    expect(
      (await new RuntimeHistoryService(f.dependencies).load(head, "private")).messages,
    ).toEqual(repeated);
  });
});
