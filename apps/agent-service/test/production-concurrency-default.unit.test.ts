import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";

const TEMPLATE_PATH = fileURLToPath(
  new URL(
    "../../../scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json",
    import.meta.url,
  ),
);

describe("production configuration template", () => {
  it("只写现在的版本认得的字段，照它全新安装装得上", () => {
    const template: unknown = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
    expect(() => parseProductConfiguration(template, "2026-12-28T00:00:00.000Z")).not.toThrow();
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
