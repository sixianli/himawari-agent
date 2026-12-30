import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach } from "vitest";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

export const scope = {
  ownerId: createOwnerId("owner-phone"),
  agentId: createAgentId("agent-phone"),
};
export const neighbour = {
  ownerId: createOwnerId("owner-else"),
  agentId: createAgentId("agent-else"),
};

export function usePhoneCallStore() {
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });
  return async (now: () => string) => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-phone-calls-"));
    directories.push(stateRoot);
    await mkdir(path.join(stateRoot, "data"));
    const file = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    for (const { ownerId, agentId } of [scope, neighbour]) {
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(agentId, ownerId);
    }
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now,
    });
    closers.push(() => repository.close());
    return {
      file,
      repository,
      store: repository.phoneCalls(),
      payloads: repository.payloadStore(scope.ownerId, scope.agentId),
      protector: createReferenceAdapterSet().payloadProtector,
    };
  };
}
