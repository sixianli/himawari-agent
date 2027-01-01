import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  acquireStateRootLock,
  LATEST_MIGRATION_SEQUENCE,
  openQualifiedDatabase,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  CONFIGURATION_SCHEMA_VERSION,
  EnvelopePayloadProtector,
  initializeStateRoot,
  RestrictedSecretFileSource,
  readMemoryCorrections,
  readRealJobs,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { runDataCommand } from "../../apps/admin-cli/src/data-command.ts";
import { runAdminCli } from "../../apps/admin-cli/src/index.ts";
import { seedThread } from "./chat-export-fixture.ts";
import { putPayload, SECRET_PASSWORD, type Side, seedMemory } from "./data-export-fixture.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function sink() {
  let value = "";
  return {
    stream: new Writable({
      write(chunk, _encoding, callback) {
        value += chunk.toString();
        callback();
      },
    }),
    value: () => value,
  };
}

const OWNER = "owner-data-cli";
const AGENT = "agent-data-cli";

function configuration(stateRoot: string) {
  return {
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    deploymentId: "deployment-data-cli",
    ownerId: OWNER,
    agentId: AGENT,
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    publicOrigin: "http://127.0.0.1",
    publicMode: false,
    modelDescriptors: [
      {
        ref: "model-primary",
        role: "primary",
        provider: "provider-local",
        model: "model-a",
        version: "snapshot-1",
        priority: 1,
        name: "Primary fixture",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        capabilities: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 8192,
        maxTokens: 1024,
        disclosure: "local_only",
        secretRef: null,
      },
      {
        ref: "model-embedding",
        role: "embedding",
        provider: "provider-local",
        model: "embed-a",
        version: "snapshot-1",
        capabilities: ["embedding"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        dimensions: 1536,
        disclosure: "local_only",
        secretRef: null,
      },
    ],
    memory: {
      version: "3.3.1",
      storagePath: path.join(stateRoot, "data", "memory"),
      dimensions: 1536,
    },
    repositoryAllowlistRefs: [],
    secretReferences: [
      { ref: "payload-kek", version: "v1", purpose: "payload-encryption", scope: "agent" },
    ],
    concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
    deadlines: { runMs: 1_000, workerRequestMs: 1_000, providerRequestMs: 1_000 },
  };
}

async function seedRunTrace(side: Side) {
  await seedThread(side, "thread-trace", { messages: [] });
  const at = "2026-12-15T09:10:56.317Z";
  const trigger = await putPayload(side, "payload-trigger", "fixture");
  const insertTrigger = side.database.prepare(
    `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
      source_id, payload_ref, source_proof_ref, occurred_at)
    VALUES (?, ?, ?, 'thread-trace', ?, 'user_message', 'fixture', ?, 'fixture-proof', ?)`,
  );
  for (const [id, created] of [
    ["run:inbox:trace", at],
    ["run:outside-window", "2026-12-15T13:00:00.000Z"],
  ]) {
    insertTrigger.run(
      `trigger-${id}`,
      side.ownerId,
      side.agentId,
      `trigger-${id}`,
      trigger,
      created,
    );
    side.database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES (?, ?, ?, 'thread-trace', 'session-trace', ?, 0, 'completed', ?, ?)`,
      )
      .run(id, side.ownerId, side.agentId, `trigger-${id}`, created, created);
  }
  const intentDetail = await putPayload(
    side,
    "payload-intent-detail",
    '{"toolName":"bash","parameters":{"command":"rm plants-vs-zombies.html"}}',
  );
  const resultDetail = await putPayload(
    side,
    "payload-result-detail",
    '{"isError":true,"errorCode":"BROWSER_SITE_NOT_ALLOWED"}',
  );
  const traces = [
    [
      "runtime.tool_intent",
      JSON.stringify({ type: "runtime.tool_intent", payloadRef: intentDetail }),
    ],
    ["runtime.message", `想法：密码是 ${SECRET_PASSWORD}`],
    ["runtime.tool_result", "旧格式加密的内容"],
    [
      "runtime.tool_result",
      JSON.stringify({ type: "runtime.tool_result", payloadRef: resultDetail }),
    ],
  ];
  for (const [index, [type, text]] of traces.entries()) {
    const ref = await putPayload(side, `payload-trace-${index}`, text ?? "");
    side.database
      .prepare(
        `INSERT INTO trace_events (id, owner_id, agent_id, session_id, thread_id, run_id, sequence,
          event_type, classification, payload_ref, occurred_at, recorded_at)
        VALUES (?, ?, ?, 'session-trace', 'thread-trace', 'run:inbox:trace', ?, ?, 'private', ?, ?, ?)`,
      )
      .run(`trace-${index}`, side.ownerId, side.agentId, index + 1, type, ref, at, at);
  }
  const historyRef = await putPayload(
    side,
    "payload-history-result",
    '{"role":"toolResult","toolName":"bash","isError":true,"content":[{"type":"text","text":"python3: No module named reportlab"}]}',
  );
  side.database
    .prepare(
      `INSERT INTO run_payload_artifacts (owner_id, agent_id, run_id, purpose, operation_key,
        payload_ref, content_digest, content_type, classification, created_at, history_sequence)
      SELECT owner_id, agent_id, 'run:inbox:trace', 'runtime_history', 'message:1', ref,
        content_digest, 'application/json', 'private', ?, 1 FROM payloads WHERE ref = ?`,
    )
    .run(at, historyRef);
  side.database
    .prepare(
      "UPDATE payloads SET encryption_metadata_json = NULL, encryption_algorithm = 'retired-algorithm' WHERE ref = ?",
    )
    .run("payload-trace-2");
  const internal = await putPayload(side, "payload-internal", "只记作想法：已删旧文件");
  side.database
    .prepare(
      `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
        content_ref, classification, committed_at, message_status, internal, run_id)
      VALUES ('trace-m1', ?, ?, 'thread-trace', 1, 1, 'agent', ?, 'private', ?, 'committed', 1,
        'run:inbox:trace')`,
    )
    .run(side.ownerId, side.agentId, internal, at);
  const summary = await putPayload(side, "payload-summary", "Google 通知：WPS Office 登录");
  side.database
    .prepare(
      `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
        external_content, from_owner, priority, thread_id, summary_ref, status, outcome,
        reason_code, run_id, attempts, created_at, updated_at)
      VALUES ('inbox-trace', ?, ?, 'mail', 'mail:1', 'v1', 1, 0, 5, 'thread-trace', ?, 'handled',
        'told', 'told_owner', 'run:inbox:trace', 1, ?, ?)`,
    )
    .run(side.ownerId, side.agentId, summary, at, at);
}

async function seedBrowserUse(side: Side) {
  await seedThread(side, "thread-browser", { messages: [] });
  const uses = [
    {
      id: "run:opened",
      at: "2026-12-20T09:00:00.000Z",
      tool: "browser",
      said: "打开那个水果网站看看",
      history: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "c1",
              name: "browser",
              arguments: { action: "open", url: "https://fruit.example/" },
            },
          ],
        },
        {
          role: "toolResult",
          toolName: "browser",
          content: [
            {
              type: "text",
              text: '{"page":{"url":"https://www.fruit.example/ja","title":"果物"},"te',
            },
          ],
        },
      ],
    },
    {
      id: "run:secret",
      at: "2026-12-20T10:00:00.000Z",
      tool: "browser",
      said: `密码是 ${SECRET_PASSWORD}`,
      history: [],
    },
    {
      id: "run:bash",
      at: "2026-12-20T11:00:00.000Z",
      tool: "bash",
      said: "跑一下脚本",
      history: [],
    },
    {
      id: "run:before",
      at: "2026-12-01T09:00:00.000Z",
      tool: "browser",
      said: "很久以前打开的",
      history: [],
    },
  ];
  for (const [index, use] of uses.entries()) {
    const said = await putPayload(side, `payload-said-${index}`, use.said);
    side.database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
        VALUES (?, ?, ?, 'thread-browser', ?, 'user_message', 'fixture', ?, 'fixture-proof', ?)`,
      )
      .run(`trigger-${use.id}`, side.ownerId, side.agentId, `trigger-${use.id}`, said, use.at);
    side.database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
        VALUES (?, ?, ?, 'thread-browser', 'session-browser', ?, 0, 'completed', ?, ?)`,
      )
      .run(use.id, side.ownerId, side.agentId, `trigger-${use.id}`, use.at, use.at);
    side.database
      .prepare(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
          content_ref, classification, committed_at, message_status, internal, run_id)
        VALUES (?, ?, ?, 'thread-browser', 1, ?, 'owner', ?, 'private', ?, 'committed', 0, ?)`,
      )
      .run(`said-${index}`, side.ownerId, side.agentId, index + 1, said, use.at, use.id);
    side.database
      .prepare(
        `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool,
          outcome, duration_ms, occurred_at) VALUES (?, ?, ?, 'c1', ?, 'succeeded', 900, ?)`,
      )
      .run(side.ownerId, side.agentId, use.id, use.tool, use.at);
    for (const [step, message] of use.history.entries()) {
      const ref = await putPayload(side, `payload-step-${index}-${step}`, JSON.stringify(message));
      side.database
        .prepare(
          `INSERT INTO run_payload_artifacts (owner_id, agent_id, run_id, purpose, operation_key,
            payload_ref, content_digest, content_type, classification, created_at, history_sequence)
          SELECT owner_id, agent_id, ?, 'runtime_history', ?, ref, content_digest,
            'application/json', 'private', ?, ? FROM payloads WHERE ref = ?`,
        )
        .run(use.id, `message:${step}`, use.at, step + 1, ref);
    }
    for (const [step, envelope] of [
      { role: "user" },
      { role: "assistant", servedModel: "claude-2/first" },
      {
        role: "assistant",
        servedModel: use.tool === "browser" ? "claude-2/last" : "opencode-go/now",
      },
      { role: "toolResult" },
    ].entries()) {
      const ref = await putPayload(
        side,
        `payload-trace-${index}-${step}`,
        JSON.stringify({ ...envelope, phase: "ended" }),
      );
      side.database
        .prepare(
          `INSERT INTO trace_events (id, owner_id, agent_id, session_id, thread_id, run_id, sequence,
            event_type, classification, payload_ref, occurred_at, recorded_at, record_json)
          VALUES (?, ?, ?, 'session-browser', 'thread-browser', ?, ?, 'runtime.message', 'private',
            ?, ?, ?, '{}')`,
        )
        .run(
          `trace-${index}-${step}`,
          side.ownerId,
          side.agentId,
          use.id,
          step + 1,
          ref,
          use.at,
          use.at,
        );
    }
  }
}

