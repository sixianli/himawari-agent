import { openQualifiedDatabase, schemaCatalog } from "@himawari-agent/persistence-sqlite";
import { describe, expect, it } from "vitest";
import { neighbour, scope, usePhoneCallStore } from "./phone-calls.fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const NOON = "2026-12-24T03:00:00.000Z";
const LATER = "2026-12-24T03:30:00.000Z";
const NEXT_MONTH = "2027-01-01T00:00:00.000Z";
const SHOP = "+81300000000";

describe("the record of Himawari's phone calls", () => {
  useSqliteContractExecution("direct");
  const phoneCallStore = usePhoneCallStore();

  async function fixture() {
    const { store: calls, payloads, protector } = await phoneCallStore(() => NOON);
    let contents = 0;
    const written = async (words: string) => {
      contents += 1;
      const ref = `phone-call:${contents}`;
      await payloads.put(
        await protector.protect({
          ...scope,
          ref,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(words),
          createdAt: NOON,
        }),
      );
      return ref;
    };
    const planned = async (id: string, callAt = NOON, triesAllowed = 2, number = "+81335411151") =>
      calls.add({
        ...scope,
        id,
        threadId: null,
        direction: "placed",
        number,
        contentRef: await written(`card ${id}`),
        progress: { kind: "waiting", callAt },
        triesAllowed,
        heldYenHundredths: 2_112,
        now: NOON,
      });
    return { calls, planned, written };
  }

  it("[ADR-0402] says of every phone table what it holds and when it goes", async () => {
    const { file } = await phoneCallStore(() => NOON);
    const database = openQualifiedDatabase(file);
    const tables = database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'phone_%'")
      .all()
      .map((row) => (row as { readonly name: string }).name);
    database.close();
    const described = schemaCatalog.filter(({ table }) => table.startsWith("phone_"));
    expect(tables.length).toBeGreaterThan(0);
    expect(described.map(({ table }) => table).sort()).toEqual(tables.sort());
  });

  it("[ADR-0402] knows a shop that calls back by the number it dialled last, and nobody else's", async () => {
    const { calls, planned, written } = await fixture();
    await planned("sushi 1");
    await planned("sushi 2");
    await planned("hair", NOON, 2, "+81300000000");
    await calls.add({
      ...scope,
      id: "sushi calls back",
      threadId: null,
      direction: "received",
      number: "+81335411151",
      contentRef: await written("message"),
      progress: { kind: "calling", since: NOON },
      triesAllowed: 1,
      heldYenHundredths: 0,
      now: LATER,
    });
    const placedTo = (number: string, whose = scope) => calls.lastPlacedTo({ ...whose, number });
    expect(await placedTo("+81335411151")).toMatchObject({ id: "sushi 2" });
    expect(await placedTo("+81312345678")).toBeUndefined();
    expect(await placedTo("+81335411151", neighbour)).toBeUndefined();
  });

  it("[ADR-0402] dials only what is due, tries again when nobody answers, and never beyond the card", async () => {
    const { calls, planned, written } = await fixture();
    await planned("sushi");
    await planned("hair", LATER);
    expect((await calls.listDue({ ...scope, now: NOON, limit: 10 })).map(({ id }) => id)).toEqual([
      "sushi",
    ]);
    expect(await calls.nextCallAt(scope)).toBe(NOON);
    expect(await calls.start({ ...scope, id: "sushi", now: NOON })).toMatchObject({
      progress: { kind: "calling", since: NOON },
      tries: 1,
    });
    expect(await calls.start({ ...scope, id: "sushi", now: NOON })).toBeUndefined();
    expect((await calls.listRunning(scope)).map(({ id }) => id)).toEqual(["sushi"]);
    const missed = { ...scope, id: "sushi", yenHundredths: 0, callAt: LATER };
    expect(
      await calls.tryAgainAt({ ...missed, contentRef: await written("no answer") }),
    ).toMatchObject({ progress: { kind: "waiting", callAt: LATER } });
    expect(await calls.start({ ...scope, id: "sushi", now: LATER })).toMatchObject({ tries: 2 });
    expect(
      await calls.tryAgainAt({ ...missed, contentRef: await written("no answer") }),
    ).toBeUndefined();
    const over = {
      ...scope,
      id: "sushi",
      contentRef: await written("booked"),
      yenHundredths: 1_056,
      now: LATER,
    };
    expect(await calls.finish(over)).toMatchObject({
      progress: { kind: "over", endedAt: LATER },
      contentRef: over.contentRef,
      yenHundredths: 1_056,
      heldYenHundredths: 0,
    });
    expect(await calls.finish(over)).toBeUndefined();
    const untold = async () =>
      (await calls.listUntold({ ...scope, limit: 10 })).map(({ id }) => id);
    expect(await untold()).toEqual(["sushi"]);
    await calls.markTold({ ...scope, id: "sushi", now: LATER });
    expect(await untold()).toEqual([]);
    expect(await calls.start({ ...scope, id: "sushi", now: LATER })).toBeUndefined();
  });

  it("[ADR-0402] counts what calls still to come may cost, and only in the month they fall in", async () => {
    const { calls, planned, written } = await fixture();
    await planned("sushi");
    await planned("hair", LATER);
    await planned("new year", NEXT_MONTH);
    const month = { ...scope, from: "2026-12-01T00:00:00.000Z", to: NEXT_MONTH };
    expect(await calls.yenHundredthsBetween(month)).toEqual({
      spentHundredths: 0,
      heldHundredths: 4_224,
    });
    await calls.start({ ...scope, id: "sushi", now: NOON });
    await calls.finish({
      ...scope,
      id: "sushi",
      contentRef: await written("booked"),
      yenHundredths: 1_056,
      now: LATER,
    });
    expect(await calls.yenHundredthsBetween(month)).toEqual({
      spentHundredths: 1_056,
      heldHundredths: 2_112,
    });
    expect(await calls.yenHundredthsBetween({ ...month, ...neighbour })).toEqual({
      spentHundredths: 0,
      heldHundredths: 0,
    });
  });

  it("[ADR-0402] shows one owner's calls only to that owner, newest first, page by page", async () => {
    const { calls, planned } = await fixture();
    for (const id of ["a", "b", "c"]) await planned(id);
    const first = await calls.list({ ...scope, before: null, limit: 2 });
    expect(first.map(({ id }) => id)).toEqual(["c", "b"]);
    const [, last] = first;
    if (!last) throw new Error("no page");
    expect((await calls.list({ ...scope, before: last, limit: 2 })).map(({ id }) => id)).toEqual([
      "a",
    ]);
    expect(await calls.list({ ...neighbour, before: null, limit: 10 })).toEqual([]);
    expect(await calls.read({ ...neighbour, id: "a" })).toBeUndefined();
    expect(
      await calls.finish({ ...neighbour, id: "a", contentRef: "x", yenHundredths: 0, now: NOON }),
    ).toBeUndefined();
  });

  it("[ADR-0402] remembers shops that take no AI calls until the owner lets it ring them again", async () => {
    const { calls } = await fixture();
    const refusal = { number: SHOP, shop: "鮨みなと" };
    await calls.shopRefusedAi({ ...scope, ...refusal, now: NOON });
    await calls.shopRefusedAi({ ...scope, ...refusal, now: LATER });
    expect(await calls.listRefusals(scope)).toEqual([{ ...refusal, refusedAt: LATER }]);
    expect(await calls.refusal({ ...scope, number: SHOP })).toMatchObject(refusal);
    expect(await calls.refusal({ ...neighbour, number: SHOP })).toBeUndefined();
    await calls.forgetRefusal({ ...scope, number: SHOP });
    expect(await calls.refusal({ ...scope, number: SHOP })).toBeUndefined();
  });

  it("[ADR-0402] switching the phone off and on keeps the monthly limit the owner chose", async () => {
    const { calls } = await fixture();
    expect(await calls.settings(scope)).toEqual({ pausedAt: null, mostYenAMonth: null });
    await calls.setMostYenAMonth({ ...scope, mostYenAMonth: 3_000 });
    await calls.setPaused({ ...scope, paused: true, now: NOON });
    expect(await calls.setPaused({ ...scope, paused: true, now: LATER })).toEqual({
      pausedAt: NOON,
      mostYenAMonth: 3_000,
    });
    expect(await calls.setPaused({ ...scope, paused: false, now: LATER })).toEqual({
      pausedAt: null,
      mostYenAMonth: 3_000,
    });
  });
});
