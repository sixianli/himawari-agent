import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createAgentId,
  createDeploymentId,
  createIdempotencyKey,
  createOwnerId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-contract-execution");
const AGENT_ID = createAgentId("agent-contract-execution");
const DEPLOYMENT_ID = createDeploymentId("deployment-contract-execution");
const LEASE_ID = "lease-contract-execution";
const START = "2026-12-24T00:00:00.000Z";
const COMMITS = 1_000;
const EVENTS = 1_000;

describe("the direct SQL execution used by integration tests", () => {
  useSqliteContractExecution("direct");
  let stateRoot = "";
  afterEach(() => rm(stateRoot, { recursive: true, force: true }));

  it("writes one request at a time like the one database worker in production, so two writers never lock each other out", async () => {
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-contract-execution-"));
    await mkdir(path.join(stateRoot, "data"));
    const file = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`,
      )
      .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
    database
      .prepare(
        `INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder', 1, 1, ?, '2026-12-25T00:00:00.000Z')`,
      )
      .run(LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, START);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now: () => START,
    });
    const inbox = repository.inbox();
    try {
      await repository.payloadStore(OWNER_ID, AGENT_ID).put(
        await createReferenceAdapterSet().payloadProtector.protect({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          ref: "summary",
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode("邮件的简要"),
          createdAt: START,
        } as never),
      );
      const commits = Array.from({ length: COMMITS }, (_, sequence) =>
        repository.commitStateAndEvents({
          command: {
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            idempotencyKey: createIdempotencyKey(`commit-${sequence}`),
            commandType: "contract.execution",
            commandFingerprint: `commit-${sequence}`,
          },
          state: { key: `state-${sequence}`, expectedRevision: null, value: { sequence } },
          events: [],
          resultRef: `state-${sequence}`,
          committedAt: START,
        }),
      );
      const failures: string[] = [];
      for (let event = 0; event < EVENTS; event += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        await inbox
          .enqueue({
            ownerId: OWNER_ID,
            agentId: AGENT_ID,
            id: `event-${event}`,
            sourceKind: "email",
            sourceRef: `mail-${event}`,
            sourceVersion: "1",
            externalContent: true,
            fromOwner: false,
            priority: 5,
            threadId: null,
            summaryRef: "summary",
            now: START,
          })
          .catch((error: unknown) => failures.push(String(error)));
      }
      await Promise.all(commits);
      expect(failures).toEqual([]);
    } finally {
      await repository.close();
    }
  });
});
