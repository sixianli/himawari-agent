import { readFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import type WebSocket from "ws";
import type {
  PendingApproval,
  ProductPathDevice,
} from "../../test/fixtures/product-path-device-client.ts";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";

const SITES = "scripts/operations/browser-errand-sites.json";
const WAIT_MS = 60_000;
const POLL_MS = 100;
const MOST_TABS_TO_A_BOX = 20;

export interface OwnerAnswer {
  readonly kind: "approved" | "handOver" | "signIn";
  readonly capabilityRef: string;
  readonly title: string;
}

export type OwnerAtHand = (
  device: ProductPathDevice,
  threadId: string,
  approval: PendingApproval,
) => Promise<OwnerAnswer>;

export interface PublicTestAccount {
  readonly name: string;
  readonly word: string;
  readonly signedInUrl: RegExp;
}

type HandOver = NonNullable<NonNullable<PendingApproval["display"]>["handOver"]> & {
  readonly signIn?: { readonly host: string; readonly fields: readonly string[] };
};

async function readPublicTestAccount(): Promise<PublicTestAccount> {
  const { signIn } = JSON.parse(readFileSync(path.join(repositoryRoot, SITES), "utf8")) as {
    signIn: { url: string; shown: string; done: { url: string } };
  };
  const proxied = process.env["HTTPS_PROXY"] || process.env["https_proxy"];
  const page = await proxiedFetch(
    signIn.url,
    proxied ? { dispatcher: new EnvHttpProxyAgent() } : {},
  );
  const words = (await page.text()).replace(/<[^>]+>/gu, "");
  const shown = new RegExp(signIn.shown, "u").exec(words)?.groups;
  if (!shown?.["name"] || !shown["word"])
    throw new Error(`BROWSER_ERRANDS_NO_TEST_ACCOUNT ${signIn.url} ${page.status}`);
  return {
    name: shown["name"],
    word: shown["word"],
    signedInUrl: new RegExp(signIn.done.url, "u"),
  };
}

function inbox(socket: WebSocket) {
  const messages: Record<string, unknown>[] = [];
  let lost: Error | null = null;
  socket.on("error", (error) => {
    lost = error;
  });
  socket.on("close", (code) => {
    lost ??= new Error(`BROWSER_ERRANDS_LIVE_CLOSED ${code}`);
  });
  socket.on("message", (data) => {
    const message = JSON.parse(String(data)) as Record<string, unknown>;
    messages.push(message);
    if (message["type"] === "end")
      lost = new Error(`BROWSER_ERRANDS_LIVE_ENDED ${message["reason"]}`);
    if (message["type"] === "frame") socket.send(JSON.stringify({ type: "ack" }));
  });
  return async (type: string, where: (message: Record<string, unknown>) => boolean) => {
    const deadline = Date.now() + WAIT_MS;
    while (lost === null && Date.now() < deadline) {
      const index = messages.findIndex((message) => message["type"] === type && where(message));
      if (index >= 0) return messages.splice(index, 1)[0] as Record<string, unknown>;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error(
      `BROWSER_ERRANDS_OWNER_SAW_NO_${type.toUpperCase()}`,
      lost ? { cause: lost } : {},
    );
  };
}

export async function signInThroughTheLiveView(
  socket: WebSocket,
  account: PublicTestAccount,
): Promise<void> {
  try {
    const next = inbox(socket);
    const send = (message: unknown) => socket.send(JSON.stringify(message));
    await next("ready", () => true);
    await next("frame", () => true);
    send({ type: "control", mode: "takeover" });
    await next("control", (message) => message["mode"] === "takeover");
    await next("focus", () => true);
    let inFirstBox = false;
    for (let press = 0; press < MOST_TABS_TO_A_BOX && !inFirstBox; press += 1) {
      send({ type: "key", key: "Tab" });
      inFirstBox = (await next("focus", () => true))["editable"] === true;
    }
    if (!inFirstBox) throw new Error("BROWSER_ERRANDS_OWNER_FOUND_NO_BOX");
    send({ type: "text", text: account.name });
    send({ type: "key", key: "Tab" });
    send({ type: "text", text: account.word });
    send({ type: "key", key: "Enter" });
    await next("frame", (message) => account.signedInUrl.test(String(message["url"] ?? "")));
    send({ type: "control", mode: "view" });
    await next("control", (message) => message["mode"] === "view");
  } finally {
    socket.close();
  }
}

async function typeOnThePhone(
  device: ProductPathDevice,
  threadId: string,
  fields: readonly string[],
  account: PublicTestAccount,
): Promise<void> {
  const typed = new Map([
    ["username", account.name],
    ["password", account.word],
  ]);
  const values = Object.fromEntries(fields.map((field) => [field, typed.get(field) ?? ""]));
  const filled = await device.post("browser/sign-in", { threadId, values });
  if (filled.status !== 200)
    throw new Error(`BROWSER_ERRANDS_SIGN_IN_REFUSED ${filled.status} ${fields.join(",")}`);
}

export function ownerWhoSignsIn(): OwnerAtHand {
  let account: Promise<PublicTestAccount> | null = null;
  return async (device, threadId, approval) => {
    const handOver = (approval.display?.handOver ?? null) as HandOver | null;
    const answer = {
      capabilityRef: approval.intent.capabilityRef,
      title: approval.display?.displayTitle ?? "",
    };
    if (handOver === null) {
      await device.approve(approval);
      return { kind: "approved", ...answer };
    }
    account ??= readPublicTestAccount();
    if (handOver.signIn)
      await typeOnThePhone(device, threadId, handOver.signIn.fields, await account);
    else
      await signInThroughTheLiveView(
        device.browserLive(
          threadId,
          `browser=${handOver.browser}&card=${approval.approvalRequestId}&maxHeight=844&maxWidth=390&quality=50`,
        ),
        await account,
      );
    await device.approve(approval);
    return { kind: handOver.signIn ? "signIn" : "handOver", ...answer };
  };
}
