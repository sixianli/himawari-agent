import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ThreadCommandService } from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createSessionId,
  type RunId,
  type TurnId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerPlacing } from "../../apps/agent-service/src/production-answer-places.ts";
import { randomFrom } from "../fixtures/random-from.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const ownerId = createOwnerId("owner-places");
const agentId = createAgentId("agent-places");
const scope = { ownerId, agentId };
const deploymentId = createDeploymentId("deployment-places");
const authority = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-places"), fencingToken: 1 };
const START = "2026-12-29T23:21:00.000Z";
const NEVER = "2027-12-30T00:00:00.000Z";
const ORDERS = 150;

interface Round {
  readonly runId: RunId;
  readonly turnId: TurnId;
  readonly messageId: string;
  readonly askedAt: number;
  lastWords: number;
  writing: boolean | null;
  over: boolean;
}

describe("[ADR-0430] an answer stays under its own question unless a later one was answered first", () => {
  useSqliteContractExecution("direct");
  let clock: ManualClock;
  let stateRoot: string;
  let control: ReturnType<typeof openQualifiedDatabase>;
  let repository: SqliteProductStateRepository;
  let chats = 0;

  beforeEach(async () => {
    clock = new ManualClock(START);
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-answer-places-"));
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
          acquired_at, expires_at) VALUES (?, ?, ?, ?, 'holder-places', 1, 1, ?, ?)`)
      .run(lease.leaseId, ownerId, agentId, deploymentId, START, NEVER);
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

  async function chat() {
    chats += 1;
    const label = `chat-${chats}`;
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({ "places-key@v1": new Uint8Array(32).fill(3) }),
      activeKey: { keyRef: "places-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const threads = repository.threadRepository();
    const words = `${label}:words`;
    await repository.payloadStore(ownerId, agentId).put(
      await protector.protect({
        ...scope,
        ref: words,
        contentType: "text/plain",
        dataClassification: "private",
        createdAt: clock.now(),
        plaintext: new TextEncoder().encode("words"),
      }),
    );
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
    });
    const { thread } = await commands.create({
      ...scope,
      idempotencyKey: `${label}:create`,
      resultRef: words as never,
    });
    let keys = 0;
    const revision = async () => (await threads.read(ownerId, agentId, thread.id))?.revision ?? 0;
    const ask = async (): Promise<Round> => {
      keys += 1;
      clock.advance(1_000);
      const { message } = await commands.admitOwnerMessage({
        ...scope,
        threadId: thread.id,
        expectedThreadRevision: await revision(),
        sessionId: createSessionId(`${label}:session`),
        idempotencyKey: `${label}:ask:${keys}`,
        contentRef: words,
        sourceProofRef: `proof:${label}:${keys}`,
        dataClassification: "private",
        resultRef: words as never,
      });
      return {
        runId: message.runId as RunId,
        turnId: message.turnId as TurnId,
        messageId: message.id,
        askedAt: message.sequence,
        lastWords: message.sequence,
        writing: null,
        over: false,
      };
    };
    const setStatus = (round: Round, status: string) =>
      control.prepare("UPDATE runs SET status = ? WHERE id = ?").run(status, round.runId);
    const failures: unknown[] = [];
    const placing = answerPlacing({
      ...scope,
      threads,
      onFailure: (error) => failures.push(error),
    });
    const startWriting = async (round: Round, kind: "text" | "toolCall" = "text") => {
      clock.advance(1_000);
      setStatus(round, "running");
      await placing({
        type: "runtime.message",
        role: "assistant",
        runId: round.runId,
        occurredAt: clock.now(),
        progress: { outputBoundary: { kind, contentIndex: 0 } },
      } as never);
    };
    const commit = async (round: Round) => {
      clock.advance(1_000);
      setStatus(round, "running");
      const { message } = await commands.commitAssistantMessage({
        ...scope,
        threadId: thread.id,
        expectedThreadRevision: await revision(),
        turnId: round.turnId,
        runId: round.runId,
        idempotencyKey: `${label}:answer:${round.runId}`,
        contentRef: words,
        dataClassification: "private",
        resultRef: words,
      } as never);
      return message;
    };
    const join = async (words: Round, job: Round) => {
      await threads.decideOwnerWords({
        ...scope,
        messageId: words.messageId as never,
        jobRunId: job.runId,
        meant: "this_job",
        saidAt: clock.now(),
        now: clock.now(),
      });
      await threads.markOwnerWords({
        ...scope,
        messageIds: [words.messageId as never],
        now: clock.now(),
        as: "heard",
      });
      setStatus(words, "cancelled");
    };
    const fold = (words: Round, head: Round) =>
      threads.foldOwnerRuns({
        ...scope,
        runId: head.runId,
        folded: [words.runId],
        limit: 10,
        now: clock.now(),
      });
    const factsOf = async (round: Round) =>
      (await threads.readRoundFacts({ ...scope, runIds: [round.runId] }))[0];
    const read = (messageId: string) =>
      control
        .prepare("SELECT below FROM answer_places WHERE message_id = ?")
        .pluck()
        .get(messageId) as number | undefined;
    return {
      ask,
      startWriting,
      commit,
      join,
      fold,
      factsOf,
      read,
      failures,
      setStatus,
    };
  }

  it("keeps both answers of 2026-12-30 08:21 under their questions, though the second question came before either was written", async () => {
    const f = await chat();
    const where = await f.ask();
    const recovered = await f.ask();
    await f.startWriting(where);
    expect((await f.factsOf(where))?.answer).toMatchObject({ below: false });
    const first = await f.commit(where);
    await f.startWriting(recovered);
    const second = await f.commit(recovered);
    expect([first.answersBelow, second.answersBelow]).toEqual([false, false]);
    expect((await f.factsOf(where))?.answer).toBeNull();
    expect(f.failures).toEqual([]);
  });

  it("does not move an answer that had begun when a later one is finished first", async () => {
    const f = await chat();
    const slow = await f.ask();
    await f.startWriting(slow);
    const quick = await f.ask();
    await f.startWriting(quick);
    await f.commit(quick);
    expect((await f.factsOf(slow))?.answer).toMatchObject({ below: false });
    expect((await f.commit(slow)).answersBelow).toBe(false);
  });

  it("puts the result of a long job below once a later question was answered, whatever it said when it set out", async () => {
    const f = await chat();
    const job = await f.ask();
    await f.startWriting(job);
    await f.startWriting(job, "toolCall");
    const quick = await f.ask();
    await f.commit(quick);
    await f.startWriting(job);
    expect((await f.factsOf(job))?.answer).toMatchObject({ below: true });
    expect((await f.commit(job)).answersBelow).toBe(true);
  });

  it("counts words that joined a job, and words folded into it, as part of its question", async () => {
    const f = await chat();
    const job = await f.ask();
    const change = await f.ask();
    await f.join(change, job);
    expect((await f.commit(job)).answersBelow).toBe(false);

    const g = await chat();
    const head = await g.ask();
    const rest = await g.ask();
    await g.fold(rest, head);
    expect((await g.factsOf(rest))?.foldedInto).toBe(head.messageId);
    expect((await g.commit(head)).answersBelow).toBe(false);
  });

  it("REVERSE: a failed question in the middle, not answered, sends nothing below", async () => {
    const f = await chat();
    const first = await f.ask();
    const middle = await f.ask();
    const last = await f.ask();
    f.setStatus(middle, "failed");
    expect((await f.commit(first)).answersBelow).toBe(false);
    expect((await f.commit(last)).answersBelow).toBe(false);
  });

  it("holds in any order of asking, joining, setting out, writing and finishing", async () => {
    const random = randomFrom(20261230);
    const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)];
    let below = 0;
    let stayed = 0;
    const deadline = Date.now() + 40_000;
    for (let order = 0; order < ORDERS && Date.now() < deadline; order += 1) {
      const f = await chat();
      const rounds: Round[] = [await f.ask()];
      const answered: Round[] = [];
      const placed = new Map<string, number>();
      const goesBelow = (round: Round) =>
        answered.some((other) => other !== round && other.askedAt > round.lastWords);
      for (let step = 0; step < 14; step += 1) {
        const open = rounds.filter(({ over }) => !over);
        const round = pick(open);
        const roll = random();
        if (!round || roll < 0.3) {
          const words = await f.ask();
          const job = pick(open);
          if (job && random() < 0.3) {
            await f.join(words, job);
            words.over = true;
            job.lastWords = Math.max(job.lastWords, words.askedAt);
          }
          rounds.push(words);
        } else if (roll < 0.6) {
          round.writing = goesBelow(round);
          await f.startWriting(round);
        } else {
          const expected = round.writing ?? goesBelow(round);
          const message = await f.commit(round);
          round.over = true;
          answered.push(round);
          expect(message.answersBelow, `order ${order}, step ${step}`).toBe(expected);
          placed.set(message.id, expected ? 1 : 0);
          if (expected) below += 1;
          else stayed += 1;
        }
      }
      for (const [messageId, place] of placed) expect(f.read(messageId)).toBe(place);
      expect(f.failures).toEqual([]);
    }
    expect(below).toBeGreaterThan(20);
    expect(stayed).toBeGreaterThan(20);
  }, 60_000);
});
