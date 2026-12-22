import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  PROCESS_STEP_TOOLS,
  processStep,
} from "../../packages/gateway-contracts/src/process-step.js";

const puck = fileURLToPath(
  new URL("../../clients/apple/Sources/HimawariChat/ChatPuck.swift", import.meta.url),
);
const cargoOfIcon: Readonly<Record<string, string>> = {
  world: "web",
  "world-search": "web",
  "file-pencil": "file",
};

function carriedInSwift(source: string): ReadonlyMap<string, string> {
  const body = source.slice(source.indexOf("func fetched(by tool:"));
  const cases = body
    .slice(0, body.indexOf("default:"))
    .matchAll(/case ((?:"\w+"(?:,\s*)?)+):\s*return \.(\w+)/gu);
  return new Map(
    [...cases].flatMap(([, names = "", cargo = ""]) =>
      [...names.matchAll(/"(\w+)"/gu)].map(([, name = ""]) => [name, cargo] as const),
    ),
  );
}

function expected(tool: string): string {
  if (tool === "mail_read") return "mail";
  return cargoOfIcon[processStep(tool, "zh-CN")?.icon ?? ""] ?? "pollen";
}

it("the bee fetches the globe, the letter or the paper for exactly the tools that do that work", () => {
  const carried = carriedInSwift(readFileSync(puck, "utf8"));
  const wrong = PROCESS_STEP_TOOLS.filter(
    (tool) => (carried.get(tool) ?? "pollen") !== expected(tool),
  ).map((tool) => `${tool}: App 里叼 ${carried.get(tool) ?? "pollen"}，应该叼 ${expected(tool)}`);
  expect(wrong, "改 ChatPuck.swift 的 AvatarCargo.fetched(by:)").toEqual([]);
});

it("the bee knows no tool that Himawari does not have", () => {
  const carried = carriedInSwift(readFileSync(puck, "utf8"));
  expect(carried.size).toBeGreaterThan(0);
  expect([...carried.keys()].filter((tool) => !PROCESS_STEP_TOOLS.includes(tool))).toEqual([]);
});
