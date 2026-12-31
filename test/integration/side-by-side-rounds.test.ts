import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ContextFormationService,
  ContextProjectionService,
  ownerMessagesPrompt,
  RuntimeHistoryService,
  type RuntimeProjection,
  SessionTraceRecorder,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createSessionId,
  type ProductAuthorityFence,
  type RunId,
  type ThreadId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock } from "@himawari-agent/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomFrom } from "../fixtures/random-from.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const ownerId = createOwnerId("owner-side-by-side");
const agentId = createAgentId("agent-side-by-side");
const deploymentId = createDeploymentId("deployment-side-by-side");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-side-by-side"), fencingToken: 1 };
const scope = { ownerId, agentId };
const OWNER_WAIT_MS = 3_000;
const EVENT_WAIT_MS = 60_000;
const ORDERS_PER_GROUP = 40;

type History = RuntimeHistoryService;
type Reference = NonNullable<RuntimeProjection["nativeHistory"]>["reference"];

interface Round {
  readonly name: string;
  readonly runId: RunId;
  readonly turnId: string;
  readonly fromOwner: boolean;
  status: "accepted" | "running" | "awaiting_approval" | "completed" | "failed";
  aside: boolean;
  startedOnTheSide: boolean;
  askedAt: number;
  answeredAfter: number | null;
  sent: string[] | null;
  messages: unknown[];
  base: Reference | undefined;
  covered: readonly RunId[];
  projection: RuntimeProjection | null;
}

function textOf(message: unknown): string {
  const { content } = message as { readonly content: string | readonly { text: string }[] };
  return typeof content === "string" ? content : (content[0]?.text ?? "");
}

