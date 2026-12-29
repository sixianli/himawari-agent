import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DEVELOPER_SCREENS } from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
import { WAKE_NAMES } from "../src/developer-screens/wakes.js";
import { BUILT_DEVELOPER_SCREENS } from "../src/production-developer-control.js";

const SOURCES = path.resolve(import.meta.dirname, "../src");

async function linkedScreens(): Promise<Map<string, string[]>> {
  const files = [
    ...(await readdir(path.join(SOURCES, "developer-screens"))).map((name) =>
      path.join(SOURCES, "developer-screens", name),
    ),
    path.join(SOURCES, "production-developer-control.ts"),
  ].filter((file) => file.endsWith(".ts"));
  const linked = new Map<string, string[]>();
  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const match of source.matchAll(/screen: "([a-z]+)"/gu)) {
      const screen = match[1] ?? "";
      linked.set(screen, [...(linked.get(screen) ?? []), path.basename(file)]);
    }
  }
  return linked;
}

describe("I-261215-8jxi: every page of the developer prototype is built", () => {
  it("builds every page the contract names", () => {
    expect(DEVELOPER_SCREENS.filter((screen) => !BUILT_DEVELOPER_SCREENS.has(screen))).toEqual([]);
  });

  it("links rows only to pages that are built", async () => {
    const linked = await linkedScreens();
    expect([...linked].filter(([screen]) => !BUILT_DEVELOPER_SCREENS.has(screen as never))).toEqual(
      [],
    );
  });
});

describe("[ADR-0386] 每一种叫醒主对话的事都有中文说法", () => {
  it("names every inbox event kind the service declares", async () => {
    const names = (await readdir(SOURCES)).filter((name) => name.endsWith(".ts"));
    const kinds = (
      await Promise.all(names.map((name) => readFile(path.join(SOURCES, name), "utf8")))
    ).flatMap((source) =>
      [...source.matchAll(/export const [A-Z_]+_EVENT_KIND =\s*"([a-z_]+)"/gu)].map(
        (match) => match[1] ?? "",
      ),
    );
    expect(kinds).toContain("review");
    expect(kinds.filter((kind) => !(kind in WAKE_NAMES))).toEqual([]);
  });
});
