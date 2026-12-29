import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  readSchemas,
  STILL_INSTALLED_DAYS,
  shippedAppProblems,
  shippedCommits,
} from "../../scripts/check-shipped-app-contracts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const current = readSchemas(path.join(root, "packages/gateway-contracts/src"));
const HEALTH = "perception.health.snapshot";
const APP_519 = `
struct HealthOverviewSnapshot: Codable {
    let days: [HealthDayView]
    let shownDays: Int
    let latestDay: String?
}
struct HealthDayView: Codable { let day: String }
func health() { query("perception.health.read") }
`;

const FIELDS_OF_519 = {
  days: {
    type: "array",
    items: { type: "object", properties: { day: { type: "string" } }, required: ["day"] },
  },
  shownDays: { type: "integer" },
  latestDay: { anyOf: [{ type: "string" }, { type: "null" }] },
};
const shipped = structuredClone(current);
Object.assign(shipped.v2[HEALTH].payload.properties, FIELDS_OF_519);
shipped.v2[HEALTH].payload.required.push(...Object.keys(FIELDS_OF_519));

function without(change) {
  const next = structuredClone(shipped);
  change(next.v2);
  return next;
}

const problems = (server, swift = APP_519) =>
  shippedAppProblems({ shipped, current: server, swift });

describe("[I-261224-a864] the server keeps answering TestFlight builds already on the phone", () => {
  it("reports the two fields whose removal left the health page of build 519 unreadable", () => {
    const server = without((types) => {
      const { properties } = types[HEALTH].payload;
      delete properties.days;
      delete properties.shownDays;
      delete properties.latestDay;
    });
    expect(problems(server)).toEqual([`${HEALTH}.days 没有了`, `${HEALTH}.shownDays 没有了`]);
  });

  it("reports a changed type, a value that may now be null, and a change deep inside a list", () => {
    const server = without((types) => {
      const { properties } = types[HEALTH].payload;
      properties.shownDays = { type: "string" };
      properties.days.items.properties.day = { anyOf: [{ type: "string" }, { type: "null" }] };
    });
    expect(problems(server)).toEqual([
      `${HEALTH}.days[].day 以前一定有值，现在可能是 null`,
      `${HEALTH}.shownDays 的类型从 integer 变成了 string`,
    ]);
  });

  it("reports a request the build sends that the server stops taking", () => {
    const gone = without((types) => {
      delete types["perception.health.read"];
    });
    expect(problems(gone)).toEqual(["perception.health.read 服务器不再认"]);
    const stricter = without((types) => {
      const { payload } = types["perception.health.read"];
      payload.properties.from = { type: "string" };
      payload.required.push("from");
    });
    expect(problems(stricter)).toEqual(["perception.health.read.from 成了必填，旧包不会带"]);
  });

  it("[ADR-0398] takes a new request field the build may leave out, until the server insists on it", () => {
    const takes = without((types) => {
      types["perception.health.read"].payload.properties.from = { type: "string" };
    });
    expect(problems(takes)).toEqual([]);
    const insists = structuredClone(takes);
    insists.v2["perception.health.read"].payload.required.push("from");
    expect(shippedAppProblems({ shipped: takes, current: insists, swift: APP_519 })).toEqual([
      "perception.health.read.from 成了必填，旧包不会带",
    ]);
  });

  it("[ADR-0398] reports an answer field the server may now leave out although the build counts on it", () => {
    const server = without((types) => {
      const { payload } = types[HEALTH];
      payload.required = payload.required.filter((name) => name !== "shownDays");
    });
    expect(problems(server)).toEqual([`${HEALTH}.shownDays 以前一定有，现在可能不带`]);
  });

  it("tells what a screen lays out from what the app decodes when both use the same name", () => {
    const server = without((types) => {
      delete types[HEALTH].payload.properties.shownDays;
    });
    const asks = `func health() { query("perception.health.read") }`;
    const screen = `
public struct DayStrip: View {
    let shownDays: Int
    var body: some View {
        Text("x")
    }
}
`;
    expect(problems(server, screen + asks)).toEqual([]);
    expect(problems(server, screen + APP_519)).toEqual([`${HEALTH}.shownDays 没有了`]);
  });

  it("[reverse] stays quiet for new answers and for what the build never asks for or reads", () => {
    expect(problems(shipped)).toEqual([]);
    const server = without((types) => {
      types[HEALTH].payload.properties.added = { type: "string" };
      delete types[HEALTH].payload.properties.uses;
      delete types["perception.usage.read"];
      delete types["perception.usage.snapshot"].payload.properties.day;
    });
    expect(problems(server)).toEqual([]);
  });

  it("checks the newest build and every build from the last days, and fails when it finds none", async () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const daysAgo = (days) => new Date(now - days * 86_400_000).toISOString();
    const read = (workflow_runs) => async (route) =>
      route.includes("/workflows/") ? { workflow_runs } : { jobs: [] };
    const runs = [
      { id: 3, head_sha: "c", created_at: daysAgo(1) },
      { id: 2, head_sha: "b", created_at: daysAgo(STILL_INSTALLED_DAYS - 0.5) },
      { id: 1, head_sha: "a", created_at: daysAgo(STILL_INSTALLED_DAYS + 1) },
    ];
    expect(await shippedCommits({ repo: "o/r", now, read: read(runs) })).toEqual(["c", "b"]);
    expect(await shippedCommits({ repo: "o/r", now, read: read(runs.slice(2)) })).toEqual(["a"]);
    await expect(shippedCommits({ repo: "o/r", now, read: read([]) })).rejects.toThrow(
      "SHIPPED_APP_UNKNOWN",
    );
  });

  it("runs in ci/required for pull requests and merge queue candidates alike", async () => {
    const ci = parse(await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8"));
    const steps = ci.jobs.required.steps.filter(({ run }) =>
      run?.includes("check-shipped-app-contracts.mjs"),
    );
    expect(steps.map(({ run }) => run)).toEqual(["node scripts/check-shipped-app-contracts.mjs"]);
  });
});
