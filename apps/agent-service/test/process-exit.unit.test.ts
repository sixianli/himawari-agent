import process from "node:process";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { exitAfterStop } from "../src/process-exit.js";

function collect(stream: PassThrough): string {
  return String(stream.read() ?? "");
}

describe("exitAfterStop", () => {
  it("exits with the service's code at once and names the resources that would have kept the process alive", () => {
    const keepAlive = setInterval(() => undefined, 60_000);
    try {
      const output = new PassThrough();
      const exits: number[] = [];
      exitAfterStop(
        {
          exit: (code?: number | string | null) => exits.push(Number(code)) as never,
          getActiveResourcesInfo: () => process.getActiveResourcesInfo(),
        },
        output,
        0,
      );
      expect(exits).toEqual([0]);
      const line = JSON.parse(collect(output).trim()) as { event: string; resources: string[] };
      expect(line.event).toBe("service.exit_with_live_resources");
      expect(line.resources.some((entry) => entry.startsWith("Timeout:"))).toBe(true);
    } finally {
      clearInterval(keepAlive);
    }
  });

  it("passes a failure code through and stays silent when nothing else is alive", () => {
    const output = new PassThrough();
    const exits: number[] = [];
    exitAfterStop(
      {
        exit: (code?: number | string | null) => exits.push(Number(code)) as never,
        getActiveResourcesInfo: () => [],
      },
      output,
      1,
    );
    expect(exits).toEqual([1]);
    expect(collect(output)).toBe("");
  });
});
