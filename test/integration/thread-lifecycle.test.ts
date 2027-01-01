import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ThreadCommandService,
  ThreadDeletionCoordinationService,
  ThreadQueryService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createDeploymentId,
  createOwnerId,
  createSessionId,
  createThreadId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

describe.each(["worker", "direct"] as const)("thread-lifecycle through %s", (execution) => {
  useSqliteContractExecution(execution);

  const ownerId = createOwnerId("owner-thread-lifecycle");
  const agentId = createAgentId("agent-thread-lifecycle");
  const deploymentId = createDeploymentId("deployment-thread-lifecycle");
  const sessionId = createSessionId("session-thread-lifecycle");
  const authority: ProductAuthorityFence = {
    deploymentId,
    authorityEpoch: 3,
    fencingToken: 7,
  };
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
    );
  });

  async function seedState() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-thread-lifecycle-"));
    temporaryDirectories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    database
      .prepare(
        `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', ?, ?)`,
      )
      .run(deploymentId, ownerId, agentId, authority.authorityEpoch, authority.fencingToken);
    const payloads = [
      "payload-result-create",
      "payload-owner-message",
      "payload-result-admit",
      "payload-agent-message",
      "payload-result-commit",
      "payload-owner-title",
      "payload-auto-title",
      "payload-result-rename",
      "payload-result-auto-title",
      "payload-result-pin",
      "payload-result-locale",
      "payload-result-archive",
      "payload-result-restore",
      "payload-summary",
      "payload-result-fork",
      "payload-result-stale",
    ];
    const insertPayload = database.prepare(
      `INSERT INTO payloads (
      ref, owner_id, agent_id, classification, storage_kind, ciphertext,
      content_digest, lifecycle_state, created_at
    ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'active', ?)`,
    );
    for (const payloadRef of payloads) {
      insertPayload.run(
        payloadRef,
        ownerId,
        agentId,
        `sha256:${payloadRef}`,
        "2026-08-28T00:00:00.000Z",
      );
    }
    database.close();
    return { stateRoot, databasePath };
  }

  describe("Thread product lifecycle", () => {
    it("does not combine pre-completion messages with post-completion run state", async () => {
      const paths = await seedState();
      const clock = new ManualClock("2026-08-28T00:00:00.000Z");
      const repository = await SqliteProductStateRepository.open({
        ...paths,
        minimumFreeBytes: 0,
        now: () => clock.now(),
      });
      try {
        const threads = repository.threadRepository();
        const command = new ThreadCommandService({
          repository: threads,
          clock,
          authority: () => authority,
        });
        const created = await command.create({
          ownerId,
          agentId,
          idempotencyKey: "snapshot-create",
          answerLocale: "zh-CN",
          resultRef: "payload-result-create",
        });
        const admitted = await command.admitOwnerMessage({
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedThreadRevision: 1,
          sessionId,
          idempotencyKey: "snapshot-admit",
          contentRef: "payload-owner-message",
          sourceProofRef: "proof:local-owner-session",
          dataClassification: "private",
          resultRef: "payload-result-admit",
        });
        if (!admitted.message.turnId || !admitted.message.runId)
          throw new Error("Admission lacks run identity");
        const completion = {
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedThreadRevision: 2,
          turnId: admitted.message.turnId,
          runId: admitted.message.runId,
          idempotencyKey: "snapshot-complete",
          contentRef: "payload-agent-message",
          dataClassification: "private" as const,
          resultRef: "payload-result-commit",
        };
        const raced = new ThreadQueryService({
          ...threads,
          listMessages: async (...args) => {
            const messages = await threads.listMessages(...args);
            await command.commitAssistantMessage(completion);
            return messages;
          },
        });
        const snapshot = await raced.detail(ownerId, agentId, created.thread.id);
        const completed = snapshot.runs.some((run) => run.status === "completed");
        expect(snapshot.messages.some((message) => message.role === "agent")).toBe(completed);
        expect(snapshot.thread.messageWatermark).toBe(snapshot.messages.length);
        await command.commitAssistantMessage(completion);
        const final = await new ThreadQueryService(threads).detail(
          ownerId,
          agentId,
          created.thread.id,
        );
        expect(final).toMatchObject({
          thread: { messageWatermark: 2 },
          runs: [{ status: "completed" }],
          messages: [{ role: "owner" }, { role: "agent", contentRef: "payload-agent-message" }],
        });
        const page = await new ThreadQueryService(threads).detail(
          ownerId,
          agentId,
          created.thread.id,
          1,
          1,
        );
        expect(page.messages).toHaveLength(1);
        expect(page.messages[0]?.role).toBe("agent");
        await expect(
          new ThreadQueryService(threads).detail(
            createOwnerId("other-owner"),
            agentId,
            created.thread.id,
          ),
        ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      } finally {
        await repository.close();
      }
    });

    it("persists atomic message, lifecycle, Fork, and restart semantics", async () => {
      const paths = await seedState();
      const clock = new ManualClock("2026-08-28T00:00:00.000Z");
      let repository = await SqliteProductStateRepository.open({
        ...paths,
        minimumFreeBytes: 0,
        now: () => clock.now(),
      });
      let threadRepository = repository.threadRepository();
      const command = new ThreadCommandService({
        repository: threadRepository,
        clock,
        authority: () => authority,
      });

      const created = await command.create({
        ownerId,
        agentId,
        idempotencyKey: "thread-create-01",
        answerLocale: "zh-CN",
        resultRef: "payload-result-create",
      });
      clock.advance(1000);
      const createReplay = await command.create({
        ownerId,
        agentId,
        idempotencyKey: "thread-create-01",
        answerLocale: "zh-CN",
        resultRef: "payload-result-create",
      });
      expect(createReplay).toEqual(created);

      const admitted = await command.admitOwnerMessage({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedThreadRevision: 1,
        sessionId,
        idempotencyKey: "thread-admit-01",
        contentRef: "payload-owner-message",
        sourceProofRef: "proof:local-owner-session",
        dataClassification: "private",
        resultRef: "payload-result-admit",
      });
      expect(admitted).toMatchObject({
        thread: { revision: 2, messageWatermark: 1 },
        message: { sequence: 1, role: "owner", status: "committed" },
      });
      const admittedTurnId = admitted.message.turnId;
      const admittedRunId = admitted.message.runId;
      if (!admittedTurnId || !admittedRunId) {
        throw new Error("Owner message admission must create stable Turn and Run identities");
      }
      await expect(
        command.admitOwnerMessage({
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedThreadRevision: 1,
          sessionId,
          idempotencyKey: "thread-admit-01",
          contentRef: "payload-owner-message",
          sourceProofRef: "proof:local-owner-session",
          dataClassification: "private",
          resultRef: "payload-result-admit",
        }),
      ).resolves.toEqual(admitted);

      clock.advance(1000);
      const committed = await command.commitAssistantMessage({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedThreadRevision: 2,
        turnId: admittedTurnId,
        runId: admittedRunId,
        idempotencyKey: "thread-commit-01",
        contentRef: "payload-agent-message",
        dataClassification: "private",
        resultRef: "payload-result-commit",
      });
      expect(committed).toMatchObject({
        thread: { revision: 3, messageWatermark: 2 },
        message: { sequence: 2, role: "agent", status: "committed" },
      });

      const query = new ThreadQueryService(threadRepository);

      clock.advance(1000);
      const renamed = await command.rename({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedRevision: 3,
        titleRef: "payload-owner-title",
        source: "owner",
        idempotencyKey: "thread-rename-01",
        resultRef: "payload-result-rename",
      });
      clock.advance(1000);
      await expect(
        command.rename({
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedRevision: 4,
          titleRef: "payload-auto-title",
          source: "automatic",
          idempotencyKey: "thread-auto-title-late",
          resultRef: "payload-result-auto-title",
        }),
      ).rejects.toThrow(/Automatic title/);
      await expect(
        command.rename({
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedRevision: 3,
          titleRef: "payload-owner-title",
          source: "owner",
          idempotencyKey: "thread-rename-01",
          resultRef: "payload-result-rename",
        }),
      ).resolves.toEqual(renamed);
      await expect(
        command.setAnswerLocale({
          ownerId,
          agentId,
          threadId: created.thread.id,
          expectedRevision: 3,
          answerLocale: "ja",
          idempotencyKey: "thread-locale-stale",
          resultRef: "payload-result-pin",
        }),
      ).rejects.toThrow(/revision conflict/);

      const localized = await command.setAnswerLocale({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedRevision: renamed.thread.revision,
        answerLocale: "ja",
        idempotencyKey: "thread-locale-01",
        resultRef: "payload-result-locale",
      });
      const trashed = await new ThreadDeletionCoordinationService({
        repository: threadRepository,
        clock,
        authority: () => authority,
        recentAuthentication: {
          assertRecentAuthentication: async () => {
            throw new Error("Moving a thread to the trash asks for no recent sign-in");
          },
        },
      }).trash({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedThreadRevision: localized.thread.revision,
        reasonCode: "owner_requested",
        idempotencyKey: "thread-trash-01",
        resultRef: "payload-result-archive",
      });
      expect(await query.list({ ownerId, agentId, statuses: ["active"], limit: 10 })).toEqual([]);
      const restored = await command.restore({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedRevision: trashed.thread.revision,
        idempotencyKey: "thread-restore-01",
        resultRef: "payload-result-restore",
      });
      expect(restored.thread).toMatchObject({ status: "active", answerLocale: "ja" });

      await repository.close();
      repository = await SqliteProductStateRepository.open({
        ...paths,
        minimumFreeBytes: 0,
        now: () => clock.now(),
      });
      threadRepository = repository.threadRepository();
      const restartedQuery = new ThreadQueryService(threadRepository);
      await expect(
        restartedQuery.detail(ownerId, agentId, created.thread.id),
      ).resolves.toMatchObject({
        thread: { revision: 7, answerLocale: "ja", titleSource: "owner", messageWatermark: 2 },
        messages: [{ sequence: 1 }, { sequence: 2 }],
      });
      const staleCommand = new ThreadCommandService({
        repository: threadRepository,
        clock,
        authority: () => ({ ...authority, fencingToken: authority.fencingToken - 1 }),
      });
      await expect(
        staleCommand.create({
          ownerId,
          agentId,
          idempotencyKey: "thread-create-stale",
          resultRef: "payload-result-stale",
        }),
      ).rejects.toThrow(/stale/);
      await repository.close();

      const database = openQualifiedDatabase(paths.databasePath);
      expect(
        database
          .prepare(
            `SELECT
            (SELECT COUNT(*) FROM triggers) AS triggers,
            (SELECT COUNT(*) FROM runs) AS runs,
            (SELECT COUNT(*) FROM turns) AS turns,
            (SELECT COUNT(*) FROM thread_messages) AS messages,
            (SELECT COUNT(*) FROM thread_command_receipts) AS receipts,
            (SELECT COUNT(*) FROM reliable_events WHERE topic = 'thread.changed') AS events`,
          )
          .get(),
      ).toEqual({ triggers: 1, runs: 1, turns: 1, messages: 2, receipts: 7, events: 7 });
      database
        .prepare(
          `INSERT INTO scheduled_jobs (
          id, owner_id, agent_id, thread_id, revision, status,
          authorization_ref, definition_ref, next_occurrence_at
        ) VALUES ('job-thread-lifecycle', ?, ?, ?, 1, 'active',
          'grant-thread-lifecycle', 'payload-owner-message', NULL)`,
        )
        .run(ownerId, agentId, created.thread.id);
      database.close();

      repository = await SqliteProductStateRepository.open({
        ...paths,
        minimumFreeBytes: 0,
        now: () => clock.now(),
      });
      await expect(
        new ThreadQueryService(repository.threadRepository()).detail(
          ownerId,
          agentId,
          created.thread.id,
        ),
      ).resolves.toMatchObject({ thread: { id: created.thread.id, titleSource: "owner" } });
      await repository.close();
    });

    it("lists threads pinned or archived by an earlier version in order without omission", async () => {
      const paths = await seedState();
      const clock = new ManualClock("2026-08-28T00:00:00.000Z");
      const repository = await SqliteProductStateRepository.open({
        ...paths,
        minimumFreeBytes: 0,
        now: () => clock.now(),
      });
      try {
        const threads = repository.threadRepository();
        const commands = new ThreadCommandService({
          repository: threads,
          clock,
          authority: () => authority,
        });
        const threadIds = Array.from({ length: 6 }, (_, index) =>
          createThreadId(`thread-pagination-${index.toString().padStart(2, "0")}`),
        );
        for (const [index, threadId] of threadIds.entries()) {
          await commands.create({
            ownerId,
            agentId,
            threadId,
            idempotencyKey: `thread-pagination-create-${index}`,
            resultRef: "payload-result-create",
          });
          const admitted = await commands.admitOwnerMessage({
            ownerId,
            agentId,
            threadId,
            expectedThreadRevision: 1,
            sessionId,
            idempotencyKey: `thread-pagination-admit-${index}`,
            contentRef: "payload-owner-message",
            sourceProofRef: `proof:thread-pagination-${index}`,
            dataClassification: "private",
            resultRef: "payload-result-admit",
          });
          if (!admitted.message.turnId || !admitted.message.runId) {
            throw new Error("Thread pagination fixture requires Turn and Run identities");
          }
          await commands.commitAssistantMessage({
            ownerId,
            agentId,
            threadId,
            expectedThreadRevision: admitted.thread.revision,
            turnId: admitted.message.turnId,
            runId: admitted.message.runId,
            idempotencyKey: `thread-pagination-commit-${index}`,
            contentRef: "payload-agent-message",
            dataClassification: "private",
            resultRef: "payload-result-commit",
          });
        }
        const earlier = openQualifiedDatabase(paths.databasePath);
        const pin = earlier.prepare("UPDATE threads SET pin_order = ? WHERE id = ?");
        pin.run(0, threadIds[4]);
        pin.run(1, threadIds[1]);
        earlier
          .prepare("UPDATE threads SET archived_at = updated_at WHERE id = ?")
          .run(threadIds[3]);
        earlier.close();

        const query = new ThreadQueryService(threads);
        const listedIds = [];
        let listCursor = null;
        do {
          const page = await query.list({
            ownerId,
            agentId,
            statuses: ["active", "archived"],
            afterThreadId: listCursor,
            limit: 2,
          });
          listedIds.push(...page.map(({ id }) => id));
          listCursor = page.length === 2 ? (page.at(-1)?.id ?? null) : null;
        } while (listCursor !== null);
        expect(listedIds).toEqual([
          threadIds[4],
          threadIds[1],
          threadIds[0],
          threadIds[2],
          threadIds[3],
          threadIds[5],
        ]);

        await expect(
          query.list({
            ownerId,
            agentId,
            afterThreadId: createThreadId("thread-pagination-missing"),
            limit: 2,
          }),
        ).rejects.toThrow(/cursor.*unavailable/i);
      } finally {
        await repository.close();
      }
    });
  });
});
