import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DurableMemoryService, type HostDirectoryGrant } from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import { HybridMemoryProvider } from "@himawari-agent/memory-engine";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  COMPUTER_HOME,
  UserComputerError,
  type UserComputerExecInput,
} from "@himawari-agent/runtime-sandbox/computers";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductionChatDeletion } from "../../apps/agent-service/src/production-chat-deletion.ts";
import {
  ProductionChatFiles,
  renderChatFileCard,
} from "../../apps/agent-service/src/production-chat-files.ts";
import { createProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const OWNER_ID = createOwnerId("owner-chat-files");
const AGENT_ID = createAgentId("agent-chat-files");
const TALK = createThreadId("thread-chat-files");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const START = "2026-12-22T00:00:00.000Z";
const grant = { id: "grant", displayPath: `${COMPUTER_HOME}/workspace` } as HostDirectoryGrant;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let root: string;
let home: string;
let now: string;
let computerUp: boolean;
let repository: SqliteProductStateRepository;
let deletion: ProductionChatDeletion;
let warnings: string[];
let protector: ReturnType<typeof createReferenceAdapterSet>["payloadProtector"];

function sql<T>(work: (connection: ReturnType<typeof openQualifiedDatabase>) => T): T {
  const connection = openQualifiedDatabase(path.join(root, "state", "product.sqlite"));
  try {
    return work(connection);
  } finally {
    connection.close();
  }
}

const payloads = () => repository.payloadStore(OWNER_ID, AGENT_ID);
const uploadsFolder = () => path.join(root, "chat-uploads");

async function save(ref: string, text: string): Promise<string> {
  await payloads().put(
    await protector.protect({
      ...scope,
      ref,
      contentType: "text/plain",
      dataClassification: "private",
      plaintext: new TextEncoder().encode(text),
      createdAt: now,
    }),
  );
  return ref;
}

async function round(name: string, words = name): Promise<string> {
  now = new Date(Date.parse(now) + 60_000).toISOString();
  await save(`message-${name}`, words);
  sql((connection) => {
    const sequence =
      1 +
      (connection.prepare("SELECT message_watermark FROM threads WHERE id = ?").pluck().get(TALK) as
        | number
        | 0);
    connection
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
        VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'proof', ?)`,
      )
      .run(`trigger-${name}`, OWNER_ID, AGENT_ID, TALK, name, name, `message-${name}`, now);
    connection
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'session', ?, 1, 'completed', ?, ?)`,
      )
      .run(name, OWNER_ID, AGENT_ID, TALK, `trigger-${name}`, now, now);
    connection
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence,
          role, content_ref, classification, committed_at, run_id)
        VALUES (?, ?, ?, ?, 1, ?, 'owner', ?, 'private', ?, ?)`,
      )
      .run(`message-${name}`, OWNER_ID, AGENT_ID, TALK, sequence, `message-${name}`, now, name);
    connection.prepare("UPDATE threads SET message_watermark = ? WHERE id = ?").run(sequence, TALK);
  });
  return `message-${name}`;
}

const workspace = (file: string) => path.join(home, "workspace", file);

async function onComputer(file: string): Promise<string | null> {
  return readFile(workspace(file), "utf8").catch(() => null);
}

async function put(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(workspace(file)), { recursive: true });
  await writeFile(workspace(file), text);
}

async function make(run: string, file: string, text: string, copied = true): Promise<string> {
  await put(file, text);
  const copyRef = copied ? await save(`copy-${run}-${sha(file).slice(0, 8)}`, text) : null;
  const { artifact } = await repository.threadArtifacts().register({
    ...scope,
    artifact: {
      id: `artifact-${run}-${sha(file).slice(0, 8)}`,
      threadId: TALK,
      runId: run,
      toolCallId: `call-${run}`,
      source: "write",
      path: file,
      kind: "document",
      mediaType: "text/markdown",
      sizeBytes: Buffer.byteLength(text),
      sha256: copied ? sha(text) : null,
      copyRef,
      overlapped: false,
      createdAt: now,
    },
  });
  return artifact.id;
}

async function send(run: string, name: string, text: string): Promise<string> {
  const uploadId = sha(run).slice(0, 40);
  const placed = `uploads/${TALK}/${name}`;
  await put(placed, text);
  await put(`${placed}.txt`, `文字版 ${text}`);
  const card = await save(
    `card-${run}`,
    renderChatFileCard({
      grant,
      bytes: Buffer.byteLength(text),
      placed: {
        path: placed,
        textPath: `${placed}.txt`,
        kind: "pdf",
        encoding: null,
        lines: 1,
        text,
      },
    }),
  );
  const original = await save(`original-${run}`, text);
  await mkdir(uploadsFolder(), { recursive: true });
  await writeFile(
    path.join(uploadsFolder(), `${uploadId}.json`),
    JSON.stringify({
      ownerId: OWNER_ID,
      deviceId: "phone",
      threadId: TALK,
      name,
      bytes: Buffer.byteLength(text),
      sha256: sha(text),
      done: {
        ref: card,
        original,
        name,
        bytes: Buffer.byteLength(text),
        kind: "pdf",
        placed: true,
      },
    }),
  );
  const message = await round(
    run,
    `看看这个\n<file name="${name}" ref="${card}" bytes="${Buffer.byteLength(text)}" kind="pdf" original="${original}"/>`,
  );
  await repository.threadArtifacts().register({
    ...scope,
    artifact: {
      id: `artifact-${run}`,
      threadId: TALK,
      runId: run,
      toolCallId: `upload:${card}`,
      source: "upload",
      path: name,
      kind: "pdf",
      mediaType: "application/pdf",
      sizeBytes: Buffer.byteLength(text),
      sha256: null,
      copyRef: original,
      overlapped: false,
      createdAt: now,
    },
  });
  return message;
}

async function listed(): Promise<readonly string[]> {
  const page = await repository.threadArtifacts().list({
    ...scope,
    threadId: null,
    kind: null,
    search: null,
    before: null,
    limit: 100,
  });
  return page.items.map(({ path: file, version }) => `${file}#${version}`).sort();
}

