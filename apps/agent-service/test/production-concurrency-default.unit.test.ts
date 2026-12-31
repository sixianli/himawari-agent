import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";

const TEMPLATE_PATH = fileURLToPath(
  new URL(
    "../../../scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json",
    import.meta.url,
  ),
);

const DELIVERY = path.resolve(path.dirname(TEMPLATE_PATH), "../..");

describe("production configuration template", () => {
  it("只写现在的版本认得的字段，照它全新安装装得上", () => {
    const template: unknown = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
    expect(() => parseProductConfiguration(template, "2026-12-28T00:00:00.000Z")).not.toThrow();
  });

  it("[I-261228-9cto] 上线演练拿这个版本的上线目标拼出的配置，全新安装也装得上", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "rehearsal-seed-"));
    try {
      const seed = path.join(directory, "seed");
      execFileSync("python3", [
        "-I",
        path.join(DELIVERY, "rehearsal/make-seed.py"),
        TEMPLATE_PATH,
        path.join(DELIVERY, "instances/andy-production.json"),
        seed,
        path.join(DELIVERY, "make-packet.py"),
      ]);
      const seeded: unknown = JSON.parse(
        readFileSync(path.join(seed, "etc/himawari/config.json"), "utf8"),
      );
      expect(() => parseProductConfiguration(seeded, "2026-12-30T00:00:00.000Z")).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("allows at least two conversations to run at once and keeps a foreground slot", () => {
    const template = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8")) as {
      concurrency: { totalRuns: number; foregroundReserved: number };
    };
    expect(template.concurrency.totalRuns).toBeGreaterThanOrEqual(2);
    expect(template.concurrency.foregroundReserved).toBeGreaterThanOrEqual(1);
    expect(template.concurrency.foregroundReserved).toBeLessThan(template.concurrency.totalRuns);
  });
});
