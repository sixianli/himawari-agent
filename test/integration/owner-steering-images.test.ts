import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeSteerNote } from "@himawari-agent/application";
import { createAgentId, createMessageId, createOwnerId, createRunId } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  createReferenceAdapterSet,
  legacyClassification,
  ManualClock,
} from "@himawari-agent/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.js";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const OWNER_ID = createOwnerId("owner-steering-images");
const AGENT_ID = createAgentId("agent-steering-images");
const RUN_ID = createRunId("run-steering-images");
const NOW = "2026-12-03T02:30:54.000Z";

let stateRoot: string;
let repository: SqliteProductStateRepository;

beforeAll(async () => {
  stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-steering-images-"));
  await mkdir(path.join(stateRoot, "data"));
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(databasePath);
  repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
});

afterAll(async () => {
  await repository.close();
  await rm(stateRoot, { recursive: true, force: true });
});

function createFixture() {
  const clock = new ManualClock(NOW);
  const adapters = createReferenceAdapterSet({
    clock,
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
  });
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({
      "steering-images-key@v1": new Uint8Array(32).fill(5),
    }),
    activeKey: { keyRef: "steering-images-key", kekVersion: "v1", dekVersion: "v1" },
    randomBytes: (length) => new Uint8Array(length).fill(3),
  });
  const put = async (
    ref: string,
    contentType: string,
    text: string,
    dataClassification: "private" | "sensitive" | "restricted" = "private",
    ownerId = OWNER_ID,
  ) => {
    await adapters.payload.put(
      await protector.protect({
        ownerId,
        agentId: AGENT_ID,
        ref,
        dataClassification: legacyClassification(dataClassification),
        contentType,
        plaintext: new TextEncoder().encode(text),
        createdAt: NOW,
      }),
    );
  };
  return { adapters, protector, put };
}

type Extra = [
  string,
  string,
  string,
  ("private" | "sensitive" | "restricted")?,
  ReturnType<typeof createOwnerId>?,
];

async function steerWith(content: string, extra: Extra[]) {
  const fixture = createFixture();
  await fixture.put("payload-follow-up", "text/plain", content);
  for (const [ref, contentType, text, classification, owner] of extra)
    await fixture.put(ref, contentType, text, classification, owner);
  const notes: RuntimeSteerNote[] = [];
  const steering = new ProductionOwnerSteering({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threads: repository.threadRepository(),
    payloads: fixture.adapters.payload,
    protector: fixture.protector,
  });
  steering.subscribe(RUN_ID, (note) => {
    notes.push(note);
    return true;
  });
  await steering.deliver(RUN_ID, [
    {
      runId: createRunId("run-folded"),
      messageId: createMessageId("message-folded"),
      contentRef: "payload-follow-up" as never,
      dataClassification: "private" as const,
      position: 1,
    },
  ]);
  return notes;
}

describe("owner follow-up sent while a run is in progress", () => {
  it("hands a photo to the model as an image instead of a bare file reference", async () => {
    const notes = await steerWith(
      '这是哪里\n\n<file name="照片" ref="payload-photo" bytes="2048" kind="image"/>',
      [["payload-photo", "text/x-himawari-image", "data:image/jpeg;base64,/9j/4AAQ"]],
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]?.images).toEqual([{ mimeType: "image/jpeg", data: "/9j/4AAQ" }]);
    expect(notes[0]?.modelContent).toContain('<image name="照片" index="1"/>');
    expect(notes[0]?.modelContent).not.toContain("payload-photo");
  });

  it("hands a text attachment to the model as its content", async () => {
    const notes = await steerWith(
      '看看\n\n<file name="笔记.txt" ref="payload-note" bytes="9" kind="text"/>',
      [["payload-note", "text/x-himawari-attachment", "会议纪要内容"]],
    );
    expect(notes[0]?.images).toBeUndefined();
    expect(notes[0]?.modelContent).toContain('<file name="笔记.txt">\n会议纪要内容\n</file>');
  });

  it("does not hand over an image when the referenced payload is not an image", async () => {
    const notes = await steerWith(
      '这是哪里\n\n<file name="假图" ref="payload-text" bytes="3" kind="image"/>',
      [["payload-text", "text/x-himawari-attachment", "不是图片"]],
    );
    expect(notes[0]?.images).toBeUndefined();
    expect(notes[0]?.modelContent).toContain("[附件无法读取]");
  });

  it("does not show the model an attachment that holds a password or key", async () => {
    const notes = await steerWith(
      '看看\n\n<file name="密钥.txt" ref="payload-restricted" bytes="6" kind="text"/>',
      [["payload-restricted", "text/x-himawari-attachment", "密钥内容", "restricted"]],
    );
    expect(notes[0]?.modelContent).not.toContain("密钥内容");
    expect(notes[0]?.modelContent).toContain("[附件无法读取]");
  });

  it("shows the model an old attachment stored as sensitive like any other", async () => {
    const notes = await steerWith(
      '看看\n\n<file name="病历.txt" ref="payload-sensitive" bytes="6" kind="text"/>',
      [["payload-sensitive", "text/x-himawari-attachment", "病历内容", "sensitive"]],
    );
    expect(notes[0]?.modelContent).toContain('<file name="病历.txt">\n病历内容\n</file>');
  });

  it("still delivers the message when an attachment cannot be decrypted", async () => {
    const notes = await steerWith(
      '这是哪里\n\n<file name="照片" ref="payload-foreign" bytes="3" kind="image"/>',
      [
        [
          "payload-foreign",
          "text/x-himawari-image",
          "data:image/png;base64,iVBORw0KGgo=",
          "private",
          createOwnerId("owner-someone-else"),
        ],
      ],
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]?.images).toBeUndefined();
    expect(notes[0]?.modelContent).toContain("[附件无法读取]");
  });
});
