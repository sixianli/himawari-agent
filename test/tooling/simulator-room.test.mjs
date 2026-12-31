import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SIMULATOR_ROOM_MINUTES, simulatorRoom } from "../../scripts/ci/simulator-room.mjs";

describe("PR 上剩下的时间不够就不开模拟器", () => {
  const now = Date.parse("2026-12-30T23:08:59Z");
  const at = (minutes) => now / 1000 + minutes * 60;
  it("那次真的发生过的（运行 52855626236）：编完只剩 7 分 13 秒，不开，测试和截图都写明留到哪里", () => {
    const { room, lines } = simulatorRoom({
      units: ["ui:A/B/testOne"],
      scenes: "04-chat",
      until: 1798672572,
      now,
    });
    expect(room).toBe(false);
    expect(lines.join("\n")).toContain("UI_TEST_LEFT_FOR_MAIN ui:A/B/testOne");
    expect(lines.join("\n")).toContain("场景填 04-chat");
    expect(lines.at(-1)).toBe("SIMULATOR_NO_ROOM seconds_left=433 needed=660");
  });
  it("反向：时间够就开，什么都不留；刚好够也开，没有截图就不提截图", () => {
    for (const minutes of [SIMULATOR_ROOM_MINUTES, 20])
      expect(simulatorRoom({ units: ["ui:A/B/testOne"], until: at(minutes), now })).toEqual({
        room: true,
        lines: [`SIMULATOR_ROOM seconds_left=${minutes * 60}`],
      });
    expect(simulatorRoom({ units: [], until: at(1), now }).lines).toEqual([
      "SIMULATOR_NO_ROOM seconds_left=60 needed=660",
    ]);
  });
  it("从命令行跑，把结论写给后面的步骤", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "room-"));
    const output = path.join(folder, "output");
    writeFileSync(output, "");
    const ran = spawnSync(process.execPath, ["scripts/ci/simulator-room.mjs"], {
      encoding: "utf8",
      env: { ...process.env, UNITS: "[]", SCENES: "", TESTS_UNTIL: "1", GITHUB_OUTPUT: output },
    });
    expect(ran.status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("room=false\n");
    rmSync(folder, { recursive: true });
  });
});
