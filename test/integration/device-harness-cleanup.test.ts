import { afterEach, expect, it } from "vitest";
import {
  agentId,
  harness,
  ownerId,
  removeDeviceHarnessDirectories,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

it("[I-261218-itwp] closes the server and its database before deleting their directory", async () => {
  const h = await harness();
  await expect(h.repository.pairedDevices().listDevices({ ownerId, agentId })).resolves.toEqual([]);
  await h.app.listen({ host: "127.0.0.1", port: 0 });
  await removeDeviceHarnessDirectories();
  expect(h.app.server.listening).toBe(false);
  await expect(
    h.repository.pairedDevices().listDevices({ ownerId, agentId }),
  ).rejects.toMatchObject({ code: "SQLITE_WORKER_EXITED" });
});