async function everywhere(word: string): Promise<readonly string[]> {
  const places: string[] = [];
  const refs = sql(
    (connection) => connection.prepare("SELECT ref FROM payloads").pluck().all() as string[],
  );
  for (const ref of refs) {
    const payload = await payloads().get(ref);
    if (payload === undefined) places.push(`trash:${ref}`);
    else if (
      new TextDecoder().decode(await protector.unprotect({ ...scope, payload })).includes(word)
    )
      places.push(ref);
  }
  sql((connection) => {
    const tables = connection
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
      .pluck()
      .all() as string[];
    for (const table of tables)
      if (JSON.stringify(connection.prepare(`SELECT * FROM "${table}"`).all()).includes(word))
        places.push(`table:${table}`);
  });
  for (const folder of [home, uploadsFolder()])
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(
      () => [],
    )) {
      const file = path.join(entry.parentPath, entry.name);
      if (file.includes(word) || (entry.isFile() && (await readFile(file, "utf8")).includes(word)))
        places.push(path.relative(root, file));
    }
  return places.sort();
}

async function execOnDisk(input: UserComputerExecInput) {
  if (!computerUp) throw new UserComputerError("COMPUTER_UNAVAILABLE");
  const [command = "", ...rest] = input.argv.map((part) =>
    part.startsWith(COMPUTER_HOME) ? part.replace(COMPUTER_HOME, home) : part,
  );
  const child = spawn(command, rest, { cwd: path.join(home, "workspace") });
  const output: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
  child.stdin.on("error", () => {});
  child.stdin.end(input.stdin ? Buffer.from(input.stdin) : undefined);
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
  return {
    exitCode,
    stdout: Buffer.concat(output),
    stderr: Buffer.concat(errors),
    truncated: false,
  };
}

const remove = (messageId: string, deleteFiles = true) =>
  deletion.delete({
    deletionId: "deletion",
    messageIds: [messageId],
    forgetMemories: true,
    deleteFiles,
  });

