import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  ProductionServiceLifecycle,
  SERVICE_STOP_LIMIT_MS,
  type StuckStopStep,
} from "../src/production-service-lifecycle.js";

describe("production service lifecycle", () => {
  it("stops admission and drains all resources before closing dependencies in reverse order", async () => {
    const lifecycle = new ProductionServiceLifecycle();
    const events: string[] = [];
    for (const name of ["repository", "worker", "http"])
      lifecycle.register({
        name,
        settle: () => {
          events.push(`${name}:settle:${lifecycle.serving}`);
        },
        stopAccepting: () => {
          events.push(`${name}:stop:${lifecycle.serving}`);
        },
        drain: () => {
          events.push(`${name}:drain`);
        },
        close: () => {
          events.push(`${name}:close`);
        },
      });
    lifecycle.ready();
    expect(lifecycle.state).toBe("ready");
    const first = lifecycle.shutdown();
    expect(lifecycle.shutdown()).toBe(first);
    await first;
    expect(events).toEqual([
      "http:settle:true",
      "worker:settle:true",
      "repository:settle:true",
      "http:stop:false",
      "worker:stop:false",
      "repository:stop:false",
      "http:drain",
      "worker:drain",
      "repository:drain",
      "http:close",
      "worker:close",
      "repository:close",
    ]);
    expect(lifecycle.state).toBe("stopped");
  });

  it("cleans up partial startup and continues after shutdown failures", async () => {
    const lifecycle = new ProductionServiceLifecycle();
    const events: string[] = [];
    lifecycle.register({
      name: "repository",
      close: () => {
        events.push("repository");
      },
    });
    lifecycle.register({
      name: "worker",
      stopAccepting: () => {
        throw new Error("stop failure");
      },
      close: () => {
        events.push("worker");
        throw new Error("close failure");
      },
    });
    await expect(lifecycle.shutdown()).rejects.toMatchObject({
      message: "SERVICE_SHUTDOWN_FAILED",
      errors: expect.any(Array),
    });
    expect(events).toEqual(["worker", "repository"]);
    expect(lifecycle.state).toBe("stopped");
    expect(() => lifecycle.ready()).toThrow("SERVICE_LIFECYCLE_NOT_STARTING");
  });

  it("rejects duplicate ownership and registration after startup", () => {
    const lifecycle = new ProductionServiceLifecycle();
    lifecycle.register({ name: "repository", close() {} });
    expect(() => lifecycle.register({ name: "repository", close() {} })).toThrow(
      "SERVICE_LIFECYCLE_DUPLICATE_RESOURCE",
    );
    lifecycle.ready();
    expect(() => lifecycle.register({ name: "http", close() {} })).toThrow(
      "SERVICE_LIFECYCLE_REGISTRATION_CLOSED",
    );
  });

  it("[I-261223-a0mi] names the step that never ends and still releases everything behind it", async () => {
    const stuck: StuckStopStep[] = [];
    const events: string[] = [];
    const lifecycle = new ProductionServiceLifecycle({
      stopLimitMs: 100,
      onStuck: (step) => stuck.push(step),
    });
    lifecycle.register({
      name: "authority",
      close: () => {
        events.push("authority released");
      },
    });
    lifecycle.register({ name: "http", drain: () => new Promise<void>(() => {}), close() {} });
    lifecycle.ready();
    await expect(lifecycle.shutdown()).rejects.toMatchObject({
      message: "SERVICE_SHUTDOWN_FAILED",
    });
    expect(events).toEqual(["authority released"]);
    expect(stuck).toEqual([{ resource: "http", phase: "drain", waitedMs: expect.any(Number) }]);
    expect(stuck[0]?.waitedMs).toBeLessThan(2_000);
  });

  it("lets the steps in hand finish before the stop limit starts to count", async () => {
    const events: string[] = [];
    const lifecycle = new ProductionServiceLifecycle({ stopLimitMs: 20 });
    lifecycle.register({
      name: "runs",
      settle: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        events.push("settled");
      },
      close: () => {
        events.push("closed");
      },
    });
    lifecycle.ready();
    await lifecycle.shutdown();
    expect(events).toEqual(["settled", "closed"]);
  });

  it("[I-261223-a0mi] gives up on a stuck step before the pair supervisor kills the service", async () => {
    const supervisor = await readFile(
      new URL(
        "../../../scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs",
        import.meta.url,
      ),
      "utf8",
    );
    const killedAfterMs = Number(/^const STOP_TIMEOUT_MS = (\d+);$/mu.exec(supervisor)?.[1]);
    expect(killedAfterMs).toBeGreaterThan(0);
    expect(SERVICE_STOP_LIMIT_MS).toBeLessThan(killedAfterMs);
  });

  it("stops parts in the order written down, whenever each of them was built", async () => {
    const stopped: string[] = [];
    const lifecycle = new ProductionServiceLifecycle({ order: ["repository", "reviews", "http"] });
    for (const name of ["http", "repository", "reviews"])
      lifecycle.register({ name, close: () => void stopped.push(name) });
    await lifecycle.shutdown();
    expect(stopped).toEqual(["http", "reviews", "repository"]);
  });

  it("refuses a part whose place in the stop order nobody decided", () => {
    const lifecycle = new ProductionServiceLifecycle({ order: ["repository"] });
    expect(() => lifecycle.register({ name: "reviews", close() {} })).toThrow(
      "SERVICE_LIFECYCLE_RESOURCE_NOT_ORDERED:reviews",
    );
  });
});
