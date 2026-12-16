import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  FAILURE_EVENT_TERMS,
  NON_FATAL_FAILURE_EVENTS,
  writeServiceDiagnostic,
} from "../src/service-runtime.js";

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SWITCH_READBACK = path.join(
  REPOSITORY,
  "scripts/delivery-mode/packet-template/systemd/S7-switch-start-readback.py",
);

const STARTUP_READBACK = path.join(
  REPOSITORY,
  "scripts/delivery-mode/packet-template/systemd/S7-startup-readback.mjs",
);

const opened: { root: string; fd: number }[] = [];
const journalStream = process.env["JOURNAL_STREAM"];

afterEach(() => {
  for (const { root, fd } of opened.splice(0)) {
    closeSync(fd);
    rmSync(root, { recursive: true, force: true });
  }
  if (journalStream === undefined) delete process.env["JOURNAL_STREAM"];
  else process.env["JOURNAL_STREAM"] = journalStream;
});

function fileStream() {
  const root = mkdtempSync(path.join(tmpdir(), "himawari-journal-"));
  const file = path.join(root, "stderr");
  const fd = openSync(file, "w");
  opened.push({ root, fd });
  const { dev, ino } = fstatSync(fd);
  const output = {
    fd,
    write: (chunk: string) => {
      writeSync(fd, chunk);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  return { output, identity: `${dev}:${ino}`, lines: () => readFileSync(file, "utf8").split("\n") };
}

describe("[I-261215-mizb] a background failure is an error in the journal, not an info line", () => {
  it("marks memory-background.failed as an error and an ordinary event as nothing when stderr is the journal", () => {
    const { output, identity, lines } = fileStream();
    process.env["JOURNAL_STREAM"] = identity;
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "memory-background.failed",
      work: "memory-episode",
      code: "PORT_NOT_AUTHORITATIVE",
    });
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "memory.embedding_catch_up_failed",
    });
    writeServiceDiagnostic(output, { component: "agent-service", event: "service.ready" });
    const [failed, nonFatal, ready] = lines();
    expect(failed?.startsWith('<3>{"timestamp":')).toBe(true);
    expect(JSON.parse(failed?.slice(3) ?? "")).toMatchObject({
      event: "memory-background.failed",
      code: "PORT_NOT_AUTHORITATIVE",
    });
    expect(nonFatal?.startsWith("<4>{")).toBe(true);
    expect(ready?.startsWith("{")).toBe(true);
  });

  it("writes plain JSON lines when stderr is not the journal, even if the variable names another stream", () => {
    const { output, lines } = fileStream();
    process.env["JOURNAL_STREAM"] = "1:1";
    writeServiceDiagnostic(output, {
      event: "memory-background.failed",
      code: "PORT_NOT_AUTHORITATIVE",
    });
    delete process.env["JOURNAL_STREAM"];
    const second = fileStream();
    writeServiceDiagnostic(second.output, { event: "memory-background.failed" });
    expect(lines()[0]?.startsWith("{")).toBe(true);
    expect(second.lines()[0]?.startsWith("{")).toBe(true);
  });

  it("calls the same events failures as both startup readbacks that stop a deploy", () => {
    const source = readFileSync(SWITCH_READBACK, "utf8");
    const tuple = /^STARTUP_FAILURE_TERMS = \(([^)]*)\)$/mu.exec(source)?.[1] ?? "";
    const nonFatal =
      /^STARTUP_NON_FATAL_EVENTS = frozenset\(\{([^}]*)\}\)$/mu.exec(source)?.[1] ?? "";
    const strings = (text: string) => [...text.matchAll(/'([^']+)'/gu)].map(([, value]) => value);
    expect(strings(tuple)).toEqual([...FAILURE_EVENT_TERMS]);
    expect(strings(nonFatal).sort()).toEqual([...NON_FATAL_FAILURE_EVENTS].sort());
    const startup = readFileSync(STARTUP_READBACK, "utf8");
    const pattern = /\/\(\?:([^)]*)\)\/i\.test\(String\(item\.event\)\)/u.exec(startup)?.[1] ?? "";
    const startupNonFatal = /const nonFatal = new Set\(\[([^\]]*)\]\)/u.exec(startup)?.[1] ?? "";
    expect(pattern.split("|")).toEqual([...FAILURE_EVENT_TERMS]);
    expect([...startupNonFatal.matchAll(/"([^"]+)"/gu)].map(([, value]) => value).sort()).toEqual(
      [...NON_FATAL_FAILURE_EVENTS].sort(),
    );
  });
});