beforeEach(async () => {
  now = START;
  computerUp = true;
  warnings = [];
  root = await mkdtemp(path.join(tmpdir(), "himawari-chat-deletion-files-"));
  home = path.join(root, "home");
  await mkdir(path.join(home, "workspace"), { recursive: true });
  await mkdir(path.join(root, "state"), { recursive: true });
  await copyMigratedDatabase(path.join(root, "state", "product.sqlite"));
  sql((connection) => {
    connection.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    connection
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    connection
      .prepare(
        `INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch,
          fencing_token)
        VALUES ('deployment', ?, ?, 0, 'active', 1, 1)`,
      )
      .run(OWNER_ID, AGENT_ID);
    connection
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(TALK, OWNER_ID, AGENT_ID, now, now);
  });
  protector = createReferenceAdapterSet().payloadProtector;
  const clock = { now: () => now };
  repository = await SqliteProductStateRepository.open({
    stateRoot: path.join(root, "state"),
    minimumFreeBytes: 0,
    now: clock.now,
  });
  const embedder = {
    model: "fixture-embedding",
    dimensions: 2,
    embedQuery: async () => new Float32Array([1, 0]),
    embedDocument: async () => new Float32Array([1, 0]),
  };
  const state = repository.productMemoryState();
  const files = createProductionComputerFiles({
    computers: { exec: execOnDisk } as unknown as Parameters<
      typeof createProductionComputerFiles
    >[0]["computers"],
  });
  deletion = new ProductionChatDeletion({
    configuration: scope,
    store: repository.chatDeletions(),
    authority: () => ({ deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 }) as never,
    payloads: payloads(),
    protector,
    memory: new DurableMemoryService({
      state,
      jobs: repository.memoryProjectionJobs(),
      provider: new HybridMemoryProvider({
        index: repository.memoryIndex(),
        embedder,
        embeddableClassifications: ["public", "private", "sensitive"],
        minimumSimilarity: 0.3,
        now: clock.now,
      }),
      content: { readText: async () => "" },
      workerId: "chat-deletion-worker",
      now: clock.now,
    }),
    state,
    book: repository.memoryBook(),
    uploads: new ProductionChatFiles({ directory: uploadsFolder() } as never),
    computer: () => files.trash(OWNER_ID, "2027-01-01T00:00:00.000Z"),
    clock,
    warn: (event) => warnings.push(String(event["event"])),
  });
});

afterEach(async () => {
  await repository.close();
  await rm(root, { recursive: true });
});

