import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DEVELOPER_SCREENS } from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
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
