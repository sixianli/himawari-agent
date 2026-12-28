import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunArtifactKey } from "@himawari-agent/application";
import {
  type PayloadRecord,
  RuntimeContinuationService,
  RuntimeHistoryService,
  type RuntimeRequest,
  SessionTraceRecorder,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createSessionId,
  createThreadId,
} from "@himawari-agent/domain";
import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteGovernedDeletionAdapter,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, legacyClassification } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { clearEarlierThanTheLastBranch, replayRandomRounds } from "../fixtures/history-rounds.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

describe.each(["worker", "direct"] as const)(
  "sqlite-run-payload-artifacts through %s",
  (execution) => {
    useSqliteContractExecution(execution);

    const OWNER_ID = createOwnerId("owner-run-artifact");
    const AGENT_ID = createAgentId("agent-run-artifact");
    const DEPLOYMENT_ID = createDeploymentId("deployment-run-artifact");
    const LEASE_ID = createAuthorityLeaseId("lease-run-artifact");
    const RUN_ID = createRunId("run-run-artifact");
    const SECOND_RUN_ID = createRunId("run-run-artifact-second");
    const SESSION_ID = createSessionId("session-run-artifact");
    const THREAD_ID = createThreadId("thread-run-artifact");
    const NOW = "2026-09-04T00:00:00.000Z";
    const AUTHORITY = {
      product: { deploymentId: DEPLOYMENT_ID, authorityEpoch: 1, fencingToken: 1 },
      lease: { leaseId: LEASE_ID, fencingToken: 1 },
    } as const;
    const KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const roots: string[] = [];

    afterEach(async () => {
      await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    });

    function protector(): EnvelopePayloadProtector {
      return new EnvelopePayloadProtector({
        keys: new InMemoryDevelopmentSecretSource({ "artifact-kek@v1": KEY }),
        activeKey: { keyRef: "artifact-kek", kekVersion: "v1", dekVersion: "v1" },
      });
    }

    async function fixture(options: { readonly status?: "accepted" | "cancelled" } = {}) {
      const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-run-artifact-"));
      roots.push(stateRoot);
      await mkdir(path.join(stateRoot, "data"), { recursive: true });
      const databasePath = path.join(stateRoot, "data", "product.sqlite");
      const database = await openMigratedDatabase(databasePath);
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(AGENT_ID, OWNER_ID);
      database
        .prepare(
          `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', 1, 1)`,
        )
        .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
      database
        .prepare(
          `INSERT INTO authority_leases (
        id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
        fencing_token, acquired_at, expires_at
      ) VALUES (?, ?, ?, ?, 'artifact-test', 1, 1, ?, '2999-12-31T23:59:59.999Z')`,
        )
        .run(LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, NOW);
      database
        .prepare(
          `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, lifecycle_state, created_at, content_type
      ) VALUES ('payload-trigger-artifact', ?, ?, 'private', 'sqlite_blob', X'00',
        'sha256:trigger-artifact', 'active', ?, 'application/octet-stream')`,
        )
        .run(OWNER_ID, AGENT_ID, NOW);
      database
        .prepare(
          `INSERT INTO threads (
        id, owner_id, agent_id, revision, status, created_at, updated_at
      ) VALUES ('thread-run-artifact', ?, ?, 0, 'open', ?, ?)`,
        )
        .run(OWNER_ID, AGENT_ID, NOW, NOW);
      database
        .prepare(
          `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at
      ) VALUES ('trigger-run-artifact', ?, ?, 'thread-run-artifact',
        'trigger-run-artifact', 'user_message', 'fixture',
        'payload-trigger-artifact', 'proof-artifact', ?)`,
        )
        .run(OWNER_ID, AGENT_ID, NOW);
      database
        .prepare(
          `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, 'thread-run-artifact', 'session-run-artifact',
        'trigger-run-artifact', 1, ?, ?, ?)`,
        )
        .run(RUN_ID, OWNER_ID, AGENT_ID, options.status ?? "accepted", NOW, NOW);
      if (options.status === undefined) {
        database
          .prepare(
            `INSERT INTO triggers (
          id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at
        ) VALUES ('trigger-run-artifact-second', ?, ?, 'thread-run-artifact',
          'trigger-run-artifact-second', 'user_message', 'fixture-2',
          'payload-trigger-artifact', 'proof-artifact-2', ?)`,
          )
          .run(OWNER_ID, AGENT_ID, NOW);
        database
          .prepare(
            `INSERT INTO runs (
          id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, 'thread-run-artifact', 'session-run-artifact-2',
          'trigger-run-artifact-second', 1, 'accepted', ?, ?)`,
          )
          .run(SECOND_RUN_ID, OWNER_ID, AGENT_ID, NOW, NOW);
      }
      database.close();
      const repository = await SqliteProductStateRepository.open({
        stateRoot,
        databasePath,
        minimumFreeBytes: 0,
        now: () => NOW,
      });
      return { databasePath, repository, stateRoot };
    }

    async function protectedPayload(
      ref: string,
      value: string,
      dataClassification: "private" | "sensitive" | "restricted" = "private",
    ) {
      return protector().protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref,
        dataClassification: legacyClassification(dataClassification),
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(value),
        createdAt: NOW,
      });
    }

    describe("Run-owned Payload artifacts", () => {
      it("reopens a protected tool checkpoint with a fresh consumer while preserving the original scope", async () => {
        const resource = await fixture();
        let repository = resource.repository;
        const input: RuntimeRequest = {
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          sessionId: SESSION_ID,
          threadId: THREAD_ID,
          modelRef: "controlled:model",
          systemInstructionRef: "system",
          contextEnvelopeRef: "context",
          workerResultRefs: [],
          capabilityHandleRefs: [],
          budget: { cost: 1000 },
          correlationId: "checkpoint-test",
          dataClassification: "private",
          executionDeadlineAt: "2026-09-04T01:00:00.000Z",
          executionLease: {
            ...AUTHORITY.product,
            executionLeaseId: createRunExecutionLeaseId("execution:first"),
            expectedLeaseRevision: 1,
            authorityLeaseId: LEASE_ID,
            authorityFencingToken: 1,
            consumerId: "first",
          },
        };
        const service = () =>
          new RuntimeContinuationService({
            artifacts: repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY),
            payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
            protector: protector(),
            clock: { now: () => NOW },
            ids: { next: () => "protected-tool-checkpoint" },
            assertActive: async () => {},
          });
        const snapshot = {
          batch: {
            waitingToolCallId: "original-tool",
            arguments: { content: "private candidate text" },
          },
        };
        try {
          const ref = await service().save(input, snapshot);
          const payload = await repository.payloadStore(OWNER_ID, AGENT_ID).get(ref);
          if (!payload) throw new Error("checkpoint payload missing");
          expect(new TextDecoder().decode(payload.ciphertext)).not.toContain(
            "private candidate text",
          );
          await repository.close();
          repository = await SqliteProductStateRepository.open({
            ...resource,
            minimumFreeBytes: 0,
            now: () => NOW,
          });
          const resumed = {
            ...input,
            continuationRef: ref,
            executionLease: {
              ...input.executionLease,
              consumerId: "second",
              expectedLeaseRevision: 2,
            },
          };
          expect(await service().load(resumed, ref)).toEqual(snapshot);
          expect(
            await service().load(
              { ...resumed, executionDeadlineAt: "2026-09-04T02:00:00.000Z" },
              ref,
            ),
          ).toEqual(snapshot);
          await expect(
            service().load({ ...resumed, modelRef: "another-model" }, ref),
          ).rejects.toThrow("RUNTIME_CONTINUATION_CONTEXT_CHANGED");
        } finally {
          await repository.close();
        }
      });

      it("[ADR 0331] atomically persists encrypted Payload and semantic receipt, records an old sensitive Payload as a private artifact, then replays by identity", async () => {
        const resource = await fixture();
        try {
          const artifacts = resource.repository.runPayloadArtifactPort(
            OWNER_ID,
            AGENT_ID,
            AUTHORITY,
          );
          const firstPayload = await protectedPayload("payload-artifact-first", "same plaintext");
          const first = await artifacts.commit({
            runId: RUN_ID,
            purpose: "worker_result",
            operationKey: "__proto__" as RunArtifactKey,
            payload: firstPayload,
          });
          const retryPayload = await protectedPayload(
            "payload-artifact-random-retry",
            "same plaintext",
          );
          const replay = await artifacts.commit({
            runId: RUN_ID,
            purpose: "worker_result",
            operationKey: "__proto__" as RunArtifactKey,
            payload: retryPayload,
          });

          expect(first).toMatchObject({ ref: "payload-artifact-first", replayed: false });
          expect(replay).toMatchObject({ ref: "payload-artifact-first", replayed: true });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "worker_result",
              operationKey: "__proto__" as RunArtifactKey,
              payload: await protectedPayload(
                "payload-artifact-old-label-retry",
                "same plaintext",
                "sensitive",
              ),
            }),
          ).resolves.toMatchObject({ ref: "payload-artifact-first", replayed: true });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "worker_result",
              operationKey: "__proto__" as RunArtifactKey,
              payload: await protectedPayload(
                "payload-artifact-secret-retry",
                "same plaintext",
                "restricted",
              ),
            }),
          ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "worker_result",
              operationKey: "shared-old-label" as RunArtifactKey,
              payload: await protectedPayload(
                "payload-artifact-first",
                "same plaintext",
                "sensitive",
              ),
            }),
          ).resolves.toMatchObject({
            ref: "payload-artifact-first",
            replayed: false,
            artifact: { dataClassification: "private" },
          });
          expect(
            await artifacts.lookup({
              runId: RUN_ID,
              purpose: "worker_result",
              operationKey: "__proto__" as RunArtifactKey,
            }),
          ).toMatchObject({
            payloadRef: "payload-artifact-first",
            operationKey: "__proto__",
          });
          expect(
            await resource.repository.payloadStore(OWNER_ID, AGENT_ID).get(first.ref),
          ).toBeTruthy();
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "worker_result",
              operationKey: "__proto__" as RunArtifactKey,
              payload: await protectedPayload("payload-artifact-conflict", "different plaintext"),
            }),
          ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
        } finally {
          await resource.repository.close();
        }
      });

      it.each(["cancelled", "completed"] as const)(
        "replays a committed non-Trace artifact after the Run becomes %s",
        async (status) => {
          const resource = await fixture();
          try {
            const artifacts = resource.repository.runPayloadArtifactPort(
              OWNER_ID,
              AGENT_ID,
              AUTHORITY,
            );
            const first = await artifacts.commit({
              runId: RUN_ID,
              purpose: "context",
              operationKey: "terminal-context" as RunArtifactKey,
              payload: await protectedPayload("payload-terminal-context-first", "same context"),
            });
            const database = openQualifiedDatabase(resource.databasePath);
            try {
              database
                .prepare(
                  "UPDATE runs SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
                )
                .run(status, NOW, RUN_ID);
            } finally {
              database.close();
            }

            await expect(
              artifacts.commit({
                runId: RUN_ID,
                purpose: "context",
                operationKey: "terminal-context" as RunArtifactKey,
                payload: await protectedPayload("payload-terminal-context-retry", "same context"),
              }),
            ).resolves.toMatchObject({ ref: first.ref, replayed: true });
            await expect(
              artifacts.commit({
                runId: RUN_ID,
                purpose: "context",
                operationKey: "terminal-context" as RunArtifactKey,
                payload: await protectedPayload(
                  "payload-terminal-context-conflict",
                  "different context",
                ),
              }),
            ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
            await expect(
              artifacts.commit({
                runId: RUN_ID,
                purpose: "context",
                operationKey: "terminal-context-new-key" as RunArtifactKey,
                payload: await protectedPayload("payload-terminal-context-new-key", "new context"),
              }),
            ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
          } finally {
            await resource.repository.close();
          }
        },
      );

      it("keeps the compressed envelope's plaintext size, so a committed Payload still opens", async () => {
        const resource = await fixture();
        try {
          const artifacts = resource.repository.runPayloadArtifactPort(
            OWNER_ID,
            AGENT_ID,
            AUTHORITY,
          );
          const text = "東京 tool output ".repeat(400);
          const payload = await protectedPayload("payload-artifact-compressed", text);
          const committed = await artifacts.commit({
            runId: RUN_ID,
            purpose: "worker_result",
            operationKey: "compressed-output" as RunArtifactKey,
            payload,
          });
          const stored = await resource.repository
            .payloadStore(OWNER_ID, AGENT_ID)
            .get(committed.ref);
          expect(stored?.encryption.plaintextBytes).toBe(new TextEncoder().encode(text).byteLength);
          expect(stored?.ciphertext.byteLength).toBeLessThan(
            (stored?.encryption.plaintextBytes ?? 0) / 5,
          );
          await expect(
            protector().unprotect({
              ownerId: OWNER_ID,
              agentId: AGENT_ID,
              payload: stored as PayloadRecord,
            }),
          ).resolves.toEqual(new TextEncoder().encode(text));
        } finally {
          await resource.repository.close();
        }
      });

      it("rejects semantic identity conflicts, stale leases, cross-scope refs, and terminal non-Trace writes", async () => {
        const resource = await fixture({ status: "cancelled" });
        try {
          const artifacts = resource.repository.runPayloadArtifactPort(
            OWNER_ID,
            AGENT_ID,
            AUTHORITY,
          );
          const crossScope = openQualifiedDatabase(resource.databasePath);
          crossScope
            .prepare("INSERT INTO owners (id, revision) VALUES ('owner-other-artifact', 0)")
            .run();
          crossScope
            .prepare(
              "INSERT INTO agents (id, owner_id, revision) VALUES ('agent-other-artifact', 'owner-other-artifact', 0)",
            )
            .run();
          crossScope
            .prepare(
              `INSERT INTO payloads (
            ref, owner_id, agent_id, classification, storage_kind, ciphertext,
            content_digest, lifecycle_state, created_at, content_type
          ) VALUES ('payload-cross-scope', 'owner-other-artifact', 'agent-other-artifact',
            'private', 'sqlite_blob', X'01', 'sha256:cross-scope', 'active', ?, 'text/plain')`,
            )
            .run(NOW);
          crossScope.close();
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "cross-scope" as RunArtifactKey,
              payload: await protectedPayload("payload-cross-scope", "cross-scope"),
            }),
          ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
          await expect(
            artifacts.commit({
              runId: createRunId("run-missing-artifact"),
              purpose: "trace",
              operationKey: "missing-run" as RunArtifactKey,
              payload: await protectedPayload("payload-missing-run", "missing-run"),
            }),
          ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
          const existing = await artifacts.commit({
            runId: RUN_ID,
            purpose: "trace",
            operationKey: "terminal-readback" as RunArtifactKey,
            payload: await protectedPayload("payload-terminal-readback", "readable"),
          });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "terminal-readback" as RunArtifactKey,
              payload: await protectedPayload("payload-terminal-retry", "readable"),
            }),
          ).resolves.toMatchObject({ ref: existing.ref, replayed: true });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "terminal-readback" as RunArtifactKey,
              payload: await protectedPayload("payload-terminal-conflict", "not readable"),
            }),
          ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "context",
              operationKey: "context-1" as RunArtifactKey,
              payload: await protectedPayload("payload-terminal-context", "context"),
            }),
          ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "trace-terminal-1" as RunArtifactKey,
              payload: await protectedPayload("payload-terminal-trace", "trace"),
            }),
          ).resolves.toMatchObject({ replayed: false });
          await expect(
            artifacts.lookup({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "terminal-readback" as RunArtifactKey,
            }),
          ).resolves.toMatchObject({ payloadRef: existing.ref });
          const stalled = openQualifiedDatabase(resource.databasePath);
          stalled.prepare("UPDATE authority_leases SET expires_at = acquired_at").run();
          stalled.close();
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "trace-after-a-stall" as RunArtifactKey,
              payload: await protectedPayload("payload-after-a-stall", "still held"),
            }),
          ).resolves.toMatchObject({ replayed: false });
          await resource.repository.authorityLeasePort({ now: () => NOW }).release(LEASE_ID);
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "trace",
              operationKey: "trace-terminal-2" as RunArtifactKey,
              payload: await protectedPayload("payload-stale-lease", "stale"),
            }),
          ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
        } finally {
          await resource.repository.close();
        }
      });

      it("rolls back the Payload when the ownership receipt cannot be inserted", async () => {
        const resource = await fixture();
        try {
          const database = openQualifiedDatabase(resource.databasePath);
          database.exec(`
        CREATE TRIGGER test_run_payload_artifact_abort
        BEFORE INSERT ON run_payload_artifacts
        BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END;
      `);
          database.close();
          const artifacts = resource.repository.runPayloadArtifactPort(
            OWNER_ID,
            AGENT_ID,
            AUTHORITY,
          );
          await expect(
            artifacts.commit({
              runId: RUN_ID,
              purpose: "context",
              operationKey: "rollback-1" as RunArtifactKey,
              payload: await protectedPayload("payload-rollback", "rollback"),
            }),
          ).rejects.toThrow("test receipt failure");
          await expect(
            resource.repository.payloadStore(OWNER_ID, AGENT_ID).get("payload-rollback"),
          ).resolves.toBeUndefined();
          const check = openQualifiedDatabase(resource.databasePath);
          try {
            expect(check.prepare("SELECT COUNT(*) FROM run_payload_artifacts").pluck().get()).toBe(
              0,
            );
          } finally {
            check.close();
          }
        } finally {
          await resource.repository.close();
        }
      });

      it("keeps an artifact after Trace append failure and removes it with the Run", async () => {
        const resource = await fixture();
        const adapters = createReferenceAdapterSet();
        let storedPayloadRef: string;
        try {
          const recorder = new SessionTraceRecorder({
            trace: {
              appendNext: async () => {
                throw new Error("trace append failed");
              },
              append: async () => {
                throw new Error("trace append failed");
              },
              readRun: async () => [],
              readSession: async () => [],
              readRecentByType: async () => [],
            },
            artifacts: resource.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY),
            protector: protector(),
            audit: adapters.audit,
            clock: { now: () => NOW },
            ids: adapters.ids,
          });
          await expect(
            recorder.record({
              ownerId: OWNER_ID,
              agentId: AGENT_ID,
              sessionId: SESSION_ID,
              threadId: THREAD_ID,
              runId: RUN_ID,
              turnId: null,
              parentEventId: null,
              causationId: null,
              correlationId: "correlation-artifact",
              actorId: "artifact-test",
              dataClassification: "private",
              eventType: "trace.body",
              payload: { body: "stored before append" },
            }),
          ).rejects.toThrow("trace append failed");
          const beforeDelete = openQualifiedDatabase(resource.databasePath);
          try {
            storedPayloadRef = beforeDelete
              .prepare("SELECT payload_ref FROM run_payload_artifacts WHERE run_id = ?")
              .pluck()
              .get(RUN_ID) as string;
            expect(
              beforeDelete
                .prepare("SELECT COUNT(*) FROM run_payload_artifacts WHERE run_id = ?")
                .pluck()
                .get(RUN_ID),
            ).toBe(1);
          } finally {
            beforeDelete.close();
          }
        } finally {
          await resource.repository.close();
        }
        const deletion = new SqliteGovernedDeletionAdapter({
          stateRoot: resource.stateRoot,
          databasePath: resource.databasePath,
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          now: () => NOW,
        });
        await deletion.deleteImmediately({ objectType: "run", objectId: RUN_ID });
        const afterDelete = openQualifiedDatabase(resource.databasePath);
        try {
          expect(
            afterDelete
              .prepare("SELECT COUNT(*) FROM run_payload_artifacts WHERE run_id = ?")
              .pluck()
              .get(RUN_ID),
          ).toBe(0);
          expect(
            afterDelete
              .prepare("SELECT COUNT(*) FROM payloads WHERE ref = ?")
              .pluck()
              .get(storedPayloadRef),
          ).toBe(0);
        } finally {
          afterDelete.close();
        }
      });

      it("preserves a shared Payload until the surviving Run-owned artifact is deleted", async () => {
        const resource = await fixture();
        try {
          const artifacts = resource.repository.runPayloadArtifactPort(
            OWNER_ID,
            AGENT_ID,
            AUTHORITY,
          );
          const shared = await protectedPayload("payload-shared-artifact", "shared");
          await artifacts.commit({
            runId: RUN_ID,
            purpose: "worker_result",
            operationKey: "one" as RunArtifactKey,
            payload: shared,
          });
          await artifacts.commit({
            runId: SECOND_RUN_ID,
            purpose: "worker_result",
            operationKey: "two" as RunArtifactKey,
            payload: shared,
          });
        } finally {
          await resource.repository.close();
        }
        const deletion = new SqliteGovernedDeletionAdapter({
          stateRoot: resource.stateRoot,
          databasePath: resource.databasePath,
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          now: () => NOW,
        });
        await deletion.deleteImmediately({ objectType: "run", objectId: RUN_ID });
        const middle = openQualifiedDatabase(resource.databasePath);
        try {
          expect(
            middle
              .prepare("SELECT COUNT(*) FROM payloads WHERE ref = 'payload-shared-artifact'")
              .pluck()
              .get(),
          ).toBe(1);
        } finally {
          middle.close();
        }
        await deletion.deleteImmediately({ objectType: "run", objectId: SECOND_RUN_ID });
        const final = openQualifiedDatabase(resource.databasePath);
        try {
          expect(
            final
              .prepare("SELECT COUNT(*) FROM payloads WHERE ref = 'payload-shared-artifact'")
              .pluck()
              .get(),
          ).toBe(0);
        } finally {
          final.close();
        }
      });
    });

    it("preserves existing artifact receipts and ciphertext when upgrading schema 31", async () => {
      const f = await fixture();
      const old = openQualifiedDatabase(path.join(f.stateRoot, "schema31.sqlite"));
      const current = openQualifiedDatabase(f.databasePath);
      try {
        const migrations = await loadBundledMigrations();
        applyMigrations(old, migrations.slice(0, 31));
        const artifacts = f.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY);
        await artifacts.commit({
          runId: RUN_ID,
          purpose: "trace",
          operationKey: "existing-trace" as RunArtifactKey,
          payload: await protectedPayload("existing-encrypted-trace", "preserved evidence"),
        });
        old.pragma("foreign_keys = OFF");
        const tables = old
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migration_ledger','schema_metadata')",
          )
          .all() as { name: string }[];
        for (const { name } of tables) {
          if (
            !current
              .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
              .get(name)
          )
            continue;
          const columnsOf = (database: typeof old) =>
            (database.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map(
              (x) => x.name,
            );
          const kept = new Set(columnsOf(current));
          const columns = columnsOf(old).filter((column) => kept.has(column));
          const rows = current
            .prepare(`SELECT ${columns.map((c) => `"${c}"`).join(",")} FROM "${name}"`)
            .all() as Record<string, unknown>[];
          for (const row of rows)
            old
              .prepare(
                `INSERT OR IGNORE INTO "${name}" (${columns.map((c) => `"${c}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
              )
              .run(...columns.map((c) => row[c]));
        }
        old.pragma("foreign_keys = ON");
        const before = old.prepare("SELECT * FROM run_payload_artifacts").all() as Record<
          string,
          unknown
        >[];
        const ciphertext = old
          .prepare("SELECT ciphertext FROM payloads WHERE ref = ?")
          .get("existing-encrypted-trace");
        const snapshot = await createVerifiedMigrationSnapshot(
          old,
          path.join(f.stateRoot, "schema31-backup.sqlite"),
        );
        expect(applyMigrations(old, migrations, { snapshot }).appliedSequences).toEqual(
          migrations.map(({ sequence }) => sequence).filter((sequence) => sequence > 31),
        );
        expect(old.prepare("SELECT * FROM run_payload_artifacts").all()).toEqual(
          before.map((row) => ({ ...row, history_sequence: 0 })),
        );
        expect(
          old
            .prepare("SELECT ciphertext FROM payloads WHERE ref = ?")
            .get("existing-encrypted-trace"),
        ).toEqual(ciphertext);
        expect(old.pragma("foreign_key_check")).toEqual([]);
      } finally {
        old.close();
        current.close();
        await f.repository.close();
      }
    });

    it("keeps the conversation as one append-only record across turns and after compaction", async () => {
      const f = await fixture();
      try {
        const dependencies = {
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          clock: { now: () => NOW },
          ids: createReferenceAdapterSet().ids,
          artifacts: f.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY),
          payloads: f.repository.payloadStore(OWNER_ID, AGENT_ID),
          protector: protector(),
        };
        const history = new RuntimeHistoryService(dependencies);
        const first = [
          { role: "user", content: "东京明天天气？", timestamp: 1 },
          { role: "assistant", content: [{ type: "text", text: "晴。" }], timestamp: 2 },
        ];
        let head = await history.save({
          runId: RUN_ID,
          dataClassification: "private",
          messages: first.slice(0, 1),
        });
        head = await history.save({
          runId: RUN_ID,
          dataClassification: "private",
          messages: first,
        });
        const restarted = new RuntimeHistoryService(dependencies);
        const loaded = await restarted.load(head, "private");
        expect(loaded.messages).toEqual(first);
        const second = [...first, { role: "user", content: "后天呢？", timestamp: 3 }];
        const next = await restarted.save({
          runId: SECOND_RUN_ID,
          dataClassification: "private",
          messages: second,
          coveredRunIds: loaded.coveredRunIds,
          ...(loaded.reference ? { base: loaded.reference } : {}),
        });
        const compacted = [
          { role: "compactionSummary", summary: "问了东京天气。", timestamp: 4 },
          second[2],
        ];
        const after = await restarted.save({
          runId: SECOND_RUN_ID,
          dataClassification: "private",
          messages: compacted,
        });
        const reader = new RuntimeHistoryService(dependencies);
        expect((await reader.load(next, "private")).messages).toEqual(second);
        expect((await reader.load(after, "private")).messages).toEqual(compacted);
        expect([...(await reader.load(next, "private")).coveredRunIds].sort()).toEqual(
          [RUN_ID, SECOND_RUN_ID].sort(),
        );
        await f.repository.close();
        const database = openQualifiedDatabase(f.databasePath);
        try {
          expect(database.prepare("SELECT count(*) AS n FROM conversation_items").get()).toEqual({
            n: 2 + 1 + 2,
          });
          expect(
            database
              .prepare(
                "SELECT count(*) AS n FROM run_payload_artifacts WHERE operation_key LIKE 'snapshot:%'",
              )
              .get(),
          ).toEqual({ n: 0 });
          expect(
            database
              .prepare(
                "SELECT count(*) AS n FROM run_payload_artifacts WHERE purpose = 'runtime_history'",
              )
              .get(),
          ).toEqual({ n: 4 });
        } finally {
          database.close();
        }
      } finally {
        await f.repository.close().catch(() => undefined);
      }
    });

    it("[I-261223-y4bh] reads back a history whose earlier messages changed after later rounds branched", async () => {
      const f = await fixture();
      try {
        const dependencies = {
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          clock: { now: () => NOW },
          ids: createReferenceAdapterSet().ids,
          artifacts: f.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY),
          payloads: f.repository.payloadStore(OWNER_ID, AGENT_ID),
          protector: protector(),
        };
        const service = () => new RuntimeHistoryService(dependencies);
        await clearEarlierThanTheLastBranch(service, [RUN_ID, SECOND_RUN_ID]);
        for (let seed = 1; seed <= 4; seed += 1)
          await replayRandomRounds(service, [RUN_ID, SECOND_RUN_ID], seed, 10);
      } finally {
        await f.repository.close();
      }
    });

    it("persists final native history after cancellation but rejects an obsolete authority", async () => {
      const f = await fixture({ status: "cancelled" });
      try {
        const commit = {
          runId: RUN_ID,
          purpose: "runtime_history" as const,
          operationKey: "snapshot:cancelled" as RunArtifactKey,
          payload: await protectedPayload("cancelled-native-history", "final cancelled record"),
        };
        await expect(
          f.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, AUTHORITY).commit(commit),
        ).resolves.toMatchObject({ replayed: false });
        const invalid = { ...AUTHORITY, product: { ...AUTHORITY.product, authorityEpoch: 2 } };
        await expect(
          f.repository
            .runPayloadArtifactPort(OWNER_ID, AGENT_ID, invalid)
            .commit({ ...commit, operationKey: "snapshot:stale" as RunArtifactKey }),
        ).rejects.toThrow();
      } finally {
        await f.repository.close();
      }
    });
  },
);