describe("[ADR-0395] an old job and new questions side by side in one conversation", () => {
  useSqliteContractExecution("direct");
  const clock = new ManualClock("2026-12-23T06:58:00.000Z");
  let stateRoot: string;
  let control: ReturnType<typeof openQualifiedDatabase>;
  let repository: SqliteProductStateRepository;
  let conversations = 0;

  beforeEach(async () => {
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-side-by-side-"));
    await mkdir(path.join(stateRoot, "data"));
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(databasePath);
    control = openQualifiedDatabase(databasePath);
    control.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    control
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    control
      .prepare(`INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`)
      .run(deploymentId, ownerId, agentId);
    control
      .prepare(`INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder-side-by-side', 1, 1, ?, '2027-12-24T00:00:00.000Z')`)
      .run(lease.leaseId, ownerId, agentId, deploymentId, clock.now());
    repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
  });

  afterEach(async () => {
    control.close();
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  });

  async function conversation() {
    conversations += 1;
    const label = `c${conversations}`;
    const adapters = createReferenceAdapterSet({ clock, scope });
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({ "side-key@v1": new Uint8Array(32).fill(5) }),
      activeKey: { keyRef: "side-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const artifacts = repository.runPayloadArtifactPort(ownerId, agentId, {
      product: authority,
      lease,
    });
    const threads = repository.threadRepository();
    const dispatch = repository.runDispatch(ownerId, agentId, authority, lease, "side-by-side");
    let nextId = 0;
    const ids = {
      next: (kind?: string) => `${label}:${kind ?? "id"}:${++nextId}`,
    } as typeof adapters.ids;
    const put = async (ref: string, text: string) => {
      await payloads.put(
        await protector.protect({
          ownerId,
          agentId,
          ref,
          dataClassification: "private",
          contentType: "text/plain",
          createdAt: clock.now(),
          plaintext: new TextEncoder().encode(text),
        }),
      );
      return ref as never;
    };
    const system = await put(`${label}:system`, "SYSTEM");
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
    });
    const created = await commands.create({
      ...scope,
      idempotencyKey: `${label}:create`,
      resultRef: system,
    });
    const threadId: ThreadId = created.thread.id;
    const formation = new ContextFormationService({
      memory: adapters.memory,
      trace: new SessionTraceRecorder({
        trace: adapters.trace,
        artifacts: adapters.runPayloadArtifacts,
        protector: adapters.payloadProtector,
        audit: adapters.audit,
        clock,
        ids: adapters.ids,
      }),
      artifacts,
      payloads,
      protector,
      clock,
      ids,
      threads,
    });
    const newHistory = (): History =>
      new RuntimeHistoryService({ ...scope, clock, ids, protector, artifacts, payloads });
    let history = newHistory();
    const rounds: Round[] = [];

    const sql = (statement: string, ...values: unknown[]) => {
      control.prepare(statement).run(...values);
    };
    const setStatus = (round: Round, status: Round["status"]) => {
      sql(
        "UPDATE runs SET status = ?, updated_at = ? WHERE id = ?",
        status,
        clock.now(),
        round.runId,
      );
      round.status = status;
    };
    const revision = async () => (await threads.read(ownerId, agentId, threadId))?.revision ?? 0;

    const ask = async (from: { readonly event: boolean } = { event: false }) => {
      const name = `${from.event ? "E" : "Q"}${rounds.length + 1}`;
      clock.advance(1_000);
      const admitted = await commands.admitOwnerMessage({
        ...scope,
        threadId,
        expectedThreadRevision: await revision(),
        sessionId: createSessionId(`${label}:session`),
        idempotencyKey: `${label}:${name}`,
        contentRef: await put(`${label}:${name}`, name),
        sourceProofRef: `proof:${label}:${name}`,
        dataClassification: "private",
        resultRef: system,
        ...(from.event ? { triggerSource: "external_event", internal: true } : {}),
      });
      if (!admitted.message.runId || !admitted.message.turnId) throw new Error("no run");
      const round: Round = {
        name,
        runId: admitted.message.runId,
        turnId: admitted.message.turnId,
        fromOwner: !from.event,
        status: "accepted",
        aside: false,
        startedOnTheSide: false,
        askedAt: admitted.message.sequence,
        answeredAfter: null,
        sent: null,
        messages: [],
        base: undefined,
        covered: [],
        projection: null,
      };
      for (const earlier of rounds)
        if (earlier.status === "awaiting_approval") earlier.aside = true;
      rounds.push(round);
      return round;
    };

    const save = async (round: Round, message?: unknown) => {
      if (message) round.messages.push(message);
      await new ContextProjectionService({
        ...scope,
        threads,
        checkpoints: { read: async () => undefined },
        payloads,
        artifacts,
        protector,
        clock,
        ids,
        history,
      }).captureHistory({
        runId: round.runId,
        dataClassification: "private",
        coveredRunIds: round.covered,
        messages: round.messages,
        ...(round.base ? { base: round.base } : {}),
      });
    };

    const loseConversationOf = (round: Round) => {
      const { changes } = control
        .prepare(
          `DELETE FROM conversation_items WHERE (segment_id, position) IN
            (SELECT segment_id, length FROM conversation_heads WHERE run_id = ?)`,
        )
        .run(round.runId);
      if (changes !== 1) throw new Error("conversation not lost");
    };

    const begin = async (round: Round) => {
      const trigger = {
        id: `trigger:${round.runId}`,
        sourceType: round.fromOwner ? ("user_message" as const) : ("external_event" as const),
        payloadRef: `${label}:${round.name}` as never,
        occurredAt: clock.now(),
      };
      const sessionId = createSessionId(`${label}:session`);
      const formed = await formation.form({
        ...scope,
        sessionId,
        threadId,
        runId: round.runId,
        trigger,
        threadMessages: [],
        sourceWatermark: null,
        policyVersion: "side-by-side-v1",
        policies: [],
        memoryQueryRef: trigger.payloadRef,
        memoryQueryTerms: [],
        memoryLimit: 1,
        capabilities: [],
        correlationId: `correlation:${round.runId}`,
        causationId: `cause:${round.runId}`,
        parentEventId: null,
        actorId: "run-coordinator",
        dataClassification: "private",
      });
      const projection = await new ContextProjectionService({
        ...scope,
        threads,
        checkpoints: {
          read: async () => ({
            runId: round.runId,
            revision: 1,
            checkpoint: {
              phase: "context_formed" as const,
              contextRef: formed.contextEnvelopeRef,
              workerResults: {},
              runtimeEventCount: 0,
              lastTraceEventId: null,
              terminalStatus: null,
              output: null,
              diagnosticCode: null,
            },
          }),
        },
        payloads,
        artifacts,
        protector,
        clock,
        ids,
      }).resolveProjection({
        ...scope,
        runId: round.runId,
        sessionId,
        threadId,
        systemInstructionRef: system,
        contextEnvelopeRef: formed.contextEnvelopeRef,
        dataClassification: "private",
      });
      round.messages = [
        ...(projection.nativeHistory?.messages ?? []),
        ...projection.history.map(({ role, content }) => ({ role, content })),
        { role: "user", content: projection.prompt.content },
      ];
      round.sent = round.messages.map(textOf);
      round.base = projection.nativeHistory?.reference;
      round.covered = projection.coveredRunIds ?? [];
      round.projection = projection;
      round.startedOnTheSide = round.aside;
      setStatus(round, "running");
      await save(round);
    };

    const startable = async () => {
      if (!rounds.some(({ status }) => status === "accepted")) return [];
      const [own, queued] = await Promise.all(
        [false, true].map((needsRoom) =>
          dispatch.listClaimable({ now: clock.now(), limit: 50, needsRoom }),
        ),
      );
      const claimable = new Set([...(own ?? []), ...(queued ?? [])].map(({ runId }) => runId));
      return rounds.filter(({ runId, status }) => status === "accepted" && claimable.has(runId));
    };
    const startAll = async () => {
      for (;;) {
        const ready = await startable();
        if (ready.length === 0) return;
        for (const round of ready) await begin(round);
      }
    };
    const waitFor = async (milliseconds: number) => {
      clock.advance(milliseconds);
      const { setAside } = await threads.makeWay({
        ...scope,
        mainThreadId: threadId,
        now: clock.now(),
        ownerWaitMs: OWNER_WAIT_MS,
        reminderWaitMs: OWNER_WAIT_MS,
        eventWaitMs: EVENT_WAIT_MS,
        reminderKinds: [],
        eventsHeldBack: false,
      });
      for (const round of rounds) if (setAside.includes(round.runId)) round.aside = true;
      return setAside;
    };

    const join = async (round: Round, head: Round) => {
      const { folded } = await threads.foldOwnerRuns({
        ...scope,
        runId: head.runId,
        folded: [round.runId],
        limit: 10,
        now: clock.now(),
        whileRunning: true,
      });
      const [message] = folded;
      if (!message) throw new Error("not joined");
      round.status = "completed";
      await save(head, {
        role: "custom",
        content: ownerMessagesPrompt([{ id: message.messageId, text: round.name }]),
      });
    };

    let steps = 0;
    const step = async (round: Round) => {
      steps += 1;
      const text = `${round.name}-step-${steps}${round.aside ? "-aside" : ""}`;
      await save(round, { role: "toolResult", content: [{ type: "text", text }] });
      return text;
    };
    const finish = async (round: Round) => {
      const answer = `A${round.name}`;
      await save(round, { role: "assistant", content: [{ type: "text", text: answer }] });
      const current = await threads.read(ownerId, agentId, threadId);
      if (!current) throw new Error("no thread");
      const committed = await commands.commitAssistantMessage({
        ...scope,
        threadId,
        expectedThreadRevision: current.revision,
        turnId: round.turnId as never,
        runId: round.runId,
        idempotencyKey: `${label}:${answer}` as never,
        contentRef: await put(`${label}:${answer}`, answer),
        dataClassification: "private",
        resultRef: system,
      } as never);
      round.answeredAfter = committed.message.sequence;
      setStatus(round, "completed");
    };
    const sayWithoutARound = async (role: "owner" | "agent", text: string) => {
      const contentRef = await put(`${label}:no-round:${role}`, text);
      sql(
        `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
            content_ref, classification, committed_at, turn_id, run_id, message_status, internal)
          SELECT ?, owner_id, agent_id, id, 1, message_watermark + 1, ?, ?, 'private', ?,
            NULL, NULL, 'committed', 0 FROM threads WHERE id = ?`,
        contentRef,
        role,
        contentRef,
        clock.now(),
        threadId,
      );
      sql("UPDATE threads SET message_watermark = message_watermark + 1 WHERE id = ?", threadId);
    };
    return {
      rounds,
      ask,
      sayWithoutARound,
      begin,
      startable,
      startAll,
      waitFor,
      join,
      loseConversationOf,
      step,
      finish,
      setStatus,
      restart: () => {
        history = newHistory();
      },
    };
  }

  type Conversation = Awaited<ReturnType<typeof conversation>>;

  function checkSent({ rounds }: Conversation, round: Round) {
    const sent = round.sent ?? [];
    const earlier = rounds.filter(
      (other) => other.sent && !other.startedOnTheSide && other.askedAt < round.askedAt,
    );
    const previous = earlier.at(-1);
    if (previous?.sent) expect(sent.slice(0, previous.sent.length)).toEqual(previous.sent);
    for (const other of rounds) {
      const asked = sent.filter((text) => text === other.name).length;
      const heard = other === round || other.fromOwner || !other.startedOnTheSide;
      expect([other.name, asked]).toEqual([
        other.name,
        heard && other.sent && other.askedAt <= round.askedAt ? 1 : 0,
      ]);
      if (other === round || other.answeredAfter === null) continue;
      const answer = `A${other.name}`;
      const told = sent.filter(
        (text) => text === answer || text.endsWith(`\n${answer}</background_result>`),
      ).length;
      const inTime = other.answeredAfter < round.askedAt;
      expect([answer, told]).toEqual([
        answer,
        inTime || (!other.aside && other.askedAt < round.askedAt) ? 1 : 0,
      ]);
    }
    const inBackground =
      round.projection?.contextBlocks.find(({ ref }) => ref === "background-jobs")?.content ?? "";
    for (const other of rounds)
      if (
        other.fromOwner &&
        other.aside &&
        other.askedAt < round.askedAt &&
        other.status !== "failed"
      )
        expect([other.name, inBackground.includes(`：${other.name}`)]).toEqual([
          other.name,
          other.answeredAfter === null || other.answeredAfter > round.askedAt,
        ]);
    expect(sent.filter((text) => text.endsWith("-aside"))).toEqual([]);
  }

  it("[I-261223-ow8q] keeps the real order of 2026-12-23: waits for a yes, answers one question, gets the yes, and starts the next question at once", async () => {
    const chat = await conversation();
    const job = await chat.ask();
    await chat.startAll();
    await chat.step(job);
    chat.setStatus(job, "awaiting_approval");

    const yen = await chat.ask();
    await chat.startAll();
    expect(yen.status).toBe("running");
    await chat.finish(yen);

    chat.setStatus(job, "running");
    await chat.step(job);
    const mail = await chat.ask();
    expect((await chat.startable()).map(({ name }) => name)).toEqual([mail.name]);
    await chat.startAll();
    expect(job.status).toBe("running");
    checkSent(chat, mail);
    expect(mail.projection?.contextBlocks.at(-1)?.content).toContain(
      `还在做（编号 ${job.runId}）：${job.name}`,
    );
    await chat.finish(mail);
    await chat.step(job);
    await chat.finish(job);

    const next = await chat.ask();
    await chat.startAll();
    checkSent(chat, next);
    expect(next.sent?.at(-2)).toContain(`用户当时说：${job.name}`);
    expect(next.sent?.at(-2)).toContain(`A${job.name}`);
    expect(next.projection?.contextBlocks.some(({ ref }) => ref === "background-jobs")).toBe(false);
  });

  it("[ADR-0405] still sends words added during a round once, when that round's conversation cannot be read", async () => {
    const chat = await conversation();
    const first = await chat.ask();
    await chat.startAll();
    await chat.finish(first);
    const job = await chat.ask();
    await chat.startAll();
    const added = await chat.ask();
    await chat.join(added, job);
    await chat.finish(job);
    chat.loseConversationOf(job);
    for (let later = 0; later < 2; later += 1) {
      const next = await chat.ask();
      await chat.startAll();
      expect(next.projection?.historyRecovery?.roundsBack).toBe(later === 0 ? 1 : undefined);
      for (const said of [first, job, added])
        expect([
          said.name,
          (next.sent ?? []).filter(
            (text) => text === said.name || text.includes(`\n${said.name}\n</owner-message>`),
          ).length,
        ]).toEqual([said.name, 1]);
      await chat.finish(next);
    }
  });

  it("[I-261224-jfai] sends words that belong to no round once, also when a later conversation cannot be read", async () => {
    const chat = await conversation();
    const answered = async () => {
      const round = await chat.ask();
      await chat.startAll();
      await chat.finish(round);
      return round;
    };
    await answered();
    await chat.sayWithoutARound("owner", "先聊两句");
    await chat.sayWithoutARound("agent", "好呀");
    const timesSent = (round: Round) =>
      ["先聊两句", "好呀"].map(
        (words) => (round.sent ?? []).filter((text) => text === words).length,
      );
    expect(timesSent(await answered())).toEqual([1, 1]);
    expect(timesSent(await answered())).toEqual([1, 1]);
    const lost = await answered();
    expect(timesSent(lost)).toEqual([1, 1]);
    chat.loseConversationOf(lost);
    const recovered = await answered();
    expect(recovered.projection?.historyRecovery?.roundsBack).toBe(1);
    expect(timesSent(recovered)).toEqual([1, 1]);
    checkSent(chat, recovered);
  });

  it.each([
    ["answers it and ends", false],
    ["is set aside for the next question and ends later", true],
  ])(
    "[I-261224-jfai] sends words added during a round once, when that round %s",
    async (_, aside) => {
      const chat = await conversation();
      const timesSaid = (round: Round, words: Round) =>
        (round.sent ?? []).filter(
          (text) => text === words.name || text.includes(`\n${words.name}\n</owner-message>`),
        ).length;
      const job = await chat.ask();
      await chat.startAll();
      await chat.step(job);
      const added = await chat.ask();
      await chat.join(added, job);
      await chat.step(job);
      if (aside) {
        const between = await chat.ask();
        expect(await chat.waitFor(OWNER_WAIT_MS)).toEqual([job.runId]);
        await chat.startAll();
        expect(between.status).toBe("running");
        expect(timesSaid(between, added)).toBe(1);
        await chat.finish(between);
        await chat.step(job);
      }
      await chat.finish(job);
      for (let later = 0; later < 2; later += 1) {
        const next = await chat.ask();
        await chat.startAll();
        expect(next.status).toBe("running");
        expect(timesSaid(next, job)).toBe(1);
        expect(timesSaid(next, added)).toBe(1);
        await chat.finish(next);
      }
    },
  );

  it("starts a new question at most 3 seconds after a job in one long step, and an outside event only after a minute", async () => {
    const chat = await conversation();
    const job = await chat.ask();
    await chat.startAll();
    await chat.step(job);
    const event = await chat.ask({ event: true });
    expect(await chat.waitFor(OWNER_WAIT_MS)).toEqual([]);
    expect(await chat.startable()).toEqual([]);
    expect(await chat.waitFor(EVENT_WAIT_MS - OWNER_WAIT_MS)).toEqual([job.runId]);
    await chat.startAll();
    expect(event.status).toBe("running");
    const question = await chat.ask();
    expect(await chat.waitFor(OWNER_WAIT_MS - 1)).toEqual([]);
    expect(await chat.waitFor(1)).toEqual([event.runId]);
    await chat.startAll();
    expect(question.status).toBe("running");
    checkSent(chat, question);
  });

  it.each([0, 1, 2, 3, 4])(
    "in random orders, only ever adds to the end of the conversation, tells every result once and never leaves the newest question waiting (group %i)",
    async (group) => {
      for (let index = 0; index < ORDERS_PER_GROUP; index += 1) {
        const seed = group * ORDERS_PER_GROUP + index + 1;
        const random = randomFrom(seed);
        const pick = <T>(items: readonly T[]): T | undefined =>
          items[Math.floor(random() * items.length)];
        const chat = await conversation();
        const checked = new Set<Round>();
        const log: string[] = [];
        const checkNew = () => {
          for (const round of chat.rounds)
            if (round.sent && !checked.has(round)) {
              checked.add(round);
              checkSent(chat, round);
            }
        };
        try {
          await chat.ask();
          await chat.startAll();
          for (let turn = 0; turn < 14; turn += 1) {
            const running = chat.rounds.filter(({ status }) => status === "running");
            const waiting = chat.rounds.filter(({ status }) => status === "awaiting_approval");
            const roll = random();
            if (roll < 0.25 && chat.rounds.length < 7) {
              const event = random() < 0.25;
              const round = await chat.ask({ event });
              log.push(`ask ${round.name}`);
              if (random() < 0.7) {
                await chat.waitFor(event ? EVENT_WAIT_MS : OWNER_WAIT_MS);
                await chat.startAll();
                log.push("waited");
                expect(round.status).toBe("running");
              }
            } else if (roll < 0.5) {
              const round = pick(running);
              if (round) log.push(await chat.step(round));
            } else if (roll < 0.62) {
              const round = pick(running);
              if (round) chat.setStatus(round, "awaiting_approval");
              log.push(`wait ${round?.name}`);
            } else if (roll < 0.74) {
              const round = pick(waiting);
              if (round) chat.setStatus(round, "running");
              log.push(`yes ${round?.name}`);
            } else if (roll < 0.92) {
              const round = pick(running);
              if (round) await chat.finish(round);
              log.push(`finish ${round?.name}`);
            } else if (roll < 0.96) {
              const round = pick(running);
              if (round) chat.setStatus(round, "failed");
              log.push(`fail ${round?.name}`);
            } else {
              chat.restart();
              log.push("restart");
            }
            await chat.startAll();
            checkNew();
          }
          for (const round of chat.rounds)
            if (round.status === "running" || round.status === "awaiting_approval")
              await chat.finish(round);
          await chat.startAll();
          for (const round of chat.rounds) if (round.status === "running") await chat.finish(round);
          await chat.ask();
          await chat.startAll();
          checkNew();
        } catch (error) {
          throw new Error(`seed ${seed}: ${log.join(" · ")}`, { cause: error });
        }
      }
    },
  );
});
