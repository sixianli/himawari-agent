import type { ApprovalRequest } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  BROWSER_MAC_AWAY_EVENT_KIND,
  BROWSER_MAC_BACK_EVENT_KIND,
  MacChromeCards,
  macChromeDisplay,
  macChromeWaits,
  pageToOpen,
} from "../src/production-mac-chrome-cards.js";
import type { ProductionInbox } from "../src/production-inbox.js";

type InboxItemInput = Parameters<ProductionInbox["submit"]>[0];

const TASK = "查 1 月 3 日东京到札幌的票";
const SITE = "sora-air.example";
const URL_ASKED = `https://${SITE}/flights`;

function card(status: string, extra: Record<string, unknown> = {}, state = "away") {
  return {
    id: "approval:away",
    status,
    intentSnapshot: { threadId: "thread:main" },
    display: {
      macChrome: { state, site: SITE, url: URL_ASKED, task: TASK, standingTitle: "" },
    },
    ...extra,
  } as unknown as ApprovalRequest;
}

function harness(options: { stored?: ApprovalRequest; macIsBack?: boolean } = {}) {
  const sent: InboxItemInput[] = [];
  const kept: unknown[] = [];
  const waits = macChromeWaits({
    keep: async (wait) => {
      kept.push(wait);
      return { resumed: options.macIsBack === true };
    },
    again: async () => undefined,
  });
  const cards = new MacChromeCards({ store: { getApproval: async () => options.stored }, waits });
  cards.attach(
    {
      submit: async (input: InboxItemInput) => {
        sent.push(input);
        return { accepted: true, entryId: "entry", duplicate: false } as never;
      },
    },
    { mainThread: { read: async () => "thread:main" }, openSubthread: async () => false },
  );
  return { cards, sent, kept };
}

describe("ADR 0381 decision 7: what the owner answers on the card for a Mac that is away", () => {
  it("a yes keeps the thing waiting for the Mac and tells Himawari not to claim it is working", async () => {
    const { cards, sent, kept } = harness();
    expect(await cards.answered(card("approved"))).toBe(true);
    expect(kept).toEqual([
      {
        approvalId: "approval:away",
        ability: "browser:mac",
        what: TASK,
        missing: "用户 Mac 的 Chrome 连上",
        progress: `还没打开 ${SITE}，用户同意等 Mac 连上后用它的 Chrome 打开`,
      },
    ]);
    expect(sent.map(({ sourceKind }) => sourceKind)).toEqual([BROWSER_MAC_AWAY_EVENT_KIND]);
    expect(sent[0]?.summary).toContain(TASK);
  });

  it("a Mac that came back before the yes starts at once, without first saying it will wait", async () => {
    const { cards, sent, kept } = harness({ macIsBack: true });
    expect(await cards.answered(card("approved"))).toBe(true);
    expect(kept).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("[reverse] a no and opening it oneself wait for nothing, and each says its own thing", async () => {
    const declined = harness();
    await declined.cards.answered(card("denied"));
    const opens = harness();
    await opens.cards.answered(card("denied", { ownerOpens: true }));
    expect(declined.kept).toEqual([]);
    expect(opens.kept).toEqual([]);
    expect(opens.sent[0]?.summary).toContain(URL_ASKED);
    expect(declined.sent[0]?.summary).not.toBe(opens.sent[0]?.summary);
  });

  it("[reverse] a card that is not about an away Mac is left to the others", async () => {
    const { cards, sent, kept } = harness();
    expect(await cards.answered(card("approved", {}, "connected"))).toBe(false);
    expect(await cards.answered(card("approved", { display: null }))).toBe(false);
    expect([...sent, ...kept]).toEqual([]);
  });

  it("the Mac coming back names the thing, the page and where to mark it done, only for a yes", async () => {
    const back = { approvalId: "approval:away", item: "o-0123456789", times: 3 };
    const agreed = harness({ stored: card("approved") });
    expect(await agreed.cards.back(back)).toBe(true);
    expect(agreed.sent[0]).toMatchObject({
      sourceKind: BROWSER_MAC_BACK_EVENT_KIND,
      sourceRef: "approval:away",
      sourceVersion: "3",
    });
    for (const words of [TASK, "o-0123456789", URL_ASKED])
      expect(agreed.sent[0]?.summary).toContain(words);
    for (const stored of [card("denied"), card("pending")]) {
      const other = harness({ stored });
      expect(await other.cards.back(back)).toBe(false);
      expect(other.sent).toEqual([]);
    }
    expect(await harness().cards.back(back)).toBe(false);
  });

  it("a long address loses its query before it loses its page", () => {
    const long = `${URL_ASKED}?q=${"a".repeat(600)}`;
    expect(pageToOpen(long)).toBe(URL_ASKED);
    expect(
      macChromeDisplay("zh-CN", { site: SITE, url: long, task: TASK, because: "asked" }).macChrome
        ?.url,
    ).toBe(URL_ASKED);
  });
});
