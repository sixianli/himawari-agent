import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { reported } from "../support/backup-server.mjs";
import {
  DAY,
  locked,
  prepareCloudflare,
  removeCloudflare,
  resticAtCloudflare,
  runOn,
  serverWithCloudflare,
} from "../support/cloudflare-server.mjs";

beforeAll(prepareCloudflare, 240_000);
afterEach(removeCloudflare);

describe("[ADR-0441] the weekly places at Cloudflare", () => {
  it("starts a new repository every week, never keeps anything past the lock, and always has 21 days to go back to", async () => {
    const host = await serverWithCloudflare();
    const monday = Date.UTC(2027, 0, 4, 3);
    const used = [];
    for (const day of [0, 6, 7, 14, 21, 28, 35, 42]) {
      const child = await runOn(host, new Date(monday + day * DAY), "run", "--reason", "hourly");
      used.push(reported(child, "BACKUP_LOCKED_COPY").repository);
      const now = monday + day * DAY;
      for (const { at } of host.store.objects.values())
        expect(now - at).toBeLessThan(locked.lockDays * DAY);
      if (day !== 21) continue;
      host.r2.at(() => monday + 27 * DAY);
      const whole = await resticAtCloudflare(host, used[0], "check", "--read-data", "--no-lock");
      expect(whole.status, whole.stderr).toBe(0);
    }
    expect(used[0]).toBe(used[1]);
    expect(new Set(used.slice(1, 7)).size).toBe(6);
    expect(used.at(-1)).toBe(used[0]);
  }, 120_000);
});
