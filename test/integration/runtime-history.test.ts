import type { RunArtifactKey } from "@himawari-agent/application";
import { RuntimeHistoryService } from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId } from "@himawari-agent/domain";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock } from "@himawari-agent/testing";
import { describe, expect, it } from "vitest";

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
    await expect(f.service.load(first, "public")).rejects.toThrow();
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

  it("reads a history saved as an old whole snapshot and continues it without rewriting old messages", async () => {
    const f = fixture();
    const runId = createRunId("history-legacy");
    const entries = [];
    for (const message of messages) {
      const payload = await f.dependencies.protector.protect({
        ownerId,
        agentId,
        ref: `legacy-message-${entries.length}`,
        dataClassification: "private",
        contentType: "application/json",
        plaintext: new TextEncoder().encode(JSON.stringify(message)),
        createdAt: "2026-09-11T00:00:00.000Z",
      });
      const operationKey = `message:private:${payload.contentDigest}` as RunArtifactKey;
      await f.adapters.runPayloadArtifacts.commit({
        runId,
        purpose: "runtime_history",
        operationKey,
        payload,
      });
      entries.push({ runId, operationKey, payloadRef: payload.ref, dataClassification: "private" });
    }
    const manifest = await f.dependencies.protector.protect({
      ownerId,
      agentId,
      ref: "legacy-snapshot",
      dataClassification: "private",
      contentType: "application/json",
      plaintext: new TextEncoder().encode(
        JSON.stringify({ version: "pi-history.v1", entries, coveredRunIds: [runId] }),
      ),
      createdAt: "2026-09-11T00:00:00.000Z",
    });
    await f.adapters.runPayloadArtifacts.commit({
      runId,
      purpose: "runtime_history",
      operationKey: "snapshot:legacy-snapshot" as RunArtifactKey,
      payload: manifest,
    });
    const legacy = {
      runId,
      operationKey: "snapshot:legacy-snapshot",
      payloadRef: manifest.ref,
      dataClassification: "private" as const,
    };
    const loaded = await f.service.load(legacy, "private");
    expect(loaded.messages).toEqual(messages);
    const before = f.written.payloads;
    const next = [...loaded.messages, { role: "user", content: "继续", timestamp: 7 }];
    const head = await f.service.save({
      runId: createRunId("history-after-legacy"),
      dataClassification: "private",
      messages: next,
      coveredRunIds: loaded.coveredRunIds,
      base: legacy,
    });
    expect(f.written.payloads - before).toBe(1);
    expect(
      (await new RuntimeHistoryService(f.dependencies).load(head, "private")).messages,
    ).toEqual(next);
  });
});