describe("[ADR-0375] files go and come back with the round that made them", () => {
  it("shows the files, takes them off the computer and the list, and puts them back", async () => {
    await round("before");
    await make("before", "旅行/计划.md", "三天两夜");
    const message = await round("gone");
    await make("gone", "体检/zyxquartz.md", "zyxquartz 偏高");
    await make("gone", "体检/大文件.md", "太大没有留副本", false);
    const { files } = await deletion.preview([message]);
    expect(files.map(({ name }) => name).sort()).toEqual(
      ["体检/zyxquartz.md", "体检/大文件.md"].sort(),
    );
    await remove(message);
    expect(await readdir(path.join(home, "workspace"))).toEqual(["旅行"]);
    expect(await listed()).toEqual(["旅行/计划.md#1"]);
    await deletion.restore("deletion");
    expect(await onComputer("体检/zyxquartz.md")).toBe("zyxquartz 偏高");
    expect(await onComputer("体检/大文件.md")).toBe("太大没有留副本");
    expect(await listed()).toEqual(
      ["体检/zyxquartz.md#1", "体检/大文件.md#1", "旅行/计划.md#1"].sort(),
    );
    expect(await readdir(path.join(home, ".himawari", "chat-trash"))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("leaves the word nowhere once it is purged, sent files and project history included", async () => {
    const message = await send("gone", "zyxquartz.pdf", "zyxquartz 偏高");
    await make("gone", "zyxquartz-app/index.md", "zyxquartz");
    await put("zyxquartz-app/.git/objects/ab", "zyxquartz");
    await put("zyxquartz-app/node_modules/left/index.js", "zyxquartz");
    expect((await deletion.preview([message])).files.map(({ name }) => name).sort()).toEqual([
      "zyxquartz-app/index.md",
      "zyxquartz.pdf",
    ]);
    await remove(message);
    const inTrash = await everywhere("zyxquartz");
    expect(
      inTrash.filter(
        (place) =>
          !place.startsWith("trash:") &&
          !place.startsWith("home/.himawari/chat-trash/") &&
          !["chat-deletion:deletion", "table:chat_deletion_files"].includes(place),
      ),
    ).toEqual([]);
    now = "2026-12-30T00:00:00.000Z";
    expect(await deletion.purgeDue()).toBe(1);
    expect(await everywhere("zyxquartz")).toEqual([]);
    expect(await readdir(path.join(home, "workspace"))).toEqual([]);
  });

  it("puts a sent file back with its text version", async () => {
    const message = await send("gone", "体检.pdf", "血脂偏高");
    await remove(message);
    expect(await onComputer(`uploads/${TALK}/体检.pdf`)).toBeNull();
    expect(await onComputer(`uploads/${TALK}/体检.pdf.txt`)).toBeNull();
    await deletion.restore("deletion");
    expect(await onComputer(`uploads/${TALK}/体检.pdf`)).toBe("血脂偏高");
    expect(await onComputer(`uploads/${TALK}/体检.pdf.txt`)).toBe("文字版 血脂偏高");
    expect(await listed()).toEqual(["体检.pdf#1"]);
  });

  it("leaves a file changed later, and one that was there before the round", async () => {
    await round("before");
    await make("before", "旧的.md", "第一版");
    const message = await round("gone");
    await make("gone", "旧的.md", "这一轮改过");
    await make("gone", "新的.md", "这一轮写的");
    await round("later");
    await make("later", "新的.md", "后来又改过");
    expect((await deletion.preview([message])).files).toEqual([]);
    await remove(message);
    expect(await onComputer("旧的.md")).toBe("这一轮改过");
    expect(await onComputer("新的.md")).toBe("后来又改过");
    expect(await listed()).toEqual(["新的.md#2", "旧的.md#1", "旧的.md#2"].sort());
  });

  it("leaves a file that no longer is what the round wrote", async () => {
    const message = await round("gone");
    await make("gone", "笔记.md", "这一轮写的");
    await put("笔记.md", "没有记下的改动");
    await remove(message);
    expect(await onComputer("笔记.md")).toBe("没有记下的改动");
    expect(warnings).toEqual(["chat.deletion.changed_files_stay"]);
  });

  it("keeps the files when the owner turns the switch off", async () => {
    const message = await round("gone");
    await make("gone", "报告.md", "内容");
    await remove(message, false);
    expect(await onComputer("报告.md")).toBe("内容");
    expect(await listed()).toEqual(["报告.md#1"]);
    await deletion.purge("deletion");
    expect(await onComputer("报告.md")).toBe("内容");
    expect(await payloads().get(`copy-gone-${sha("报告.md").slice(0, 8)}`)).toBeDefined();
  });

  it("puts a file back beside a new one that took its name", async () => {
    const message = await round("gone");
    await make("gone", "报告.md", "旧报告");
    await remove(message);
    await round("later");
    await make("later", "报告.md", "新报告");
    await deletion.restore("deletion");
    expect(await onComputer("报告.md")).toBe("新报告");
    expect(await onComputer("报告 (2).md")).toBe("旧报告");
    expect(await listed()).toEqual(["报告.md#1", "报告.md#2"]);
    const latest = await repository
      .threadArtifacts()
      .latest({ ...scope, threadId: TALK, path: "报告.md" });
    expect(latest?.runId).toBe("later");
  });

  it("waits for the computer instead of saying a purge is done", async () => {
    const message = await round("gone");
    await make("gone", "zyxquartz.md", "zyxquartz");
    computerUp = false;
    await remove(message);
    expect(await onComputer("zyxquartz.md")).toBe("zyxquartz");
    now = "2026-12-30T00:00:00.000Z";
    expect(await deletion.purgeDue()).toBe(0);
    expect(await deletion.trashed()).toHaveLength(1);
    expect(warnings).toEqual(["chat.deletion.files_wait", "chat.deletion.purge_waits"]);
    computerUp = true;
    expect(await deletion.purgeDue()).toBe(1);
    expect(await everywhere("zyxquartz")).toEqual([]);
  });
});
