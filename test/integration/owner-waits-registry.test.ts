import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RunStopKind } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { ProductionApplePush } from "../../apps/agent-service/src/production-apple-push.ts";
import { repositoryRoot } from "../fixtures/product-path-harness.ts";

interface Proof {
  readonly file: string;
  readonly test: string;
}

type AskThroughPhone = Extract<keyof ProductionApplePush, `request${string}`>;

const RUN_STOPS_SURVIVE: Record<RunStopKind, readonly Proof[]> = {
  "runtime.suspended": [
    {
      file: "test/integration/owner-wait-across-restart.test.ts",
      test: "sends the approved action once and answers after $restarts restarts",
    },
    {
      file: "test/integration/browser-wait-across-restart.test.ts",
      test: "still takes the login typed on the phone after one restart, and still knows about it after another",
    },
  ],
  "runtime.handover_paused": [
    {
      file: "test/integration/browser-wait-across-restart.test.ts",
      test: "asks for the saved password again after the update instead of failing or reporting a refusal",
    },
  ],
};

const PHONE_ASKS_SURVIVE: Record<AskThroughPhone, Proof | { readonly noRoundWaits: string }> = {
  requestOpen: {
    file: "test/integration/device-actions.test.ts",
    test: "a reinstalled device gets its delivered actions back for reading only, and an action that never arrived expires",
  },
  requestVaultApproval: {
    file: "test/integration/browser-wait-across-restart.test.ts",
    test: "asks for the saved password again after the update instead of failing or reporting a refusal",
  },
  requestVaultCode: {
    file: "test/integration/vault-approval.test.ts",
    test: "closes what the owner was asked when a new version takes over, and says to ask again",
  },
  requestWidgetRefresh: {
    noRoundWaits: "it tells the home screen to redraw and asks the owner nothing",
  },
  requestMcpGrant: {
    noRoundWaits:
      "another app is signing in to Himawari from its own window, and starts the sign-in again",
  },
};

async function expectProof({ file, test }: Proof) {
  expect(await readFile(path.join(repositoryRoot, file), "utf8")).toContain(`"${test}"`);
}

describe("every way of stopping to wait for the owner has a test that a new version takes over", () => {
  it.each(Object.entries(RUN_STOPS_SURVIVE))("a round stopped by %s", async (_kind, proofs) => {
    expect(proofs.length).toBeGreaterThan(0);
    for (const proof of proofs) await expectProof(proof);
  });

  it("everything the service asks through the phone", async () => {
    const asks = Object.getOwnPropertyNames(ProductionApplePush.prototype).filter((name) =>
      name.startsWith("request"),
    );
    expect(Object.keys(PHONE_ASKS_SURVIVE).sort()).toEqual(asks.sort());
    for (const proof of Object.values(PHONE_ASKS_SURVIVE))
      if ("file" in proof) await expectProof(proof);
  });
});
