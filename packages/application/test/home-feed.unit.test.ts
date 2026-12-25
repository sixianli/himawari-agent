import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOME_FEED,
  type HomeCandidate,
  HomeFeedService,
  type HomeSource,
  orderHomeItems,
} from "../src/index.ts";

const NOW = "2026-11-12T03:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

function candidate(key: string, extra: Partial<HomeCandidate> = {}): HomeCandidate {
  return {
    key,
    kind: "heads_up",
    awaitsOwner: true,
    sentence: key,
    sentenceBasis: "recorded",
    target: { type: "mail", id: key, threadId: null, link: null },
    source: { type: "mail", from: null, label: null, threadId: null, decisionId: null, at: NOW },
    deadline: null,
    createdAt: at(-60),
    actions: [],
    ruleHit: false,
    dataClassification: "private",
    ...extra,
  };
}

function shuffled<T>(values: readonly T[], seed: number): T[] {
  const result = [...values];
  let state = seed;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const other = state % (index + 1);
    [result[index], result[other]] = [result[other] as T, result[index] as T];
  }
  return result;
}

function service(
  sources: readonly HomeSource[],
  settings = DEFAULT_HOME_FEED,
  failures: string[] = [],
  waitingCount: () => Promise<number> = async () => 0,
) {
  return new HomeFeedService({
    sources,
    waitingCount,
    settings,
    clock: { now: () => NOW },
    digest: (text) => {
      let hash = 0x811c9dc5;
      for (const character of text)
        hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 0x01000193) >>> 0;
      return hash.toString(16);
    },
    onSourceFailure: (source) => failures.push(source),
  });
}

const fixed = (
  name: HomeSource["name"],
  awaitsOwner: boolean,
  items: readonly HomeCandidate[],
  unread = 0,
): HomeSource => ({ name, awaitsOwner, read: async () => ({ items, unread }) });

describe("home feed ordering", () => {
  const candidates = [
    candidate("insight:rule", { ruleHit: true, createdAt: at(-600) }),
    candidate("insight:rule-due", { ruleHit: true, deadline: at(30) }),
    candidate("approval:soon", { kind: "approval", deadline: at(20) }),
    candidate("reminder:overdue", { deadline: at(-10) }),
    candidate("approval:later", { kind: "approval", deadline: at(3 * 1440) }),
    candidate("note:new", { kind: "problem", createdAt: at(-5) }),
    candidate("note:old", { kind: "problem", createdAt: at(-500) }),
    candidate("note:tie-b", { kind: "problem", createdAt: at(-90) }),
    candidate("note:tie-a", { kind: "problem", createdAt: at(-90) }),
    candidate("tidy:new", { kind: "done", awaitsOwner: false, createdAt: at(-1) }),
    candidate("run:old", { kind: "running", awaitsOwner: false, createdAt: at(-300) }),
  ];
  const expected = [
    ["insight:rule-due", "rule"],
    ["insight:rule", "rule"],
    ["reminder:overdue", "deadline"],
    ["approval:soon", "deadline"],
    ["approval:later", "awaiting"],
    ["note:new", "awaiting"],
    ["note:tie-a", "awaiting"],
    ["note:tie-b", "awaiting"],
    ["note:old", "awaiting"],
    ["tidy:new", "recency"],
    ["run:old", "recency"],
  ];

  it("puts rule hits first, then near deadlines, then the rest, then what does not wait for the owner", () => {
    expect(
      orderHomeItems(candidates, NOW, DEFAULT_HOME_FEED.deadlineLeadMinutes).map(
        ({ key, rank }) => [key, rank],
      ),
    ).toEqual(expected);
  });

  it("gives the same order whatever order the sources return rows in", () => {
    for (let seed = 1; seed <= 25; seed += 1)
      expect(
        orderHomeItems(shuffled(candidates, seed), NOW, DEFAULT_HOME_FEED.deadlineLeadMinutes).map(
          ({ key, rank }) => [key, rank],
        ),
      ).toEqual(expected);
  });

  it("stops raising a deadline once the lead time is set to zero and the deadline is still ahead", () => {
    const ordered = orderHomeItems(candidates, NOW, 0);
    expect(ordered.find(({ key }) => key === "approval:soon")?.rank).toBe("awaiting");
    expect(ordered.find(({ key }) => key === "reminder:overdue")?.rank).toBe("deadline");
  });

  it("never lets something that does not wait for the owner outrank something that does", () => {
    const ordered = orderHomeItems(
      [
        candidate("run:newest", { kind: "running", awaitsOwner: false, createdAt: at(0) }),
        candidate("note:ancient", { kind: "problem", createdAt: at(-99_999) }),
      ],
      NOW,
      DEFAULT_HOME_FEED.deadlineLeadMinutes,
    );
    expect(ordered.map(({ key }) => key)).toEqual(["note:ancient", "run:newest"]);
  });
});

