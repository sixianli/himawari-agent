import { readFileSync } from "node:fs";
import { JUDGMENT_KINDS } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";

const strings = readFileSync(
  "clients/apple/Sources/HimawariManage/Transfer/TransferStrings.swift",
  "utf8",
);
const body = strings.slice(
  strings.indexOf("static func judgmentName("),
  strings.indexOf("static func statusLevelValue("),
);

describe("names for judgments on the server status page", () => {
  it("cover every judgment the server can report as not answering", () => {
    const named = [...body.matchAll(/case "(\w+)": text\(/gu)].map((match) => match[1]);
    expect(named.sort()).toEqual([...JUDGMENT_KINDS].sort());
  });
});
