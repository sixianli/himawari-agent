import { describe, expect, it } from "vitest";
import type { BrowserComputer } from "../../apps/agent-service/src/production-browser-tools.js";
import {
  browserTools,
  call,
  endRun,
  installBrowserToolHarness,
  pending,
  pendingAll,
  resource,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { AGENT_ID, OWNER_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const CART = "https://shop.example/cart";
const PAGE = { url: CART, title: "购物车" };
const CARD = {
  title: "购物车放好了，等你付款",
  rows: [{ label: "合计", value: "860 日元" }],
  shares: [],
  also: [],
};

function scripted(answers: Record<string, unknown>): BrowserComputer {
  return {
    exec: async ({ stdin }) => {
      const { action } = JSON.parse(new TextDecoder().decode(stdin)) as { action: string };
      return {
        exitCode: 0,
        stdout: new TextEncoder().encode(JSON.stringify(answers[action] ?? { ok: true })),
        stderr: new Uint8Array(),
        truncated: false,
      };
    },
  };
}

const showing = { ok: true, page: PAGE, text: "牛奶 2 盒", loaded: true };

async function statusOf(id: string) {
  const all = await resource.repository.authorizationStore().listApprovals(OWNER_ID, AGENT_ID);
  return all.find((approval) => approval.id === id)?.status;
}

describe("[ADR-0381] a card that waits for the owner after the turn is over", () => {
  it("tells the model the page was shut in between, instead of doing the step blind", async () => {
    const tools = browserTools({
      computer: scripted({
        open: showing,
        click: { ok: false, error: { code: "BROWSER_PAGE_REOPENED", detail: "shop.example" } },
      }),
    });
    await use(call("open-cart", { action: "open", url: CART }), tools);
    await expect(use(call("click", { action: "click", ref: "e3" }), tools)).rejects.toMatchObject({
      code: "BROWSER_PAGE_REOPENED",
      note: expect.stringContaining("这一步没有做"),
    });
  });

  it("takes the owner's answer to the hand-over card, and no answer to any other card", async () => {
    const tools = browserTools({ computer: scripted({ open: showing, status: showing }) });
    await use(call("open-again", { action: "open", url: CART }), tools);
    const left = await use(
      call("leave", { action: "hand_over", reason: "购物车里是牛奶 2 盒，差你付款。", card: CARD }),
      tools,
    );
    expect(left.value).toMatchObject({ outcome: "left", page: PAGE });
    const handOver = await pending();
    const refused = {
      ok: false,
      error: { code: "BROWSER_SIGNED_IN_SITE", detail: "shop.example" },
    };
    const signedInTools = browserTools({ computer: scripted({ open: refused, status: showing }) });
    await expect(
      use(call("site", { action: "open", url: CART }), signedInTools),
    ).rejects.toBeInstanceOf(Stopped);
    const siteCard = (await pendingAll()).find(({ id }) => id !== handOver.id);
    if (!siteCard) throw new Error("the site card is missing");

    endRun();

    await expect(respond(siteCard, "approved")).rejects.toMatchObject({
      code: "PORT_NOT_AUTHORITATIVE",
    });
    await respond(handOver, "approved");
    expect(await statusOf(handOver.id)).toBe("approved");
    expect(await statusOf(siteCard.id)).toBe("pending");
  });
});
