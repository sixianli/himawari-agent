import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { developerScreenSnapshotPayloadSchema } from "../../packages/gateway-contracts/src/developer-screens.ts";

describe("[ADR-0386] App 的演示页和服务器的契约一致", () => {
  const source = readFileSync(
    new URL(
      "../../clients/apple/Sources/HimawariManage/Developer/DeveloperDemo.swift",
      import.meta.url,
    ),
    "utf8",
  );
  const pages = [...source.matchAll(/^ {8}"([^"\n]+)": #"""\n(.*?)\n {8}"""#/gmsu)].map(
    ([, name, json]) => ({ name, page: JSON.parse(json ?? "") as { payload: unknown } }),
  );

  it("两套演示数据都读得到", () => {
    expect(pages.filter(({ name }) => name === "home|")).toHaveLength(2);
    expect(pages.length).toBeGreaterThan(60);
  });

  it.each(pages)("$name 是服务器真会给的样子", ({ page }) => {
    expect(developerScreenSnapshotPayloadSchema.parse(page.payload)).toEqual(page.payload);
  });
});
