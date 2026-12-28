import type { RemotePi } from "@himawari-agent/runtime-pi";
import { describe, expect, it } from "vitest";
import { collectRun, remotePiBench, runtimeRequest } from "../support/remote-pi-bench.ts";

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const line = (value: object) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);

function piThatSays(news: (reads: number) => Uint8Array | undefined) {
  const calls: string[] = [];
  let reads = 0;
  const remote: RemotePi = {
    begin: async () => undefined,
    steer: async () => undefined,
    interrupt: async () => undefined,
    read: async (_offset, signal) => {
      signal.throwIfAborted();
      reads += 1;
      await pause(20);
      signal.throwIfAborted();
      return { bytes: news(reads) ?? new Uint8Array(), alive: reads < 40 };
    },
    stop: async () => {
      calls.push("stop");
    },
    kill: async () => {
      calls.push("kill");
    },
  };
  return { remote, calls };
}

describe("项目电脑里的编程代理一直没动静", () => {
  it("过了时限就叫停，叫不停就杀掉，写明是没动静", async () => {
    const { remote, calls } = piThatSays(() => undefined);
    const { runtime } = remotePiBench(remote, "做", { quietMs: 100, stopGraceMs: 50 });
    const events = await collectRun(runtime, runtimeRequest("run-quiet"));
    expect(calls).toEqual(["stop", "kill"]);
    expect(events.at(-1)).toMatchObject({
      type: "runtime.failed",
      errorCode: "PROJECT_PI_QUIET",
    });
  });

  it("反向：一直有动静就不叫停，哪怕总时间超过了时限", async () => {
    const { remote, calls } = piThatSays((reads) =>
      reads % 3 === 0 ? line({ type: "noted" }) : undefined,
    );
    const { runtime } = remotePiBench(remote, "做", { quietMs: 300, stopGraceMs: 50 });
    const events = await collectRun(runtime, runtimeRequest("run-busy"));
    expect(calls).toEqual([]);
    expect(events.at(-1)).toMatchObject({ errorCode: "PROJECT_PI_EXITED" });
  });

  it("[ADR-0376] 叫停以后，等停止命令发完才算结束，免得电脑收掉了又被它叫起来", async () => {
    const { remote, calls } = piThatSays(() => undefined);
    const slow: RemotePi = {
      ...remote,
      stop: async () => {
        await pause(200);
        calls.push("stopped");
      },
    };
    const { runtime } = remotePiBench(slow, "做", { stopGraceMs: 50 });
    const run = collectRun(runtime, runtimeRequest("run-stopped"));
    await pause(60);
    const cancelled = runtime.cancel("run-stopped" as never, "run_cancelled");
    await run;
    expect(calls).toEqual(["kill", "stopped"]);
    await cancelled;
  });
});
