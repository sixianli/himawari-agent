import { rm } from "node:fs/promises";
import path from "node:path";
import { typedSecret } from "@himawari-agent/sensitive-capture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { payloadOf } from "../../apps/admin-cli/src/run-trace-export.ts";
import { readConversations } from "../../scripts/operations/masking-gap.mjs";
import {
  countTypedSecrets,
  report,
  type TypedSecretCount,
  typedRules,
} from "../../scripts/operations/typed-secret-count.mjs";
import { repositoryRoot } from "../fixtures/product-path-harness.ts";
import { seedThread } from "./chat-export-fixture.ts";
import { openSide, type Side } from "./data-export-fixture.ts";

const MADE_UP = "Blue7River";
const NOW = Date.parse("2026-11-20T00:00:00.000Z");

let side: Side;
let result: TypedSecretCount;
let lines: string[];

describe("typed secret count over stored conversations", () => {
  beforeAll(async () => {
    side = await openSide("typed-secret-count");
    await seedThread(side, "thread-typed", {
      messages: [
        { text: "帮我登录", role: "owner" },
        { text: `我记得密码是${MADE_UP}`, role: "agent" },
        { text: `<reply to="m1"/>\n${MADE_UP}`, role: "owner" },
        { text: `密码是${MADE_UP}，看看有没有新券`, role: "owner" },
        {
          text: '看看这个\n\n<file name="a1.png" ref="payload:a1b2c3d4" bytes="12" kind="image"/>',
          role: "owner",
        },
        { text: "sunflower", role: "owner" },
      ],
    });
    const { spoken, counts } = await readConversations({
      database: side.database,
      scope: { ownerId: side.ownerId, agentId: side.agentId },
      protector: side.protector,
      payloadOf,
    });
    const rules = await typedRules(repositoryRoot, path.join(side.directory, "built"));
    result = countTypedSecrets({ spoken, typedSecret: rules.typedSecret, now: NOW });
    lines = [];
    report(result, counts, (line) => lines.push(line));
  });

  afterAll(async () => {
    side.database.close();
    await rm(side.directory, { recursive: true });
  });

  it("counts only what the owner typed, without the tags the app adds around it", () => {
    expect(result.all).toEqual({
      said: 5,
      stopped: 2,
      whole: 1,
      inside: 1,
      wouldStopWithCard: 3,
      percent: 40,
    });
    expect(result.recent).toEqual({ days: 30, ...result.all });
  });

  it("prints no piece of a message", () => {
    const printed = lines.join("\n");
    expect(lines).toHaveLength(4);
    for (const text of [MADE_UP, MADE_UP.slice(0, 3), "sunflower", "登录"])
      expect(printed).not.toContain(text);
    for (const line of lines) expect(line).toMatch(/^OPS_TYPED_[A-Z]+ \{/u);
  });

  it("[reverse] stops nothing in everyday messages and keeps old ones out of the recent share", () => {
    const at = "2026-10-01T00:00:00.000Z";
    const quiet = countTypedSecrets({
      spoken: [["好的", "帮我查 RTX4090 多少钱"].map((text) => ({ at, role: "user", text }))],
      typedSecret,
      now: NOW,
    });
    expect(quiet.all).toMatchObject({ said: 2, stopped: 0, percent: 0 });
    expect(quiet.recent).toMatchObject({ said: 0, percent: 0 });
    expect(quiet.rows).toEqual([]);
  });
});
