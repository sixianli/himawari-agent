import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { APP_SCREEN_NAMES } from "../src/developer-screens/app-screens.js";
import { mainThreadFrames } from "../src/developer-screens/call-stack.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

async function swiftScreens(): Promise<string[]> {
  const her = await readFile(
    path.join(root, "clients/apple/Sources/HimawariManage/HerPage.swift"),
    "utf8",
  );
  const chat = await readFile(
    path.join(root, "clients/apple/Sources/HimawariChat/TranscriptCollection.swift"),
    "utf8",
  );
  const cases = her
    .split("var screen: String {")
    .slice(1)
    .flatMap((body) => [
      ...body
        .slice(0, body.indexOf("\n        }\n"))
        .matchAll(/case \.\w+(?:\([^:]*\))?: "([^"]+)"/g),
    ]);
  const fixed = [...`${her}\n${chat}`.matchAll(/static let screen = "([^"]+)"/g)];
  return [...cases, ...fixed].map((match) => match[1] as string);
}

describe("developer app screens", () => {
  it("has a Chinese name for every page the app measures scrolling on", async () => {
    const screens = await swiftScreens();
    expect(screens).toContain("chat");
    expect(screens).toContain("her");
    expect(screens).toContain("tasks-now");
    expect(screens).toContain("memory");
    expect(screens).toContain("past-changes");
    expect(screens.length).toBeGreaterThan(30);
    expect(screens.filter((screen) => !Object.hasOwn(APP_SCREEN_NAMES, screen))).toEqual([]);
  });

  it("reads the main thread from the top of the stack down, with or without the outer callStackTree", () => {
    const thread = {
      threadAttributed: true,
      callStackRootFrames: [
        {
          binaryName: "Himawari",
          binaryUUID: "APP",
          offsetIntoBinaryTextSegment: 165304,
          sampleCount: 1,
          subFrames: [
            { binaryName: "QuartzCore", sampleCount: 1 },
            { binaryName: "libdyld.dylib", offsetIntoBinaryTextSegment: 6948, sampleCount: 3 },
          ],
        },
      ],
    };
    const bare = JSON.stringify({ callStackPerThread: true, callStacks: [thread] });
    const wrapped = JSON.stringify({
      callStackTree: { callStackPerThread: true, callStacks: [thread] },
    });
    const expected = [
      { binary: "Himawari", uuid: "APP", offset: 165304, top: true },
      { binary: "libdyld.dylib", uuid: null, offset: 6948, top: false },
    ];
    expect(mainThreadFrames(bare)).toEqual(expected);
    expect(mainThreadFrames(wrapped)).toEqual(expected);
    expect(mainThreadFrames(null)).toEqual([]);
    expect(mainThreadFrames("not json")).toEqual([]);
    expect(mainThreadFrames(JSON.stringify({ callStacks: [{ callStackRootFrames: [] }] }))).toEqual(
      [],
    );
  });
});