describe("home feed count", () => {
  const awaiting = [candidate("insight:1"), candidate("approval:1", { kind: "approval" })];
  const others = [
    candidate("tidy:1", { kind: "done", awaitsOwner: false }),
    candidate("run:1", { kind: "running", awaitsOwner: false }),
  ];

  it("[ADR 0370] is the number of cards waiting for consent, whatever else the list holds", async () => {
    const read = await service(
      [fixed("mail", true, awaiting), fixed("done", false, others)],
      DEFAULT_HOME_FEED,
      [],
      async () => 7,
    ).read({ locale: "en" });
    expect(read.awaitingCount).toBe(7);
    expect(read.items).toHaveLength(4);
    expect(read.awaitingTruncated).toBe(false);
  });

  it("[ADR 0370] says the count could not be read and still answers with a number the installed apps can decode", async () => {
    const failures: string[] = [];
    const read = await service(
      [fixed("mail", true, awaiting)],
      DEFAULT_HOME_FEED,
      failures,
      async () => {
        throw new Error("down");
      },
    ).read({ locale: "en" });
    expect(read.awaitingCount).toBe(2);
    expect(read.items).toHaveLength(2);
    expect(read.incompleteSources).toEqual(["waiting"]);
    expect(failures).toEqual(["waiting"]);
  });

  it("ignores an awaiting flag that contradicts the source it came from", async () => {
    const read = await service([
      fixed("done", false, [candidate("tidy:lying", { kind: "done", awaitsOwner: true })]),
      fixed("mail", true, [candidate("insight:lying", { awaitsOwner: false })]),
    ]).read({ locale: "en" });
    expect(read.items).toEqual([]);
  });

  it("says so when the list is cut at the limit or a source could not read everything", async () => {
    const many = Array.from({ length: 7 }, (_, index) => candidate(`insight:${index}`));
    const cut = await service([fixed("mail", true, many), fixed("done", false, others)], {
      ...DEFAULT_HOME_FEED,
      awaitingLimit: 4,
    }).read({ locale: "en" });
    expect(cut.items.filter(({ awaitsOwner }) => awaitsOwner)).toHaveLength(4);
    expect(cut.awaitingTruncated).toBe(true);
    const unread = await service([fixed("reminders", true, awaiting, 12)]).read({ locale: "en" });
    expect(unread.awaitingTruncated).toBe(true);
  });

  it("lists one entry once when two sources return the same key", async () => {
    const read = await service([
      fixed("mail", true, [candidate("insight:1")]),
      fixed("reminders", true, [candidate("insight:1")]),
    ]).read({ locale: "en" });
    expect(read.items).toHaveLength(1);
  });

  it("names a source that failed or says its own answer is incomplete", async () => {
    const failures: string[] = [];
    const read = await service(
      [
        fixed("mail", true, awaiting),
        {
          name: "approvals",
          awaitsOwner: true,
          read: async () => {
            throw new Error("down");
          },
        },
        {
          name: "reminders",
          awaitsOwner: true,
          read: async () => ({ items: [], unread: 0, incomplete: true }),
        },
      ],
      DEFAULT_HOME_FEED,
      failures,
    ).read({ locale: "en" });
    expect(read.incompleteSources).toEqual(["approvals", "reminders"]);
    expect(read.items).toHaveLength(2);
    expect(failures).toEqual(["approvals"]);
  });

  it("keeps an awaiting entry even when something that does not wait shares its key and was read first", async () => {
    const read = await service([
      fixed("done", false, [candidate("shared:1", { kind: "done", awaitsOwner: false })]),
      fixed("mail", true, [candidate("shared:1")]),
    ]).read({ locale: "en" });
    expect(read.items.map(({ awaitsOwner }) => awaitsOwner)).toEqual([true]);
  });
});

describe("home feed revision", () => {
  it("stays the same for the same entries and changes when an entry changes", async () => {
    const first = await service([fixed("mail", true, [candidate("insight:1")])]).read({
      locale: "en",
    });
    const again = await service([fixed("mail", true, [candidate("insight:1")])]).read({
      locale: "en",
    });
    const changed = await service([
      fixed("mail", true, [candidate("insight:1", { sentence: "other" })]),
    ]).read({ locale: "en" });
    expect(again.revision).toBe(first.revision);
    expect(changed.revision).not.toBe(first.revision);
  });
});