async function seedOwed(side: Side) {
  await seedThread(side, "thread-owed", {
    messages: [
      { text: "那家店只接电话，帮我订位" },
      { text: "热水器坏了，替我打报修热线" },
      { text: `打电话改套餐，网银密码是 ${SECRET_PASSWORD}` },
      { text: "用你自己的邮箱订周报" },
    ],
  });
  const messages = side.database
    .prepare("SELECT id FROM thread_messages WHERE thread_id = 'thread-owed' ORDER BY sequence")
    .all() as { id: string }[];
  const at = "2026-12-22T01:00:00.000Z";
  const things = [
    ["o-mail", "owed", "用自己的邮箱订周报", "自己的邮箱", [3]],
    ["o-table", "owed", "订位", "打电话", [0, 2]],
    ["o-heater", "owed", "报修热水器", "打电话", [1, 2]],
    ["o-gone", "dropped", "抢票", "打电话", [3]],
  ] as const;
  for (const [id, status, what, missing, asked] of things) {
    const old = await putPayload(side, `payload-${id}-1`, JSON.stringify({ what: "旧说法" }));
    const content = await putPayload(
      side,
      `payload-${id}-2`,
      JSON.stringify({ what, missing, progress: "查好了", note: null }),
    );
    side.database
      .prepare(
        "INSERT INTO owed_things (id, owner_id, agent_id, status, seen_seq, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 2, ?, ?)",
      )
      .run(id, side.ownerId, side.agentId, status, at, at);
    const change = side.database.prepare(
      "INSERT INTO owed_changes (owed_id, revision, change_key, status, content_ref, changed_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    change.run(id, 1, `${id}-1`, "owed", old, at);
    change.run(id, 2, `${id}-2`, status, content, at);
    for (const index of asked)
      side.database
        .prepare(
          "INSERT INTO owed_requests (owed_id, message_id, change_key, recorded_at) VALUES (?, ?, ?, ?)",
        )
        .run(id, messages[index]?.id ?? "", `${id}-1`, at);
  }
  for (const [id, kind] of [
    ["inbox-owed", "owed"],
    ["inbox-mail", "mail"],
  ] as const)
    side.database
      .prepare(
        `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
          external_content, from_owner, priority, thread_id, summary_ref, status, outcome,
          reason_code, run_id, attempts, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'v1', 0, 0, 5, NULL, ?, 'handled', 'told', 'told_owner', NULL, 1, ?, ?)`,
      )
      .run(
        id,
        side.ownerId,
        side.agentId,
        kind,
        id,
        await putPayload(side, `payload-${id}`, "多了新本事"),
        at,
        at,
      );
}

async function seedMemoryChanges(side: Side) {
  const { database, ownerId, agentId } = side;
  await seedMemory(side, { id: "memory-moved", text: "Andy 2026年12月搬到东京" });
  await seedMemory(side, { id: "memory-tea", text: "Andy 喜欢喝乌龙茶" });
  const before = await putPayload(side, "payload-moved-before", "Andy 住在大阪");
  const said = await putPayload(side, "payload-cascade-answer", '{"changes":[]}');
  const at = "2026-12-22T01:00:00.000Z";
  database
    .prepare(
      `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts, output_ref, started_at, finished_at)
      VALUES ('cascade:1', ?, ?, 'cascade', 'completed', 1, ?, ?, ?)`,
    )
    .run(ownerId, agentId, said, at, at);
  database
    .prepare(
      `INSERT INTO memory_cascade_requests (id, owner_id, agent_id, memory_id, before_revision, before_content_ref, after_revision, trashed, requested_at, batch_id, outcome, done_at)
      VALUES (900, ?, ?, 'memory-moved', 0, ?, 1, 0, ?, 'cascade:1', 'cascaded', ?)`,
    )
    .run(ownerId, agentId, before, at, at);
  database
    .prepare(
      "INSERT INTO memory_change_batch_flags (batch_id, memory_id, flag, flagged_at) VALUES ('cascade:1', 'memory-tea', 'unsure', ?), ('cascade:1', 'memory-secret', 'stale', ?)",
    )
    .run(at, at);
}

async function prepare(
  name: string,
  seed: boolean,
  seedChats = false,
  seedTrace = false,
  seedBrowser = false,
  seedsOwed = false,
  seedsMemoryChanges = false,
) {
  const root = await mkdtemp(path.join(tmpdir(), `himawari-data-cli-${name}-`));
  roots.push(root);
  const stateRoot = path.join(root, "state");
  const layout = await initializeStateRoot(stateRoot);
  const secretDirectory = path.join(root, "secrets");
  await mkdir(secretDirectory, { mode: 0o700 });
  await writeFile(path.join(secretDirectory, "payload-kek.v1"), "11".repeat(32), { mode: 0o600 });
  const database = await openMigratedDatabase(path.join(layout.data, "product.sqlite"));
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  if (seed) {
    const side: Side = {
      database,
      ownerId: createOwnerId(OWNER),
      agentId: createAgentId(AGENT),
      protector: new EnvelopePayloadProtector({
        keys: new RestrictedSecretFileSource(secretDirectory),
        activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
      }),
      migrationSequence: LATEST_MIGRATION_SEQUENCE,
      directory: root,
    };
    if (seedTrace) await seedRunTrace(side);
    if (seedBrowser) await seedBrowserUse(side);
    if (seedsOwed) await seedOwed(side);
    if (seedChats)
      await seedThread(side, "thread-cli", {
        title: "咖啡",
        messages: [{ text: "早上好" }, { text: `网银密码是 ${SECRET_PASSWORD}` }],
      });
    await seedMemory(side, { id: "memory-plain", text: "Andy 喜欢早上喝黑咖啡" });
    await seedMemory(side, {
      id: "memory-secret",
      text: `Andy 的网银密码是 ${SECRET_PASSWORD}`,
    });
    if (seedsMemoryChanges) await seedMemoryChanges(side);
  }
  database.close();
  const configurationPath = path.join(root, "configuration.json");
  await writeFile(configurationPath, `${JSON.stringify(configuration(stateRoot))}\n`, {
    mode: 0o600,
  });
  const passphraseFile = path.join(root, "passphrase");
  await writeFile(passphraseFile, "correct horse battery staple\n", { mode: 0o600 });
  return { root, configurationPath, secretDirectory, passphraseFile };
}

async function run(arguments_: string[]) {
  const output = sink();
  const code = await runAdminCli(arguments_, output.stream);
  return { code, lines: output.value().trim().split("\n") };
}

describe("data admin CLI", () => {
  it("[P1-6] exports, inspects and imports into an empty deployment", async () => {
    const source = await prepare("source", true);
    const out = path.join(source.root, "export");
    const exported = await run([
      "data",
      "export",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--passphrase-file",
      source.passphraseFile,
      "--operator",
      "andy",
    ]);
    expect(exported.code).toBe(0);
    const exportedResult = JSON.parse(exported.lines.at(-1) ?? "{}");
    expect(exportedResult.counts.memories).toBe(2);
    expect(exportedResult.sealed).toBe(true);
    expect((await readdir(out)).sort()).toContain("manifest.json");

    const inspected = await run(["data", "inspect", "--from", out]);
    expect(JSON.parse(inspected.lines.at(-1) ?? "{}").counts.memories).toBe(2);

    const target = await prepare("target", false);
    const refused = await run([
      "data",
      "import",
      "--config",
      target.configurationPath,
      "--secret-dir",
      target.secretDirectory,
      "--from",
      out,
      "--passphrase-file",
      target.passphraseFile,
      "--operator",
      "andy",
    ]);
    expect(refused.code).not.toBe(0);
    const imported = await run([
      "data",
      "import",
      "--config",
      target.configurationPath,
      "--secret-dir",
      target.secretDirectory,
      "--from",
      out,
      "--passphrase-file",
      target.passphraseFile,
      "--confirm",
      `IMPORT_DATA_${AGENT}`,
      "--operator",
      "andy",
    ]);
    expect(imported.code).toBe(0);
    expect(JSON.parse(imported.lines.at(-1) ?? "{}").imported.memories).toBe(2);
  });

  it("[P1-6][reverse] refuses an unsealed export that would lose withheld text, and an unsafe passphrase file", async () => {
    const source = await prepare("unsealed", true);
    const out = path.join(source.root, "export");
    const base = [
      "data",
      "export",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--operator",
      "andy",
    ];
    expect((await run(base)).code).not.toBe(0);
    await expect(readdir(out)).rejects.toThrow();
    await chmod(source.passphraseFile, 0o644);
    expect((await run([...base, "--passphrase-file", source.passphraseFile])).code).not.toBe(0);
    await expect(readdir(out)).rejects.toThrow();
    expect((await run([...base, "--allow-unsealed"])).code).toBe(0);
  });

  it("[P1-6][reverse] import needs the confirmation phrase and inspect rejects a tampered export", async () => {
    const source = await prepare("tamper", true);
    const out = path.join(source.root, "export");
    await run([
      "data",
      "export",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--allow-unsealed",
      "--operator",
      "andy",
    ]);
    const target = await prepare("noconfirm", false);
    const withoutConfirm = await run([
      "data",
      "import",
      "--config",
      target.configurationPath,
      "--secret-dir",
      target.secretDirectory,
      "--from",
      out,
      "--operator",
      "andy",
    ]);
    expect(withoutConfirm.code).not.toBe(0);
    await writeFile(path.join(out, "data", "memories.jsonl"), "{}\n");
    const inspected = await run(["data", "inspect", "--from", out]);
    expect(inspected.code).not.toBe(0);
  });
  it("[P1-6] --dry-run validates an import without writing and a too-short passphrase is refused", async () => {
    const source = await prepare("dry-source", true);
    const out = path.join(source.root, "export");
    await run([
      "data",
      "export",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--passphrase-file",
      source.passphraseFile,
      "--operator",
      "andy",
    ]);
    const target = await prepare("dry-target", false);
    const dry = await run([
      "data",
      "import",
      "--config",
      target.configurationPath,
      "--secret-dir",
      target.secretDirectory,
      "--from",
      out,
      "--passphrase-file",
      target.passphraseFile,
      "--dry-run",
      "--operator",
      "andy",
    ]);
    expect(dry.code).toBe(0);
    expect(JSON.parse(dry.lines.at(-1) ?? "{}").dryRun).toBe(true);
    const database = openQualifiedDatabase(
      path.join(target.root, "state", "data", "product.sqlite"),
    );
    try {
      expect(database.prepare("SELECT COUNT(*) FROM memory_records").pluck().get()).toBe(0);
    } finally {
      database.close();
    }
    await chmod(target.passphraseFile, 0o700);
    expect(
      (
        await run([
          "data",
          "import",
          "--config",
          target.configurationPath,
          "--secret-dir",
          target.secretDirectory,
          "--from",
          out,
          "--passphrase-file",
          target.passphraseFile,
          "--dry-run",
          "--operator",
          "andy",
        ])
      ).code,
    ).not.toBe(0);
    await chmod(target.passphraseFile, 0o600);
    await writeFile(target.passphraseFile, "short\n");
    const refused = await run([
      "data",
      "import",
      "--config",
      target.configurationPath,
      "--secret-dir",
      target.secretDirectory,
      "--from",
      out,
      "--passphrase-file",
      target.passphraseFile,
      "--dry-run",
      "--operator",
      "andy",
    ]);
    expect(refused.code).not.toBe(0);
  });

  it("[多人7] export-chats writes a verifiable chat export, seals the originals, and inspect reads it", async () => {
    const source = await prepare("chats", true, true);
    const out = path.join(source.root, "chats-export");
    const base = [
      "data",
      "export-chats",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--operator",
      "andy",
    ];
    expect((await run(base)).code).not.toBe(0);
    await expect(readdir(out)).rejects.toThrow();
    const exported = await run([...base, "--passphrase-file", source.passphraseFile]);
    expect(exported.code).toBe(0);
    const result = JSON.parse(exported.lines.at(-1) ?? "{}");
    expect(result).toMatchObject({
      command: "data.export-chats",
      counts: { threads: 1, messages: 2, sealedOriginals: 1 },
      withheld: { messages: 1 },
      sealed: true,
    });
    const inspected = await run(["data", "inspect", "--from", out]);
    expect(inspected.code).toBe(0);
    expect(JSON.parse(inspected.lines.at(-1) ?? "{}")).toMatchObject({
      format: "himawari.chat-export.v1",
      counts: { threads: 1, messages: 2 },
    });
    const files = await readdir(out, { recursive: true });
    expect(files).toContain("CHATS.md");
    expect(files).toContain("sealed/sealed.enc");
  });

  it("[EVAL-CHATS] export-chats --live reads a running deployment read-only and keeps passwords out", async () => {
    const source = await prepare("live", true, true);
    const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
    try {
      const out = path.join(source.root, "live-export");
      const base = [
        "data",
        "export-chats",
        "--config",
        source.configurationPath,
        "--secret-dir",
        source.secretDirectory,
        "--out",
        out,
        "--allow-unsealed",
        "--operator",
        "eval",
      ];
      const stopped = await run(base);
      expect(stopped.code).not.toBe(0);
      const live = await run([...base, "--live"]);
      expect(live.code).toBe(0);
      expect(JSON.parse(live.lines.at(-1) ?? "{}")).toMatchObject({
        command: "data.export-chats",
        counts: { threads: 1, messages: 2 },
        withheld: { messages: 1 },
        sealed: false,
      });
      const files = await readdir(out, { recursive: true });
      expect(files).toContain("CHATS.md");
      expect(files).not.toContain("sealed/sealed.enc");
      const text = (
        await Promise.all(
          files
            .filter(
              (name) => name.endsWith(".md") || name.endsWith(".json") || name.endsWith(".jsonl"),
            )
            .map((name) => readFile(path.join(out, name), "utf8")),
        )
      ).join("\n");
      expect(text).toContain("早上好");
      expect(text).not.toContain(SECRET_PASSWORD);
    } finally {
      await serviceLock.release();
    }
  });

  it("[RUN-TRACE] export-run-trace --live reads one window of runs with tool calls, thoughts and internal messages, keeping passwords out and naming payloads it cannot read", async () => {
    const source = await prepare("trace", true, false, true);
    const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
    try {
      const out = path.join(source.root, "trace-export");
      const exported = await run([
        "data",
        "export-run-trace",
        "--live",
        "--since",
        "2026-12-15T09:00Z",
        "--config",
        source.configurationPath,
        "--secret-dir",
        source.secretDirectory,
        "--out",
        out,
        "--operator",
        "run-trace",
      ]);
      expect(exported.code).toBe(0);
      expect(JSON.parse(exported.lines.at(-1) ?? "{}")).toMatchObject({
        command: "data.export-run-trace",
        counts: { runs: 1, withheld: 1, unreadable: 1 },
      });
      const text = await readFile(path.join(out, "run-trace.json"), "utf8");
      const trace = JSON.parse(text);
      expect(trace.runs.map((entry: { id: string }) => entry.id)).toEqual(["run:inbox:trace"]);
      expect(trace.runs[0].inbox[0]).toMatchObject({
        sourceKind: "mail",
        externalContent: true,
        summary: { text: "Google 通知：WPS Office 登录" },
      });
      const details = trace.runs[0].details;
      expect(details[trace.runs[0].events[0].detailRef].text).toContain(
        "rm plants-vs-zombies.html",
      );
      expect(details[trace.runs[0].events[3].detailRef].text).toContain("BROWSER_SITE_NOT_ALLOWED");
      expect(trace.runs[0].events[1]).not.toHaveProperty("detailRef");
      expect(Object.keys(details)).toHaveLength(2);
      expect(trace.runs[0].history).toEqual([
        expect.objectContaining({
          sequence: 1,
          message: { text: expect.stringContaining("No module named reportlab") },
        }),
      ]);
      expect(trace.runs[0].events[2].payload).toMatchObject({
        text: null,
        unreadable: { code: "PAYLOAD_UNSUPPORTED_ALGORITHM", algorithm: "retired-algorithm" },
      });
      expect(trace.runs[0].messages[0]).toMatchObject({
        internal: true,
        content: { text: "只记作想法：已删旧文件" },
      });
      expect(text).not.toContain(SECRET_PASSWORD);
    } finally {
      await serviceLock.release();
    }
  });

  it("[RUN-TRACE] export-run-trace --real-jobs 只导出那一遍试跑的轮；反向：别的编号什么都不给，和 --since 一起写就拒绝", async () => {
    const source = await prepare("tracejobs", true, true, true);
    const database = await openMigratedDatabase(
      path.join(source.root, "state", "data", "product.sqlite"),
    );
    database
      .prepare(
        `INSERT INTO trials (thread_id, owner_id, agent_id, kind, subject_ref, subject_version, started_at)
        VALUES ('thread-trace', ?, ?, 'real_job', 'round-a', 'job-1', '2026-12-15T09:10:00.000Z')`,
      )
      .run(OWNER, AGENT);
    database.close();
    const ask = async (name: string, ...choice: string[]) => {
      const out = path.join(source.root, name);
      const exported = await run([
        "data",
        "export-run-trace",
        "--live",
        ...choice,
        "--config",
        source.configurationPath,
        "--secret-dir",
        source.secretDirectory,
        "--out",
        out,
        "--operator",
        "run-trace",
      ]);
      return { exported, out };
    };
    const ids = async (out: string) =>
      JSON.parse(await readFile(path.join(out, "run-trace.json"), "utf8")).runs.map(
        ({ id }: { id: string }) => id,
      );
    const wanted = await ask("wanted", "--real-jobs", "round-a");
    expect(wanted.exported.code).toBe(0);
    expect(await ids(wanted.out)).toEqual(["run:inbox:trace", "run:outside-window"]);
    const other = await ask("other", "--real-jobs", "round-b");
    expect(await ids(other.out)).toEqual([]);
    const both = await ask("both", "--real-jobs", "round-a", "--since", "2026-12-15T09:00Z");
    expect(both.exported.code).not.toBe(0);
  });

  it("[RUN-TRACE][reverse] export-run-trace without --live or --since is refused and writes nothing", async () => {
    const source = await prepare("tracewrong", true, false, true);
    const base = [
      "data",
      "export-run-trace",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--operator",
      "run-trace",
    ];
    const withoutLive = await run([
      ...base,
      "--since",
      "2026-12-15T09:00Z",
      "--out",
      path.join(source.root, "a"),
    ]);
    expect(withoutLive.code).not.toBe(0);
    const withoutSince = await run([...base, "--live", "--out", path.join(source.root, "b")]);
    expect(withoutSince.code).not.toBe(0);
    await expect(readdir(path.join(source.root, "a"))).rejects.toThrow();
    await expect(readdir(path.join(source.root, "b"))).rejects.toThrow();
  });

  it("[ADR-0392] export-browser-use --live lists what the owner said, the browser steps taken and the page they ended on, leaving out secrets, other tools and older runs", async () => {
    const source = await prepare("browseruse", true, false, false, true);
    const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
    const base = [
      "data",
      "export-browser-use",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--operator",
      "browser-walk",
    ];
    try {
      const out = path.join(source.root, "browser-use");
      const exported = await run([
        ...base,
        "--live",
        "--since",
        "2026-12-08T00:00:00Z",
        "--out",
        out,
      ]);
      expect(exported.code).toBe(0);
      expect(JSON.parse(exported.lines.at(-1) ?? "{}")).toMatchObject({
        counts: { uses: 1, withheld: 1, unreadable: 0 },
      });
      const text = await readFile(path.join(out, "browser-use.json"), "utf8");
      expect(JSON.parse(text).answeredBy).toBe("opencode-go/now");
      expect(JSON.parse(text).uses).toEqual([
        {
          at: "2026-12-20T09:00:00.000Z",
          said: "打开那个水果网站看看",
          steps: [{ action: "open", url: "https://fruit.example/" }],
          endedAt: "https://www.fruit.example/ja",
        },
      ]);
      expect(text).not.toContain(SECRET_PASSWORD);
    } finally {
      await serviceLock.release();
    }
    const refused = await run([...base, "--live", "--out", path.join(source.root, "a")]);
    expect(refused.code).not.toBe(0);
    await expect(readdir(path.join(source.root, "a"))).rejects.toThrow();
  });

  it("[ADR-0377] export-owed --live ranks what is missing by how many messages asked for it, keeps passwords out, and counts only the wake-ups for new abilities", async () => {
    const source = await prepare("owed", true, false, false, false, true);
    const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
    const base = [
      "data",
      "export-owed",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--operator",
      "owed-things",
    ];
    try {
      const out = path.join(source.root, "owed-export");
      const exported = await run([...base, "--live", "--out", out]);
      expect(exported.code).toBe(0);
      const report = exported.lines.at(-1) ?? "{}";
      expect(JSON.parse(report)).toMatchObject({
        command: "data.export-owed",
        counts: { things: 4, waiting: 3, wakes: 1, unreadable: 0 },
      });
      expect(report).not.toContain("打电话");
      const text = await readFile(path.join(out, "owed-things.json"), "utf8");
      expect(text).not.toContain(SECRET_PASSWORD);
      expect(text).not.toContain("旧说法");
      const owed = JSON.parse(text);
      expect(owed.ranking).toEqual([
        { missing: "打电话", timesRequested: 3 },
        { missing: "自己的邮箱", timesRequested: 1 },
      ]);
      const table = owed.things.find(({ id }: { id: string }) => id === "o-table");
      expect(table).toMatchObject({ what: "订位", progress: "查好了", status: "owed" });
      expect(table.requests).toHaveLength(2);
      expect(table.requests[0].said).toEqual({ text: "那家店只接电话，帮我订位" });
      expect(owed.wakes).toEqual([
        {
          status: "handled",
          outcome: "told",
          reasonCode: "told_owner",
          createdAt: "2026-12-22T01:00:00.000Z",
        },
      ]);
    } finally {
      await serviceLock.release();
    }
    const stopped = path.join(source.root, "owed-stopped");
    expect((await run([...base, "--out", stopped])).code).not.toBe(0);
    await expect(readdir(stopped)).rejects.toThrow();
  });

  it("[ADR-0318] export-memory-changes --live shows what each cascade changed or marked, with the words before and now, and keeps passwords out", async () => {
    const source = await prepare("changes", true, false, false, false, false, true);
    const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
    try {
      const out = path.join(source.root, "changes-export");
      const exported = await run([
        "data",
        "export-memory-changes",
        "--config",
        source.configurationPath,
        "--secret-dir",
        source.secretDirectory,
        "--operator",
        "memory-changes",
        "--live",
        "--out",
        out,
      ]);
      expect(exported.code).toBe(0);
      const report = exported.lines.at(-1) ?? "{}";
      expect(JSON.parse(report)).toMatchObject({
        command: "data.export-memory-changes",
        counts: { batches: 1, items: 0, stale: 1, unsure: 1, memories: 3, unreadable: 0 },
      });
      expect(report).not.toContain("乌龙茶");
      const text = await readFile(path.join(out, "memory-changes.json"), "utf8");
      expect(text).not.toContain(SECRET_PASSWORD);
      const changes = JSON.parse(text);
      expect(changes.batches[0]).toMatchObject({
        id: "cascade:1",
        answer: { text: '{"changes":[]}' },
        requests: [{ memoryId: "memory-moved", before: { text: "Andy 住在大阪" }, trashed: false }],
      });
      expect(
        changes.memories.find(({ memoryId }: { memoryId: string }) => memoryId === "memory-tea"),
      ).toMatchObject({ status: "active", text: { text: "Andy 喜欢喝乌龙茶" } });
    } finally {
      await serviceLock.release();
    }
  });

  describe("[ADR-0440] load-memory-corrections", () => {
    const corrections = {
      id: "first",
      undo: ["cascade:33"],
      reword: [{ memoryId: "memory:chat:abc", revision: 4, text: "主人养了一只叫 Mika 的猫" }],
    };
    const load = async (source: Awaited<ReturnType<typeof prepare>>, content: unknown) =>
      runDataCommand(
        [
          "data",
          "load-memory-corrections",
          "--live",
          "--config",
          source.configurationPath,
          "--secret-dir",
          source.secretDirectory,
          "--operator",
          "memory-corrections",
        ],
        sink().stream,
        () => "2026-12-31T00:00:00.000Z",
        Readable.from([JSON.stringify(content)]),
      );

    it("keeps the list encrypted while the service runs, says only how many, and takes no second list; REVERSE refuses a list that says nothing", async () => {
      const source = await prepare("memory-corrections", false);
      const stateRoot = path.join(source.root, "state");
      const serviceLock = await acquireStateRootLock(stateRoot);
      try {
        for (const wrong of [
          { ...corrections, undo: [], reword: [] },
          { ...corrections, undo: ["有字的编号"] },
          { ...corrections, reword: [{ ...corrections.reword[0], revision: 0 }] },
          { ...corrections, reword: [{ ...corrections.reword[0], text: " " }] },
        ])
          await expect(load(source, wrong)).rejects.toThrow("MEMORY_CORRECTIONS_INVALID");
        const report = await load(source, corrections);
        expect(report).toMatchObject({ counts: { undo: 1, reword: 1 } });
        expect(JSON.stringify(report)).not.toContain("Mika");
        const stored = await readFile(
          path.join(stateRoot, "evals", "memory-corrections.sealed.json"),
          "utf8",
        );
        expect(stored).not.toContain("Mika");
        expect(
          await readMemoryCorrections({
            scope: { ownerId: createOwnerId(OWNER), agentId: createAgentId(AGENT) },
            stateRoot,
            protector: new EnvelopePayloadProtector({
              keys: new RestrictedSecretFileSource(source.secretDirectory),
              activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
            }),
          }),
        ).toEqual(corrections);
        await expect(load(source, corrections)).rejects.toThrow("MEMORY_CORRECTIONS_WAITING");
      } finally {
        await serviceLock.release();
      }
    });
  });

  describe("[ADR-0400] load-real-jobs", () => {
    const list = {
      id: "round-1",
      title: "真事重跑",
      limitMicros: 4_000_000,
      jobs: [
        {
          id: "job-01",
          title: "查天气",
          said: "东京明天要带伞吗",
          needs: ["说了要不要带伞"],
          stopAt: "回一段话就行",
        },
      ],
    };
    const load = async (
      source: Awaited<ReturnType<typeof prepare>>,
      content: unknown,
      flags: readonly string[] = ["--live"],
    ) =>
      runDataCommand(
        [
          "data",
          "load-real-jobs",
          ...flags,
          "--config",
          source.configurationPath,
          "--secret-dir",
          source.secretDirectory,
          "--operator",
          "real-jobs",
        ],
        sink().stream,
        () => "2026-12-26T00:00:00.000Z",
        Readable.from([JSON.stringify(content)]),
      );
    const kept = (source: Awaited<ReturnType<typeof prepare>>) =>
      path.join(source.root, "state", "evals", "real-jobs.sealed.json");

    it("keeps the list encrypted while the service runs, says only how many jobs it has, and takes no second list", async () => {
      const source = await prepare("real-jobs", false);
      const serviceLock = await acquireStateRootLock(path.join(source.root, "state"));
      try {
        const report = await load(source, list);
        expect(report).toMatchObject({ counts: { jobs: 1, limitMicros: 4_000_000 } });
        expect(JSON.stringify(report)).not.toContain("天气");
        const stored = await readFile(kept(source), "utf8");
        for (const words of ["天气", "带伞"]) {
          expect(stored).not.toContain(words);
          expect(stored).not.toContain(Buffer.from(words).toString("base64").slice(0, 6));
        }
        const opened = await readRealJobs({
          scope: { ownerId: createOwnerId(OWNER), agentId: createAgentId(AGENT) },
          stateRoot: path.join(source.root, "state"),
          protector: new EnvelopePayloadProtector({
            keys: new RestrictedSecretFileSource(source.secretDirectory),
            activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
          }),
        });
        expect(opened).toEqual(list);
        await expect(load(source, { ...list, id: "round-2" })).rejects.toThrow("REAL_JOBS_WAITING");
        expect(await readFile(kept(source), "utf8")).toBe(stored);
      } finally {
        await serviceLock.release();
      }
    });

    it.each([
      ["no jobs", { ...list, jobs: [] }],
      ["the same job twice", { ...list, jobs: [...list.jobs, ...list.jobs] }],
      ["a job without what it needs", { ...list, jobs: [{ ...list.jobs[0], needs: [] }] }],
      ["no spending limit", { ...list, limitMicros: 0 }],
      [
        "a job id that could carry words into the log",
        { ...list, jobs: [{ ...list.jobs[0], id: "查天气" }] },
      ],
    ])("REVERSE: refuses a list with %s and keeps nothing", async (_, content) => {
      const source = await prepare("real-jobs-refused", false);
      await expect(load(source, content)).rejects.toThrow("REAL_JOBS_INVALID");
      await expect(readFile(kept(source))).rejects.toThrow();
    });

    it("REVERSE: refuses to run without --live", async () => {
      const source = await prepare("real-jobs-stopped", false);
      await expect(load(source, list, [])).rejects.toThrow("ADMIN_DATA_ARGUMENT_INVALID");
      await expect(readFile(kept(source))).rejects.toThrow();
    });
  });

  it("[EVAL-CHATS][reverse] --live is refused for anything but export-chats", async () => {
    const source = await prepare("livewrong", true);
    const refused = await run([
      "data",
      "export",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      path.join(source.root, "export"),
      "--live",
      "--operator",
      "eval",
    ]);
    expect(refused.code).not.toBe(0);
    await expect(readdir(path.join(source.root, "export"))).rejects.toThrow();
  });

  it("[多人7][reverse] export-chats on a database without chats gives an empty export and needs no passphrase", async () => {
    const source = await prepare("nochats", true);
    const out = path.join(source.root, "chats-export");
    const exported = await run([
      "data",
      "export-chats",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--operator",
      "andy",
    ]);
    expect(exported.code).toBe(0);
    expect(JSON.parse(exported.lines.at(-1) ?? "{}").counts).toMatchObject({
      threads: 0,
      messages: 0,
    });
  });

  it("[多人7][reverse] inspect reports a broken manifest with the manifest error code, not a raw exception", async () => {
    const source = await prepare("badmanifest", true, true);
    const out = path.join(source.root, "chats-export");
    await run([
      "data",
      "export-chats",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--allow-unsealed",
      "--operator",
      "andy",
    ]);
    await writeFile(path.join(out, "manifest.json"), "{not json", { mode: 0o600 });
    const errors = sink();
    const code = await runAdminCli(
      ["data", "inspect", "--from", out],
      sink().stream,
      errors.stream,
    );
    expect(code).not.toBe(0);
    expect(errors.value()).toContain("DATA_IMPORT_MANIFEST_INVALID");
  });

  it("[多人7][reverse] inspect refuses a manifest that is a symbolic link before reading it", async () => {
    const source = await prepare("linkmanifest", true, true);
    const out = path.join(source.root, "chats-export");
    await run([
      "data",
      "export-chats",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--allow-unsealed",
      "--operator",
      "andy",
    ]);
    await unlink(path.join(out, "manifest.json"));
    await symlink("/dev/zero", path.join(out, "manifest.json"));
    const errors = sink();
    const code = await runAdminCli(
      ["data", "inspect", "--from", out],
      sink().stream,
      errors.stream,
    );
    expect(code).not.toBe(0);
    expect(errors.value()).toContain("DATA_IMPORT_PATH_UNSAFE");
  });

  it("[多人7] inspect accepts a chat export with more than 4096 files", async () => {
    const source = await prepare("manyfiles", true);
    const side: Side = await (async () => {
      const database = openQualifiedDatabase(
        path.join(source.root, "state", "data", "product.sqlite"),
      );
      return {
        database,
        ownerId: createOwnerId(OWNER),
        agentId: createAgentId(AGENT),
        protector: new EnvelopePayloadProtector({
          keys: new RestrictedSecretFileSource(source.secretDirectory),
          activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
        }),
        migrationSequence: LATEST_MIGRATION_SEQUENCE,
        directory: source.root,
      };
    })();
    side.database.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 4100; index += 1)
      await seedThread(side, `thread-many-${index}`, {
        created: `2026-11-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
        messages: [{ text: `消息 ${index}` }],
      });
    side.database.exec("COMMIT");
    side.database.close();
    const out = path.join(source.root, "chats-export");
    const exported = await run([
      "data",
      "export-chats",
      "--config",
      source.configurationPath,
      "--secret-dir",
      source.secretDirectory,
      "--out",
      out,
      "--operator",
      "andy",
    ]);
    expect(exported.code).toBe(0);
    const inspected = await run(["data", "inspect", "--from", out]);
    expect(inspected.code).toBe(0);
    expect(JSON.parse(inspected.lines.at(-1) ?? "{}").counts.threads).toBe(4100);
  }, 60_000);
});
