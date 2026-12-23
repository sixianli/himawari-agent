import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { billedMails, MailAllowance } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const first = { ownerId: createOwnerId("owner-first"), agentId: createAgentId("agent-first") };
const second = { ownerId: createOwnerId("owner-second"), agentId: createAgentId("agent-second") };
const signal = AbortSignal.timeout(60_000);

describe("what one mail counts as on Oracle's bill", () => {
  it.each([
    [1, 0, 1],
    [1, 2_000_000, 1],
    [1, 2_000_001, 2],
    [3, 1_000, 3],
    [2, 5_000_000, 6],
  ])("%i recipients and %i bytes make %i mails", (recipients, bytes, mails) => {
    expect(billedMails(recipients, bytes)).toBe(mails);
  });
});

describe("never sending past the free mails", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture(price: { free: number | undefined }) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-mail-allowance-"));
    directories.push(stateRoot);
    await mkdir(path.join(stateRoot, "data"));
    const file = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    for (const { ownerId, agentId } of [first, second]) {
      database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
      database
        .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
        .run(agentId, ownerId);
    }
    database.close();
    const clock = { value: "2026-12-22T00:00:00.000Z" };
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now: () => clock.value,
    });
    closers.push(() => repository.close());
    const allowance = new MailAllowance({
      store: repository.mailAllowance(),
      clock: { now: () => clock.value },
      readFreeMails: async () => price.free,
    });
    const reserve = (id: string, recipients = 1, scope = first) =>
      allowance.reserve({ ...scope, id, recipients, bytes: 1_000, signal });
    return { allowance, clock, price, reserve };
  }

  it("stops at the last free mail and says when it can send again", async () => {
    const { reserve } = await fixture({ free: 1 });
    expect(await reserve("one")).toEqual({ kind: "reserved", mails: 1 });
    expect(await reserve("two")).toEqual({
      kind: "used_up",
      free: 1,
      again: "2027-01-01T00:00:00.000Z",
    });
  });

  it("starts over in the next month", async () => {
    const { clock, reserve } = await fixture({ free: 1 });
    await reserve("one");
    clock.value = "2026-12-31T23:59:59.999Z";
    expect((await reserve("two")).kind).toBe("used_up");
    clock.value = "2027-01-01T00:00:00.000Z";
    expect((await reserve("three")).kind).toBe("reserved");
  });

  it("does not send a mail that only partly fits", async () => {
    const { reserve } = await fixture({ free: 3 });
    await reserve("one", 2);
    expect((await reserve("two", 2)).kind).toBe("used_up");
    expect((await reserve("three", 1)).kind).toBe("reserved");
  });

  it("counts everyone on the server together, because there is one bill", async () => {
    const { reserve } = await fixture({ free: 1 });
    await reserve("one", 1, first);
    expect((await reserve("two", 1, second)).kind).toBe("used_up");
  });

  it("gives the count back when a mail was not taken", async () => {
    const { allowance, reserve } = await fixture({ free: 1 });
    await reserve("one");
    await allowance.release("one");
    expect((await reserve("two")).kind).toBe("reserved");
  });

  it("sends nothing once mails cost money", async () => {
    const { price, reserve } = await fixture({ free: 3 });
    await reserve("one");
    price.free = 0;
    expect((await reserve("two")).kind).toBe("used_up");
  });

  it("goes by this month's last reading when the price cannot be read", async () => {
    const { clock, price, reserve } = await fixture({ free: 2 });
    await reserve("one");
    price.free = undefined;
    expect((await reserve("two")).kind).toBe("reserved");
    expect((await reserve("three")).kind).toBe("used_up");
    clock.value = "2027-01-05T00:00:00.000Z";
    expect(await reserve("four")).toEqual({ kind: "price_unknown" });
  });
});
